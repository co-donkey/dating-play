/* 验证 -405015 限流修复：整批冷却重试、失败批不越游标、旧污染队列幂等自愈、自动续传锁 */
const Module = require('module')
const LIMIT_KEY = 1024 * 1024
const LIMIT_TOTAL = 10 * 1024 * 1024
const store = {}
let totalBytes = 0
function sizeOf(v) { return Buffer.byteLength(JSON.stringify(v), 'utf8') }
global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k].v : '' },
  setStorageSync(k, v) {
    const n = sizeOf(v)
    if (n > LIMIT_KEY) throw new Error('exceed 1MB')
    const old = store[k] ? store[k].n : 0
    if (totalBytes - old + n > LIMIT_TOTAL) throw new Error('exceed quota')
    totalBytes = totalBytes - old + n
    store[k] = { v, n }
  },
  removeStorageSync(k) { if (store[k]) { totalBytes -= store[k].n; delete store[k] } },
  getStorageInfoSync() { return { keys: Object.keys(store), currentSize: Math.ceil(totalBytes / 1024), limitSize: 10240 } },
  cloud: { downloadFile() {}, database() { return { collection: () => ({ doc: () => ({ update: () => Promise.resolve(), set: () => Promise.resolve() }) }), command: { inc: () => 1 } } } },
  getFileSystemManager() { return { readFileSync: () => '' } }
}
// 测试环境把长 sleep 压到 1ms（62s 冷却、190ms 节流），只验证逻辑不测真实墙钟
const realSetTimeout = global.setTimeout
global.setTimeout = function (fn, ms) { return realSetTimeout(fn, ms >= 100 ? 1 : ms) }

let callNo = 0
let failFrom = -1
let failUntil = -1
let permanentFailId = ''
let lastErr = ''
let pushedIds = []
const RATE_ERR = 'cloud:fail -405015 exceed max client request count, avoid infinite loop in your code and retry after 60s. error: exceed max client request count, avoid infinite loop in your code'
const cloudStub = {
  ready: () => true,
  pushRecord: (row) => {
    callNo++
    if (row && permanentFailId && row.id === permanentFailId) {
      lastErr = 'cloud:fail -502005 database collection not exists'
      return Promise.resolve(false)
    }
    if (failFrom >= 0 && callNo >= failFrom && (failUntil < 0 || callNo <= failUntil)) {
      lastErr = RATE_ERR
      return Promise.resolve(false)
    }
    lastErr = ''
    pushedIds.push(row && row.id)
    return Promise.resolve(true)
  },
  getLastPushError: () => lastErr,
  pushRecordDiag: () => ({ error: lastErr })
}
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (parent && parent.filename && /warmBuddyLocal\.js$/.test(parent.filename)) {
    if (request === './table') return { allVenues: () => [], invalidateCache: () => {} }
    if (request === './cloud') return cloudStub
    if (request === '../data/venues') return { cityCode: () => '001' }
  }
  return origLoad.apply(this, arguments)
}
const W = require('../utils/warmBuddyLocal')

function reset() {
  Object.keys(store).forEach((k) => delete store[k])
  totalBytes = 0
  callNo = 0; failFrom = -1; failUntil = -1; permanentFailId = ''; lastErr = ''; pushedIds = []
  const tpl = []
  for (let i = 0; i < 30; i++) tpl.push({ nickname: '搭子' + i, gender: 'female', intro: '一起打球', avatar: '' })
  wx.setStorageSync('warm_hot_template', { list: tpl })
  for (const base of ['Tablse', 'badminton']) {
    const rows = []
    for (let i = 0; i < 30; i++) rows.push({ id: 'v' + base + i, name: '场馆' + i, address: '北京市朝阳区测试路' + i, latitude: 39.9, longitude: 116.4 })
    wx.setStorageSync('poi_rows_北京_' + base, rows)
  }
  const gen = W.generateAndStage({ sports: ['乒乓球', '羽毛球'], cities: ['北京'] })
  return gen.results[0]
}
function keys(prefix) { return Object.keys(store).filter((k) => k.indexOf(prefix) === 0) }
function allIds() {
  const meta = wx.getStorageSync('warm_buddy_pending_001')
  let out = []
  ;(meta.chunks || []).forEach((k) => { out = out.concat(wx.getStorageSync(k) || []) })
  return out.map((r) => r.id)
}

async function main() {
  const results = []

  // 场景 1：中途撞 -405015 → 整批冷却 62s 后重发，最终全成功、无失败
  let r = reset()
  failFrom = 100; failUntil = 116
  let up = await W.uploadStaged()
  results.push({
    name: '限流冷却重试',
    pass: up.ok && up.failed === 0 && up.uploaded === r.records &&
      up.diag.rateLimitHits >= 1 && keys('warm_buddy_pending_').length === 0 &&
      keys('warm_buddy_chunk_').length === 0 && new Set(pushedIds).size === r.records,
    detail: { ok: up.ok, uploaded: up.uploaded, failed: up.failed, hits: up.diag.rateLimitHits, unique: new Set(pushedIds).size, total: r.records }
  })

  // 场景 2：某条永久失败 → 游标停在失败批起点，队列保留；修好后自动从断点续传
  r = reset()
  const ids = allIds()
  permanentFailId = ids[104]
  up = await W.uploadStaged()
  const meta = wx.getStorageSync('warm_buddy_pending_001')
  const s2a = {
    okFalse: !up.ok && up.failed > 0,
    queueKept: keys('warm_buddy_pending_').length === 1 && keys('warm_buddy_chunk_').length > 0,
    retryFrom: meta.retryFrom,
    uploaded: meta.uploaded
  }
  permanentFailId = ''
  const up2 = await W.uploadStaged()
  results.push({
    name: '失败批断点续传',
    pass: s2a.okFalse && s2a.queueKept && s2a.retryFrom !== undefined &&
      s2a.retryFrom <= 104 && up2.ok && up2.failed === 0 &&
      keys('warm_buddy_pending_').length === 0 && keys('warm_buddy_chunk_').length === 0 &&
      pushedIds.indexOf(ids[104]) >= 0,
    detail: { before: s2a, after: { ok: up2.ok, uploaded: up2.uploaded, failed: up2.failed }, failIdPushed: pushedIds.indexOf(ids[104]) >= 0 }
  })

  // 场景 3：旧版本污染队列（uploaded 已到末尾但队列未清）→ 幂等全量补传自愈
  r = reset()
  const m = wx.getStorageSync('warm_buddy_pending_001')
  m.uploaded = r.records
  wx.setStorageSync('warm_buddy_pending_001', m)
  up = await W.uploadStaged()
  results.push({
    name: '污染队列幂等自愈',
    pass: up.ok && up.failed === 0 && up.diag.repairFullRetry === true &&
      up.uploaded === r.records && keys('warm_buddy_pending_').length === 0,
    detail: { ok: up.ok, uploaded: up.uploaded, failed: up.failed, repair: up.diag.repairFullRetry }
  })

  results.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (results.every((x) => x.pass) ? 'PASS' : 'FAIL'))
}
main().catch((e) => { console.error('TEST ERROR', e); console.log('RESULT FAIL') })
