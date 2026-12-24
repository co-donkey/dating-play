/* 验证「归档执行权集中在超级管理员」的客户端分流：
 * 1) 普通用户会话：一次云函数都不发、不删云端主表、不写 history，
 *    只做本地清除 + sync_flags removed* 通知 + 打 isHistory 标记；
 * 2) 超级管理员登录后：触发 archiveTask 云函数，云端服务端权限写 history + 删主表，
 *    并把本地待归档队列的 pending 一起转移后清空；
 * 3) 云函数报错 / 无返回 / 超时：静默失败，不抛异常、不阻断本地同步、主表与队列保留；
 * 4) 管理员手动归档仅超管可用。 */
const store = {}
const DATA = {}
const stats = { reads: {}, sets: {}, removes: {}, updates: {}, callFunction: [] }
const OLD = Date.now() - 60000
const FUTURE = Date.now() + 3600000
let cfBehavior = 'success'   // success | fail | noResult | never

function bump(obj, key) { obj[key] = (obj[key] || 0) + 1 }
function clone(d) { return JSON.parse(JSON.stringify(d)) }
function put(name, id, doc) {
  if (!DATA[name]) DATA[name] = {}
  DATA[name][id] = Object.assign({ _id: id }, doc)
}
function rows(name) { return Object.keys(DATA[name] || {}).map((id) => DATA[name][id]) }

put('buddy_records001', 'b-ok', { category: 'buddy', name: '有效搭子', city: '北京', meetTs: FUTURE, expireAt: FUTURE })
put('buddy_records001', 'b-exp', { category: 'buddy', name: '过期搭子', city: '北京', meetTs: OLD, expireAt: OLD })
put('buddy_records001', 'b-his', { category: 'buddy', name: '历史搭子', city: '北京', isHistory: true, invalidAt: OLD })
put('messages001', 'm-ok', { fromNick: 'a', text: '有效留言', city: '北京' })
put('messages001', 'm-exp', { fromNick: 'b', text: '过期留言', expireAt: OLD, city: '北京' })
put('poi001', 'freeTables_p-his', { id: 'p-his', collection: 'freeTables', source: 'client_record', city: '北京', isHistory: true })
put('poi002', 'Tablse_p-exp', { id: 'p-exp', collection: 'Tablse', source: 'client_record', city: '上海', expireAt: OLD })
DATA['sync_flags'] = {
  city_001: { _id: 'city_001', city: '北京', code: '001', rev: 1, at: Date.now(), scope: 'incremental', changes: null }
}

function isInvalid(d) { return d && (d.isHistory === true || (d.expireAt && Number(d.expireAt) <= Date.now())) }
function matchWhere(doc, where) {
  if (!where) return true
  return Object.keys(where).every((k) => {
    const v = where[k]
    if (v && typeof v === 'object' && v.__in) return v.__in.indexOf(doc[k]) >= 0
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
      bump(stats.reads, name)
      const list = rows(name).filter((d) => matchWhere(d, where)).sort((a, b) => String(a._id).localeCompare(String(b._id)))
      return Promise.resolve({ data: list.slice(q._skip, q._skip + q._limit).map(clone) })
    },
    count() {
      bump(stats.reads, name)
      return Promise.resolve({ total: rows(name).filter((d) => matchWhere(d, where)).length })
    },
    update({ data }) {
      rows(name).filter((d) => matchWhere(d, where)).forEach((d) => applyData(name, d._id, data))
      return Promise.resolve({})
    }
  }
  return q
}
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
const dbObj = {
  command: {
    inc: (n) => ({ __inc: n }), push: (a) => ({ __push: a }),
    in: (a) => ({ __in: a }), lte: (n) => ({ __lte: n }), and: (a) => a, or: (a) => a,
    neq: (v) => ({ __neq: v })
  },
  collection(name) {
    return {
      orderBy() { return makeQuery(name, null) },
      where(w) { return makeQuery(name, w) },
      doc(id) {
        return {
          get() {
            bump(stats.reads, name)
            const d = DATA[name] && DATA[name][id]
            if (!d) return Promise.reject(new Error('cannot find document with _id ' + id))
            return Promise.resolve({ data: clone(d) })
          },
          set({ data }) { bump(stats.sets, name); applyData(name, id, data); return Promise.resolve({}) },
          update({ data }) { applyData(name, id, data); return Promise.resolve({}) },
          remove() {
            if (DATA[name] && DATA[name][id]) { delete DATA[name][id]; bump(stats.removes, name) }
            return Promise.resolve({})
          }
        }
      },
      get: () => makeQuery(name, null).get(),
      count: () => makeQuery(name, null).count(),
      add: () => Promise.resolve({})
    }
  }
}

/** 模拟 archiveTask 云函数：服务端权限扫全部城市主表 + 处理 pending，写唯一 history */
function fakeCloudArchive(data) {
  const hist = DATA['history'] || (DATA['history'] = {})
  let archived = 0
  const cleared = []
  const archiveOne = (name, docId, doc) => {
    if (!doc) return
    const code = name.slice(-3)
    const id = name + '_' + docId
    hist[id] = Object.assign({}, doc, {
      _id: id,
      sourceCollection: name,
      sourceBase: name.replace(/\d{3}$/, ''),
      cityCode: code,
      city: code === '002' ? '上海' : '北京',
      sourceDocId: docId,
      category: /^messages/.test(name) ? 'message' : (/^buddy_records/.test(name) ? 'buddy' : (doc.collection === 'freeTables' ? 'free' : 'training')),
      archiveReason: doc.isHistory === true ? 'history' : 'expired',
      archivedAt: Date.now(), isHistory: true
    })
    delete DATA[name][docId]
    archived++
  }
  Object.keys(DATA).forEach((name) => {
    if (!/\d{3}$/.test(name)) return
    Object.keys(DATA[name] || {}).forEach((docId) => {
      if (isInvalid(DATA[name][docId])) archiveOne(name, docId, DATA[name][docId])
    })
  })
  ;(data && data.pending || []).forEach((p) => {
    const d = DATA[p.collection] && DATA[p.collection][p.docId]
    if (d) archiveOne(p.collection, p.docId, d)
    cleared.push({ collection: p.collection, docId: p.docId })
  })
  return { ok: true, archived, cleared, msg: '已归档 ' + archived + ' 条到 history' }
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
      stats.lastCall = opts.data
      if (cfBehavior === 'never') return
      if (cfBehavior === 'fail') return opts.fail(new Error('云函数报错'))
      if (cfBehavior === 'noResult') return opts.success({})
      return opts.success({ result: fakeCloudArchive(opts.data) })
    }
  },
  request: () => {}
}
global.getApp = () => ({ globalData: {} })

const cloud = require('../utils/cloud')
const out = []
const rec = (name, pass, detail) => out.push({ name, pass: !!pass, detail })
cloud.init()

;(async () => {
  store['table_buddy'] = [
    { id: 'b-exp', category: 'buddy', cloudSynced: true, expireAt: OLD },
    { id: 'local-1', category: 'buddy', cloudSynced: false }
  ]
  store['buddy_messages'] = [
    { id: 'm-exp', cloudSynced: true, expireAt: OLD },
    { id: 'local-msg', cloudSynced: false }
  ]

  // ① 普通用户会话：全量同步不发云函数、不删主表
  const r1 = await cloud.forceFullReload()
  rec('普通用户会话不发任何云函数', !stats.callFunction['archiveTask'], stats.callFunction)
  rec('普通用户不删云端主表、不写 history',
    !!DATA['buddy_records001']['b-exp'] && !!DATA['buddy_records001']['b-his'] &&
    !!DATA['messages001']['m-exp'] && !DATA['history'], { history: !!DATA['history'] })
  rec('普通用户本地清除无效行并保留本地新增',
    !(store['table_buddy'] || []).some((r) => r.id === 'b-exp') &&
    (store['table_buddy'] || []).some((r) => r.id === 'local-1') &&
    !(store['buddy_messages'] || []).some((m) => m.id === 'm-exp') &&
    (store['buddy_messages'] || []).some((m) => m.id === 'local-msg'),
    { rows: (store['table_buddy'] || []).map((r) => r.id) })
  const ch = (DATA['sync_flags']['city_001'].changes) || {}
  rec('无效行走 sync_flags removed* 通知各端',
    (ch.removedRecords || []).some((x) => x.id === 'b-exp') &&
    (ch.removedMessages || []).indexOf('m-exp') >= 0, ch)
  rec('待归档计数进入诊断', r1.pendingArchive >= 3, { pendingArchive: r1.pendingArchive })

  // ② 普通用户删除有效搭子：只打标记，队列清空，主表仍在
  cloud.markRecordInvalid('b-ok', 'buddy')
  await cloud.syncAll()
  rec('普通用户删除只打 isHistory 标记', DATA['buddy_records001']['b-ok'] &&
    DATA['buddy_records001']['b-ok'].isHistory === true &&
    !DATA['history'] && (store['cloud_pending_invalids'] || []).length === 0,
    { bOk: DATA['buddy_records001']['b-ok'], queue: store['cloud_pending_invalids'] })

  // ③ 非超管调用超管通道：直接跳过
  const skip = await cloud.runSuperAdminArchive()
  rec('非超管调用归档通道直接跳过', skip.skipped === true && !stats.callFunction['archiveTask'], skip)
  const denied = await cloud.adminMarkExpired()
  rec('管理员手动归档仅超管可用', denied.ok === false && /超级管理员/.test(denied.msg), denied)

  // ④ 超管登录：触发一次云函数，云端写 history + 删主表
  store['super_admin_session'] = true
  const r4 = await cloud.runSuperAdminArchive()
  const hist = DATA['history'] || {}
  rec('超管会话触发一次 archiveTask 云函数', r4.ok === true && stats.callFunction['archiveTask'] === 1,
    { ok: r4.ok, calls: stats.callFunction['archiveTask'] })
  rec('云函数参数带超管密码与 pending', stats.lastCall &&
    stats.lastCall.action === 'archiveInvalid' && stats.lastCall.name === 'admin' &&
    !!stats.lastCall.password && Array.isArray(stats.lastCall.pending), stats.lastCall)
  rec('云端把三类主表 / 两个城市的无效行写入唯一 history',
    !!hist['buddy_records001_b-exp'] && !!hist['messages001_m-exp'] &&
    !!hist['poi001_freeTables_p-his'] && !!hist['poi002_Tablse_p-exp'] &&
    hist['poi002_Tablse_p-exp'].cityCode === '002', Object.keys(hist))
  rec('云端删除主表无效行、保留有效行',
    !DATA['buddy_records001']['b-exp'] && !DATA['messages001']['m-exp'] &&
    !DATA['poi001']['freeTables_p-his'] && !DATA['poi002']['Tablse_p-exp'] &&
    !!DATA['messages001']['m-ok'], { buddy: Object.keys(DATA['buddy_records001']) })
  rec('超管归档返回条数可读', r4.archived >= 6, { archived: r4.archived })
  rec('归档诊断可读', cloud.getSuperAdminArchiveState().ok === true, cloud.getSuperAdminArchiveState())

  // ⑤ 待归档队列里「无权限标记」的项随 pending 交给云函数并清空
  store['cloud_pending_msg_invalids'] = ['m-ok']
  const r5 = await cloud.runSuperAdminArchive()
  rec('pending 项由云函数转移后清空队列',
    r5.ok && (store['cloud_pending_msg_invalids'] || []).length === 0 && !!hist['messages001_m-ok'],
    { queue: store['cloud_pending_msg_invalids'], inHistory: !!hist['messages001_m-ok'] })

  // ⑥ 云函数报错 / 无返回 / 超时：静默失败，不抛异常、不阻断同步
  cfBehavior = 'fail'
  const r6 = await cloud.runSuperAdminArchive()
  rec('云函数报错静默返回失败', r6.ok === false && /调用失败/.test(r6.msg), r6)
  cfBehavior = 'noResult'
  const r7 = await cloud.runSuperAdminArchive()
  rec('云函数无返回静默失败', r7.ok === false, r7)
  cfBehavior = 'never'
  const realSetTimeout = global.setTimeout
  global.setTimeout = (fn, ms) => realSetTimeout(fn, Math.min(Number(ms) || 0, 20))
  const r8 = await cloud.runSuperAdminArchive()
  global.setTimeout = realSetTimeout
  rec('云函数超时静默失败且不抛异常', r8.ok === false && /超时/.test(r8.msg), r8)
  cfBehavior = 'success'
  const callsBefore = stats.callFunction['archiveTask'] || 0
  const r9 = await cloud.forceFullReload()
  rec('云函数失败后本地同步照常完成', r9 && typeof r9 === 'object' &&
    (stats.callFunction['archiveTask'] || 0) === callsBefore,
    { pendingArchive: r9 && r9.pendingArchive, calls: stats.callFunction['archiveTask'] })

  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
  process.exit(out.every((x) => x.pass) ? 0 : 1)
})()
