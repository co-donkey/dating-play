/**
 * 独立运维云函数 ops（零 npm 依赖，仅用 Node 内置模块）：
 * 用于验证云函数运行环境，以及用腾讯云临时密钥签名调用 flexdb API 删除集合。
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

function tc3Request({ service, version, action, payload, endpoint }) {
  const { secretId, secretKey, token } = getCredential()
  const host = new URL(endpoint).hostname
  const body = JSON.stringify(payload || {})
  const timestamp = Math.floor(Date.now() / 1000)
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10)
  const contentType = 'application/json'
  const signedHeaders = 'content-type;host'
  const canonicalHeaders = 'content-type:' + contentType + '\n' + 'host:' + host + '\n'
  const canonicalRequest = ['POST', '/', '', canonicalHeaders, signedHeaders, sha256Hex(body)].join('\n')
  const credentialScope = date + '/' + service + '/tc3_request'
  const stringToSign = ['TC3-HMAC-SHA256', String(timestamp), credentialScope, sha256Hex(canonicalRequest)].join('\n')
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
let dbTagCache = {}

async function getEnvInfo(envId) {
  if (!envId) throw new Error('缺少云开发环境 ID')
  if (envInfoCache[envId]) return envInfoCache[envId]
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
}

async function getDbTag(envId) {
  if (dbTagCache[envId]) return dbTagCache[envId]
  const info = await getEnvInfo(envId)
  const dbs = Array.isArray(info.Databases) ? info.Databases : []
  const tag = dbs[0] && (dbs[0].InstanceId || dbs[0].Tag)
  if (!tag) throw new Error('环境信息中缺少数据库实例 Tag')
  dbTagCache[envId] = tag
  return tag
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

function isNotExistError(e) {
  const msg = String((e && (e.code || e.message)) || e || '')
  return /NotFound|NotExist|not exist|不存在|ResourceNotFound/i.test(msg)
}

exports.main = async (event) => {
  const action = String((event && event.action) || 'ping')
  const envId = String((event && event.env) || '').trim()

  if (action === 'ping') {
    return {
      ok: true,
      node: process.version,
      hasSecret: !!(process.env.TENCENTCLOUD_SECRETID && process.env.TENCENTCLOUD_SECRETKEY),
      hasToken: !!process.env.TENCENTCLOUD_SESSIONTOKEN
    }
  }

  if (action === 'deleteOne') {
    const name = String((event && event.name) || '').trim()
    if (!envId || !name) return { ok: false, msg: '缺少 env 或集合名' }
    try {
      let exists = true
      try {
        await flexdbRequest(envId, 'DescribeTable', { TableName: name })
      } catch (e) {
        if (isNotExistError(e)) exists = false
        else throw e
      }
      if (exists) {
        await flexdbRequest(envId, 'DeleteTable', { TableName: name })
      }
      // 删除后再次校验
      let still = false
      try {
        await flexdbRequest(envId, 'DescribeTable', { TableName: name })
        still = true
      } catch (e) {
        if (!isNotExistError(e)) throw e
      }
      return {
        ok: !still,
        name,
        deletedCount: exists && !still ? 1 : 0,
        msg: still ? ('删除 ' + name + ' 后仍存在') : (exists ? ('删除 ' + name + ' 成功') : (name + ' 本来就不存在'))
      }
    } catch (e) {
      return { ok: false, name, msg: '删除 ' + name + ' 异常：' + String((e && (e.message || e.errMsg || e.code)) || e) }
    }
  }

  return { ok: false, msg: '未知操作 ' + action }
}
