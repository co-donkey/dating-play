/* 验证「客户端选择了异地城市，也支持拉取该城数据，而不是忽略」：
 * 1) 明确选择异地城市：切到该城、清旧城缓存、只拉该城分表并拉回数据；
 * 2) 该城基线就绪后常规同步不重复基线、不读任何主表；
 * 3) 该城收到 baseline 标志但已就绪：仅推进 rev，不整表重建；
 * 4) 标志 cities 作用域不含该城、且该城数据未就绪：仍按明确提取要求拉该城，不忽略；
 * 5) 切回原城 / 按城市序号选择都同样支持，未知城市拒绝且不出网；
 * 6) 全程不读其它城市集合与 history。 */
const store = {}
const DATA = {}
const stats = { queryGets: {}, docGets: {}, updates: {}, sets: {} }
const FUTURE = Date.now() + 7200000

function bump(obj, key) { obj[key] = (obj[key] || 0) + 1 }
function clone(d) { return JSON.parse(JSON.stringify(d)) }
function put(name, id, doc) {
  if (!DATA[name]) DATA[name] = {}
  DATA[name][id] = Object.assign({ _id: id }, doc)
}
function rows(name) { return Object.keys(DATA[name] || {}).map((id) => DATA[name][id]) }
function applyData(name, id, data) {
  if (!DATA[name]) DATA[name] = {}
  const prev = DATA[name][id] || { _id: id }
  const next = Object.assign({}, prev)
  Object.keys(data || {}).forEach((k) => {
    const v = data[k]
    if (v && typeof v === 'object' && typeof v.__inc === 'number') next[k] = (Number(prev[k]) || 0) + v.__inc
    else next[k] = v
  })
  DATA[name][id] = next
  bump(stats.updates, name)
}
function matchWhere(doc, where) {
  if (!where) return true
  return Object.keys(where).every((k) => {
    const v = where[k]
    if (v && typeof v === 'object' && v.__lte !== undefined) return doc[k] != null && Number(doc[k]) <= Number(v.__lte)
    if (v && typeof v === 'object' && v.__neq !== undefined) return doc[k] !== v.__neq
    return doc[k] === v
  })
}
function makeQuery(name, where) {
  const q = {
    _skip: 0, _limit: 20,
    orderBy() { return q },
    skip(n) { q._skip = n; return q },
    limit(n) { q._limit = n; return q },
    get() {
      bump(stats.queryGets, name)
      const list = rows(name).filter((d) => matchWhere(d, where))
        .sort((a, b) => String(a._id).localeCompare(String(b._id)))
      return Promise.resolve({ data: list.slice(q._skip, q._skip + q._limit).map(clone) })
    },
    count() { return Promise.resolve({ total: rows(name).filter((d) => matchWhere(d, where)).length }) },
    update({ data }) {
      rows(name).filter((d) => matchWhere(d, where)).forEach((d) => applyData(name, d._id, data))
      return Promise.resolve({})
    }
  }
  return q
}
const dbObj = {
  command: { inc: (n) => ({ __inc: n }), lte: (n) => ({ __lte: n }), neq: (v) => ({ __neq: v }) },
  collection(name) {
    return {
      orderBy() { return makeQuery(name, null) },
      where(w) { return makeQuery(name, w) },
      doc(id) {
        return {
          get() {
            bump(stats.docGets, name)
            const d = DATA[name] && DATA[name][id]
            if (!d) return Promise.reject(new Error('cannot find document with _id ' + id))
            return Promise.resolve({ data: clone(d) })
          },
          set({ data }) { bump(stats.sets, name); applyData(name, id, data); return Promise.resolve({}) },
          update({ data }) {
            if (!DATA[name] || !DATA[name][id]) return Promise.reject(new Error('document does not exist'))
            applyData(name, id, data)
            return Promise.resolve({})
          },
          remove() { if (DATA[name]) delete DATA[name][id]; return Promise.resolve({}) }
        }
      },
      get: () => makeQuery(name, null).get(),
      count: () => makeQuery(name, null).count(),
      add: () => Promise.resolve({})
    }
  }
}
global.wx = {
  getStorageSync: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : ''),
  setStorageSync: (k, v) => { store[k] = v },
  removeStorageSync: (k) => { delete store[k] },
  getStorageInfoSync: () => ({ keys: Object.keys(store) }),
  cloud: { init: () => {}, database: () => dbObj },
  request: () => {}
}
global.getApp = () => ({ globalData: {} })
const cloud = require('../utils/cloud')
const out = []
const rec = (name, pass, detail) => out.push({ name, pass: !!pass, detail })
const tableReads = () => Object.keys(stats.queryGets).filter((k) => k !== 'sync_flags')
const onlyCity = (code) => {
  const list = tableReads()
  return list.length > 0 && list.every((k) => new RegExp(code + '$').test(k))
}
const resetReads = () => {
  stats.queryGets = {}; stats.docGets = {}; stats.updates = {}; stats.sets = {}
}
const setFlag = (id, patch) => {
  const code = id.replace('city_', '')
  const city = code === '001' ? '北京' : '上海'
  DATA['sync_flags'][id] = Object.assign({
    _id: id, city, code, rev: 1, at: Date.now(), cities: [code],
    by: 'client', scope: 'incremental', changes: null
  }, patch)
}
const clearLocal = (city) => {
  store['table_free'] = []
  store['table_training'] = []
  store['table_buddy'] = []
  store['buddy_messages'] = []
  delete store['cloud_city_baseline_' + (city === '北京' ? '001' : '002')]
}

cloud.init()

// 云端：北京(001) / 上海(002) 各一份数据，外加 history（永不参与客户端拉取）
;['001', '002'].forEach((code) => {
  const city = code === '001' ? '北京' : '上海'
  const tag = code === '001' ? '1' : '2'
  put('buddy_records' + code, 'b-' + tag, {
    category: 'buddy', name: city + '搭子', city, expireAt: FUTURE, address: '已填地址'
  })
  put('messages' + code, 'm-' + tag, { fromNick: 'a', text: city + '留言', city })
  put('venue_supplements' + code, 's-' + tag, { id: 's-' + tag, city, status: 'pending' })
  put('venue_details' + code, 'd-' + tag, { venueId: 'v-' + tag, city })
})
put('history', 'buddy_records001_old', { city: '北京', category: 'buddy', isHistory: true })
DATA['sync_flags'] = {}
setFlag('city_001', {})
setFlag('city_002', { scope: 'baseline' })

store['start_city'] = '北京'
store['cloud_first_sync'] = 0
store['cloud_last_rev_001'] = 1
store['cloud_city_baseline_001'] = 1
store['table_buddy'] = [{
  id: 'b-1', category: 'buddy', city: '北京', name: '北京搭子',
  cloudSynced: true, expireAt: FUTURE
}]
store['buddy_messages'] = [{ id: 'm-1', city: '北京', cloudSynced: true }]
store['table_free'] = []
store['table_training'] = []

;(async () => {
  // ① 明确选择异地城市上海
  resetReads()
  const r1 = await cloud.requestCityData('上海')
  rec('选择异地城市返回目标城市并建立该城基线',
    r1.city === '上海' && r1.baseline === true && r1.ok === true,
    { city: r1.city, baseline: r1.baseline, ok: r1.ok, fullyPulled: r1.fullyPulled })
  rec('切换到所选城市', store['start_city'] === '上海', { start_city: store['start_city'] })
  rec('只拉所选城市分表（不读原城市 / 其它城市 / history）',
    onlyCity('002') && !stats.queryGets['history'],
    { queryGets: Object.assign({}, stats.queryGets) })
  rec('拉回所选城市记录与留言',
    (store['table_buddy'] || []).some((r) => r.id === 'b-2') &&
    (store['buddy_messages'] || []).some((m) => m.id === 'm-2'),
    { rows: store['table_buddy'], msgs: store['buddy_messages'] })
  rec('旧城市本地缓存已清空',
    !(store['table_buddy'] || []).some((r) => r.id === 'b-1') &&
    !(store['buddy_messages'] || []).some((m) => m.id === 'm-1'),
    { rows: store['table_buddy'], msgs: store['buddy_messages'] })
  rec('按城市基线标记：新城市就绪、旧城市复位',
    store['cloud_city_baseline_002'] == 1 && !store['cloud_city_baseline_001'],
    { b001: store['cloud_city_baseline_001'], b002: store['cloud_city_baseline_002'] })

  // ② 该城就绪后的常规同步：不重复基线、不读主表
  resetReads()
  const r2 = await cloud.syncAll()
  rec('所选城市就绪后常规同步不再基线',
    r2.city === '上海' && r2.baseline === false && r2.cityBaseline === false,
    { city: r2.city, baseline: r2.baseline, cityBaseline: r2.cityBaseline })
  rec('常规同步零主表读、只读该城标志',
    tableReads().length === 0 && (stats.docGets['sync_flags'] || 0) >= 1 &&
    !stats.docGets['buddy_records001'],
    { queryGets: Object.assign({}, stats.queryGets), docGets: Object.assign({}, stats.docGets) })

  // ③ 该城收到 baseline 标志但已就绪：仅推进 rev，不重建
  setFlag('city_002', { rev: 3, scope: 'baseline', cities: ['002'], changes: null })
  resetReads()
  const r3 = await cloud.syncAll()
  rec('已就绪城市收到 baseline 标志仅推进 rev',
    r3.scopeSkipped === true && r3.baseline === false && tableReads().length === 0 &&
    Number(store['cloud_last_rev_002']) >= 3,
    { scopeSkipped: r3.scopeSkipped, rev: store['cloud_last_rev_002'] })

  // ④ 标志作用域不含本城、但该城数据未就绪：仍拉该城，不忽略
  store['start_city'] = '上海'
  clearLocal('上海')
  setFlag('city_002', { rev: 9, cities: ['001'], scope: 'baseline', changes: null })
  resetReads()
  const r4 = await cloud.syncAll()
  rec('作用域不含本城也不忽略该城的明确提取要求',
    r4.baseline === true && r4.cityBaseline === true && r4.city === '上海',
    { baseline: r4.baseline, cityBaseline: r4.cityBaseline, city: r4.city })
  rec('该场景只拉该城分表并拉回数据',
    onlyCity('002') &&
    (store['table_buddy'] || []).some((r) => r.id === 'b-2') &&
    (store['buddy_messages'] || []).some((m) => m.id === 'm-2'),
    { queryGets: Object.assign({}, stats.queryGets), rows: store['table_buddy'] })
  rec('该城重新标记基线就绪', store['cloud_city_baseline_002'] == 1,
    { b002: store['cloud_city_baseline_002'] })

  // ⑤ 切回原城市
  resetReads()
  const r5 = await cloud.requestCityData('北京')
  rec('切回原城市同样只拉该城',
    r5.city === '北京' && r5.baseline === true && onlyCity('001') &&
    (store['table_buddy'] || []).some((r) => r.id === 'b-1'),
    { city: r5.city, baseline: r5.baseline, queryGets: Object.assign({}, stats.queryGets) })
  rec('切回后基线标记随之切换',
    store['cloud_city_baseline_001'] == 1 && !store['cloud_city_baseline_002'],
    { b001: store['cloud_city_baseline_001'], b002: store['cloud_city_baseline_002'] })

  // ⑥ 未知城市拒绝，且不出网
  resetReads()
  const r6 = await cloud.requestCityData('火星')
  rec('未知城市拒绝且零主表读',
    r6.ok === false && r6.reason === 'unknown_city' && tableReads().length === 0 &&
    store['start_city'] === '北京',
    { ok: r6.ok, reason: r6.reason, start_city: store['start_city'] })

  // ⑦ 同城已就绪：不做无谓基线，只走增量检查
  resetReads()
  const r7 = await cloud.requestCityData('北京')
  rec('同城已就绪不浪费基线拉取',
    r7.ok === true && r7.baseline === false && tableReads().length === 0,
    { ok: r7.ok, baseline: r7.baseline })

  // ⑧ 按三位序号选择也支持
  resetReads()
  const r8 = await cloud.requestCityData('2')
  rec('按城市序号选择同样拉该城',
    r8.city === '上海' && r8.baseline === true && onlyCity('002') &&
    (store['table_buddy'] || []).some((r) => r.id === 'b-2'),
    { city: r8.city, baseline: r8.baseline, queryGets: Object.assign({}, stats.queryGets) })

  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
  process.exit(out.every((x) => x.pass) ? 0 : 1)
})()
