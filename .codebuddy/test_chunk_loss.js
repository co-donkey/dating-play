/* 回归测试：meta 存在但分片丢失时，uploadStaged 必须明确报错且自愈清理，不能静默「0 条 0 失败」 */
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
    if (n > LIMIT_KEY) throw new Error('exceed 1MB ' + n)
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
let pushed = 0
const cloudStub = { ready: () => true, pushRecord: () => { pushed++; return true }, pushRecordDiag: () => ({ error: '' }) }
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

const tpl = []
for (let i = 0; i < 283; i++) tpl.push({ nickname: '搭子' + i, gender: 'female', intro: '周末一起打球吧', avatar: '' })
wx.setStorageSync('warm_hot_template', { list: tpl })
for (const base of ['Tablse', 'badminton']) {
  const rows = []
  for (let i = 0; i < 30; i++) rows.push({ id: 'v' + base + i, name: '场馆' + i, address: '北京市朝阳区测试路' + i, latitude: 39.9, longitude: 116.4 })
  wx.setStorageSync('poi_rows_北京_' + base, rows)
}

async function main() {
  const gen = W.generateAndStage({ sports: ['乒乓球', '羽毛球'], cities: ['北京'] })
  const r = gen.results[0]
  console.log('GEN', JSON.stringify({ ok: r.ok, writeOk: r.writeOk, verifyOk: r.verifyOk,
    chunks: r.chunks, localOk: r.localOk, localMode: r.localMode, localKept: r.localKept, localTotal: r.localTotal }))
  if (!r.writeOk || !r.verifyOk) throw new Error('生成阶段失败')

  // 模拟分片被清缓存/写入中途失败：删掉全部分片，保留 meta
  const chunkKeys = wx.getStorageInfoSync().keys.filter((k) => k.indexOf(W.CHUNK_KEY_PREFIX) === 0)
  chunkKeys.forEach((k) => wx.removeStorageSync(k))
  console.log('REMOVED CHUNKS', chunkKeys.length)

  const up = await W.uploadStaged(null, [r.code])
  console.log('UP', JSON.stringify({ ok: up.ok, uploaded: up.uploaded, failed: up.failed,
    firstError: up.firstError, failedCities: up.failedCities,
    leftPending: up.diag.pendingKeys.length, leftChunks: (up.diag.chunkKeys || []).length,
    pushed }))

  const pass = up.ok === false && /暂存分片缺失/.test(up.firstError || '') &&
    up.failed === 1 && up.diag.pendingKeys.length === 0 &&
    (up.diag.chunkKeys || []).length === 0 && pushed === 0
  console.log('=== RESULT:', pass ? 'PASS' : 'FAIL', '===')
  process.exit(pass ? 0 : 1)
}
main().catch((e) => { console.error('EXCEPTION', e); process.exit(1) })
