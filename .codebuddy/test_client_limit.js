/* 验证 -405015（客户端请求数超限）被识别后全局暂停，不再继续发请求：
 * 1) 读 sync_flags 命中 -405015 → 进入 65 秒冷却（clientLimited/blocked 均为 true）；
 * 2) 冷却期内 refreshBuddies / pollRemoteChanges 零请求；
 * 3) 冷却期内 backup 写操作（setBackupInfo/setWelcomeInfo/setVideoOn/clearCityBackupInfo/setDefaultLogos）
 *    直接返回友好提示，零数据库请求；
 * 4) 错误文本被映射成中文提示（不再把 -405015 长串抛给用户）；
 * 5) 65 秒后自动解除冷却并恢复读取。 */
const store = {}
const DATA = {}
const stats = { docGets: {}, queryGets: {}, docSets: {} }
let nowOffset = 0
const realNow = Date.now
Date.now = () => realNow() + nowOffset
let rateLimitOnce = false
const RATE_ERR = 'cloud:fail -405015 exceed max client request count, avoid infinite loop in your code and retry after 60s. error: exceed max client request count, avoid infinite loop in your code'

function bump(obj, key) { obj[key] = (obj[key] || 0) + 1 }
function clone(d) { return JSON.parse(JSON.stringify(d)) }
function rows(name) { return Object.keys(DATA[name] || {}).map((id) => DATA[name][id]) }
const dbObj = {
  command: { inc: (n) => ({ __inc: n }), lte: (n) => ({ __lte: n }), neq: (v) => ({ __neq: v }), gt: (n) => ({ __gt: n }) },
  collection(name) {
    const q = {
      _skip: 0, _limit: 20,
      orderBy() { return q }, where() { return q }, skip(n) { q._skip = n; return q }, limit(n) { q._limit = n; return q },
      get() {
        bump(stats.queryGets, name)
        return Promise.resolve({ data: rows(name).slice(q._skip, q._skip + q._limit).map(clone) })
      }
    }
    return {
      orderBy() { return q }, where() { return q }, get: () => q.get(), add: () => Promise.resolve({}),
      doc(id) {
        return {
          get() {
            bump(stats.docGets, name)
            if (rateLimitOnce) {
              rateLimitOnce = false
              return Promise.reject(new Error(RATE_ERR))
            }
            const d = DATA[name] && DATA[name][id]
            if (!d) return Promise.reject(new Error('cannot find document with _id ' + id))
            return Promise.resolve({ data: clone(d) })
          },
          set({ data }) {
            bump(stats.docSets, name)
            if (!DATA[name]) DATA[name] = {}
            DATA[name][id] = clone(data)
            return Promise.resolve({})
          },
          update: () => Promise.resolve({}),
          remove: () => Promise.resolve({})
        }
      }
    }
  }
}
global.wx = {
  getStorageSync: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : ''),
  setStorageSync: (k, v) => { store[k] = v },
  removeStorageSync: (k) => { delete store[k] },
  getStorageInfoSync: () => ({ keys: Object.keys(store) }),
  cloud: { init: () => {}, database: () => dbObj, getTempFileURL: null },
  request: () => {},
  getFileSystemManager: () => ({})
}
global.getApp = () => ({ globalData: {} })

const cloud = require('../utils/cloud')
const out = []
const rec = (name, pass, detail) => out.push({ name, pass: !!pass, detail })
const resetStats = () => { stats.docGets = {}; stats.queryGets = {}; stats.docSets = {} }
const totalReads = () => {
  let n = 0
  Object.keys(stats.docGets).forEach((k) => { n += stats.docGets[k] })
  Object.keys(stats.queryGets).forEach((k) => { n += stats.queryGets[k] })
  return n
}
const FUTURE = Date.now() + 7200000

cloud.init()
store['start_city'] = '北京'
store['cloud_first_sync'] = 0
store['cloud_city_baseline_001'] = 1
store['cloud_db_dirty'] = { dirty: false, at: 1 }
store['table_buddy'] = [{ id: 'b-1', category: 'buddy', city: '北京', cloudSynced: true, expireAt: FUTURE }]
store['buddy_messages'] = []
DATA['sync_flags'] = {
  city_001: {
    _id: 'city_001', city: '北京', code: '001', cities: ['001'],
    rev: 1, at: realNow(), by: 'client', scope: 'incremental', changes: null
  }
}

;(async () => {
  // ① 读 sync_flags 命中 -405015 → 进入冷却
  rateLimitOnce = true
  resetStats()
  await cloud.refreshBuddies()
  const st = cloud.getReadQuotaState()
  rec('命中 -405015 进入 65 秒冷却', st.clientLimited === true && st.blocked === true, { st })

  // ② 冷却期内自动轮询 / 刷新零请求（即使已过 30 秒轮询闸门）
  nowOffset += 31 * 1000
  resetStats()
  for (let i = 0; i < 5; i++) await cloud.refreshBuddies()
  rec('冷却期内轮询零请求', totalReads() === 0, { reads: totalReads() })

  // ③ 冷却期内 backup 写操作直接短路，不发请求
  const w1 = await cloud.setBackupInfo({ coverFileID: 'cloud://root/cover.jpg' })
  const w2 = await cloud.setWelcomeInfo({ city: '北京', on: true, text: 'hi' })
  const w3 = await cloud.setVideoOn({ city: '北京', on: false })
  const w4 = await cloud.clearCityBackupInfo({ city: '北京', fields: ['logo'] })
  const w5 = await cloud.setDefaultLogos(['cloud://root/a.png'])
  const allBlocked = [w1, w2, w3, w4, w5].every((r) => r && r.ok === false && r.msg === cloud.CLIENT_LIMIT_TIP)
  rec('冷却期写操作返回友好提示', allBlocked, { w1, w2, w3, w4, w5 })
  rec('冷却期写操作零数据库请求', totalReads() === 0 && Object.keys(stats.docSets).length === 0,
    { reads: totalReads(), sets: stats.docSets })

  // ④ 错误文本映射
  rec('friendlyCloudError 识别 -405015', cloud.friendlyCloudError(RATE_ERR) === cloud.CLIENT_LIMIT_TIP)
  rec('friendlyCloudError 保留普通错误', cloud.friendlyCloudError('上传失败') === '上传失败')
  rec('isClientRateLimitError 识别', cloud.isClientRateLimitError(RATE_ERR) === true &&
    cloud.isClientRateLimitError('普通错误') === false)

  // ⑤ 65 秒后解除冷却，恢复读取
  nowOffset += 40 * 1000 // 累计 71 秒
  resetStats()
  await cloud.refreshBuddies()
  const st2 = cloud.getReadQuotaState()
  rec('冷却结束后自动恢复读取', totalReads() >= 1 && st2.clientLimited === false && st2.blocked === false,
    { reads: totalReads(), st2 })

  Date.now = realNow
  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
  process.exit(out.every((x) => x.pass) ? 0 : 1)
})()
