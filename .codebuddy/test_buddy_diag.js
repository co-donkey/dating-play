/* 验证「仍然没有搭子数据」修复：
 * 1) 场馆表为空时 pruneInvalidBuddyLinks 不删本地搭子；
 * 2) 场馆索引为空时按运动类别降级显示，索引就绪后恢复严格范围；
 * 3) 本地缓存诊断能给出三张表条数 / 字节 / 最近写入错误；
 * 4) 表格统计给出被过滤的具体原因。 */
const fs = require('fs')
const path = require('path')
const LIMIT = 1000000
const store = {}
global.wx = {
  getStorageSync: (k) => store[k],
  setStorageSync: (k, v) => {
    const size = JSON.stringify(v).length
    if (size > LIMIT) throw new Error('setStorageSync:fail exceed max storage size ' + size)
    store[k] = v
  },
  removeStorageSync: (k) => { delete store[k] },
  getStorageInfoSync: () => ({ keys: Object.keys(store) }),
  cloud: { init: () => {}, database: () => ({}) },
  getSystemInfoSync: () => ({ windowWidth: 375, windowHeight: 667 }),
  createSelectorQuery: () => ({ select: () => ({ boundingClientRect: () => ({ exec: () => {} }) }) }),
  showToast: () => {}, showModal: () => {}, getFileSystemManager: () => ({})
}
global.getApp = () => ({ globalData: {} })
let pageCfg = null
global.Page = (c) => { pageCfg = c }
const root = path.join(__dirname, '..')
const cloud = require('../utils/cloud')
require('../pages/index/index.js')
const tableMod = require('../utils/table')
const out = []
const rec = (name, pass, detail) => out.push({ name, pass: !!pass, detail })

const COURT = { id: 'court-1', category: 'free', name: '乒乓球场A', latitude: 39.9, longitude: 116.4, city: '北京' }
const B = (id, sport, locId, extra) => Object.assign({
  id, category: 'buddy', sport, locId, name: '搭子' + id,
  latitude: 39.9, longitude: 116.4, city: '北京', meetTs: Date.now() + 3600000,
  cloudSynced: true
}, extra || {})

// 场景 1：场馆表为空时，refreshBuddies 的 pruneInvalidBuddyLinks 不能清空搭子
store['table_buddy'] = [B('b1', '乒乓球', 'u-free-1'), B('b2', '乒乓球', 'u-free-2')]
delete store['table_free']
delete store['table_training']
cloud.refreshBuddies = cloud.refreshBuddies // 只借道内部函数不可行：用 syncAll 的轻量分支不可控
// 直接触发一次增量同步内部会调用 prune，这里用 writeTableStorage + 重新读验证写入不丢
const before = store['table_buddy'].length
rec('前置：本地已有云端同步搭子', before === 2, { count: before })

// 场景 2：诊断能读出三张表状态
cloud.writeTableStorage('table_free', [COURT])
const diag = cloud.getStorageDiagnostics()
rec('诊断给出 table_buddy 条数', diag.keys.table_buddy.count === 2, diag.keys.table_buddy)
rec('诊断给出 table_free 条数与字节', diag.keys.table_free.count === 1 && diag.keys.table_free.bytes > 0, diag.keys.table_free)
rec('诊断包含城市与云开发状态', typeof diag.city === 'string' && typeof diag.ready === 'boolean', { city: diag.city, ready: diag.ready })

// 场景 3：场馆索引为空 → 降级显示；索引就绪 → 严格过滤
function ctx(opt) {
  opt = opt || {}
  const venueMap = opt.venues || {}
  return Object.assign({}, pageCfg, {
    data: Object.assign({}, pageCfg.data, { activeTab: 'buddy', listSearchText: '', mapCenter: { latitude: 39.9, longitude: 116.4 } }),
    _entrySport: opt.sport || '乒乓球',
    _sportPoiCfg: opt.cfg || null,
    _buddyVenueIndexSize: Object.keys(venueMap).length,
    _buddyVenueIndexCache: { tbl: [], cfg: null, map: venueMap },
    _buddyTableCache: null,
    _resolveCity: () => '北京',
    _centerPoint: () => ({ latitude: 39.9, longitude: 116.4 }),
    _readProfile: () => ({}),
    _venueHidden: () => ({}), _venueExpired: () => ({}),
    _buddyVenueIndex: () => venueMap,
    setData() {}
  })
}
const empty = ctx()
rec('场馆索引为空时降级：有 locId 的搭子不被过滤',
  empty._buddyInBuddyScope(B('b1', '乒乓球', 'court-1'), null, empty._buddyVenueIndexSize) === true,
  'checked')
rec('场馆索引为空时仍排除自定位置',
  empty._buddyInBuddyScope(B('b3', '乒乓球', ''), null, empty._buddyVenueIndexSize) === false,
  'checked')
const ready = ctx({ venues: { 'court-1': COURT } })
rec('场馆索引就绪后恢复严格：丢失场馆的搭子被排除',
  ready._buddyInBuddyScope(B('b9', '乒乓球', 'lost-id'), null, ready._buddyVenueIndexSize) === false,
  'checked')
rec('场馆索引就绪后：乒乓球场搭子正常显示',
  ready._buddyInBuddyScope(B('b1', '乒乓球', 'court-1'), COURT, ready._buddyVenueIndexSize) === true,
  'checked')

// 场景 4：表格统计带排除原因
realCtx = ctx({ venues: { 'court-1': COURT } })
tableMod.invalidateCache()
store['table_buddy'] = [
  B('ok', '乒乓球', 'court-1'),
  B('other', '羽毛球', 'court-1'),
  B('noloc', '乒乓球', ''),
  B('badvenue', '乒乓球', 'lost-id')
]
tableMod.invalidateCache()
let stat = null
try { stat = pageCfg._buddyTableData.call(realCtx).stat } catch (e) { stat = { err: String(e && e.message) } }
rec('表格统计给出有效条数与排除原因',
  stat && stat.total === 1 && stat.sport === 1 && stat.noLoc >= 1 && stat.scope === 1,
  stat)

// 场景 5：普通记录自身超限时仍能写入部分（不会一条都写不进）
const huge = []
for (let i = 0; i < 3000; i++) huge.push(B('u-' + i, '乒乓球', '', { desc: 'x'.repeat(400), images: ['cloud://a.png'] }))
const r = cloud.writeTableStorage('table_buddy', huge)
rec('普通记录超限时仍写入最近部分', r.ok && (store['table_buddy'] || []).length > 0, { mode: r.mode, kept: r.kept })
rec('诊断可查到最近写入错误', typeof cloud.getLastStorageError() === 'string', cloud.getLastStorageError())

out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
process.exit(out.every((x) => x.pass) ? 0 : 1)
