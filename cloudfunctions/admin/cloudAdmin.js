/**
 * 轻量云开发管理接口（只用 Node 内置模块，无需额外 npm 依赖）：
 * 用云函数环境注入的腾讯云临时密钥做 TC3 签名，调用腾讯云 API 实现
 *   - 集合列表 / 删除集合（flexdb ListTables / DescribeTable / DeleteTable）
 *   - 云存储目录文件列表（COS XML ListBucket）
 * 这样避免引入 @cloudbase/manager-node 导致云函数安装依赖失败或内存过大退出。
 */
const crypto = require('crypto')
const https = require('https')
const { URL } = require('url')

const TCB_ENDPOINT = 'https://tcb.tencentcloudapi.com'
const FLEXDB_ENDPOINT = 'https://flexdb.ap-shanghai.tencentcloudapi.com'

function getCredential() {
  const secretId = process.env.TENCENTCLOUD_SECRETID || ''
  const secretKey = process.env.TENCENTCLOUD_SECRETKEY || ''
  const token = process.env.TENCENTCLOUD_SESSIONTOKEN || ''
  if (!secretId || !secretKey) {
    throw new Error('云函数未注入腾讯云临时密钥（TENCENTCLOUD_SECRETID/SECRETKEY）')
  }
  return { secretId, secretKey, token }
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text).digest('hex')
}

function hmacSha256(key, text) {
  return crypto.createHmac('sha256', key).update(text).digest()
}

/** TC3-HMAC-SHA256 签名请求 */
function tc3Request({ service, version, action, payload, endpoint }) {
  const { secretId, secretKey, token } = getCredential()
  const host = new URL(endpoint).hostname
  const body = JSON.stringify(payload || {})
  const timestamp = Math.floor(Date.now() / 1000)
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10)
  const contentType = 'application/json'
  const signedHeaders = 'content-type;host'
  const canonicalHeaders = 'content-type:' + contentType + '\n' + 'host:' + host + '\n'
  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    sha256Hex(body)
  ].join('\n')
  const credentialScope = date + '/' + service + '/tc3_request'
  const stringToSign = [
    'TC3-HMAC-SHA256',
    String(timestamp),
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join('\n')
  const kDate = hmacSha256('TC3' + secretKey, date)
  const kService = hmacSha256(kDate, service)
  const kSigning = hmacSha256(kService, 'tc3_request')
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex')
  const authorization =
    'TC3-HMAC-SHA256 Credential=' + secretId + '/' + credentialScope +
    ', SignedHeaders=' + signedHeaders + ', Signature=' + signature
  const headers = {
    Host: host,
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
    'X-TC-Action': action,
    'X-TC-Version': version,
    'X-TC-Timestamp': String(timestamp),
    'X-TC-Region': process.env.TCB_REGION || 'ap-shanghai',
    Authorization: authorization
  }
  if (token) headers['X-TC-Token'] = token
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: host,
      path: '/',
      method: 'POST',
      headers,
      timeout: 8000
    }, (res) => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { raw += c })
      res.on('end', () => {
        let data = null
        try {
          data = JSON.parse(raw)
        } catch (e) {
          reject(new Error('接口返回非 JSON：' + raw.slice(0, 200)))
          return
        }
        const resp = data && data.Response
        if (!resp) {
          reject(new Error('接口返回缺少 Response'))
          return
        }
        if (resp.Error) {
          const err = new Error(resp.Error.Code + ' ' + resp.Error.Message)
          err.code = resp.Error.Code
          reject(err)
          return
        }
        resolve(resp)
      })
    })
    req.on('timeout', () => { req.destroy(new Error('请求超时')) })
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

let envInfoCache = {}
let envInfoPending = {}
let dbTagCache = {}
let dbTagPending = {}

/** 查询云开发环境信息（Databases / Storages 等） */
async function getEnvInfo(envId) {
  if (!envId) throw new Error('缺少云开发环境 ID')
  if (envInfoCache[envId]) return envInfoCache[envId]
  if (envInfoPending[envId]) return envInfoPending[envId]
  envInfoPending[envId] = (async () => {
    try {
      const res = await tc3Request({
        service: 'tcb',
        version: '2018-06-08',
        action: 'DescribeEnvs',
        payload: { EnvId: envId },
        endpoint: TCB_ENDPOINT
      })
      const list = Array.isArray(res.EnvList) ? res.EnvList : []
      const info = list.find((x) => x && x.EnvId === envId) || list[0]
      if (!info) throw new Error('未找到云开发环境 ' + envId)
      envInfoCache[envId] = info
      return info
    } finally {
      delete envInfoPending[envId]
    }
  })()
  return envInfoPending[envId]
}

async function getDbTag(envId) {
  if (dbTagCache[envId]) return dbTagCache[envId]
  if (dbTagPending[envId]) return dbTagPending[envId]
  dbTagPending[envId] = (async () => {
    try {
      const info = await getEnvInfo(envId)
      const dbs = Array.isArray(info.Databases) ? info.Databases : []
      const tag = dbs[0] && (dbs[0].InstanceId || dbs[0].Tag)
      if (!tag) throw new Error('环境信息中缺少数据库实例 Tag')
      dbTagCache[envId] = tag
      return tag
    } finally {
      delete dbTagPending[envId]
    }
  })()
  return dbTagPending[envId]
}

async function flexdbRequest(envId, action, payload) {
  const Tag = await getDbTag(envId)
  return tc3Request({
    service: 'flexdb',
    version: '2018-11-27',
    action,
    payload: Object.assign({ Tag }, payload || {}),
    endpoint: FLEXDB_ENDPOINT
  })
}

/** 判断错误是否为「集合不存在」 */
function isNotExistError(e) {
  const msg = String((e && (e.code || e.message)) || e || '')
  return /NotFound|NotExist|not exist|不存在|ResourceNotFound/i.test(msg)
}

/** 删除集合：存在则删除并返回 { deleted: true }，不存在返回 { deleted: false }（直接 DeleteTable，省去一次 DescribeTable 往返） */
async function deleteCollection(envId, name) {
  try {
    await flexdbRequest(envId, 'DeleteTable', { TableName: name })
    return { deleted: true }
  } catch (e) {
    if (isNotExistError(e)) return { deleted: false }
    throw e
  }
}

/** 分页列出集合：返回 { Collections: [{ CollectionName, Count, Size }], Pager: { Total } } */
async function listCollections(envId, options) {
  const MgoOffset = Number((options && options.MgoOffset) || 0)
  const MgoLimit = Number((options && options.MgoLimit) || 100)
  const res = await flexdbRequest(envId, 'ListTables', { MgoOffset, MgoLimit })
  const tables = Array.isArray(res.Tables) ? res.Tables : []
  const collections = tables.map((t) => ({
    CollectionName: t.TableName || t.CollectionName || '',
    Count: t.Count,
    Size: t.Size
  })).filter((x) => x.CollectionName)
  const total = (res.Pager && Number(res.Pager.Total)) || Number(res.Total) || 0
  return {
    Collections: collections,
    Pager: { Offset: MgoOffset, Limit: MgoLimit, Total: total }
  }
}

/** COS XML 请求签名（q-sign-algorithm=sha1） */
function cosAuthorization({ method, path, query, headers, secretId, secretKey }) {
  const now = Math.floor(Date.now() / 1000) - 60
  const qSignTime = now + ';' + (now + 900)
  const signKey = crypto.createHmac('sha1', secretKey).update(qSignTime).digest('hex')
  const encode = (s) => encodeURIComponent(String(s)).replace(/[!'()*]/g, (c) =>
    '%' + c.charCodeAt(0).toString(16).toUpperCase())
  const formatMap = (obj) => Object.keys(obj)
    .map((k) => k.toLowerCase())
    .sort()
    .map((k) => {
      const rawKey = Object.keys(obj).find((x) => x.toLowerCase() === k) || k
      return encode(k) + '=' + encode(obj[rawKey])
    })
    .join('&')
  const httpString = [
    method.toLowerCase(),
    path,
    formatMap(query || {}),
    formatMap(headers || {}),
    ''
  ].join('\n')
  const stringToSign = [
    'sha1',
    qSignTime,
    crypto.createHash('sha1').update(httpString).digest('hex'),
    ''
  ].join('\n')
  const signature = crypto.createHmac('sha1', signKey).update(stringToSign).digest('hex')
  const headerList = Object.keys(headers || {}).map((k) => k.toLowerCase()).sort().join(';')
  const paramList = Object.keys(query || {}).map((k) => k.toLowerCase()).sort().join(';')
  return [
    'q-sign-algorithm=sha1',
    'q-ak=' + secretId,
    'q-sign-time=' + qSignTime,
    'q-key-time=' + qSignTime,
    'q-header-list=' + headerList,
    'q-url-param-list=' + paramList,
    'q-signature=' + signature
  ].join('&')
}

function decodeXml(s) {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** 列出云存储某前缀（目录）下的文件 Key，如 backup/ */
async function listStorageFiles(envId, prefix) {
  const { secretId, secretKey, token } = getCredential()
  const info = await getEnvInfo(envId)
  const storages = Array.isArray(info.Storages) ? info.Storages : []
  const st = storages[0]
  if (!st || !st.Bucket || !st.Region) throw new Error('环境信息中缺少云存储 Bucket/Region')
  const bucket = st.Bucket
  const region = process.env.TCB_COS_REGION || st.Region
  const host = bucket + '.cos.' + region + '.myqcloud.com'
  const path = '/'
  const query = { prefix: prefix || '', 'max-keys': 1000 }
  const headers = { host }
  if (token) headers['x-cos-security-token'] = token
  const authorization = cosAuthorization({
    method: 'GET',
    path,
    query,
    headers,
    secretId,
    secretKey
  })
  const queryString = Object.keys(query)
    .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(query[k]))
    .join('&')
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: host,
      path: path + '?' + queryString,
      method: 'GET',
      headers: Object.assign({
        Authorization: authorization,
        'Content-Type': 'application/xml'
      }, token ? { 'x-cos-security-token': token } : {}),
      timeout: 8000
    }, (res) => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { raw += c })
      res.on('end', () => {
        if (res.statusCode >= 300) {
          reject(new Error('COS 列表失败 HTTP ' + res.statusCode + '：' + raw.slice(0, 200)))
          return
        }
        const keys = []
        const re = /<Key>([\s\S]*?)<\/Key>/g
        let m = re.exec(raw)
        while (m) {
          keys.push(decodeXml(m[1]))
          m = re.exec(raw)
        }
        resolve(keys)
      })
    })
    req.on('timeout', () => { req.destroy(new Error('COS 列表请求超时')) })
    req.on('error', reject)
    req.end()
  })
}

/** 云存储对象读写（COS，UTF-8 文本）：GET 读取 / PUT 覆盖写入 */
async function storageRequest(envId, method, key, body) {
  const { secretId, secretKey, token } = getCredential()
  const info = await getEnvInfo(envId)
  const storages = Array.isArray(info.Storages) ? info.Storages : []
  const st = storages[0]
  if (!st || !st.Bucket || !st.Region) throw new Error('环境信息中缺少云存储 Bucket/Region')
  const bucket = st.Bucket
  const region = process.env.TCB_COS_REGION || st.Region
  const host = bucket + '.cos.' + region + '.myqcloud.com'
  const path = '/' + String(key || '').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')
  const buf = body == null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8'))
  const headers = { host }
  if (buf) {
    headers['content-type'] = 'application/json; charset=utf-8'
    headers['content-length'] = String(buf.byteLength)
  }
  if (token) headers['x-cos-security-token'] = token
  const authorization = cosAuthorization({
    method,
    path,
    query: {},
    headers,
    secretId,
    secretKey
  })
  const reqHeaders = Object.assign({
    Authorization: authorization
  }, buf ? {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.byteLength
  } : {}, token ? { 'x-cos-security-token': token } : {})
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: host,
      path,
      method,
      headers: reqHeaders,
      timeout: 8000
    }, (res) => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { raw += c })
      res.on('end', () => {
        if (res.statusCode >= 300) {
          reject(new Error('COS ' + method + ' 失败 HTTP ' + res.statusCode + '：' + raw.slice(0, 200)))
          return
        }
        resolve(raw)
      })
    })
    req.on('timeout', () => { req.destroy(new Error('COS 请求超时')) })
    req.on('error', reject)
    if (buf) req.write(buf)
    req.end()
  })
}

async function getStorageText(envId, key) {
  return await storageRequest(envId, 'GET', key, null)
}

async function putStorageText(envId, key, text) {
  return await storageRequest(envId, 'PUT', key, text)
}

/** 设置云存储单个对象的 ACL（如 public-read）：COS PUT Object ?acl */
async function setObjectAcl(envId, key, acl) {
  const { secretId, secretKey, token } = getCredential()
  const info = await getEnvInfo(envId)
  const storages = Array.isArray(info.Storages) ? info.Storages : []
  const st = storages[0]
  if (!st || !st.Bucket || !st.Region) throw new Error('环境信息中缺少云存储 Bucket/Region')
  const bucket = st.Bucket
  const region = process.env.TCB_COS_REGION || st.Region
  const host = bucket + '.cos.' + region + '.myqcloud.com'
  // 签名用原始（未编码）路径：COS 服务端校验签名时按未编码路径重算 StringToSign，
  // 中文等非 ASCII 文件名若用 UrlEncode 后的路径签名会报 403 SignatureDoesNotMatch
  const signPath = '/' + String(key || '').replace(/^\/+/, '')
  // 实际请求传输用 UrlEncode 后的路径
  const sendPath = signPath.split('/').map(encodeURIComponent).join('/')
  const query = { acl: '' }
  const headers = { host, 'x-cos-acl': acl || 'public-read' }
  if (token) headers['x-cos-security-token'] = token
  const authorization = cosAuthorization({
    method: 'PUT',
    path: signPath,
    query,
    headers,
    secretId,
    secretKey
  })
  const reqHeaders = Object.assign({
    Authorization: authorization,
    'x-cos-acl': acl || 'public-read'
  }, token ? { 'x-cos-security-token': token } : {})
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: host,
      path: sendPath + '?acl',
      method: 'PUT',
      headers: reqHeaders,
      timeout: 8000
    }, (res) => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { raw += c })
      res.on('end', () => {
        if (res.statusCode >= 300) {
          reject(new Error('COS 设置 ACL 失败 HTTP ' + res.statusCode + '：' + raw.slice(0, 200)))
          return
        }
        resolve(true)
      })
    })
    req.on('timeout', () => { req.destroy(new Error('COS 请求超时')) })
    req.on('error', reject)
    req.end()
  })
}

/** 设置数据库集合安全规则：aclTag 取 READONLY / PRIVATE / ADMINWRITE / ADMINONLY / CUSTOM（配合 rule） */
async function modifySafeRule(envId, collectionName, aclTag, rule) {
  if (!envId) throw new Error('缺少云开发环境 ID')
  const name = String(collectionName || '').trim()
  if (!name) throw new Error('缺少集合名称')
  const tag = String(aclTag || 'READONLY').trim().toUpperCase()
  const payload = { EnvId: envId, CollectionName: name, AclTag: tag }
  if (tag === 'CUSTOM') {
    if (!rule) throw new Error('CUSTOM 权限必须提供安全规则')
    payload.Rule = String(rule)
  }
  return tc3Request({
    service: 'tcb',
    version: '2018-06-08',
    action: 'ModifySafeRule',
    payload,
    endpoint: TCB_ENDPOINT
  })
}

module.exports = {
  getEnvInfo,
  deleteCollection,
  listCollections,
  listStorageFiles,
  getStorageText,
  putStorageText,
  setObjectAcl,
  modifySafeRule
}
