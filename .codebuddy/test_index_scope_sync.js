/* 验证「索引驱动 + 城市作用域」同步算法：
 * 1) 本地有缓存时冷启动 / rev 未变：不拉任何主表，只读当前城市标志；
 * 2) 本城 incremental 标志只按 changes 的 id 索引 doc().get()，绝不发全表分页查询；
 * 3) 非本城 / cities 作用域不含本城的标志：直接忽略，不更新本地数据；
 * 4) 旧版 scope=full 或 baseline 标志且本地有缓存：仅推进 rev，不整表重建；
 * 5) 本地数据为空才做「当前城市」基线拉取，且只读 001 分表，不读其它城市 / history；
 * 6) 超管操作成功后只更新本城标志，带 cities 作用域、by=admin 与 id 索引。 */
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
const mainTableReads = () => Object.keys(stats.queryGets).filter((k) => k !== 'sync_flags')
const setFlag = (patch) => {
  DATA['sync_flags']['city_001'] = Object.assign({
    _id: 'city_001', city: '北京', code: '001', rev: 1, at: Date.now(),
    cities: ['001'], by: 'client', scope: 'incremental', changes: null
  }, patch)
}
const resetReads = () => {
  stats.queryGets = {}; stats.docGets = {}; stats.updates = {}; stats.sets = {}
}

cloud.init()

;(async () => {
  // 云端数据：当前城市 + 其它城市各放一些，用于验证「不读其它城市」
  put('buddy_records001', 'b-1', { category: 'buddy', name: '北京搭子', city: '北京', expireAt: FUTURE })
  put('messages001', 'm-new', { fromNick: 'a', text: '新留言', city: '北京' })
  put('buddy_records002', 'b-2', { category: 'buddy', name: '上海搭子', city: '上海', expireAt: FUTURE })
  put('messages002', 'm-2', { fromNick: 'b', text: '上海留言', city: '上海' })
  put('venue_details001', 'd-1', { venueId: 'v1', city: '北京' })
  put('venue_supplements001', 's-1', { id: 's-1', city: '北京' })
  DATA['sync_flags'] = {}
  setFlag({ rev: 1, scope: 'incremental', changes: { messages: ['m-1'] } })
  store['cloud_last_rev_001'] = 1
  store['table_buddy'] = [{ id: 'b-1', category: 'buddy', name: '北京搭子', cloudSynced: true, expireAt: FUTURE }]
  store['buddy_messages'] = []

  // ① 本地有缓存 + rev 未变：只有 sync_flags 的 doc 读，没有主表读
  resetReads()
  const r1 = await cloud.syncAll()
  rec('冷启动有缓存不做基线拉取', r1.baseline === false && r1.fullSync === false,
    { baseline: r1.baseline, fullSync: r1.fullSync })
  rec('rev 未变时零主表读请求', mainTableReads().length === 0,
    { queryGets: stats.queryGets, docGets: Object.assign({}, stats.docGets) })
  rec('只读当前城市标志文档',
    (stats.docGets['sync_flags'] || 0) >= 1 && !stats.docGets['buddy_records002'],
    { flags: stats.docGets['sync_flags'] })

  // ② 本城 incremental 标志：按 id 索引拉一条，绝不分页扫表
  setFlag({ rev: 2, scope: 'incremental', changes: { messages: ['m-new'] } })
  resetReads()
  const r2 = await cloud.syncAll()
  rec('索引增量分支被采用', r2.indexApplied === true && r2.baseline === false,
    { indexApplied: r2.indexApplied, baseline: r2.baseline })
  rec('按 id 索引只 doc().get() 一次',
    (stats.docGets['messages001'] || 0) === 1 && !stats.queryGets['messages001'],
    { docGets: Object.assign({}, stats.docGets), queryGets: Object.assign({}, stats.queryGets) })
  rec('按索引更新本地数据而非全量覆盖',
    (store['buddy_messages'] || []).some((m) => m.id === 'm-new') &&
    (store['table_buddy'] || []).length === 1,
    { msgs: store['buddy_messages'], rows: store['table_buddy'] })

  // ③ 非本城 / 作用域不含本城：忽略标志
  setFlag({ rev: 3, cities: ['002'], changes: { messages: ['m-2'] } })
  resetReads()
  const r3 = await cloud.syncAll()
  rec('cities 作用域不含本城则忽略', r3.scopeSkipped === true && r3.indexApplied === false,
    { scopeSkipped: r3.scopeSkipped })
  rec('非本城标志不产生任何主表读', mainTableReads().length === 0 && !stats.docGets['messages001'],
    { queryGets: stats.queryGets, docGets: Object.assign({}, stats.docGets) })
  rec('非本城标志不推进本城 rev', Number(store['cloud_last_rev_001']) === 2,
    { rev: store['cloud_last_rev_001'] })

  setFlag({ rev: 4, city: '上海', code: '002', cities: ['002'], changes: { messages: ['m-2'] } })
  resetReads()
  const r3b = await cloud.syncAll()
  rec('city/code 不匹配标志同样忽略', r3b.scopeSkipped === true && mainTableReads().length === 0,
    { scopeSkipped: r3b.scopeSkipped })

  // ④ baseline / 旧版 full 标志 + 本地有缓存：仅推进 rev，不整表重建
  setFlag({ rev: 5, scope: 'baseline', changes: null })
  resetReads()
  const r4 = await cloud.syncAll()
  rec('baseline 有缓存时跳过拉数据', r4.scopeSkipped === true && r4.baseline === false,
    { scopeSkipped: r4.scopeSkipped, baseline: r4.baseline })
  rec('baseline 有缓存时零主表读且推进 rev',
    mainTableReads().length === 0 && Number(store['cloud_last_rev_001']) >= 5,
    { rev: store['cloud_last_rev_001'], queryGets: stats.queryGets })

  setFlag({ rev: 6, scope: 'full', changes: null }) // 旧版标志兼容
  resetReads()
  const r4b = await cloud.syncAll()
  rec('旧版 scope=full 也不再触发全量',
    r4b.scopeSkipped === true && r4b.baseline === false && mainTableReads().length === 0,
    { scopeSkipped: r4b.scopeSkipped })

  // ⑤ 本地数据为空：只做当前城市基线，不读其它城市 / history
  store['table_buddy'] = []
  store['buddy_messages'] = []
  store['table_free'] = []
  store['table_training'] = []
  setFlag({ rev: 7, scope: 'baseline', changes: null })
  resetReads()
  const r5 = await cloud.syncAll()
  rec('本地数据为空才建立当前城市基线', r5.baseline === true,
    { baseline: r5.baseline, fullSync: r5.fullSync })
  rec('基线只读 001 当前城市分表',
    Object.keys(stats.queryGets).every((k) => /001$/.test(k) || k === 'sync_flags') &&
    (stats.queryGets['buddy_records001'] || 0) > 0,
    { queryGets: Object.assign({}, stats.queryGets) })
  rec('基线不读其它城市集合与 history',
    !stats.queryGets['buddy_records002'] && !stats.queryGets['messages002'] && !stats.queryGets['history'],
    { others: Object.keys(stats.queryGets).filter((k) => /002|history/.test(k)) })
  rec('基线拉回当前城市数据',
    (store['table_buddy'] || []).some((r) => r.id === 'b-1') &&
    (store['buddy_messages'] || []).some((m) => m.id === 'm-new'),
    { rows: store['table_buddy'], msgs: store['buddy_messages'] })

  // ⑥ 超管操作：只更新本次涉及城市的标志，带作用域与 id 索引
  put('poi001', 'freeTables_v-1', { id: 'v-1', collection: 'freeTables', city: '北京', name: '球场' })
  setFlag({ rev: 8, scope: 'incremental', changes: null })
  resetReads()
  await cloud.adminMarkVenueInvalid('v-1', 'free')
  const flag = DATA['sync_flags']['city_001'] || {}
  rec('超管操作抬本城标志且带 cities 作用域',
    flag.by === 'admin' && Array.isArray(flag.cities) && flag.cities.indexOf('001') >= 0,
    { by: flag.by, cities: flag.cities, scope: flag.scope })
  rec('超管标志带 id 索引（其它端按索引增量）',
    flag.scope === 'incremental' && flag.changes && flag.changes.records &&
    flag.changes.records.some((r) => r.id === 'v-1'), flag.changes)
  rec('超管操作不触碰其它城市标志', !DATA['sync_flags']['city_002'],
    { flags: Object.keys(DATA['sync_flags']) })

  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
  process.exit(out.every((x) => x.pass) ? 0 : 1)
})()
