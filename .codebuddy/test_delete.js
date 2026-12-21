/* 纯客户端删除验证：id 清单路径零分页 get；清单缺失才回退并发分页；文档不存在不误报失败 */
const Module = require('module')
const LIMIT_KEY = 1024 * 1024
const LIMIT_TOTAL = 10 * 1024 * 1024
const store = {}
let totalBytes = 0
function sizeOf(v) { return Buffer.byteLength(JSON.stringify(v), 'utf8') }

const cloudRows = {}
let getCalls = 0          // 分页 get 次数
let verifyGetCalls = 0    // 轻量校验 get 次数
let removeCalls = 0
let maxConcurrentRemove = 0
let inFlightRemove = 0

function makeDb() {
  return {
    collection(col) {
      if (col === 'sync_flags') {
        return { doc: () => ({ update: () => Promise.resolve(), set: () => Promise.resolve() }) }
      }
      return {
        where() {
          return {
            skip(s) {
              return {
                limit(n) {
                  return {
                    get() {
                      getCalls++
                      const ids = Object.keys(cloudRows).slice(s, s + n)
                      return Promise.resolve({ data: ids.map((id) => cloudRows[id]) })
                    }
                  }
                }
              }
            },
            limit(n) {
              return {
                get() {
                  verifyGetCalls++
                  const ids = Object.keys(cloudRows).slice(0, n)
                  return Promise.resolve({ data: ids.map((id) => cloudRows[id]) })
                }
              }
            }
          }
        },
        doc(id) {
          return {
            remove() {
              removeCalls++
              inFlightRemove++
              if (inFlightRemove > maxConcurrentRemove) maxConcurrentRemove = inFlightRemove
              return new Promise((resolve, reject) => setTimeout(() => {
                inFlightRemove--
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
    if (n > LIMIT_KEY) throw new Error('exceed 1MB ' + n)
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
const cloudStub = {
  ready: () => true,
  pushRecord: (rec) => { cloudRows[rec.id] = { _id: rec.id, fromHot: true }; return Promise.resolve(true) },
  pushRecordDiag: () => Promise.resolve({ error: '' })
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

const tpl = []
for (let i = 0; i < 30; i++) tpl.push({ nickname: '搭子' + i, gender: 'female', intro: '一起打球', avatar: '' })
wx.setStorageSync('warm_hot_template', { list: tpl })
for (const base of ['Tablse', 'badminton']) {
  const rows = []
  for (let i = 0; i < 30; i++) rows.push({ id: 'v' + base + i, name: '场馆' + i, address: '北京市朝阳区测试路' + i, latitude: 39.9, longitude: 116.4 })
  wx.setStorageSync('poi_rows_北京_' + base, rows)
}

async function buildAndUpload() {
  for (const k of Object.keys(cloudRows)) delete cloudRows[k]
  getCalls = 0; verifyGetCalls = 0; removeCalls = 0; maxConcurrentRemove = 0
  const gen = W.generateAndStage({ sports: ['乒乓球', '羽毛球'], cities: ['北京'] })
  const r = gen.results[0]
  const idsKey = 'warm_buddy_ids_' + r.code
  const hasIds = Array.isArray(wx.getStorageSync(idsKey)) && wx.getStorageSync(idsKey).length === r.records
  await W.uploadStaged(null, [r.code])
  const idsAfterUpload = Array.isArray(wx.getStorageSync(idsKey))
  return { r, idsKey, hasIds, idsAfterUpload, total: r.records }
}

async function main() {
  // 场景 1：正常路径 —— id 清单在，跳过分页 get
  const s1 = await buildAndUpload()
  const a = await W.deleteCityWarm('北京')
  const c1 = { getCalls, verifyGetCalls, maxConcurrentRemove, leftCloud: Object.keys(cloudRows).length }
  console.log('IDS_PATH', JSON.stringify({ ok: a.ok, mode: a.mode, removed: a.removed,
    getCalls, verifyGetCalls, removeCalls, maxConcurrentRemove,
    leftCloud: Object.keys(cloudRows).length, hasIds: s1.hasIds, idsAfterUpload: s1.idsAfterUpload,
    idsKeyCleared: !wx.getStorageSync(s1.idsKey) }))

  // 场景 2：清单 + 本地表都缺失 —— 回退并发分页查询云端
  const s2 = await buildAndUpload()
  wx.removeStorageSync(s2.idsKey)
  wx.setStorageSync('table_buddy', [])
  const b = await W.deleteCityWarm('北京')
  console.log('FALLBACK', JSON.stringify({ ok: b.ok, mode: b.mode, removed: b.removed,
    getCalls, verifyGetCalls, removeCalls, maxConcurrentRemove, leftCloud: Object.keys(cloudRows).length }))

  const pass = a.ok && a.mode === 'ids' && a.removed === s1.total && c1.getCalls === 0 &&
    c1.verifyGetCalls === 1 && c1.leftCloud === 0 && c1.maxConcurrentRemove >= 8 &&
    s1.hasIds && s1.idsAfterUpload && !wx.getStorageSync(s1.idsKey) &&
    b.ok && b.mode === 'cloud' && b.removed === s2.total && getCalls > 0 &&
    Object.keys(cloudRows).length === 0 && maxConcurrentRemove >= 8
  console.log('=== RESULT:', pass ? 'PASS' : 'FAIL', '===')
  process.exit(pass ? 0 : 1)
}
main().catch((e) => { console.error('EXCEPTION', e); process.exit(1) })
