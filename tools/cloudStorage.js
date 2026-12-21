/**
 * 电脑端直连云开发云存储（COS）——纯 Node + 腾讯云签名，不调用任何云函数。
 *
 * 为什么不用云函数：云函数跑在云端，读不到开发者电脑上的本地目录；
 * 小程序沙箱也只能读自己的目录 / 相册。只有电脑端本地进程能「读本地目录 →
 * 直接 PUT 到云存储 → 生成并上传清单文件」，这里复用
 * cloudfunctions/admin/cloudAdmin.js 与 tools/set-collection-acl.js 的同一套签名思路。
 *
 * 凭证（与 set-collection-acl.js 一致）：
 *   TENCENTCLOUD_SECRETID / TENCENTCLOUD_SECRETKEY，可选 TENCENTCLOUD_SESSIONTOKEN
 * 也可用 createClient({ secretId, secretKey, token }) 显式传入。
 */
const crypto = require('crypto')
const https = require('https')
const { URL } = require('url')

const TCB_ENDPOINT = 'https://tcb.tencentcloudapi.com'
const DEFAULT_ENV = 'cloud1-d4g179qdffd9382ac'

function getCredential(opts) {
  const o = opts || {}
  const secretId = String(o.secretId || process.env.TENCENTCLOUD_SECRETID || '').trim()
  const secretKey = String(o.secretKey || process.env.TENCENTCLOUD_SECRETKEY || '').trim()
  const token = String(o.token || process.env.TENCENTCLOUD_SESSIONTOKEN || '').trim()
  if (!secretId || !secretKey) {
    throw new Error('缺少腾讯云密钥：请设置环境变量 TENCENTCLOUD_SECRETID / TENCENTCLOUD_SECRETKEY，或显式传入 secretId / secretKey')
  }
  return { secretId, secretKey, token }
}

function sha256Hex(text) { return crypto.createHash('sha256').update(text).digest('hex') }
function hmacSha256(key, text) { return crypto.createHmac('sha256', key).update(text).digest() }

/** TC3-HMAC-SHA256 签名：调 tcb DescribeEnvs 拿云存储 Bucket / Region */
function tc3Request(cred, { service, version, action, payload, endpoint }) {
  const host = new URL(endpoint).hostname
  const body = JSON.stringify(payload || {})
  const timestamp = Math.floor(Date.now() / 1000)
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10)
  const signedHeaders = 'content-type;host'
  const canonicalHeaders = 'content-type:application/json\nhost:' + host + '\n'
  const canonicalRequest = ['POST', '/', '', canonicalHeaders, signedHeaders, sha256Hex(body)].join('\n')
  const credentialScope = date + '/' + service + '/tc3_request'
  const stringToSign = ['TC3-HMAC-SHA256', String(timestamp), credentialScope, sha256Hex(canonicalRequest)].join('\n')
  const kDate = hmacSha256('TC3' + cred.secretKey, date)
  const kService = hmacSha256(kDate, service)
  const kSigning = hmacSha256(kService, 'tc3_request')
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex')
  const headers = {
    Host: host,
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'X-TC-Action': action,
    'X-TC-Version': version,
    'X-TC-Timestamp': String(timestamp),
    Authorization: 'TC3-HMAC-SHA256 Credential=' + cred.secretId + '/' + credentialScope +
      ', SignedHeaders=' + signedHeaders + ', Signature=' + signature
  }
  if (cred.token) headers['X-TC-Token'] = cred.token
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: host, path: '/', method: 'POST', headers, timeout: 15000 }, (res) => {
      let raw = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { raw += c })
      res.on('end', () => {
        let data = null
        try { data = JSON.parse(raw) } catch (e) {
          reject(new Error('接口返回非 JSON：' + raw.slice(0, 200)))
          return
        }
        const resp = data && data.Response
        if (!resp) { reject(new Error('接口返回缺少 Response')); return }
        if (resp.Error) {
          const err = new Error(resp.Error.Code + ' ' + resp.Error.Message)
          err.code = resp.Error.Code
          reject(err)
          return
        }
        resolve(resp)
      })
    })
    req.on('timeout', () => req.destroy(new Error('DescribeEnvs 请求超时')))
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

async function getEnvInfo(cred, envId) {
  const res = await tc3Request(cred, {
    service: 'tcb', version: '2018-06-08', action: 'DescribeEnvs',
    payload: { EnvId: envId }, endpoint: TCB_ENDPOINT
  })
  const list = Array.isArray(res.EnvList) ? res.EnvList : []
  const info = list.find((x) => x && x.EnvId === envId) || list[0]
  if (!info) throw new Error('未找到云开发环境 ' + envId)
  const st = (Array.isArray(info.Storages) ? info.Storages : [])[0]
  if (!st || !st.Bucket || !st.Region) throw new Error('环境信息中缺少云存储 Bucket/Region')
  return { bucket: st.Bucket, region: process.env.TCB_COS_REGION || st.Region }
}

/** COS 请求签名（q-sign-algorithm=sha1） */
function cosAuthorization({ method, path, query, headers, secretId, secretKey }) {
  const now = Math.floor(Date.now() / 1000) - 60
  const qSignTime = now + ';' + (now + 900)
  const signKey = crypto.createHmac('sha1', secretKey).update(qSignTime).digest('hex')
  const encode = (s) => encodeURIComponent(String(s)).replace(/[!'()*]/g, (c) =>
    '%' + c.charCodeAt(0).toString(16).toUpperCase())
  const formatMap = (obj) => Object.keys(obj)
    .map((k) => k.toLowerCase()).sort()
    .map((k) => {
      const rawKey = Object.keys(obj).find((x) => x.toLowerCase() === k) || k
      return encode(k) + '=' + encode(obj[rawKey])
    }).join('&')
  const httpString = [method.toLowerCase(), path, formatMap(query || {}), formatMap(headers || {}), ''].join('\n')
  const stringToSign = ['sha1', qSignTime, crypto.createHash('sha1').update(httpString).digest('hex'), ''].join('\n')
  const signature = crypto.createHmac('sha1', signKey).update(stringToSign).digest('hex')
  const headerList = Object.keys(headers || {}).map((k) => k.toLowerCase()).sort().join(';')
  const paramList = Object.keys(query || {}).map((k) => k.toLowerCase()).sort().join(';')
  return [
    'q-sign-algorithm=sha1', 'q-ak=' + secretId, 'q-sign-time=' + qSignTime,
    'q-key-time=' + qSignTime, 'q-header-list=' + headerList,
    'q-url-param-list=' + paramList, 'q-signature=' + signature
  ].join('&')
}

function decodeXml(s) {
  return String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

/** 单次 COS 请求；body 为 Buffer 时走二进制 PUT */
function cosRequest(cred, st, method, path, { body, contentType, query } = {}) {
  const host = st.bucket + '.cos.' + st.region + '.myqcloud.com'
  const buf = body == null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8'))
  const headers = { host }
  if (buf) {
    headers['content-type'] = contentType || 'application/octet-stream'
    headers['content-length'] = String(buf.byteLength)
  }
  if (cred.token) headers['x-cos-security-token'] = cred.token
  const authorization = cosAuthorization({ method, path, query: query || {}, headers, secretId: cred.secretId, secretKey: cred.secretKey })
  const q = query || {}
  const queryString = Object.keys(q).map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(q[k])).join('&')
  const fullPath = path + (queryString ? '?' + queryString : '')
  const reqHeaders = Object.assign({ Authorization: authorization },
    buf ? { 'Content-Type': headers['content-type'], 'Content-Length': buf.byteLength } : {},
    cred.token ? { 'x-cos-security-token': cred.token } : {})
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: host, path: fullPath, method, headers: reqHeaders, timeout: 30000 }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const raw = Buffer.concat(chunks)
        if (res.statusCode >= 300) {
          reject(new Error('COS ' + method + ' 失败 HTTP ' + res.statusCode + '：' + raw.toString('utf8').slice(0, 200)))
          return
        }
        resolve(raw)
      })
    })
    req.on('timeout', () => req.destroy(new Error('COS 请求超时')))
    req.on('error', reject)
    if (buf) req.write(buf)
    req.end()
  })
}

/** 创建客户端：返回可直接 putObject / getText / listObjects 的对象 */
async function createClient(opts) {
  const o = opts || {}
  const cred = getCredential(o)
  const env = String(o.env || DEFAULT_ENV).trim()
  const st = await getEnvInfo(cred, env)
  const objectPath = (key) => '/' + String(key || '').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')

  return {
    env,
    bucket: st.bucket,
    region: st.region,
    /** 上传文件（Buffer 或文本）到指定 Key，返回字节数 */
    async putObject(key, body, contentType) {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
      await cosRequest(cred, st, 'PUT', objectPath(key), { body: buf, contentType })
      return buf.byteLength
    },
    /** 读取对象为 UTF-8 文本（清单文件用） */
    async getText(key) {
      const raw = await cosRequest(cred, st, 'GET', objectPath(key))
      return raw.toString('utf8')
    },
    /** 列出前缀下所有 Key，自动翻页；返回相对 Key 数组 */
    async listObjects(prefix) {
      const keys = []
      let marker = ''
      for (let round = 0; round < 100; round++) {
        const query = { prefix: prefix || '', 'max-keys': 1000 }
        if (marker) query.marker = marker
        const raw = await cosRequest(cred, st, 'GET', '/', { query })
        const xml = raw.toString('utf8')
        const re = /<Key>([\s\S]*?)<\/Key>/g
        let m = re.exec(xml)
        while (m) { keys.push(decodeXml(m[1])); m = re.exec(xml) }
        const truncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml)
        if (!truncated) break
        const nm = /<NextMarker>([\s\S]*?)<\/NextMarker>/.exec(xml)
        const next = nm ? decodeXml(nm[1]) : keys[keys.length - 1]
        if (!next || next === marker) break
        marker = next
      }
      return keys
    }
  }
}

module.exports = { createClient, getCredential, DEFAULT_ENV }
