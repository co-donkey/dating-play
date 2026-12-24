/* 验证「高频无效查找」已被闸门挡住：
 * 1) refreshBuddies / 页面切 tab / 地图拖动连续触发：30 秒内只读一次 sync_flags；
 * 2) 读配额熔断解除后进入 5 分钟惩罚期，轮询间隔拉长到 60 秒；
 * 3) welcomeVideo.resolveLogos 失败后 10 分钟冷却 + 并发去重，不反复发 getTempFileURL；
 * 4) poiLocal.listPois 本地缓存新鲜时不读云端 poi_meta 文档。 */
const store = {}
const DATA = {}
const stats = { queryGets: {}, docGets: {} }
const FUTURE = Date.now() + 7200000
let nowOffset = 0
const realNow = Date.now
Date.now = () => realNow() + nowOffset

function bump(obj, key) { obj[key] = (obj[key] || 0) + 1 }
function clone(d) { return JSON.parse(JSON.stringify(d)) }
function rows(name) { return Object.keys(DATA[name] || {}).map((id) => DATA[name][id]) }
let quotaErrorOnce = false
const dbObj = {
  command: { inc: (n) => ({ __inc: n }), lte: (n) => ({ __lte: n }), neq: (v) => ({ __neq: v }), gt: (n) => ({ __gt: n }) },
  collection(name) {
    const q = {
      _skip: 0, _limit: 20, _where: null,
      orderBy() { return q },
      where(w) { q._where = w; return q },
      skip(n) { q._skip = n; return q },
      limit(n) { q._limit = n; return q },
      get() {
        bump(stats.queryGets, name)
        return Promise.resolve({ data: rows(name).slice(q._skip, q._skip + q._limit).map(clone) })
      }
    }
    return {
      orderBy() { return q },
      where(w) { return q.where(w) },
      doc(id) {
        return {
          get() {
            bump(stats.docGets, name)
            if (quotaErrorOnce && name === 'sync_flags') {
              quotaErrorOnce = false
              return Promise.reject(new Error('EXCEED REQUEST LIMIT'))
            }
            const d = DATA[name] && DATA[name][id]
            if (!d) return Promise.reject(new Error('cannot find document with _id ' + id))
            return Promise.resolve({ data: clone(d) })
          },
          set() { return Promise.resolve({}) },
          update() { return Promise.resolve({}) },
          remove() { return Promise.resolve({}) }
        }
      },
      get: () => q.get(),
      add: () => Promise.resolve({})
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
const welcomeVideo = require('../utils/welcomeVideo')
const poiLocal = require('../utils/poiLocal')
const out = []
const rec = (name, pass, detail) => out.push({ name, pass: !!pass, detail })
const resetReads = () => { stats.queryGets = {}; stats.docGets = {} }
const flagGets = () => stats.docGets['sync_flags'] || 0

cloud.init()
store['start_city'] = '北京'
store['cloud_first_sync'] = 0
store['cloud_city_baseline_001'] = 1
store['cloud_db_dirty'] = { dirty: false, at: 1 }
store['table_buddy'] = [{
  id: 'b-1', category: 'buddy', city: '北京', cloudSynced: true, expireAt: FUTURE
}]
store['buddy_messages'] = []
DATA['sync_flags'] = {
  city_001: {
    _id: 'city_001', city: '北京', code: '001', cities: ['001'],
    rev: 1, at: realNow(), by: 'client', scope: 'incremental', changes: null
  }
}

;(async () => {
  // ① 高频 refreshBuddies（模拟地图拖动 / 切 tab / 页面刷新）
  resetReads()
  for (let i = 0; i < 10; i++) await cloud.refreshBuddies()
  rec('连续 10 次刷新只读一次同步标志', flagGets() === 1, { flagGets: flagGets(), docGets: Object.assign({}, stats.docGets) })
  rec('闸门内无任何主表读', Object.keys(stats.queryGets).length === 0, { queryGets: Object.assign({}, stats.queryGets) })

  // 超过 30 秒最小间隔后允许再次探测
  nowOffset += 31000
  resetReads()
  await cloud.refreshBuddies()
  rec('超过最小间隔后才允许再次读取', flagGets() === 1, { flagGets: flagGets() })
  await cloud.refreshBuddies()
  rec('再次调用仍在闸门内被挡住', flagGets() === 1, { flagGets: flagGets() })

  // ② 触发一次读配额熔断 → 30 分钟冷却解除后进入惩罚期（60 秒间隔）
  nowOffset += 31000
  quotaErrorOnce = true
  resetReads()
  await cloud.refreshBuddies()
  const quota = cloud.getReadQuotaState()
  rec('配额错误触发熔断', !!(quota && quota.blocked), { quota })
  resetReads()
  await cloud.refreshBuddies()
  rec('熔断期内不再发同步标志读', flagGets() === 0, { flagGets: flagGets() })
  nowOffset += 31 * 60 * 1000 // 冷却结束，惩罚期还剩 4 分钟
  resetReads()
  await cloud.refreshBuddies()
  rec('熔断解除后允许一次恢复探测', flagGets() === 1, { flagGets: flagGets() })
  nowOffset += 31000 // 31 秒：普通闸门已过，但惩罚期要求 60 秒
  resetReads()
  await cloud.refreshBuddies()
  rec('惩罚期内 31 秒仍被挡住', flagGets() === 0, { flagGets: flagGets() })
  nowOffset += 31000 // 累计 62 秒 > 60 秒
  resetReads()
  await cloud.refreshBuddies()
  rec('超过惩罚期间隔后恢复轮询', flagGets() === 1, { flagGets: flagGets() })

  // ③ logo 解析：失败冷却 + 并发去重
  const defaultIds = []
  for (let i = 0; i < 20; i++) defaultIds.push('cloud://default/logo/' + i + '.png')
  store['god_hot_backup_info'] = {
    _city: '北京', root: 'cloud://root/',
    logoFileIDs: ['cloud://root/a.jpg', 'cloud://root/b.jpg', 'cloud://root/c.jpg'],
    defaultLogoFileIDs: defaultIds
  }
  let tempCalls = 0
  global.wx.cloud.getTempFileURL = (opt) => {
    tempCalls++
    if (opt && opt.success) opt.success({ fileList: [] })
  }
  const urls = await welcomeVideo.resolveLogos()
  rec('logo 失败只发两批临时地址请求', urls.length === 0 && tempCalls === 2, { tempCalls, urls })
  const [u1, u2] = await Promise.all([welcomeVideo.resolveLogos(), welcomeVideo.resolveLogos()])
  await welcomeVideo.resolveLogos()
  rec('失败冷却期内重复调用零请求', tempCalls === 2 && u1.length === 0 && u2.length === 0, { tempCalls })
  nowOffset += 11 * 60 * 1000 // 冷却过期后才会重试
  await welcomeVideo.resolveLogos()
  rec('冷却过期后才重新尝试', tempCalls === 4, { tempCalls })

  // ④ POI 本地缓存新鲜时跳过云端 meta 文档
  store['poi_rows_北京_freeTables'] = [{ id: 'v-1', latitude: 39.9, longitude: 116.4, updatedAt: 50 }]
  store['poi_meta_北京_freeTables'] = {
    stamp: 100, maxUpdatedAt: 50, count: 1, cloudCount: 1, at: Date.now()
  }
  DATA['poi_meta'] = { freeTables001: { _id: 'freeTables001', updatedAt: 100, count: 1 } }
  resetReads()
  const fresh = await poiLocal.listPois('freeTables', '北京')
  rec('POI 缓存新鲜时直接复用本地', fresh.cached === true && fresh.list.length === 1,
    { cached: fresh.cached, list: fresh.list.length })
  rec('POI 缓存新鲜时零云端 meta 读', (stats.docGets['poi_meta'] || 0) === 0,
    { docGets: Object.assign({}, stats.docGets) })
  store['poi_meta_北京_freeTables'].at = Date.now() - 10 * 60 * 1000
  resetReads()
  await poiLocal.listPois('freeTables', '北京')
  rec('超过新鲜期才读云端 meta', (stats.docGets['poi_meta'] || 0) === 1,
    { docGets: Object.assign({}, stats.docGets) })

  Date.now = realNow
  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
  process.exit(out.every((x) => x.pass) ? 0 : 1)
})()
