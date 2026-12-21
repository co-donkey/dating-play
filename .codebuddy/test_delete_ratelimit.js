/* 验证删除链路的 -405015 修复：整批冷却重试、失败断点续删、限速生效 */
const Module = require('module')
const LIMIT_KEY = 1024 * 1024
const LIMIT_TOTAL = 10 * 1024 * 1024
const store = {}
let totalBytes = 0
function sizeOf(v) { return Buffer.byteLength(JSON.stringify(v), 'utf8') }

const cloudRows = {}
let getCalls = 0
let verifyGetCalls = 0
let removeCalls = 0
let callNo = 0
let rateFailFrom = -1
let rateFailUntil = -1
let permanentFailId = ''
let maxConcurrentRemove = 0
let inFlightRemove = 0
const RATE_ERR = 'cloud:fail -405015 exceed max client request count, avoid infinite loop in your code and retry after 60s'

function makeDb() {
  return {
    collection(col) {
      if (col === 'sync_flags') return { doc: () => ({ update: () => Promise.resolve(), set: () => Promise.resolve() }) }
      return {
        where() {
          return {
            skip(s) { return { limit(n) { return { get() { getCalls++; const ids = Object.keys(cloudRows).slice(s, s + n); return Promise.resolve({ data: ids.map((id) => cloudRows[id]) }) } } } } },
            limit(n) { return { get() { verifyGetCalls++; const ids = Object.keys(cloudRows).slice(0, n); return Promise.resolve({ data: ids.map((id) => cloudRows[id]) }) } } }
          }
        },
        doc(id) {
          return {
            remove() {
              callNo++
              removeCalls++
              inFlightRemove++
              if (inFlightRemove > maxConcurrentRemove) maxConcurrentRemove = inFlightRemove
              return new Promise((resolve, reject) => setTimeout(() => {
                inFlightRemove--
                if (rateFailFrom >= 0 && callNo >= rateFailFrom && (rateFailUntil < 0 || callNo <= rateFailUntil)) {
                  reject(new Error(RATE_ERR)); return
                }
                if (permanentFailId && id === permanentFailId) { reject(new Error('cloud:fail -502005 permission denied')); return }
                if (!cloudRows[id]) { reject(new Error('document does not exist')); return }
                delete cloudRows[id]
                resolve()
              }, 2))
            }
          }
        }
      }
    },
    command: { inc: () => 1 }
  }
}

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
  cloud: { database: makeDb, downloadFile() {} },
  getFileSystemManager() { return { readFileSync: () => '' } }
}
// 测试环境压缩长 sleep（62s 冷却、381ms 限速）
const realSetTimeout = global.setTimeout
global.setTimeout = function (fn, ms) { return realSetTimeout(fn, ms >= 100 ? 1 : ms) }

const cloudStub = { ready: () => true, pushRecord: () => Promise.resolve(true), pushRecordDiag: () => ({ error: '' }) }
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

function build() {
  Object.keys(store).forEach((k) => delete store[k])
  totalBytes = 0
  Object.keys(cloudRows).forEach((k) => delete cloudRows[k])
  getCalls = 0; verifyGetCalls = 0; removeCalls = 0; callNo = 0
  rateFailFrom = -1; rateFailUntil = -1; permanentFailId = ''
  maxConcurrentRemove = 0; inFlightRemove = 0
  const tpl = []
  for (let i = 0; i < 30; i++) tpl.push({ nickname: '搭子' + i, gender: 'female', intro: '一起打球', avatar: '' })
  wx.setStorageSync('warm_hot_template', { list: tpl })
  for (const base of ['Tablse', 'badminton']) {
    const rows = []
    for (let i = 0; i < 30; i++) rows.push({ id: 'v' + base + i, name: '场馆' + i, address: '北京市朝阳区测试路' + i, latitude: 39.9, longitude: 116.4 })
    wx.setStorageSync('poi_rows_北京_' + base, rows)
  }
  const gen = W.generateAndStage({ sports: ['乒乓球', '羽毛球'], cities: ['北京'] })
  const ids = wx.getStorageSync('warm_buddy_ids_001')
  ids.forEach((id) => { cloudRows[id] = { _id: id, fromHot: true } })
  return { total: gen.results[0].records, ids }
}
function delKeyExists() { return Object.prototype.hasOwnProperty.call(store, 'warm_buddy_del_001') }

async function main() {
  const out = []

  // 场景 1：中途撞 -405015 → 整批冷却后重发，最终全删净、无限流失败
  let s = build()
  rateFailFrom = 100; rateFailUntil = 132
  let d = await W.deleteCityWarm('北京')
  out.push({
    name: '删除限流冷却重试',
    pass: d.ok && d.removed === s.total && Object.keys(cloudRows).length === 0 &&
      !delKeyExists() && d.rateLimitHits >= 1 && getCalls === 0 && maxConcurrentRemove >= 8,
    detail: { ok: d.ok, removed: d.removed, remaining: d.remaining, hits: d.rateLimitHits,
      left: Object.keys(cloudRows).length, getCalls, peak: maxConcurrentRemove }
  })

  // 场景 2：某 id 永久失败 → 断点清单保留；修复后再次删除从断点续删
  s = build()
  permanentFailId = s.ids[104]
  d = await W.deleteCityWarm('北京')
  const kept = delKeyExists()
  const restIds = kept ? (wx.getStorageSync('warm_buddy_del_001') || []) : []
  permanentFailId = ''
  const d2 = await W.deleteCityWarm('北京')
  out.push({
    name: '失败断点续删',
    pass: !d.ok && d.remaining > 0 && kept && restIds.indexOf(s.ids[104]) >= 0 &&
      d2.ok && Object.keys(cloudRows).length === 0 && !delKeyExists() && getCalls === 0,
    detail: { firstOk: d.ok, remaining: d.remaining, kept, restCount: restIds.length,
      hasFailId: restIds.indexOf(s.ids[104]) >= 0, secondOk: d2.ok, secondRemoved: d2.removed, getCalls }
  })

  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
}
main().catch((e) => { console.error('TEST ERROR', e); console.log('RESULT FAIL') })
