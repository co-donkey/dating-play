/* 验证批内并发是否生效：mock pushRecord 带 20ms 延迟，统计最大并发数、总耗时、进度回调次数 */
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
const DELAY = 20
let inFlight = 0
let maxInFlight = 0
let pushed = 0
const cloudStub = {
  ready: () => true,
  pushRecord: () => new Promise((resolve) => {
    inFlight++; if (inFlight > maxInFlight) maxInFlight = inFlight
    setTimeout(() => { inFlight--; pushed++; resolve(true) }, DELAY)
  }),
  pushRecordDiag: () => ({ error: '' })
}
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (parent && parent.filename && /warmBuddyLocal\.js$/.test(parent.filename)) {
    if (request === './table') return { allVenues: () => [], invalidateCache: () => {} }
    if (request === './cloud') return cloudStub
    if (request === '../data/venues') return { cityCode: () => '1' }
  }
  return origLoad.apply(this, arguments)
}
const W = require('../utils/warmBuddyLocal')

// 30 行模板 → 30*4*3 = 360 条
const tpl = []
for (let i = 0; i < 30; i++) tpl.push({ nickname: '搭子' + i, gender: 'female', intro: '一起打球', avatar: '' })
wx.setStorageSync('warm_hot_template', { list: tpl })
for (const base of ['Tablse', 'badminton']) {
  const rows = []
  for (let i = 0; i < 30; i++) rows.push({ id: 'v' + base + i, name: '场馆' + i, address: '北京市朝阳区测试路' + i, latitude: 39.9, longitude: 116.4 })
  wx.setStorageSync('poi_rows_北京_' + base, rows)
}

async function main() {
  const gen = W.generateAndStage({ sports: ['乒乓球', '羽毛球'], cities: ['北京'] })
  const r = gen.results[0]
  const total = r.records
  let progressCalls = 0
  const t0 = Date.now()
  const up = await W.uploadStaged(() => { progressCalls++ }, [r.code])
  const elapsed = Date.now() - t0
  const serialMs = total * DELAY
  const rate = total / (elapsed / 1000)
  console.log(JSON.stringify({ total, ok: up.ok, uploaded: up.uploaded, failed: up.failed,
    pushed, maxInFlight, progressCalls, elapsedMs: elapsed, serialEstimateMs: serialMs,
    ratePerSec: rate.toFixed(1), speedupVsSerial: (serialMs / elapsed).toFixed(1) }))
  // 并发 8 生效、全部上传、进度回调按 100 条粒度（360 条 → 4 次）；
  // 主动限速 42 条/秒（避开云开发 -405015），故不再断言绝对耗时下限，改断言速率上限
  const pass = up.ok && up.uploaded === total && maxInFlight >= 6 && maxInFlight <= 8 &&
    progressCalls === Math.ceil(total / 100) && rate <= 50
  console.log('=== RESULT:', pass ? 'PASS' : 'FAIL', '===')
  process.exit(pass ? 0 : 1)
}
main().catch((e) => { console.error('EXCEPTION', e); process.exit(1) })
