/* 验证附近搭子页优化：
 * 1) 只渲染所选运动类别的搭子，不再渲染所有场馆 logo；
 * 2) 乒乓球含「乒乓球场 + 乒乓球馆」两类场馆的搭子，其他运动只含对应场馆的搭子；
 * 3) 切 tab 时列表 / 表格 / 标记合并为一次 setData，不再分批重绘。 */
const fs = require('fs')
const path = require('path')

let pageCfg = null
global.Page = (c) => { pageCfg = c }
global.getApp = () => ({ globalData: {} })
global.wx = {
  getStorageSync: () => '',
  setStorageSync: () => {},
  removeStorageSync: () => {},
  getStorageInfoSync: () => ({ keys: [] }),
  cloud: {},
  getSystemInfoSync: () => ({ windowWidth: 375, windowHeight: 667 }),
  createSelectorQuery: () => ({ select: () => ({ boundingClientRect: () => ({ exec: () => {} }) }) }),
  showToast: () => {}, showModal: () => {}, getFileSystemManager: () => ({})
}
require('../pages/index/index.js')
const cloudSync = require('../utils/cloud')
cloudSync.refreshBuddies = () => Promise.resolve(false) // 不触发真实云端拉取

const root = path.join(__dirname, '..')
const src = fs.readFileSync(path.join(root, 'pages/index/index.js'), 'utf8')
const out = []
const rec = (name, pass, detail) => out.push({ name, pass: !!pass, detail })

const COURT = { id: 'court-1', category: 'free', name: '乒乓球场A', latitude: 39.90, longitude: 116.40, city: '北京' }
const HALL = { id: 'hall-1', category: 'training', name: '乒乓球馆A', latitude: 39.91, longitude: 116.41, city: '北京', poiCollection: 'Tablse', source: 'tencent_poi' }
const BAD_HALL = { id: 'bad-1', category: 'training', name: '羽毛球馆A', latitude: 39.92, longitude: 116.42, city: '北京', poiCollection: 'badminton', source: 'tencent_poi' }
const BAD_CFG = { keyword: '羽毛球', collection: 'badminton', label: '羽毛球馆' }

const B = (id, sport, locId, extra) => Object.assign({
  id, category: 'buddy', sport, locId, name: '搭子' + id,
  latitude: 39.90, longitude: 116.40, city: '北京', meetTs: 1800000000000
}, extra || {})

function makeCtx(opt) {
  opt = opt || {}
  const calls = { setData: [], batch: 0, ensure: 0, handleTap: [] }
  const venueMap = {}
  ;[COURT, HALL, BAD_HALL].forEach((v) => { venueMap[v.id] = v })
  const ctx = Object.assign({}, pageCfg, {
    data: Object.assign({}, pageCfg.data, {
      activeTab: opt.tab || 'buddy', list: [], markers: [], loadedCount: 0,
      showForm: false, showMenu: false, showProfile: false, pickMode: false, dragMode: false,
      selected: null, route: null, listSearchText: '', mapCenter: { latitude: 39.9, longitude: 116.4 }
    }),
    _entrySport: opt.sport || '乒乓球',
    _sportPoiCfg: opt.cfg || null,
    _sportPoiVenues: [],
    _buddyVenueIndexCache: null,
    _buddyMarkerGroups: [],
    _tabVisited: {},
    _loadTimer: null,
    _fullList: [], _loadCursor: 0, _shownCount: 0,
    mapCtx: null,
    calls,
    setData(patch) { calls.setData.push(patch); Object.assign(this.data, patch) },
    _resolveCity: () => '北京',
    _centerPoint: () => ({ latitude: 39.9, longitude: 116.4 }),
    // 模拟真实 _buildList 末尾的搭子范围过滤，验证自定位置确实不会进入列表 / 标记
    _buildList: (key) => {
      const rows = opt.list || []
      if (key !== 'buddy' || !ctx._buddyScopeSport()) return rows
      const vm = ctx._buddyVenueIndex()
      return rows.filter((v) => !v || v.category !== 'buddy' ||
        ctx._buddyInBuddyScope(v, v.locId ? vm[v.locId] : null))
    },
    _buddyVenueIndex: () => venueMap,
    _buddyTableData: () => ({ sections: opt.sections || [], stat: { total: opt.statTotal || 0 } }),
    _buddyTableCached: () => ({ sections: opt.sections || [], stat: { total: opt.statTotal || 0 } }),
    _buddyTableCache: null,
    _buddySectionsAll: [], _buddyTableTotalRows: 0, _buddyTableShown: 0, _buddyRefreshGuard: null,
    _scheduleNextBatch() { calls.batch++ },
    _ensureListVenueAddresses() { calls.ensure++ },
    _handleTap(type, key, payload) { calls.handleTap.push({ type, key, payload }) }
  })
  return ctx
}

// 场景 1：乒乓球范围 = 乒乓球场 + 乒乓球馆
const pp = makeCtx({ sport: '乒乓球' })
rec('乒乓球范围判定',
  pp._buddyScopeSport() === '乒乓球' &&
  pp._buddyVenueAllowed(COURT) === true &&
  pp._buddyVenueAllowed(HALL) === true &&
  pp._buddyVenueAllowed(null) === false,
  { scope: pp._buddyScopeSport(), court: pp._buddyVenueAllowed(COURT), hall: pp._buddyVenueAllowed(HALL) })

// 场景 2：其他运动只认对应场馆
const ym = makeCtx({ sport: '羽毛球', cfg: BAD_CFG })
rec('羽毛球只认羽毛球馆',
  ym._buddyVenueAllowed(BAD_HALL) === true &&
  ym._buddyVenueAllowed(COURT) === false &&
  ym._buddyVenueAllowed(HALL) === false,
  { bad: ym._buddyVenueAllowed(BAD_HALL), court: ym._buddyVenueAllowed(COURT), hall: ym._buddyVenueAllowed(HALL) })

// 场景 3：结伴 / 定制入口不按场馆限定
rec('结伴与定制不做场馆限定',
  makeCtx({ sport: '郊游' })._buddyScopeSport() === '' &&
  makeCtx({ sport: '定制:夜跑' })._buddyScopeSport() === '' &&
  makeCtx({ sport: '定制:夜跑' })._buddyVenueAllowed(COURT) === true,
  'checked')

// 场景 4：搭子范围过滤（乒乓含两个地方，羽毛球只有相应场馆，自定位置/丢失场馆排除）
const b1 = B('b1', '乒乓球', 'court-1')
const b2 = B('b2', '乒乓球', 'hall-1')
const b3 = B('b3', '羽毛球', 'bad-1')
const b4 = B('b4', '乒乓球', '')
const b5 = B('b5', '乒乓球', 'lost-id')
const b6 = B('b6', '乒乓球', 'court-1')
rec('乒乓球搭子只含球场与球馆、自定位置与丢失场馆排除',
  pp._buddyInBuddyScope(b1, COURT) && pp._buddyInBuddyScope(b2, HALL) &&
  !pp._buddyInBuddyScope(b4, null) && !pp._buddyInBuddyScope(b5, null) &&
  !pp._buddyInBuddyScope(b3, BAD_HALL),
  'checked')
rec('羽毛球搭子只含相应场馆、自定位置也排除',
  ym._buddyInBuddyScope(b3, BAD_HALL) && !ym._buddyInBuddyScope(b4, null) &&
  !ym._buddyInBuddyScope(b1, COURT) && !ym._buddyInBuddyScope(b2, HALL),
  'checked')
rec('郊游/骑行/定制关键词仍保留自定位置搭子',
  makeCtx({ sport: '郊游' })._buddyInBuddyScope(B('c1', '郊游', ''), null) === true &&
  makeCtx({ sport: '定制:夜跑' })._buddyInBuddyScope(B('c2', '定制:夜跑', ''), null) === true,
  'checked')

// 场景 5：地图标记只画搭子、按场馆/位置聚合，无场馆地标 id 与图标
const ppList = [b1, b2, b4, b6]
const mctx = makeCtx({ sport: '乒乓球', list: ppList })
const shown = mctx._buildList('buddy')
const markers = []
mctx._appendBuddyMarkers(markers, shown)
rec('自定位置搭子不进入列表',
  shown.length === 3 && shown.every((v) => v.id !== 'b4'),
  { ids: shown.map((v) => v.id) })
rec('地图只渲染搭子且无场馆 logo',
  markers.length === 2 &&
  markers.every((m) => m.id >= 40000 && m.id < 40000 + 200) &&
  markers.every((m) => !/\/assets\/pin-(free|training)\.png/.test(m.iconPath)) &&
  markers.every((m) => /\/assets\/pin-buddy/.test(m.iconPath)),
  { count: markers.length, ids: markers.map((m) => m.id) })
const grouped = markers.find((m) => m.label && m.label.content === '2')
rec('同一场馆多个搭子聚合为数量 logo',
  !!grouped && grouped.latitude === COURT.latitude && grouped.longitude === COURT.longitude &&
  mctx._buddyMarkerGroups.length === 2 && mctx._buddyMarkerGroups[0].buddies.length === 2,
  { label: grouped && grouped.label.content })

// 场景 6：切到附近搭子 → 一次 setData，不分批、不做地址回填
const actx = makeCtx({ sport: '乒乓球', list: ppList, sections: [{ key: '2026-12-21' }] })
actx._applyList('buddy', false)
const patch = actx.calls.setData[0] || {}
rec('附近搭子页合并为一次 setData',
  actx.calls.setData.length === 1 && actx.calls.batch === 0 && actx.calls.ensure === 0,
  { setData: actx.calls.setData.length, batch: actx.calls.batch, ensure: actx.calls.ensure })
rec('搭子页列表全量且不再渐进（自定位置已排除）',
  patch.list && patch.list.length === 3 && patch.list.every((v) => v.id !== 'b4') &&
  patch.loadingMore === false &&
  patch.loadedCount === 3 && patch.loadTarget === 3 && !!patch.buddySections && !!patch.buddyStat,
  { list: patch.list && patch.list.length, loadingMore: patch.loadingMore })
rec('搭子页标记仍只含搭子',
  Array.isArray(patch.markers) && patch.markers.length === 2 &&
  patch.markers.every((m) => m.id >= 40000),
  { markers: patch.markers && patch.markers.length })

// 场景 7：场馆列表页仍保留渐进加载
const venueRows = []
for (let i = 0; i < 120; i++) venueRows.push({ id: 'v' + i, category: 'free', name: '场地' + i, latitude: 39.9, longitude: 116.4 })
const vctx = makeCtx({ tab: 'free', list: venueRows })
vctx._applyList('free', false)
const vpatch = vctx.calls.setData[0] || {}
rec('场馆页仍渐进加载且不做搭子表格',
  vctx.calls.batch === 1 && vctx.calls.ensure === 1 &&
  vpatch.list.length === 50 && vpatch.loadingMore === true && !vpatch.buddySections,
  { batch: vctx.calls.batch, list: vpatch.list && vpatch.list.length })

// 场景 8：点击搭子分组 marker（单条打开详情，多条打开速览）
const tctx = makeCtx({ sport: '乒乓球', list: ppList })
tctx._buddyMarkerGroups = [
  { key: 'v:court-1', latitude: 39.9, longitude: 116.4, buddies: [b1, b6] },
  { key: 'v:hall-1', latitude: 39.91, longitude: 116.41, buddies: [b2] }
]
tctx.onMarkerTap({ detail: { markerId: 40001 } })
rec('单个搭子分组点击打开详情',
  tctx.calls.handleTap.length === 1 && tctx.calls.handleTap[0].key === 'b2',
  tctx.calls.handleTap)
tctx.onMarkerTap({ detail: { markerId: 40000 } })
rec('多个搭子分组点击打开速览',
  !!tctx.data.buddyPeek && tctx.data.buddyPeek.list.length === 2 &&
  tctx._peekBuddies.length === 2,
  tctx.data.buddyPeek && tctx.data.buddyPeek.venueName)

// 场景 10：真实内置数据下，表格构造（_buddyTableData 纯计算）不抛错且结构完整
const realCtx = makeCtx({ sport: '乒乓球', list: ppList })
let tableData = null
let tableErr = ''
try { tableData = pageCfg._buddyTableData.call(realCtx) } catch (e) { tableErr = String(e && e.message || e) }
rec('真实数据下搭子表格构造正常',
  !tableErr && tableData && Array.isArray(tableData.sections) &&
  tableData.stat && typeof tableData.stat.total === 'number',
  { err: tableErr, total: tableData && tableData.stat && tableData.stat.total })

// 场景 11：场馆页列表越过标记上限后不再重设 markers（减少切页卡顿）
const bctx = makeCtx({ tab: 'free' })
bctx.calls.sync = 0
bctx._syncMarkers = () => { bctx.calls.sync++ }
bctx.data.list = Array.from({ length: 220 }, (_, i) => ({ id: 'x' + i }))
bctx._shownCount = 270
bctx._appendBatchToView([{ id: 'new' }], true)
const bp = bctx.calls.setData[bctx.calls.setData.length - 1]
rec('越过标记上限后不再重设 markers',
  bctx.calls.sync === 0 && !!bp && !!bp['list[220]'] && bp.loadedCount === 270,
  { sync: bctx.calls.sync, pathKey: bp && Object.keys(bp).filter((k) => k.indexOf('list[') === 0) })
bctx.data.list = Array.from({ length: 50 }, (_, i) => ({ id: 'y' + i }))
bctx._appendBatchToView([{ id: 'new2' }], true)
rec('未越过上限仍刷新 markers', bctx.calls.sync === 1, { sync: bctx.calls.sync })

// 场景 9：源码结构（旧场馆枚举 / 全量日志已移除，三处筛选统一走新范围判定）
rec('源码已移除场馆枚举与全量日志',
  src.indexOf('_collectOverviewVenues') < 0 &&
  src.indexOf('_appendBuddyOverview') < 0 &&
  src.indexOf('_buddyOverviewVenues') < 0 &&
  src.indexOf("console.log('full', full)") < 0 &&
  src.indexOf('[loc][buildList]') < 0 &&
  src.indexOf('_appendBuddyMarkers') > 0 &&
  (src.match(/_buddyInBuddyScope\(/g) || []).length >= 4,
  'checked')

// 场景 12：表格按行切片（几千行只提交首屏 60 行），且不改动内存中的完整数据
function bigSections(days, groups, rows) {
  const arr = []
  for (let d = 0; d < days; d++) {
    const gs = []
    for (let g = 0; g < groups; g++) {
      const buddies = []
      for (let r = 0; r < rows; r++) {
        buddies.push({ id: 'x' + d + '-' + g + '-' + r, first: r === 0, stripe: r % 2 === 0, meetText: '10:00', meetTs: r })
      }
      gs.push({ key: 'g' + g, name: '场地' + g, buddies, distance: g })
    }
    arr.push({ key: '2026-12-' + (10 + d), dateText: '12月' + (10 + d) + '日', groups: gs })
  }
  return arr
}
const countRows = (secs) => secs.reduce((n, s) => n + s.groups.reduce((m, g) => m + g.buddies.length, 0), 0)
const big = bigSections(5, 3, 20) // 300 行
const TOTAL_ROWS = countRows(big)
const sctx = makeCtx({ sport: '乒乓球', list: [], sections: big, statTotal: TOTAL_ROWS })
sctx._buddySectionsAll = big
sctx._buddyTableTotalRows = TOTAL_ROWS
const p60 = sctx._buddyTablePatch(60)
rec('表格首屏只提交 60 行且状态正确',
  countRows(p60.buddySections) === 60 && p60.buddyTableShown === 60 &&
  p60.buddyTableTotal === 300 && p60.buddyTableMore === true,
  { rows: countRows(p60.buddySections), shown: p60.buddyTableShown, more: p60.buddyTableMore })
rec('切片为浅拷贝且不破坏完整数据',
  big[0].groups[0].buddies.length === 20 &&
  p60.buddySections[0].groups[0].buddies[0].first === true &&
  typeof p60.buddySections[0].groups[0].buddies[1].stripe === 'boolean',
  'checked')
const p300 = sctx._buddyTablePatch(300)
rec('全量加载时行数与总数一致且不再提示更多',
  countRows(p300.buddySections) === 300 && p300.buddyTableMore === false,
  { rows: countRows(p300.buddySections), more: p300.buddyTableMore })

// 场景 13：切页一次 setData 且表格只带首屏切片
const qctx = makeCtx({ sport: '乒乓球', list: [], sections: big, statTotal: TOTAL_ROWS })
qctx._applyList('buddy', false)
const qp = qctx.calls.setData[0] || {}
rec('切页表格切片与列表/标记合并为一次 setData',
  qctx.calls.setData.length === 1 && countRows(qp.buddySections || []) === 60 &&
  qp.buddyTableMore === true && qp.buddyStat.total === 300,
  { setData: qctx.calls.setData.length, rows: countRows(qp.buddySections || []) })

// 场景 14：触底追加一批行，不重算全表、不重设 markers
const moreCtx = makeCtx({ tab: 'buddy', sport: '乒乓球', list: [], sections: big, statTotal: TOTAL_ROWS })
moreCtx._buddySectionsAll = big
moreCtx._buddyTableTotalRows = TOTAL_ROWS
Object.assign(moreCtx.data, moreCtx._buddyTablePatch(60))
moreCtx.calls.sync = 0
moreCtx._syncMarkers = () => { moreCtx.calls.sync++ }
moreCtx.onBuddyTableMore()
const mp = moreCtx.calls.setData[moreCtx.calls.setData.length - 1] || {}
rec('触底追加 60 行且不重设 markers',
  countRows(mp.buddySections || []) === 120 && mp.buddyTableShown === 120 &&
  mp.buddyTableMore === true && moreCtx.calls.sync === 0,
  { rows: countRows(mp.buddySections || []), sync: moreCtx.calls.sync })

// 场景 16：表格全量构造结果按指纹缓存，反复切 tab 不重算几千条
let buildCalls = 0
const cctx = makeCtx({ sport: '乒乓球', list: [], sections: big, statTotal: TOTAL_ROWS })
cctx._buddyTableData = () => { buildCalls++; return { sections: big, stat: { total: TOTAL_ROWS } } }
cctx._buddyTableCache = null
const realCached = pageCfg._buddyTableCached
const c1 = realCached.call(cctx)
const c2 = realCached.call(cctx)
rec('同一指纹复用表格构造结果', buildCalls === 1 && c1 === c2, { buildCalls })
cctx.data.listSearchText = 'abc'
realCached.call(cctx)
rec('搜索词变化触发重算', buildCalls === 2, { buildCalls })

// 场景 15：云端同步立即发起，无实际数据变化时不二次全量提交
const tableMod = require('../utils/table')
const oldRefresh = cloudSync.refreshBuddies
let refreshCalls = 0
cloudSync.refreshBuddies = () => { refreshCalls++; return Promise.resolve(true) }
const gctx = makeCtx({ sport: '乒乓球', list: [], sections: big, statTotal: TOTAL_ROWS })
gctx._applyList('buddy', false)
rec('云端同步立即发起（不延迟）', refreshCalls === 1, { refreshCalls })
const guard = gctx._buddyRefreshGuard
rec('记录本地数据指纹供变化判定',
  !!guard && guard.ref === tableMod.allVenues() && guard.len === tableMod.allVenues().length,
  'checked')

;(async () => {
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  rec('云端无写入时跳过二次全量提交', gctx.calls.setData.length === 1,
    { setData: gctx.calls.setData.length })
  // 云端确实合并了新搭子：同步过程中失效了 allVenues 缓存 → 重建一次视图
  const hctx = makeCtx({ sport: '乒乓球', list: [], sections: big, statTotal: TOTAL_ROWS })
  cloudSync.refreshBuddies = () => { tableMod.invalidateCache(); return Promise.resolve(true) }
  hctx._applyList('buddy', false)
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  rec('云端写入后重建一次视图', hctx.calls.setData.length === 2,
    { setData: hctx.calls.setData.length })
  cloudSync.refreshBuddies = oldRefresh

  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
  process.exit(out.every((x) => x.pass) ? 0 : 1)
})()
