/* 验证串行慢循环改造：clearPoiCollection 并发分页、resetCityPoiData 有限并发、
 * 以及 _mapLimit 等价实现（限并发 + 保持顺序 + 失败兜底） */
const Module = require('module')
const store = {}
let getInFlight = 0
let getPeak = 0
let getCalls = 0
let getSkips = []
let removeCalls = 0
let resetInFlight = 0
let resetPeak = 0
let resetCalls = 0
const CLEAR_TOTAL = 500 // 5 页 × 100 条

function makeDb() {
  return {
    collection(col) {
      return {
        where(w) {
          return {
            skip(s) {
              return {
                limit(n) {
                  return {
                    field() {
                      return {
                        get() {
                          getCalls++
                          getSkips.push(s)
                          getInFlight++
                          if (getInFlight > getPeak) getPeak = getInFlight
                          return new Promise((resolve) => setTimeout(() => {
                            getInFlight--
                            const rows = []
                            for (let k = s; k < Math.min(s + n, CLEAR_TOTAL); k++) rows.push({ _id: 'id_' + k })
                            resolve({ data: rows })
                          }, 2))
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        },
        doc(id) {
          return {
            remove() {
              removeCalls++
              return Promise.resolve()
            },
            set() { return Promise.resolve() },
            get() { return Promise.reject(new Error('document does not exist')) },
            update() { return Promise.resolve() }
          }
        }
      }
    },
    command: { inc: () => 1 }
  }
}

global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : '' },
  setStorageSync(k, v) { store[k] = v },
  removeStorageSync(k) { delete store[k] },
  getStorageInfoSync() { return { keys: Object.keys(store), currentSize: 1, limitSize: 10240 } },
  cloud: { init() {}, database: makeDb, callFunction() {} },
  getFileSystemManager() { return { readFileSync: () => '' } }
}

const P = require('../utils/poiLocal')

// cloud.js 内部 require('./poiLocal') 换成可观测并发的 stub
const poiStub = {
  resetPoi(base, rows, city) {
    resetCalls++
    resetInFlight++
    if (resetInFlight > resetPeak) resetPeak = resetInFlight
    return new Promise((resolve) => setTimeout(() => {
      resetInFlight--
      resolve({ created: rows.length, failed: 0 })
    }, 3))
  }
}
const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (parent && parent.filename && /utils[\\/]cloud\.js$/.test(parent.filename) && request === './poiLocal') {
    return poiStub
  }
  return origLoad.apply(this, arguments)
}
const C = require('../utils/cloud')
C.init()

async function mapLimitRef(items, size, worker) {
  const list = Array.isArray(items) ? items : []
  const n = Math.max(1, Number(size) || 1)
  const results = new Array(list.length)
  for (let i = 0; i < list.length; i += n) {
    const got = await Promise.all(list.slice(i, i + n).map((item, k) =>
      Promise.resolve().then(() => worker(item, i + k)).catch(() => null)))
    for (let k = 0; k < got.length; k++) results[i + k] = got[k]
  }
  return results
}

function reset() {
  getInFlight = 0; getPeak = 0; getCalls = 0; getSkips = []; removeCalls = 0
  resetInFlight = 0; resetPeak = 0; resetCalls = 0
  Object.keys(store).forEach((k) => delete store[k])
}

async function main() {
  const out = []

  // 场景 1：清空 POI 集合 → 分页读并发（峰值 4），全量 id 收集并分批删除
  reset()
  wx.setStorageSync('poi_pending_001_freeTables', {
    code: '001', base: 'freeTables', city: '北京', records: [], clear: true
  })
  await P.flushPending('001', 'freeTables')
  out.push({
    name: 'POI 清空分页读并发',
    pass: getPeak >= 2 && getCalls === 8 && removeCalls === CLEAR_TOTAL &&
      getSkips.indexOf(0) >= 0 && getSkips.indexOf(300) >= 0 && getSkips.indexOf(400) >= 0,
    detail: { getPeak, getCalls, getSkips, removeCalls }
  })

  // 场景 2：超管批量重置城市 × 表 → 有限并发 2（既不是串行 1，也不越过 2）
  reset()
  const r = await C.resetCityPoiData({ cities: ['北京', '上海', '广州', '深圳'], bases: ['free', 'training'] })
  out.push({
    name: '城市×表批量重置有限并发',
    pass: resetCalls === 8 && resetPeak === 2 && r.ok !== false && r.results.length === 8,
    detail: { resetCalls, resetPeak, results: r.results && r.results.length, msg: r.msg }
  })

  // 场景 3：_mapLimit 等价实现 —— 限并发 4、保持顺序、单条失败兜底为 null
  reset()
  let inFlight = 0
  let peak = 0
  const got = await mapLimitRef([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 4, (v) => {
    inFlight++
    if (inFlight > peak) peak = inFlight
    return new Promise((resolve, reject) => setTimeout(() => {
      inFlight--
      if (v === 5) { reject(new Error('fail')); return }
      resolve(v * 10)
    }, 1))
  })
  out.push({
    name: '_mapLimit 顺序与失败兜底',
    pass: peak <= 4 && peak >= 2 && got[0] === 0 && got[9] === 90 && got[5] === null &&
      got.length === 10,
    detail: { peak, got }
  })

  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
  process.exit(out.every((x) => x.pass) ? 0 : 1)
}
main().catch((e) => { console.error('TEST ERROR', e); console.log('RESULT FAIL'); process.exit(1) })
