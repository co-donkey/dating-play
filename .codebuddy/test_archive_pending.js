/* 验证「sync_flags 只提示有新增，归档只由超管面板手动执行」：
 * 1) 新增 removed* 只原子累计 sync_flags/archive_pending.count，一次云函数都不发；
 * 2) 首次文档不存在时创建兜底，多端快速更新只是累加计数、不触发转移；
 * 3) getArchivePending 可读 count / lastArchiveAt；
 * 4) 登录不自动执行归档，只有显式调用超管通道才会发云函数；
 * 5) 云函数 config.json 不含任何定时触发器。 */
const store = {}
const DATA = {}
const stats = { callFunction: {}, updates: {}, sets: {} }
const OLD = Date.now() - 60000
const FUTURE = Date.now() + 3600000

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
      const list = rows(name).filter((d) => matchWhere(d, where)).sort((a, b) => String(a._id).localeCompare(String(b._id)))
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
            const d = DATA[name] && DATA[name][id]
            if (!d) return Promise.reject(new Error('cannot find document with _id ' + id))
            return Promise.resolve({ data: clone(d) })
          },
          set({ data }) { bump(stats.sets, name); applyData(name, id, data); return Promise.resolve({}) },
          update({ data }) {
            // 与真实云开发一致：文档不存在时 update 失败，用于验证首次创建兜底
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

put('buddy_records001', 'b-exp', { category: 'buddy', name: '过期搭子', city: '北京', expireAt: OLD })
put('buddy_records001', 'b-his', { category: 'buddy', name: '历史搭子', city: '北京', isHistory: true })
put('buddy_records001', 'b-ok', { category: 'buddy', name: '有效搭子', city: '北京', expireAt: FUTURE })
put('messages001', 'm-exp', { fromNick: 'a', text: '过期留言', city: '北京', expireAt: OLD })
put('messages001', 'm-ok', { fromNick: 'b', text: '有效留言', city: '北京' })
DATA['sync_flags'] = {
  city_001: { _id: 'city_001', city: '北京', code: '001', rev: 1, at: Date.now(), scope: 'incremental', changes: null }
}

global.wx = {
  getStorageSync: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : ''),
  setStorageSync: (k, v) => { store[k] = v },
  removeStorageSync: (k) => { delete store[k] },
  getStorageInfoSync: () => ({ keys: Object.keys(store) }),
  cloud: {
    init: () => {},
    database: () => dbObj,
    callFunction(opts) {
      bump(stats.callFunction, opts.name)

      return opts.success({ result: { ok: true, archived: 0, cleared: [] } })
    }
  },
  request: () => {}
}
global.getApp = () => ({ globalData: {} })
const cloud = require('../utils/cloud')
const out = []
const rec = (name, pass, detail) => out.push({ name, pass: !!pass, detail })
const tick = (ms) => new Promise((r) => setTimeout(r, ms))
cloud.init()

;(async () => {
  store['table_buddy'] = [{ id: 'b-exp', category: 'buddy', cloudSynced: true, expireAt: OLD }]
  store['buddy_messages'] = [{ id: 'm-exp', cloudSynced: true, expireAt: OLD }]

  // ① 全量同步产生 removed* 通知：只累计计数，不发云函数
  await cloud.forceFullReload()
  await tick(20)
  const p1 = DATA['sync_flags']['archive_pending'] || {}
  // pullAll 已改为只拉有效行（where isHistory neq true），历史行不再拉回，removed* 计数相应减少
  rec('首次新增创建 archive_pending 文档并累计计数',
    p1.count >= 2 && p1.updatedAt > 0, p1)
  rec('新增提示同步写在全局单文档（不按城市分表）',
    Object.keys(DATA['sync_flags']).filter((k) => k !== 'city_001').length === 1,
    Object.keys(DATA['sync_flags']))
  rec('提示只写 sync_flags，不触发任何云函数',
    !stats.callFunction['archiveTask'], { calls: stats.callFunction })
  rec('提示不写 history、不删主表',
    !DATA['history'] && !!DATA['buddy_records001']['b-exp'] && !!DATA['messages001']['m-exp'],
    { history: !!DATA['history'] })
  const flag = DATA['sync_flags']['city_001'] || {}
  rec('sync_flags 仍按原样提示 removed* 变化',
    !!(flag.changes && flag.changes.removedRecords && flag.changes.removedRecords.length),
    { changes: flag.changes })

  const pending = await cloud.getArchivePending()
  rec('getArchivePending 返回累计提示', pending.ok === true && pending.count === p1.count &&
    pending.lastArchiveAt === 0, pending)

  // ② 模拟多端极端快速更新：连续 6 次全量同步，计数只是累加，云函数始终为 0
  for (let i = 0; i < 6; i++) { await cloud.forceFullReload(); await tick(5) }
  const p2 = DATA['sync_flags']['archive_pending'] || {}
  rec('多端快速更新只累加计数', p2.count > p1.count, { before: p1.count, after: p2.count })
  rec('多端快速更新不触发归档转移',
    !stats.callFunction['archiveTask'] && !DATA['history'] && !!DATA['buddy_records001']['b-exp'],
    { calls: stats.callFunction, history: !!DATA['history'] })
  rec('计数为原子 inc 累加（无覆盖丢值）', p2.count >= p1.count + 6, { count: p2.count })

  // ③ 登录不自动执行：只有超管面板显式点击才执行一次本地异步归档（当前实现不调用云函数）
  store['super_admin_session'] = true
  await tick(20)
  rec('超管会话本身不自动发归档云函数', !stats.callFunction['archiveTask'], stats.callFunction)
  const r = await cloud.adminMarkExpired()
  await tick(20)
  const p3 = DATA['sync_flags']['archive_pending'] || {}
  rec('手动点击才执行一次本地归档并复位提醒',
    r.ok === true && !stats.callFunction['archiveTask'] &&
    p3.count === 0 && p3.lastArchiveAt > 0,
    { ok: r.ok, calls: stats.callFunction, pending: p3 })

  // ④ 配置层：没有任何定时触发器
  const cfg = require('../cloudfunctions/archiveTask/config.json')
  rec('云函数配置不含定时触发器', !cfg.triggers || cfg.triggers.length === 0, cfg)

  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
  process.exit(out.every((x) => x.pass) ? 0 : 1)
})()
