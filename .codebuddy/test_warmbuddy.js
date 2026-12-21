/* 端到端自检：模拟微信 storage（单 key 1MB 上限）跑 generateAndStage → getStagedList → uploadStaged */
const Module = require('module')

const LIMIT_KEY = 1024 * 1024
const LIMIT_TOTAL = 10 * 1024 * 1024
const store = {}
let totalBytes = 0
let writeFailCount = 0

function sizeOf(v) {
  return Buffer.byteLength(JSON.stringify(v), 'utf8')
}

global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k].v : '' },
  setStorageSync(k, v) {
    const n = sizeOf(v)
    if (n > LIMIT_KEY) { writeFailCount++; throw new Error('setStorageSync:fail exceed storage max size 1MB (' + n + ')') }
    const old = store[k] ? store[k].n : 0
    if (totalBytes - old + n > LIMIT_TOTAL) { writeFailCount++; throw new Error('setStorageSync:fail exceed total quota') }
    totalBytes = totalBytes - old + n
    store[k] = { v, n }
  },
  removeStorageSync(k) {
    if (store[k]) { totalBytes -= store[k].n; delete store[k] }
  },
  getStorageInfoSync() { return { keys: Object.keys(store), currentSize: Math.ceil(totalBytes / 1024), limitSize: 10240 } },
  cloud: {
    downloadFile() {},
    database() {
      return { collection: () => ({ doc: () => ({ update: () => Promise.resolve(), set: () => Promise.resolve() }) }),
        command: { inc: () => 1 } }
    }
  },
  getFileSystemManager() { return { readFileSync: () => '' } }
}

const tableStub = { allVenues: () => [], invalidateCache: () => {} }
let pushed = 0
const cloudStub = {
  ready: () => true,
  pushRecord: () => { pushed++; return true },
  pushRecordDiag: () => ({ error: '' })
}

const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (parent && parent.filename && /warmBuddyLocal\.js$/.test(parent.filename)) {
    if (request === './table') return tableStub
    if (request === './cloud') return cloudStub
    if (request === '../data/venues') return { cityCode: () => '1' }
  }
  return origLoad.apply(this, arguments)
}

const W = require('../utils/warmBuddyLocal')

// 283 行模板 → 283*4*3 = 3396 条记录
const tpl = []
for (let i = 0; i < 283; i++) tpl.push({ nickname: '搭子' + i, gender: i % 2 ? 'male' : 'female', intro: '周末一起打球吧', avatar: '' })
wx.setStorageSync('warm_hot_template', { list: tpl })
for (const base of ['Tablse', 'badminton']) {
  const rows = []
  for (let i = 0; i < 30; i++) rows.push({ id: 'v' + base + i, name: '场馆' + i, address: '北京市朝阳区测试路' + i, latitude: 39.9, longitude: 116.4 })
  wx.setStorageSync('poi_rows_北京_' + base, rows)
}

console.log('=== generateAndStage ===')
const gen = W.generateAndStage({ sports: ['乒乓球', '羽毛球'], cities: ['北京'] })
const r = gen.results[0]
console.log('ok=', gen.ok, 'records=', r.records, 'writeOk=', r.writeOk, 'verifyOk=', r.verifyOk,
  'chunks=', r.chunks, 'localOk=', r.localOk)
const metaKeys = wx.getStorageInfoSync().keys.filter(k => k.indexOf('warm_buddy_pending_') === 0)
const chunkKeys = wx.getStorageInfoSync().keys.filter(k => k.indexOf('warm_buddy_chunk_') === 0)
console.log('meta keys=', metaKeys, 'chunk keys=', chunkKeys.length, 'total storage KB=', Math.round(totalBytes / 1024))
console.log('largest single key bytes=', Math.max(...Object.values(store).map(x => x.n)))
console.log('getStagedList=', JSON.stringify(W.getStagedList()))

console.log('=== uploadStaged ===')
W.uploadStaged(null, ['1']).then(up => {
  console.log('up.ok=', up.ok, 'uploaded=', up.uploaded, 'failed=', up.failed,
    'firstError=', up.firstError, 'staged=', up.diag.staged.length)
  console.log('pushed calls=', pushed)
  const leftMeta = wx.getStorageInfoSync().keys.filter(k => k.indexOf('warm_buddy_pending_') === 0)
  const leftChunks = wx.getStorageInfoSync().keys.filter(k => k.indexOf('warm_buddy_chunk_') === 0)
  console.log('after upload: meta=', leftMeta.length, 'chunks=', leftChunks.length)
  const pass = gen.ok && r.writeOk && r.verifyOk && r.chunks > 1 &&
    up.ok && up.uploaded === r.records && pushed === r.records &&
    leftMeta.length === 0 && leftChunks.length === 0
  console.log('=== RESULT:', pass ? 'PASS' : 'FAIL', '(writeFailCount=' + writeFailCount + ') ===')
  process.exit(pass ? 0 : 1)
}).catch(e => { console.error('UPLOAD ERR', e); process.exit(1) })
