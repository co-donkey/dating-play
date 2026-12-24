/* 验证 cloudfunctions/archiveTask 云函数逻辑（用 mock 的 wx-server-sdk 注入）：
 * 1) 非超管 openid 且无正确超管密码 → 拒绝，不动主表；
 * 2) 超管密码放行并登记 admin_auth.super，之后免密码；
 * 3) 扫全部城市三类主表的 isHistory / 过期行，整条写唯一 history（字段与客户端一致）后删主表；
 * 4) pending 队列项由服务端权限直接转移并返回 cleared；
 * 5) 任何异常都转成结构化失败结果，不向外抛；
 * 6) 不设定时触发器：伪造 timer / TriggerName / SOURCE=wx_trigger 事件一律不能绕过鉴权；
 * 7) 归档只由超管手动触发：无新增也能执行、同一天可重复执行、成功后复位累计计数。 */
const Module = require('module')
const DATA = {}
let OPENID = 'openid-normal'
let TIMER_SOURCE = ''
const OLD = Date.now() - 60000

function put(name, id, doc) {
  if (!DATA[name]) DATA[name] = {}
  DATA[name][id] = Object.assign({ _id: id }, doc)
}
function rows(name) { return Object.keys(DATA[name] || {}).map((id) => DATA[name][id]) }
function matchWhere(doc, where) {
  if (!where) return true
  return Object.keys(where).every((k) => {
    const v = where[k]
    if (v && typeof v === 'object' && v.__lte !== undefined) return doc[k] != null && Number(doc[k]) <= Number(v.__lte)
    return doc[k] === v
  })
}
function makeQuery(name, where) {
  const q = {
    limit() { return q },
    get() {
      const list = rows(name).filter((d) => matchWhere(d, where))
      return Promise.resolve({ data: list.slice(0, 100).map((d) => JSON.parse(JSON.stringify(d))) })
    }
  }
  return q
}
const mockDb = {
  command: { lte: (n) => ({ __lte: n }), inc: (n) => ({ __inc: n }) },
  createCollection: (name) => { if (!DATA[name]) DATA[name] = {}; return Promise.resolve({}) },
  collection(name) {
    return {
      where(w) { return makeQuery(name, w) },
      doc(id) {
        return {
          get() {
            const d = DATA[name] && DATA[name][id]
            if (!d) return Promise.reject(new Error('document not exists'))
            return Promise.resolve({ data: JSON.parse(JSON.stringify(d)) })
          },
          set({ data }) {
            if (!DATA[name]) DATA[name] = {}
            DATA[name][id] = Object.assign({ _id: id }, data)
            return Promise.resolve({})
          },
          update({ data }) {
            const d = DATA[name] && DATA[name][id]
            if (!d) return Promise.reject(new Error('document not exists'))
            const patch = {}
            Object.keys(data || {}).forEach((k) => {
              const v = data[k]
              patch[k] = (v && typeof v === 'object' && typeof v.__inc === 'number')
                ? (Number(d[k]) || 0) + v.__inc : v
            })
            DATA[name][id] = Object.assign({}, d, patch)
            return Promise.resolve({})
          },
          remove() {
            if (DATA[name]) delete DATA[name][id]
            return Promise.resolve({})
          }
        }
      }
    }
  }
}
const mockSdk = {
  DYNAMIC_CURRENT_ENV: 'test-env',
  init: () => {},
  database: () => mockDb,
  getWXContext: () => ({ OPENID, SOURCE: TIMER_SOURCE })
}
const origLoad = Module._load
Module._load = function (request) {
  if (request === 'wx-server-sdk') return mockSdk
  return origLoad.apply(this, arguments)
}
const cf = require('../cloudfunctions/archiveTask')
Module._load = origLoad

const out = []
const rec = (name, pass, detail) => out.push({ name, pass: !!pass, detail })

put('admin_config', 'password', { value: 'secret-pwd' })
put('buddy_records001', 'b-exp', { category: 'buddy', name: '过期搭子', expireAt: OLD })
put('buddy_records001', 'b-his', { category: 'buddy', name: '历史搭子', isHistory: true, invalidAt: OLD })
put('buddy_records001', 'b-ok', { category: 'buddy', name: '有效搭子' })
put('messages002', 'm-exp', { fromNick: 'a', text: '过期留言', expireAt: OLD })
put('poi003', 'freeTables_p-his', { id: 'p-his', collection: 'freeTables', isHistory: true })
put('poi001', 'Tablse_p-ok', { id: 'p-ok', collection: 'Tablse' })
put('messages001', 'm-pending', { fromNick: 'b', text: '待归档' })

;(async () => {
  // ① 非超管 + 错误密码 → 拒绝
  const r0 = await cf.main({ action: 'archiveInvalid', name: 'admin', password: 'wrong' })
  rec('非超管且密码错误被拒绝', r0.ok === false && /超级管理员/.test(r0.msg) && !DATA['history'], r0)
  rec('拒绝时不改动主表', !!DATA['buddy_records001']['b-exp'] && !!DATA['poi003']['freeTables_p-his'], {})

  // ② 正确超管密码 → 放行并登记 super
  const r1 = await cf.main({
    action: 'archiveInvalid', name: 'admin', password: 'secret-pwd',
    pending: [{ collection: 'messages001', docId: 'm-pending' }]
  })
  const hist = DATA['history'] || {}
  rec('超管密码放行并登记 admin_auth.super', r1.ok === true && r1.registered === true &&
    DATA['admin_auth']['openid-normal'].super === true, { ok: r1.ok, registered: r1.registered })
  rec('扫全部城市三类主表写入唯一 history',
    !!hist['buddy_records001_b-exp'] && !!hist['buddy_records001_b-his'] &&
    !!hist['messages002_m-exp'] && !!hist['poi003_freeTables_p-his'],
    { ids: Object.keys(hist) })
  const a = hist['messages002_m-exp'] || {}
  rec('历史行字段与客户端一致', a.sourceCollection === 'messages002' && a.sourceBase === 'messages' &&
    a.cityCode === '002' && a.city === '上海' && a.sourceDocId === 'm-exp' &&
    a.category === 'message' && a.archiveReason === 'expired' && a.isHistory === true &&
    a.archivedAt > 0 && a.invalidAt > 0, a)
  rec('历史行按 cityCode 区分不同 code 主表',
    hist['buddy_records001_b-his'].cityCode === '001' && hist['poi003_freeTables_p-his'].cityCode === '003' &&
    hist['poi003_freeTables_p-his'].category === 'free', { c1: hist['buddy_records001_b-his'].cityCode, c3: hist['poi003_freeTables_p-his'].cityCode })
  rec('主表只留有效行',
    !DATA['buddy_records001']['b-exp'] && !DATA['buddy_records001']['b-his'] &&
    !!DATA['buddy_records001']['b-ok'] && !DATA['messages002']['m-exp'] &&
    !DATA['poi003']['freeTables_p-his'] && !!DATA['poi001']['Tablse_p-ok'],
    { buddy: Object.keys(DATA['buddy_records001']) })
  rec('pending 无标记项也被转移并返回 cleared',
    !!hist['messages001_m-pending'] && !DATA['messages001']['m-pending'] &&
    (r1.cleared || []).some((x) => x.docId === 'm-pending'), { cleared: r1.cleared })
  rec('返回归档条数统计', r1.archived === 5 && r1.byCollection['buddy_records001'] === 2,
    { archived: r1.archived, byCollection: r1.byCollection })

  // ②b 归档后只更新「本次涉及城市」的同步标志，带 cities 作用域与 removed* 索引
  rec('只通知涉及城市、不碰其它城市标志',
    (r1.notifiedCities || []).slice().sort().join(',') === '001,002,003' &&
    !DATA['sync_flags']['city_004'], { cities: r1.notifiedCities })
  const f1 = DATA['sync_flags']['city_001'] || {}
  rec('城市标志带作用域与来源标记',
    f1.by === 'archiveTask' && f1.code === '001' &&
    Array.isArray(f1.cities) && f1.cities.indexOf('001') >= 0, f1)
  rec('城市标志带 removed* 索引供其它端按索引增量',
    f1.scope === 'incremental' && f1.changes &&
    (f1.changes.removedRecords || []).some((x) => x.id === 'b-exp') &&
    (f1.changes.removedMessages || []).indexOf('m-pending') >= 0, f1.changes)
  rec('只有 poi 变化的城市标 baseline（不整表重建）',
    (DATA['sync_flags']['city_003'] || {}).scope === 'baseline',
    DATA['sync_flags']['city_003'])

  // ③ 已登记 super 的 openid 免密码
  const r2 = await cf.main({ action: 'archiveInvalid' })
  rec('已登记超管免密码可执行', r2.ok === true && r2.registered === false, { ok: r2.ok, registered: r2.registered })

  // ④ 换一个未登记 openid、无密码 → 仍拒绝
  OPENID = 'openid-other'
  const r3 = await cf.main({ action: 'archiveInvalid' })
  rec('其它 openid 无密码仍被拒绝', r3.ok === false && /超级管理员/.test(r3.msg), r3)

  // ⑤ 异常不外抛
  const r4 = await cf.main(null)
  rec('异常输入返回结构化失败而非抛异常', r4 && r4.ok === false, r4)

  // ⑥ 不设定时触发器：任何伪造的「云端自触发」事件都必须照常走超管鉴权
  put('sync_flags', 'archive_pending', { count: 0, lastArchiveAt: 0 })
  put('buddy_records005', 'b-timer', { category: 'buddy', name: '伪造定时待归档', isHistory: true })
  OPENID = 'openid-other' // 未登记 super
  const t0 = await cf.main({ Type: 'timer', TriggerName: 'dailyArchive' })
  rec('伪造定时事件不能绕过超管鉴权', t0.ok === false && /超级管理员/.test(t0.msg) &&
    !!DATA['buddy_records005']['b-timer'] && !DATA['history']['buddy_records005_b-timer'], t0)

  OPENID = ''
  const t0a = await cf.main({ Type: 'timer', TriggerName: 'dailyArchive' })
  rec('伪造定时事件且无 openid 也被拒绝', t0a.ok === false &&
    !!DATA['buddy_records005']['b-timer'], t0a)

  TIMER_SOURCE = 'wx_trigger'
  const t0b = await cf.main({})
  rec('SOURCE=wx_trigger 同样不能绕过鉴权', t0b.ok === false &&
    !!DATA['buddy_records005']['b-timer'], t0b)
  TIMER_SOURCE = ''

  // ⑦ 归档只由超管手动触发：无新增也能执行、同一天可重复执行、成功后复位计数
  DATA['sync_flags']['archive_pending'].count = 5
  OPENID = 'openid-normal'
  const t1 = await cf.main({ action: 'archiveInvalid' })
  rec('超管手动执行不受是否有新增限制', t1.ok === true && t1.count === 5 &&
    !!DATA['history']['buddy_records005_b-timer'] && !DATA['buddy_records005']['b-timer'] &&
    t1.archived >= 1, { ok: t1.ok, count: t1.count, archived: t1.archived })
  rec('后续归档只通知新涉及的城市', (t1.notifiedCities || []).indexOf('005') >= 0 &&
    (t1.notifiedCities || []).indexOf('001') < 0, { cities: t1.notifiedCities })
  rec('执行后复位累计计数并记录时间',
    DATA['sync_flags']['archive_pending'].count === 0 &&
    DATA['sync_flags']['archive_pending'].lastArchiveAt > 0,
    JSON.parse(JSON.stringify(DATA['sync_flags']['archive_pending'])))

  DATA['sync_flags']['archive_pending'].count = 7
  put('buddy_records006', 'b-again', { category: 'buddy', name: '同日再次', isHistory: true })
  const t2 = await cf.main({ action: 'archiveInvalid' })
  rec('同一天再次手动执行仍可执行（不做今日去重）', t2.ok === true && t2.count === 7 &&
    !DATA['buddy_records006']['b-again'], { ok: t2.ok, count: t2.count, archived: t2.archived })

  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
  process.exit(out.every((x) => x.pass) ? 0 : 1)
})()
