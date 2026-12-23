/**
 * 批量把云开发数据库集合权限设置为「所有用户可读，仅创建者可读写」（AclTag = READONLY）。
 *
 * 用法（在项目根目录执行）：
 *   set TENCENTCLOUD_SECRETID=你的SecretId
 *   set TENCENTCLOUD_SECRETKEY=你的SecretKey
 *   node tools/set-collection-acl.js              # 设置所有业务集合（默认排除敏感集合）
 *   node tools/set-collection-acl.js --dry-run    # 只列出将修改的集合，不实际修改
 *   node tools/set-collection-acl.js --all        # 包含敏感集合（不建议）
 *   node tools/set-collection-acl.js --only poi001,Tablse001
 *   node tools/set-collection-acl.js --keep user,admin_config
 *
 * 参数：
 *   --env <环境ID>        默认 cloud1-d4g179qdffd9382ac（与 utils/cloud.js 的 CLOUD_ENV 一致）
 *   --acl <标签>          默认 READONLY；可选 PRIVATE / ADMINWRITE / ADMINONLY / READWRITE
 *                         READWRITE = 所有用户可读写（自定义安全规则 {"read": true, "write": true}）
 *   --only <名字列表>      逗号分隔；精确匹配云端实际存在的集合名
 *   --secret-id <id>      也可用环境变量 TENCENTCLOUD_SECRETID
 *   --secret-key <key>    也可用环境变量 TENCENTCLOUD_SECRETKEY
 *   --token <token>       临时密钥 Token，可选
 *   --concurrency <n>     并发数，默认 5
 *
 * 说明：
 *   - 先用 flexdb ListTables 列出云端「实际存在」的集合，再用腾讯云 API ModifySafeRule（tcb 服务）
 *     逐个设置集合安全规则，幂等可重复执行；不带 --only 即覆盖所有业务集合（默认排除敏感集合）。
 *   - 默认排除 admin_config / admin_auth / admin_web_tokens / user，避免管理员密码等敏感数据被公开读取；
 *   - 注意：sync_flags（多端同步标志）需要所有用户可读写，请单独执行：
 *       node tools/set-collection-acl.js --only sync_flags --acl READWRITE
 *   - 注意：poi<code>、poi_meta 若继续由客户端直写（utils/poiLocal.js），旧文档由云函数创建、没有 _openid，
 *     设为 READONLY 后客户端无法覆盖更新；可设为 READWRITE 或保持云函数写入。
 *   - 注意：历史数据表只有一个全局集合 history（不按城市分表），需先在云开发控制台创建
 *     （脚本只改权限、不建集合）；所有城市 poi / buddy_records / messages 的过期与历史行都写入这一张表，
 *     行内 sourceCollection / cityCode 区分来源。物理转移由超管专属云函数 archiveTask 以服务端权限执行，
 *     因此主表保持「所有用户可读，仅创建者可写」即可，不需要放宽为 READWRITE。
 *     history 由云函数写入；管理员统计 / 清理若要在客户端读它，可单独设为 READWRITE。
 */
const crypto = require('crypto')
const https = require('https')
const { URL } = require('url')

const TCB_ENDPOINT = 'https://tcb.tencentcloudapi.com'
const FLEXDB_ENDPOINT = 'https://flexdb.ap-shanghai.tencentcloudapi.com'
const DEFAULT_ENV = 'cloud1-d4g179qdffd9382ac'
const DEFAULT_EXCLUDE = ['admin_config', 'admin_auth', 'admin_web_tokens', 'user', 'sync_flags']

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.indexOf('--') === 0) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next && next.indexOf('--') !== 0) { out[key] = next; i++ }
      else out[key] = true
    } else {
      out._.push(a)
    }
  }
  return out
}

function getCredential(args) {
  const secretId = String(args['secret-id'] || process.env.TENCENTCLOUD_SECRETID || '').trim()
  const secretKey = String(args['secret-key'] || process.env.TENCENTCLOUD_SECRETKEY || '').trim()
  const token = String(args.token || process.env.TENCENTCLOUD_SESSIONTOKEN || '').trim()
  if (!secretId || !secretKey) {
    throw new Error('缺少腾讯云密钥：请设置环境变量 TENCENTCLOUD_SECRETID / TENCENTCLOUD_SECRETKEY，或传 --secret-id / --secret-key')
  }
  return { secretId, secretKey, token }
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text).digest('hex')
}

function hmacSha256(key, text) {
  return crypto.createHmac('sha256', key).update(text).digest()
}

function tc3Request(cred, { service, version, action, payload, endpoint, region }) {
  const host = new URL(endpoint).hostname
  const body = JSON.stringify(payload || {})
  const timestamp = Math.floor(Date.now() / 1000)
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10)
  const contentType = 'application/json'
  const signedHeaders = 'content-type;host'
  const canonicalHeaders = 'content-type:' + contentType + '\n' + 'host:' + host + '\n'
  const canonicalRequest = ['POST', '/', '', canonicalHeaders, signedHeaders, sha256Hex(body)].join('\n')
  const credentialScope = date + '/' + service + '/tc3_request'
  const stringToSign = [
    'TC3-HMAC-SHA256',
    String(timestamp),
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join('\n')
  const kDate = hmacSha256('TC3' + cred.secretKey, date)
  const kService = hmacSha256(kDate, service)
  const kSigning = hmacSha256(kService, 'tc3_request')
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex')
  const authorization =
    'TC3-HMAC-SHA256 Credential=' + cred.secretId + '/' + credentialScope +
    ', SignedHeaders=' + signedHeaders + ', Signature=' + signature
  const headers = {
    Host: host,
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
    'X-TC-Action': action,
    'X-TC-Version': version,
    'X-TC-Timestamp': String(timestamp),
    Authorization: authorization
  }
  if (region) headers['X-TC-Region'] = region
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
    req.on('timeout', () => req.destroy(new Error('请求超时')))
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

async function getDbTag(cred, envId) {
  const res = await tc3Request(cred, {
    service: 'tcb',
    version: '2018-06-08',
    action: 'DescribeEnvs',
    payload: { EnvId: envId },
    endpoint: TCB_ENDPOINT,
    region: 'ap-shanghai'
  })
  const list = Array.isArray(res.EnvList) ? res.EnvList : []
  const info = list.find((x) => x && x.EnvId === envId) || list[0]
  if (!info) throw new Error('未找到云开发环境 ' + envId)
  const dbs = Array.isArray(info.Databases) ? info.Databases : []
  const tag = dbs[0] && (dbs[0].InstanceId || dbs[0].Tag)
  if (!tag) throw new Error('环境信息中缺少数据库实例 Tag')
  return tag
}

async function listCollections(cred, envId, tag) {
  const out = []
  const PAGE = 100
  for (let offset = 0; offset < 5000; offset += PAGE) {
    const res = await tc3Request(cred, {
      service: 'flexdb',
      version: '2018-11-27',
      action: 'ListTables',
      payload: { Tag: tag, MgoOffset: offset, MgoLimit: PAGE },
      endpoint: FLEXDB_ENDPOINT,
      region: 'ap-shanghai'
    })
    const tables = Array.isArray(res.Tables) ? res.Tables : []
    tables.forEach((t) => {
      const name = t && (t.TableName || t.CollectionName)
      if (name) out.push(String(name))
    })
    const total = (res.Pager && Number(res.Pager.Total)) || Number(res.Total) || 0
    if (!tables.length || tables.length < PAGE) break
    if (total && offset + PAGE >= total) break
  }
  return out
}

async function modifySafeRule(cred, envId, collectionName, aclTag, rule) {
  const payload = { EnvId: envId, CollectionName: collectionName, AclTag: aclTag }
  if (aclTag === 'CUSTOM' && rule) payload.Rule = rule
  return tc3Request(cred, {
    service: 'tcb',
    version: '2018-06-08',
    action: 'ModifySafeRule',
    payload,
    endpoint: TCB_ENDPOINT,
    region: 'ap-shanghai'
  })
}

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length)
  let cursor = 0
  const workers = []
  const max = Math.max(1, Math.min(20, Number(limit) || 1))
  for (let w = 0; w < Math.min(max, list.length); w++) {
    workers.push((async () => {
      while (cursor < list.length) {
        const i = cursor++
        out[i] = await fn(list[i], i)
      }
    })())
  }
  await Promise.all(workers)
  return out
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const cred = getCredential(args)
  const envId = String(args.env || DEFAULT_ENV).trim()
  const rawAcl = String(args.acl || 'READONLY').trim().toUpperCase()
  const aclPresets = {
    READONLY: { aclTag: 'READONLY', rule: '' },
    PRIVATE: { aclTag: 'PRIVATE', rule: '' },
    ADMINWRITE: { aclTag: 'ADMINWRITE', rule: '' },
    ADMINONLY: { aclTag: 'ADMINONLY', rule: '' },
    READWRITE: { aclTag: 'CUSTOM', rule: '{"read": true, "write": true}' }
  }
  const aclPreset = aclPresets[rawAcl]
  if (!aclPreset) {
    throw new Error('不支持的权限：' + rawAcl + '（可选：' + Object.keys(aclPresets).join(' / ') + '）')
  }
  const aclTag = aclPreset.aclTag
  const aclRule = aclPreset.rule
  const dryRun = !!args['dry-run']
  const concurrency = Number(args.concurrency) || 5
  console.log('环境：' + envId + '，目标权限：' + rawAcl + (dryRun ? '（演练模式，不修改）' : ''))

  const tag = await getDbTag(cred, envId)
  const all = await listCollections(cred, envId, tag)
  console.log('共发现集合 ' + all.length + ' 个')

  const only = args.only ? String(args.only).split(',').map((s) => s.trim()).filter(Boolean) : null
  const extraKeep = args.keep ? String(args.keep).split(',').map((s) => s.trim()).filter(Boolean) : []
  const exclude = args.all ? extraKeep : DEFAULT_EXCLUDE.concat(extraKeep)
  const targets = all.filter((name) => {
    if (only && only.indexOf(name) < 0) return false
    if (exclude.indexOf(name) >= 0) return false
    return true
  })
  const skipped = all.filter((name) => targets.indexOf(name) < 0)
  console.log('将设置 ' + targets.length + ' 个集合' + (skipped.length ? '，跳过 ' + skipped.length + ' 个（' + skipped.slice(0, 20).join('、') + (skipped.length > 20 ? '…' : '') + '）' : ''))
  if (dryRun) {
    console.log('待处理集合：\n' + targets.join('\n'))
    return
  }
  let ok = 0
  const failed = []
  await mapLimit(targets, concurrency, async (name) => {
    try {
      await modifySafeRule(cred, envId, name, aclTag, aclRule)
      ok++
      if (ok % 20 === 0 || ok === targets.length) console.log('已设置 ' + ok + '/' + targets.length)
    } catch (e) {
      failed.push({ name, msg: (e && (e.message || e.code)) || String(e) })
    }
  })
  console.log('完成：成功 ' + ok + ' 个，失败 ' + failed.length + ' 个')
  if (failed.length) {
    console.log('失败集合：')
    failed.forEach((f) => console.log('  - ' + f.name + '：' + f.msg))
    process.exitCode = 1
  }
}

main().catch((e) => {
  console.error('执行失败：' + ((e && (e.message || e.code)) || e))
  process.exit(1)
})
