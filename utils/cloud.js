/**
 * 微信云开发数据层：把本地搭子信息 / 留言 / 上传的音视频等保存到远端微信云服务器
 *
 * 云数据库集合（数据表）：
 *   城市相关表一律按 data/city.json 的三位城市序号分表：集合名 = 基础表名 + 城市序号，
 *   如 freeTables + 北京(001) → freeTables001、paidTables + 北京(001) → paidTables001。
 *   freeTables     —— 免费球场（free）运行时新增记录（场地条件压缩为 12 位 venueCode）
 *   paidTables     —— 运动场馆（training）运行时新增记录（同上）
 *   buddy_records    —— 搭子（buddy）运行时新增记录
 *   messages         —— 搭子留言（_id = 留言 id）
 *   venue_supplements —— 用户在详情页提交的场馆描述 / 音视频补充表单（status = pending / approved / rejected）
 *   venue_details     —— 管理员审核后写入的正式场馆描述 / 音视频覆盖（_id = 场馆 id）
 *   sync_flags       —— 全局表，多客户端同步标志：doc 'db' = { rev: 自增版本号, at: 最近更改时间 }
 *                        （权限需设为「所有用户可读写」，仅存一个数字，多端据此感知云端有更改）
 *   admin_config     —— 全局表，后端管理员配置：
 *                        doc 'password' = { value: '123' }（管理员密码，缺省 123）
 *                        doc 'openids'  = { list: [...] }（已登录过云端的管理员 openid）
 *   user             —— 全局表，用户账号 / 登录文档（doc 上带 city 字段）
 * 云存储：头像 / 语音 / 视频 / 照片等媒体文件（fileID 可直接用于 image / video / audio 组件）
 *
 * 集合权限（云开发控制台手动设置，每个城市分表都要配置）：
 *   freeTables<code> / paidTables<code> / buddy_records<code> / messages<code>：「所有用户可读，仅创建者可写」
 *   —— 本人可读写 / 标记无效自己的记录，别人的记录只能读；admin_config 仅由云函数（服务端）读写。
 *   venue_supplements<code> / venue_details<code>：「所有用户可读写」（提交补充 / 跨端同步审核结果）。
 *
 * 无效数据（历史数据）策略：
 *   普通用户的删除 / 不找了 / 数据过期 → 云端只打 isHistory 标记（保留数据，不硬删除）；
 *   客户端检索时过滤无效数据，只看到有效数据；
 *   无效数据只有管理员可以处理（统计 / 按分类一键删除，见云函数 admin 的 historyStats / deleteHistory）。
 *
 * 后端管理（cloudfunctions/admin 云函数）：只有 admin（openid 在 openids 名单中，
 * 由管理员登录时用密码换取）可以执行删除他人记录 / 清理过期数据 / 修改管理员密码等操作。
 *
 * 客户端策略：本地 wx.storage 仍是同步渲染的数据源（离线可用）；
 *   首次进入执行 syncAll() 全量同步并缓存到 wx.storage，随后把 cloud_first_sync 置 0；
 *   运行期间 syncAll() 只推送本地未同步数据，30 秒轮询只读 sync_flags 的变化标志，
 *   看到场馆 / 搭子等增改删时按变化 id 增量拉取并更新本地缓存，避免频繁全表扫描。
 */

/** 云开发环境 ID：在「云开发控制台 - 设置 - 环境设置」查看，替换成自己的环境 ID */
const CLOUD_ENV = 'cloud1-d4g179qdffd9382ac'

/** 当前使用者所在城市（启动定位后写入 start_city），所有云端读写默认按它归属 */
function currentCityName() {
  try {
    return String(wx.getStorageSync('start_city') || '').trim() || '北京'
  } catch (e) {
    return '北京'
  }
}

/** 超级管理员登录标记（storage）：该客户端不因服务器端数据为空删除本地 storage */
const SUPER_ADMIN_SESSION_KEY = 'super_admin_session'

/** 是否超级管理员登录的客户端 */
function isSuperAdminClient() {
  try {
    return !!wx.getStorageSync(SUPER_ADMIN_SESSION_KEY)
  } catch (e) {
    return false
  }
}

/** 表格模块：云端合并直接写表 storage 后调用 invalidateCache() 失效 allVenues 缓存 */
const tableMod = require('./table')
const { encodeVenueCode, decodeVenueCode, venueCodeFields } = tableMod
const { cityTable } = require('../data/venues')
/** 场馆描述 / 音视频补充数据（正式覆盖 + 待审核表单） */
const venueInfo = require('./venueInfo')
/** god.zip 城市匹配文件生成的 hotbuddy（同步到云端搭子分表） */
const zipDataMod = require('./zipData')

/** 三张数据表的本地缓存 key（与 data/table-*.js 的 storageKey 一致） */
const TABLE_KEYS = ['table_free', 'table_training', 'table_buddy']
/** 场地条件字段已压缩进 venueCode，云端正式记录不再逐项存储 */
const VENUE_CODE_FIELDS = [
  'venueType', 'courtCount', 'hasFence', 'hasLight', 'hasCourt', 'hasNet', 'openMode'
]
/** 由 venueCode 指针决定是否检索 / 写入的可选字段 */
const VENUE_OPTIONAL_FIELDS = [
  'images', 'video', 'videoThumb', 'voice', 'voiceDuration', 'desc',
  'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime'
]
/** 不依赖特征值、始终需要的基础字段 */
const VENUE_BASE_FIELDS = [
  'id', 'category', 'name', 'address', 'phone', 'latitude', 'longitude', 'city', 'price',
  'creator', 'loginNick', 'createdAt', 'updatedAt', 'isHistory', 'expireAt',
  'locId', 'meetAt', 'meetTs', 'subtitle', 'badge', 'badgeColor', 'bg', 'venueCode'
]

/** 三类运行期记录分别写入的云端集合 */
const COL_FREE = 'freeTables'
const COL_TRAINING = 'paidTables'
const COL_BUDDY = 'buddy_records'
const RECORD_COLLECTIONS = { free: COL_FREE, training: COL_TRAINING, buddy: COL_BUDDY }
/** 场馆信息补充：待审核表单（用户提交）与审核通过后的正式覆盖（管理员审核写入） */
const COL_VENUE_SUPPLEMENTS = 'venue_supplements'
const COL_VENUE_DETAILS = 'venue_details'

/** 从记录内容或 id（u-/imp- + category）推断分类 */
function recordCategory(row) {
  if (row && (row.category === 'free' || row.category === 'training' || row.category === 'buddy')) {
    return row.category
  }
  const m = row && String(row.id || '').match(/^(?:u|imp)-(free|training|buddy)-/)
  return m ? m[1] : 'buddy'
}

/** 分类对应的云端集合（按城市序号分表：freeTables001 / paidTables001 / buddy_records001） */
function recordCollection(category, city) {
  return cityTable(RECORD_COLLECTIONS[category] || COL_BUDDY, city || currentCityName())
}

/** 留言本地缓存 key（与 pages/index/index.js 的 MSG_KEY 一致） */
const MSG_KEY = 'buddy_messages'
/**
 * 待标记无效（历史数据）的云端记录 / 留言 id 队列：
 * 普通用户的删除 / 不找了 / 过期都不再硬删除云端数据，只打 isHistory 标记；
 * 标记失败的（如权限不足）留在队列中，下次同步重试；只有管理员可最终处理。
 */
const PENDING_INVALIDS = 'cloud_pending_invalids'
const PENDING_MSG_INVALIDS = 'cloud_pending_msg_invalids'
/** 地址已按最近 POI 回填过的云端记录（避免每次同步重复逆地理编码） */
const ADDR_BACKFILL_KEY = 'cloud_addr_backfilled'
/** 腾讯位置服务 Key（逆地理编码补全省略地址用，统一在 utils/lbsConfig.js 配置） */
const { LBS_KEY } = require('./lbsConfig')

/**
 * 数据库更改标志位（dirty flag）：
 * 任何对程序内部数据的更改（用户名 / 搭子 / 场地 / 留言 / 删除等）→ markDirty() 置 true；
 * 1.2 秒后合并推送，成功后才清除；失败保留标志，由 30 秒轮询按退避重试。
 */
const DIRTY_KEY = 'cloud_db_dirty'
/** 本机已同步到的远端版本号（30 秒监测比对基准） */
const LAST_REV_KEY = 'cloud_last_rev'
/** 首次同步标志：默认 1 = 需要全量同步云端并缓存；成功后写 0 */
const FIRST_SYNC_KEY = 'cloud_first_sync'
/** 上次全量同步所在城市：切换城市后需重新全量拉取该城市的分表 */
const LAST_CITY_KEY = 'cloud_sync_city'
/** 单次增量变化 id 上限：超过则回退全量同步，避免 sync_flags 文档过大 / 拉取并发过高 */
const SYNC_CHANGE_LIMIT = 120
/** 本地标脏后延迟合并推送的等待时间（同一波保存只产生一次云端写入） */
const PUSH_DEBOUNCE_MS = 1200
/** 增量拉取并发数：与 pullAll 保持一致，避免瞬时大量 POST */
const FETCH_CONCURRENCY = 8
/** 媒体上传缓存：本地路径 → 云存储 fileID（避免重复上传同一文件） */
const UPLOAD_CACHE_KEY = 'cloud_upload_cache'

let _inited = false
let _dirtyTimer = null
let _pushTimer = null
let _watcher = null
/** 同步进行中标记：避免 30 秒监测与写操作触发的同步重复执行 */
let _syncing = false
/** 本地标脏时携带的变更提示（管理端直接写云端等场景使用） */
let _pendingChangeHints = null
/** 管理端云函数直接写云端后，下一次同步需要全量拉回本地 */
let _forceNextFull = false
/** 同步完成回调（页面注册：云端有拉取 / 删除变化时刷新列表与地图） */
let _onSynced = null

/** 云开发是否可用（基础库支持且已配置环境）。
 * 未初始化但环境已配置时补初始化一次：覆盖模拟器热重载 / wx.cloud 就绪较晚等场景 */
function ready() {
  if (_inited && wx.cloud && typeof wx.cloud.database === 'function') return true
  if (!_inited && wx.cloud && CLOUD_ENV && CLOUD_ENV !== 'YOUR_ENV_ID') init()
  return _inited && wx.cloud && typeof wx.cloud.database === 'function'
}

/** 初始化云开发（app.js onLaunch 调用一次；ready() 也会补初始化），失败原因只提示一次 */
let _initFailLogged = false
function init() {
  if (!wx.cloud) {
    if (!_initFailLogged) _initFailLogged = true
    return false
  }
  if (!CLOUD_ENV || CLOUD_ENV === 'YOUR_ENV_ID') {
    if (!_initFailLogged)  _initFailLogged = true
    return false
  }
  try {
    wx.cloud.init({ env: CLOUD_ENV, traceUser: true })
    _inited = true
    startWatcher()
    return true
  } catch (e) {
    if (!_initFailLogged) _initFailLogged = true
    return false
  }
}

/* ---------------- 数据库更改标志位（多端共用远端版本号 + 变化 id） ---------------- */

/**
 * 多客户端场景：sync_flags 的 doc 'db' 保存
 * { rev: 自增版本号, at: 最近更改时间, scope: 'incremental' | 'full', changes: { records, messages, ... } }。
 * 客户端每 30 秒只读这一个文档：rev 未变不发任何请求；rev 变化时按 changes 里的 id 增量拉取。
 * 变化 id 超过 SYNC_CHANGE_LIMIT 或来源不明（老版本 / 云函数直接写入）→ scope='full'，回退全量同步。
 */

const CHANGE_KEYS = [
  'records', 'messages', 'supplements', 'details',
  'removedRecords', 'removedMessages', 'removedSupplements', 'removedDetails'
]

function normalizeChangeItem(key, item) {
  if (typeof item === 'string' || typeof item === 'number') {
    return key === 'records' || key === 'removedRecords'
      ? { id: String(item), category: '' }
      : String(item)
  }
  if (!item || typeof item !== 'object') return null
  const id = item.id || item._id || item.venueId || item.venue_id
  if (!id) return null
  return key === 'records' || key === 'removedRecords'
    ? { id: String(id), category: String(item.category || '') }
    : String(id)
}

function normalizeChanges(change) {
  const out = {}
  if (!change || typeof change !== 'object') return out
  CHANGE_KEYS.forEach((key) => {
    let src = change[key]
    if (key === 'details' && !src) src = change.venueDetails
    if (key === 'removedDetails' && !src) src = change.removedVenueDetails
    if (!Array.isArray(src)) return
    const seen = {}
    const list = []
    src.forEach((item) => {
      const v = normalizeChangeItem(key, item)
      if (!v) return
      const mark = typeof v === 'string' ? v : v.id + '|' + v.category
      if (seen[mark]) return
      seen[mark] = true
      list.push(v)
    })
    if (list.length) out[key] = list
  })
  return out
}

function changeCount(changes) {
  return CHANGE_KEYS.reduce((n, key) => n + ((changes && changes[key] && changes[key].length) || 0), 0)
}

function hasChanges(changes) {
  return changeCount(changes) > 0
}

function smallChanges(changes) {
  const norm = normalizeChanges(changes)
  return hasChanges(norm) && changeCount(norm) <= SYNC_CHANGE_LIMIT ? norm : null
}

function appendChanges(target, extra) {
  const out = normalizeChanges(target)
  CHANGE_KEYS.forEach((key) => {
    const list = extra && extra[key]
    if (!Array.isArray(list)) return
    const seen = {}
    ;(out[key] || []).forEach((v) => {
      seen[typeof v === 'string' ? v : v.id + '|' + v.category] = true
    })
    list.forEach((v) => {
      const mark = typeof v === 'string' ? v : v.id + '|' + v.category
      if (seen[mark]) return
      seen[mark] = true
      if (!out[key]) out[key] = []
      out[key].push(v)
    })
  })
  return out
}

function rememberChangeHints(change) {
  const hints = normalizeChanges(change)
  if (hasChanges(hints)) _pendingChangeHints = appendChanges(_pendingChangeHints, hints)
}

function takeChangeHints() {
  const hints = _pendingChangeHints || null
  _pendingChangeHints = null
  return hints
}

function firstSyncNeeded() {
  const v = readStorage(FIRST_SYNC_KEY, 1)
  return !(v === 0 || v === '0' || v === false)
}

function markFirstSyncDone() {
  writeStorage(FIRST_SYNC_KEY, 0)
}

/** 数据库有更改：本地标志位置 true，并在 1.2 秒后合并推送一次（不再每次写操作都抬远端 rev） */
function markDirty(change) {
  writeStorage(DIRTY_KEY, { dirty: true, at: Date.now() })
  rememberChangeHints(change)
  if (_pushTimer) clearTimeout(_pushTimer)
  _pushTimer = setTimeout(() => {
    _pushTimer = null
    syncAll().catch(() => {})
  }, PUSH_DEBOUNCE_MS)
}

/** 远端版本号 +1，并写入本次变化 id（去重：并发时只发一次，完成后补发） */
let _bumping = false
let _bumpPending = false
let _bumpPendingChanges = null
let _bumpWaiters = []
let _bumpWarned = false
function bumpRemoteRev(changes) {
  if (!ready()) return Promise.resolve(false)
  const norm = smallChanges(changes)
  const base = {
    at: Date.now(),
    scope: norm ? 'incremental' : 'full',
    changes: norm
  }
  if (_bumping) {
    _bumpPending = true
    _bumpPendingChanges = appendChanges(_bumpPendingChanges, norm)
    return new Promise((resolve) => _bumpWaiters.push(resolve))
  }
  _bumping = true
  const finish = (ok) => {
    _bumping = false
    _bumpWaiters.splice(0).forEach((resolve) => resolve(ok))
    if (_bumpPending) {
      const pending = _bumpPendingChanges
      _bumpPending = false
      _bumpPendingChanges = null
      bumpRemoteRev(pending)
    }
  }
  const update = () =>
    db().collection('sync_flags').doc('db').update({
      data: Object.assign({ rev: db().command.inc(1) }, base)
    })
  const create = () =>
    db().collection('sync_flags').doc('db').set({
      data: Object.assign({ rev: 1 }, base)
    })
  return update()
    .then(() => { finish(true); return true })
    .catch((e) => {
      // 只有「文档不存在」才创建；网络 / 权限失败不能 set，否则会把 rev 重置为 1
      if (!isDocNotFound(e)) {
        if (!_bumpWarned) _bumpWarned = true
        finish(false)
        return false
      }
      return create()
        .then(() => { finish(true); return true })
        .catch(() => {
          if (!_bumpWarned) _bumpWarned = true
          finish(false)
          return false
        })
    })
}

/** 读取远端同步标志（含变化 id）；不可用返回 rev=-1（跳过跨端比对） */
async function getRemoteSyncInfo() {
  if (!ready()) return { rev: -1, at: 0, scope: 'full', changes: null }
  try {
    const res = await db().collection('sync_flags').doc('db').get()
    const d = (res && res.data) || {}
    const changes = normalizeChanges(d.changes)
    let scope = d.scope
    if (scope !== 'full' && scope !== 'incremental') scope = hasChanges(changes) ? 'incremental' : 'full'
    if (scope === 'incremental' && !hasChanges(changes)) scope = 'full'
    return {
      rev: Number(d.rev) || 0,
      at: Number(d.at) || 0,
      scope,
      changes
    }
  } catch (e) {
    return { rev: -1, at: 0, scope: 'full', changes: null }
  }
}

/** 读取远端版本号；兼容旧调用点 */
async function getRemoteRev() {
  return (await getRemoteSyncInfo()).rev
}

/** 读取标志位（true = 本地有更改待推送） */
function isDirty() {
  const v = readStorage(DIRTY_KEY, null)
  return !!(v && v.dirty === true)
}

/** 清除标志位（同步完成后调用） */
function clearDirty() {
  if (_dirtyTimer) {
    clearTimeout(_dirtyTimer)
    _dirtyTimer = null
  }
  if (_pushTimer) {
    clearTimeout(_pushTimer)
    _pushTimer = null
  }
  writeStorage(DIRTY_KEY, { dirty: false, at: Date.now() })
}

/** 同步期间又产生了新的标脏时不清除，也不取消新的推送定时器 */
function clearDirtyIfUnchanged(startedAt) {
  const v = readStorage(DIRTY_KEY, null)
  if (v && Number(v.at) >= startedAt) return false
  clearDirty()
  return true
}

/** 客户端每 30 秒只读一次 sync_flags：rev 未变不出网；变化后按 scope 走增量 / 全量。
 * 连续失败时按次数退避（1 分钟 × 次数，封顶 5 分钟），避免权限等永久性失败导致无限循环读写 */
let _failStreak = 0
let _retryNotBefore = 0
function startWatcher() {
  if (_watcher) return
  _watcher = setInterval(() => {
    pollRemoteChanges().catch(() => {})
  }, 30000)
}

async function pollRemoteChanges() {
  if (!ready() || _syncing || Date.now() < _retryNotBefore) return
  if (firstSyncNeeded()) {
    syncAll({ forceFull: true }).catch(() => {})
    return
  }
  // 本地还有未推送数据：先合并推送一次，推送后本机会抬 rev，无需再拉取同一版本
  if (isDirty()) {
    await syncAll()
    return
  }
  const info = await getRemoteSyncInfo()
  if (info.rev < 0) return
  const last = Number(readStorage(LAST_REV_KEY, 0)) || 0
  if (info.rev <= last) return
  if (info.scope === 'full') {
    await syncAll({ forceFull: true })
    return
  }
  const out = emptySyncOut()
  const ok = await applyRemoteChanges(info.changes, info.rev, out)
  if (!ok) {
    _failStreak++
    _retryNotBefore = Date.now() + Math.min(_failStreak * 60000, 300000)
  } else {
    _failStreak = 0
    _retryNotBefore = 0
  }
}

function db() {
  return wx.cloud.database()
}

/** 是否为小程序本地文件路径（用户目录 / 临时目录，虽以 http(s):// 开头但不是网络地址） */
function isLocalFilePath(path) {
  return /^(wxfile:\/\/|https?:\/\/(usr|tmp)\/)/i.test(String(path || ''))
}

/** 单个媒体文件上传到云存储，返回 fileID（失败返回原路径）。
 * 上传前先查本地缓存（本地路径 → fileID），同一文件不重复上传 */
function uploadMedia(path) {
  return new Promise((resolve) => {
    const p = String(path || '')
    // cloud:// 已是云存储；真正的网络地址无需上传；本地路径（wxfile:// / http://usr / http://tmp）必须上传
    if (!p || /^cloud:\/\//.test(p) || (!isLocalFilePath(p) && /^https?:\/\//.test(p)) || !ready()) {
      resolve(path)
      return
    }
    const cache = readStorage(UPLOAD_CACHE_KEY, {})
    if (cache && cache[path]) {
      resolve(cache[path])
      return
    }
    const ext = (String(path).split('.').pop() || 'bin').toLowerCase()
    const cloudPath = 'media/' + Date.now() + '-' + Math.floor(Math.random() * 100000) + '.' + ext
    wx.cloud.uploadFile({
      cloudPath,
      filePath: path,
      success: (res) => {
        if (res.fileID) {
          cache[path] = res.fileID
          writeStorage(UPLOAD_CACHE_KEY, cache)
        }
        resolve(res.fileID || path)
      },
      fail: () => resolve(path)
    })
  })
}

/** 把记录中的媒体字段（头像 / 语音 / 视频 / 封面 / 照片数组）上传到云存储 */
async function uploadRowMedia(row) {
  const out = Object.assign({}, row)
  out.avatar = await uploadMedia(row.avatar)
  out.voice = await uploadMedia(row.voice)
  out.video = await uploadMedia(row.video)
  out.videoThumb = await uploadMedia(row.videoThumb)
  const images = Array.isArray(row.images) ? row.images : []
  const up = []
  images.forEach((p) => up.push(uploadMedia(p)))
  out.images = await Promise.all(up)
  return out
}

/** 场馆补充表单 / 正式覆盖里的音视频上传 */
async function uploadVenueInfoMedia(item) {
  const out = Object.assign({}, item)
  out.voice = await uploadMedia(out.voice)
  out.video = await uploadMedia(out.video)
  out.videoThumb = await uploadMedia(out.videoThumb)
  const images = Array.isArray(out.images) ? out.images : []
  out.images = await Promise.all(images.map((url) => uploadMedia(url)))
  return out
}

/** 推送一条待审核补充表单到云端（普通用户创建，管理员拉取审核） */
async function pushSupplement(s) {
  if (!ready() || !s || !s.id) return false
  try {
    const data = await uploadVenueInfoMedia(s)
    data.city = String(s.city || '').trim() || currentCityName()
    await db().collection(cityTable(COL_VENUE_SUPPLEMENTS, data.city)).doc(s.id).set({ data })
    return true
  } catch (e) {
    return false
  }
}

/** 推送管理员审核后的正式覆盖到云端（内置场馆也能跨端生效） */
async function pushVenueDetail(id) {
  if (!ready() || !id || venueInfo.isImportedId(id)) return false
  const d = venueInfo.detailOf(id)
  if (!d) return false
  try {
    const data = await uploadVenueInfoMedia(d)
    data.venueId = id
    data.city = String(d.city || '').trim() || currentCityName()
    await db().collection(cityTable(COL_VENUE_DETAILS, data.city)).doc(id).set({ data })
    return true
  } catch (e) {
    return false
  }
  
}

/** 拉取云端场馆补充表单 / 正式覆盖，失败返回 null（不能当作云端为空） */
async function pullVenueInfo() {
  if (!ready()) return null
  const city = currentCityName()
  const [supplements, details] = await Promise.all([
    pullAll(cityTable(COL_VENUE_SUPPLEMENTS, city)),
    pullAll(cityTable(COL_VENUE_DETAILS, city))
  ])
  if (!supplements || !details) return null
  return { supplements, details }
}

/** 管理员审核删除：把该条待审核数据从云端集合与本地待审核文件中彻底删除
 * （未通过审核的数据不会进入客户端同步的正式数据表，其他客户端本就没有该条数据，无需通知其他客户端） */
async function deleteSupplement(id) {
  if (!id) return { ok: false }
  let cloudOk = false
  if (ready()) {
    try {
      await db().collection(cityTable(COL_VENUE_SUPPLEMENTS, currentCityName())).doc(id).remove()
      cloudOk = true
    } catch (e) {
      // 文档本就不存在也视为删除成功
      if (isDocNotFound(e)) cloudOk = true
    }
  }
  venueInfo.removeSupplement(id)
  return { ok: cloudOk }
}

/** 场馆补充数据推送失败：回退同步标记，下次重试 */
function resetSupplementSynced(id) {
  venueInfo.markSupplementSynced(id, false)
}

function resetDetailSynced(id) {
  venueInfo.markDetailSynced(id, false)
}

/** 推送 / 更新一条记录到云端（doc(id).set：存在则覆盖，不存在则创建）；失败打日志便于排查 */
async function pushRecord(row) {
  if (!ready() || !row || !row.id) return false
  try {
    const data = await uploadRowMedia(row)
    data.city = String(row.city || '').trim() || currentCityName()
    if (row.category !== 'buddy') {
      const code = encodeVenueCode(row)
      data.venueCode = code
      VENUE_CODE_FIELDS.forEach((key) => { delete data[key] })
      // 只写指针命中的可选字段，不枚举整行内容
      const pointer = venueCodeFields(code)
      const optional = {}
      VENUE_OPTIONAL_FIELDS.forEach((key) => {
        optional[key] = data[key]
        delete data[key]
      })
      pointer.forEach((key) => {
        if (optional[key] !== undefined) data[key] = optional[key]
      })
    }
    data.cloudSynced = true
    const col = recordCollection(recordCategory(row), data.city)
    await db().collection(col).doc(row.id).set({ data })
    // 同步过程内部不再 markDirty / 抬远端 rev（避免同步自身触发下一轮同步形成循环）；
    // 其他端的通知由 syncAll 成功后统一 bump 一次
    return true
  } catch (e) {
    return false
  }
}

/** 普通用户只检索有效数据：排除历史标记与已过期记录 */
function isValidDoc(d) {
  if (!d) return false
  if (d.isHistory === true) return false
  if (d.expireAt && Number(d.expireAt) <= Date.now()) return false
  return true
}

/**
 * 分页拉取整个集合：小程序端单次 get 上限 20 条。
 * 先取第一页：数据少时一次请求即结束；数据多时按 8 页并发推进，
 * 1800 条记录的网络往返由 90 轮压缩到约 12 轮。
 * 拉取失败返回 null（调用方跳过合并，绝不能当作"远端为空"误删本地已同步数据）。
 */
async function pullAll(collectionName) {
  const PAGE = 20
  const CONCURRENCY = 8
  const all = []
  const query = (s) =>
    db().collection(collectionName).orderBy('_id', 'asc').skip(s).limit(PAGE).get()
  try {
    const first = await query(0)
    const firstData = (first && first.data) || []
    all.push.apply(all, firstData)
    if (firstData.length < PAGE) return all.map((d) => Object.assign({}, d, { id: d._id }))
    let skip = PAGE
    for (;;) {
      const skips = []
      for (let i = 0; i < CONCURRENCY; i++) skips.push(skip + i * PAGE)
      const batches = await Promise.all(skips.map(query))
      let short = false
      batches.forEach((res) => {
        const data = (res && res.data) || []
        all.push.apply(all, data)
        if (data.length < PAGE) short = true
      })
      if (short) break
      skip += CONCURRENCY * PAGE
    }
    return all.map((d) => Object.assign({}, d, { id: d._id }))
  } catch (e) {
    return null
  }
}

/** 拉取云端全部记录（含历史标记，供多端删除同步；新增合并时再按有效性过滤）
 * 三张记录表分别拉取。 */
async function pullRecords() {
  if (!ready()) return null
  const city = currentCityName()
  const cols = [cityTable(COL_FREE, city), cityTable(COL_TRAINING, city), cityTable(COL_BUDDY, city)]
  const categoryByCol = {}
  categoryByCol[cols[0]] = 'free'
  categoryByCol[cols[1]] = 'training'
  categoryByCol[cols[2]] = 'buddy'
  const all = []
  const seen = {}
  const counts = {}
  for (const col of cols) {
    const rows = await pullAll(col)
    if (!rows) return null // 任一集合拉取失败都不能当作远端为空
    counts[col] = rows.length
    rows.forEach((d) => {
      // 集合即分类：写入端已去重，载入时不再校验记录自身 category / source，
      // training_records 一律按 training 载入，只要没被标记 isHistory 就显示。
      const doc = Object.assign({}, d, { category: categoryByCol[col] })
      if (!seen[doc.id]) {
        seen[doc.id] = true
        all.push(doc)
      }
    })
  }
  return all
}

/** 标记云端记录无效（历史数据保留，不删除；创建者有写权限） */
async function invalidateRecord(id, category, city) {
  if (!ready() || !id) return false
  const col = recordCollection(category || recordCategory({ id }), city)
  try {
    await db().collection(col).doc(id).update({ data: { isHistory: true, invalidAt: Date.now() } })
    // 同步过程内部不再 markDirty / 抬远端 rev（理由同 pushRecord）
    return true
  } catch (e) {
    return false
  }
}

/** 检查云端单条记录是否有效：存在、未标记历史（isHistory）、未过期（expireAt）。
 * 返回 true = 有效（或无法判定，不阻断操作）；false = 云端已删除 / 标记历史 / 已过期 */
async function checkRecordValid(id, category, city) {
  if (!ready() || !id) return true
  const col = recordCollection(category || recordCategory({ id }), city)
  try {
    const res = await db().collection(col).doc(id).get()
    const d = res && res.data
    if (!d) return false
    if (d.isHistory === true) return false
    if (d.expireAt && Number(d.expireAt) <= Date.now()) return false
    return true
  } catch (e) {
    // 文档不存在（已被删除）→ 无效；其他错误（网络 / 权限）→ 不阻断，按有效处理
    if (isDocNotFound(e)) return false
    return true
  }
}

/** 本地搭子关联的云端场馆被删除 / 标历史后，搭子同步视为无效并移除；
 * 内置场地 id 非 u- 前缀、自定义选点无 locId，始终视为有效。 */
function pruneInvalidBuddyLinks() {
  const venueMap = {}
  TABLE_KEYS.forEach((key) => {
    if (key === 'table_buddy') return
    const rows = readStorage(key, [])
    if (!Array.isArray(rows)) return
    rows.forEach((row) => {
      if (row && row.id) venueMap[row.id] = row
    })
  })
  const venueValid = (locId) => {
    if (!locId || String(locId).indexOf('u-') !== 0) return true
    const row = venueMap[locId]
    return !!row && row.isHistory !== true && !(row.expireAt && Number(row.expireAt) <= Date.now())
  }
  const rows = readStorage('table_buddy', [])
  if (!Array.isArray(rows)) return
  const kept = rows.filter((r) => !r || !r.id || !r.cloudSynced || venueValid(r.locId))
  if (kept.length !== rows.length) {
    writeStorage('table_buddy', kept)
    tableMod.invalidateCache()
  }
}

/**
 * 保存搭子前 / 切到搭子列表时刷新：
 * 首次进入走全量同步；之后只检查 sync_flags 变化标志并按 id 增量更新，
 * rev 未变化则直接使用本地 storage 缓存，避免每次切页都分页拉 6 个集合。
 * 返回 true = 本地缓存已就绪；false = 云端不可用 / 首次同步失败。
 */
async function refreshBuddies() {
  if (!ready()) return false
  try {
    if (firstSyncNeeded()) {
      await syncAll({ forceFull: true })
      pruneInvalidBuddyLinks()
      return !firstSyncNeeded()
    }
    if (isDirty()) await syncAll()
    await pollRemoteChanges()
    pruneInvalidBuddyLinks()
    return true
  } catch (e) {
    return false
  }
}

/* ---------------- 登录用户记录（user 表） ---------------- */

/** 数据库查询指令对象（_.push 等；调用时获取，避免 init 时机问题） */
function cmd() {
  return db().command
}

/**
 * 判断一次云端文档操作错误是否为「文档不存在」：
 * - 服务端 / 部分版本报 errCode -502004 或 "not exist"
 * - 客户端 SDK 报 "cannot find document with _id xxx"（后附权限提示语，但实际是文档不存在）
 * 同一用户的登录文档按昵称确定性生成，报这个错就是文档还没建过
 */
function isDocNotFound(e) {
  if (!e) return false
  const msg = String(e.errMsg || e.message || '')
  return e.errCode === -502004 || /not exist/i.test(msg) || /cannot find document/i.test(msg)
}

/** 当前登录用户的登录文档 id（每用户一条，按昵称确定性生成）与本次会话在 sessions 数组中的下标 */
let _userDocId = null
let _userSessionIdx = -1

/** 登录文档 id：按昵称确定性生成 —— 同一用户永远只有这一条登录文档 */
function userSessionDocId(nick) {
  return 'ulog-' + encodeURIComponent(String(nick || '').trim())
}

/**
 * 获取登录者公网 IP：客户端无法直接取公网 IP，调云函数 userip 读调用上下文的 CLIENTIP。
 * 云函数未部署 / 调用失败 → 返回空字符串（不阻断登录记录，仅打一次日志）
 */
let _ipFailLogged = false
function fetchLoginIp() {
  return new Promise((resolve) => {
    wx.cloud.callFunction({ name: 'userip' })
      .then((res) => {
        const r = res && res.result
        if (!r || !r.ip) _ipFailLogged = false
        resolve((r && r.ip) || '')
      })
      .catch((e) => {
        if (!_ipFailLogged) {
          _ipFailLogged = true
        }
        resolve('')
      })
  })
}

/** 用户进入小程序：在**该用户的原登录文档**（ulog-昵称）上追加本次登录记录。
 * 文档结构：基本信息 + sessions 数组（[{ loginAt, exitAt }]，每次登录追加一项，退出时回写对应 exitAt）。
 * 流程：先判断 docId 文档是否存在（get 不存在报 -502004 / not exist）→ 不存在先生成空文档 →
 * 再 get / update 追加本次登录时间；集合不存在 / 云端不可用 / 权限不足时仅打日志，不阻断进入 */
async function userLogin(profile, location) {
  if (!ready() || !profile || !profile.nickname) return
  const nick = String(profile.nickname || '').trim()
  const docId = userSessionDocId(nick)
  const loginAt = Date.now()
  const loginLat = location && isFinite(Number(location.latitude)) ? Number(location.latitude) : 0
  const loginLng = location && isFinite(Number(location.longitude)) ? Number(location.longitude) : 0
  _userDocId = docId
  _userSessionIdx = -1

  // 0) 获取登录者公网 IP（云函数 userip；失败留空，不阻断登录记录）
  const ip = await fetchLoginIp()

  // 1) 先判断登录文档是否存在：get 不存在（-502004 / not exist）→ 置 exists = false
  let sessions = []
  let exists = true
  try {
    const res = await db().collection('user').doc(docId).get()
    sessions = (res && res.data && res.data.sessions) || []
  } catch (e) {
    if (isDocNotFound(e)) {
      // 文档不存在 → 后面先生成空文档
      exists = false
    } else {
      // 网络 / 权限等其他错误：不写入登录记录，仅打日志
      _userDocId = null
      return
    }
  }

  try {
    if (!exists) {
      // 2) 文档不存在 → 先生成空文档（基本信息 + 空 sessions 数组，登录记录随后追加）
      await db()
        .collection('user')
        .doc(docId)
        .set({
          data: {
            type: 'login',
            nickname: nick,
            city: String(profile.city || '').trim() || currentCityName(),
            avatar: profile.avatar || '',
            gender: profile.gender || '',
            intro: profile.intro || '',
            guest: !!profile.guest,
            createdAt: loginAt,
            updatedAt: loginAt,
            firstLoginAt: loginAt,
            lastLoginLatitude: loginLat,
            lastLoginLongitude: loginLng,
            lastLoginAt: loginAt,
            sessions: []
          }
        })
      _userSessionIdx = 0
    } else {
      // 原文档已存在：本次会话追加后的下标（退出时按它回写 exitAt）
      _userSessionIdx = sessions.length
    }

    // 3) 在原登录文档追加本次登录时间
    await db()
      .collection('user')
      .doc(docId)
      .update({
        data: {
          updatedAt: loginAt,
          city: String(profile.city || '').trim() || currentCityName(),
          firstLoginAt: exists && sessions.length
            ? (Number(sessions[0] && sessions[0].loginAt) || loginAt)
            : loginAt,
          lastIp: ip,
          lastLoginLatitude: loginLat,
          lastLoginLongitude: loginLng,
          lastLoginAt: loginAt,
          sessions: cmd().push([{
            loginAt: loginAt,
            exitAt: 0,
            ip: ip,
            latitude: loginLat,
            longitude: loginLng
          }])
        }
      })
    // 登录文档只是本机会话信息，不抬远端 rev / 不触发数据同步（避免无谓的全量读写）
  } catch (e) {
    _userDocId = null
    _userSessionIdx = -1
  }
}

/** 用户退出（退到后台 / 页面卸载）：在原登录文档的本次登录记录（sessions[本次下标]）上补写退出时间。
 * 不新建文档；下标未知时回退为补写最后一条未退出的记录 */
async function userLogout() {
  if (!ready() || !_userDocId) return
  const docId = _userDocId
  const idx = _userSessionIdx
  _userDocId = null
  _userSessionIdx = -1
  try {
    // 读原文档 → 回写本次会话的 exitAt → 整体更新 sessions（避免数组下标点号路径的兼容问题）
    const res = await db().collection('user').doc(docId).get()
    const sessions = (res && res.data && res.data.sessions) || []
    if (idx >= 0 && sessions[idx]) {
      sessions[idx].exitAt = Date.now()
    } else {
      // 兜底：补写最后一条还没退出时间的记录
      for (let i = sessions.length - 1; i >= 0; i--) {
        if (sessions[i] && !sessions[i].exitAt) {
          sessions[i].exitAt = Date.now()
          break
        }
      }
    }
    await db()
      .collection('user')
      .doc(docId)
      .update({ data: { sessions: sessions, updatedAt: Date.now() } })
    // 退出时间只写本机登录文档，不抬远端 rev / 不触发数据同步
  } catch (e) {
  }
}

/* ---------------- 留言 ---------------- */

async function pushMsg(msg) {
  if (!ready() || !msg || !msg.id) return false
  try {
    const data = await uploadRowMedia(msg)
    data.city = String(msg.city || '').trim() || currentCityName()
    data.cloudSynced = true
    await db().collection(cityTable('messages', data.city)).doc(msg.id).set({ data })
    // 同步过程内部不再 markDirty / 抬远端 rev（理由同 pushRecord）
    return true
  } catch (e) {
    return false
  }
}

/** 拉取云端全部留言；失败返回 null（与记录一致，避免误判远端为空） */
async function pullMsgs() {
  if (!ready()) return null
  return pullAll(cityTable('messages', currentCityName()))
}

/** 标记云端留言无效（历史数据保留，不删除） */
async function invalidateMsg(id, city) {
  if (!ready() || !id) return false
  try {
    await db()
      .collection(cityTable('messages', city || currentCityName()))
      .doc(id)
      .update({ data: { isHistory: true, invalidAt: Date.now() } })
    // 同步过程内部不再 markDirty / 抬远端 rev（理由同 pushRecord）
    return true
  } catch (e) {
    return false
  }
}

/** 按搭子记录 id 批量标记关联留言无效（仅创建者自己的留言有权限） */
async function invalidateMsgsByBuddy(buddyId, city) {
  if (!ready() || !buddyId) return false
  try {
    await db()
      .collection(cityTable('messages', city || currentCityName()))
      .where({ buddyId })
      .update({ data: { isHistory: true, invalidAt: Date.now() } })
    markDirty()
    return true
  } catch (e) {
    return false
  }
}

/* ---------------- 待删除队列与合并 ---------------- */

function readStorage(key, fallback) {
  try {
    return wx.getStorageSync(key)
  } catch (e) {
    return fallback
  }
}

function writeStorage(key, value) {
  try {
    wx.setStorageSync(key, value)
  } catch (e) {
    /* 忽略 */
  }
}

/** 地址是否为空 / null / 未填写地址 */
function missingVenueAddress(address) {
  const raw = String(address == null ? '' : address).trim()
  return !raw || /^(null|未填写地址|暂无地址|批量导入)$/i.test(raw)
}

/** 坐标 → 最近 POI 地址 */
function geocodePoiAddress(point) {
  return new Promise((resolve) => {
    if (!LBS_KEY || !point || point.latitude == null || point.longitude == null) {
      resolve('')
      return
    }
    wx.request({
      url: 'https://apis.map.qq.com/ws/geocoder/v1/',
      data: {
        location: point.latitude + ',' + point.longitude,
        key: LBS_KEY,
        get_poi: 1
      },
      timeout: 5000,
      success: (res) => {
        const body = res && res.data ? res.data : {}
        if (body.status !== 0) {
          resolve('')
          return
        }
        const result = body.result || {}
        const poi = (result.pois || [])[0] || {}
        resolve(
          String(
            poi.address || poi.title || poi.name ||
              (result.formatted_addresses && result.formatted_addresses.recommend) ||
              result.address || ''
          ).trim()
        )
      },
      fail: () => resolve('')
    })
  })
}

/** 同步拉取到的场馆地址缺失时，用最近 POI 回填本地与云端 */
async function backfillRemoteAddresses(remote) {
  if (!Array.isArray(remote)) return 0
  const done = readStorage(ADDR_BACKFILL_KEY, {}) || {}
  const targets = remote.filter((d) => {
    if (!d || (d.category !== 'free' && d.category !== 'training')) return false
    if (done[d.id] || !missingVenueAddress(d.address)) return false
    const lat = Number(d.latitude)
    const lng = Number(d.longitude)
    return isFinite(lat) && isFinite(lng)
  })
  if (!targets.length) return 0
  let filled = 0
  for (let i = 0; i < targets.length; i += 10) {
    await Promise.all(
      targets.slice(i, i + 10).map(async (doc) => {
        const address = await geocodePoiAddress({
          latitude: Number(doc.latitude),
          longitude: Number(doc.longitude)
        })
        if (!address) return
        doc.address = address
        let updated = false
        try {
          await db().collection(recordCollection(doc.category, doc.city)).doc(doc.id).update({
            data: { address, updatedAt: Date.now() }
          })
          updated = true
        } catch (e) {
        }
        if (!updated) {
          const res = await callAdmin('updateVenueAddress', {
            id: doc.id,
            category: doc.category,
            address
          }).catch(() => null)
          if (res && res.ok) {
            updated = true
          } 
        }
        // 只有云端写入成功才标记完成，失败时下次同步继续重试
        if (updated) {
          done[doc.id] = true
          filled++
        }
      })
    )
  }
  writeStorage(ADDR_BACKFILL_KEY, done)
  return filled
}

/** 本地删除记录：加入待标记无效队列，下次同步时在云端打 isHistory 标记
 * 队列项带 category，确保本地行已删除后仍能定位到对应的云端集合；兼容旧版纯 id 队列项 */
function markRecordInvalid(id, category, city) {
  if (!id) return
  const cat = category || recordCategory({ id })
  const list = readStorage(PENDING_INVALIDS, []) || []
  const exists = list.some((x) => (typeof x === 'string' ? x : x && x.id) === id)
  if (!exists) list.push({ id, category: cat, city: city || currentCityName() })
  writeStorage(PENDING_INVALIDS, list)
  markDirty()
}

function markMsgInvalid(id, city) {
  if (!id) return
  const list = readStorage(PENDING_MSG_INVALIDS, []) || []
  const exists = list.some((x) => (typeof x === 'string' ? x : x && x.id) === id)
  if (!exists) list.push({ id, city: city || currentCityName() })
  writeStorage(PENDING_MSG_INVALIDS, list)
  markDirty()
}

/** 判断本地行与云端文档内容是否一致（忽略同步标记 / openid / 元信息），一致则跳过写入 */
function contentEq(local, remote) {
  const strip = (o) => {
    const c = Object.assign({}, o)
    delete c.cloudSynced
    delete c._openid
    delete c.id
    if (c.category !== 'buddy') {
      // 明细字段必须参与比较：否则只改 desc/images/video 而 venueCode 没变时，
      // 云端变化会被误判为相同，其他客户端永远拿不到更新。
      VENUE_CODE_FIELDS.forEach((key) => { delete c[key] })
      c.venueCode = c.venueCode || encodeVenueCode(c)
    }
    return JSON.stringify(c)
  }
  return strip(local) === strip(remote)
}

function emptySyncOut() {
  return {
    pushed: 0,
    pushFailed: 0,
    pulled: 0,
    msgsPulled: 0,
    venueInfoPulled: 0,
    removed: 0,
    invalidated: 0,
    addressFilled: 0,
    fullyPulled: false,
    notified: false
  }
}

function mergeSyncOut(out, src) {
  if (!src) return
  ;['pushed', 'pushFailed', 'pulled', 'msgsPulled', 'venueInfoPulled', 'removed', 'invalidated', 'addressFilled']
    .forEach((key) => { out[key] += Number(src[key]) || 0 })
  out.fullyPulled = out.fullyPulled || src.fullyPulled === true
  if (src.notified) out.notified = true
}

async function waitForSync() {
  // 已有同步在跑时等待其结束，避免管理员保存后的这次 syncAll 被直接跳过
  for (let i = 0; i < 20 && _syncing; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return !_syncing
}

/**
 * 首次进入：全量同步云端并缓存到 wx.storage，成功后把 cloud_first_sync 置 0；
 * 之后各业务调用的 syncAll() 只推送本地未同步数据（不扫描全表），
 * 远端变化由 30 秒轮询 sync_flags 后按 id 增量拉取；forceFull 用于远端标志声明为 full 的兜底。
 */
async function syncAll(options) {
  const out = emptySyncOut()
  if (!ready()) return out
  const syncCity = currentCityName()
  const cityChanged = String(readStorage(LAST_CITY_KEY, '') || '') !== syncCity
  const full = !!(options && options.forceFull) || firstSyncNeeded() || cityChanged
  if (!(await waitForSync())) return out
  if (_pushTimer) {
    clearTimeout(_pushTimer)
    _pushTimer = null
  }
  _syncing = true
  try {
    const startedAt = Date.now()
    const hadDirty = isDirty()
    let changes = null
    let remoteReady = true
    const forceAdminFull = _forceNextFull
    _forceNextFull = false
    if (full || forceAdminFull) {
      // 首次同步 / 管理端直接写云端后：推送本地新增 + 拉取云端合并
      changes = await doSyncAll(out)
    } else {
      // 常规运行：只推送本地变化，避免每次保存都分页拉 6 个集合
      changes = await pushLocalChanges(out, takeChangeHints())
      // 本地有写入时才看远端标志：先消化已有变化，避免抬 rev 后跳过中间版本
      if (hadDirty || hasChanges(changes) || out.pushed > 0 || out.invalidated > 0) {
        const last = Number(readStorage(LAST_REV_KEY, 0)) || 0
        const remote = await getRemoteSyncInfo()
        if (remote.rev >= 0 && remote.rev > last) {
          if (remote.scope === 'full') {
            changes = await doSyncAll(out)
          } else {
            const pullOut = emptySyncOut()
            remoteReady = await applyRemoteChanges(remote.changes, remote.rev, pullOut)
            mergeSyncOut(out, pullOut)
          }
        }
      }
    }
    // 只有成功写入云端的变化才写进 sync_flags；失败项仍保留在本地队列里重试
    const wrote = hasChanges(changes) || out.pushed > 0 || out.invalidated > 0
    let bumped = true
    if (wrote) {
      bumped = await bumpRemoteRev(changes)
    } else if (hadDirty) {
      // 来源不明的变化（老版本写入等）→ 通知其他端做一次全量同步
      bumped = await bumpRemoteRev(null)
    }
    if (bumped && (wrote || hadDirty || full || forceAdminFull)) {
      const rev = await getRemoteRev()
      if (rev >= 0) writeStorage(LAST_REV_KEY, rev)
    }
    if (out.pushFailed > 0 || !remoteReady || !bumped) {
      _failStreak++
      _retryNotBefore = Date.now() + Math.min(_failStreak * 60000, 300000)
    } else {
      const keptDirty = !clearDirtyIfUnchanged(startedAt)
      if (!keptDirty && full && out.fullyPulled === true) markFirstSyncDone()
      if (full && out.fullyPulled === true) writeStorage(LAST_CITY_KEY, syncCity)
      _failStreak = 0
      _retryNotBefore = 0
    }
    if (!out.notified && _onSynced && (out.pulled || out.msgsPulled || out.venueInfoPulled || out.removed)) {
      out.notified = true
      try {
        _onSynced(out)
      } catch (e) {
        /* 页面回调异常不阻断同步 */
      }
    }
  } catch (e) {
    _failStreak++
    _retryNotBefore = Date.now() + Math.min(_failStreak * 60000, 300000)
    // 异常时不清标志位，退避后由 30 秒监测自动重试
  } finally {
    _syncing = false
  }
  return out
}

/** 注册同步完成回调：云端拉取 / 删除变化后通知页面刷新（多客户端数据一致性） */
function onSynced(cb) {
  _onSynced = typeof cb === 'function' ? cb : null
}

/** 推送失败的行回退 cloudSynced 标记（多端删除同步时避免被误判为远端已删除） */
function resetCloudSynced(id) {
  if (!id) return
  for (const key of TABLE_KEYS) {
    const rows = readStorage(key, [])
    if (!Array.isArray(rows)) continue
    const idx = rows.findIndex((r) => r && r.id === id)
    if (idx >= 0) {
      rows[idx] = Object.assign({}, rows[idx], { cloudSynced: false })
      writeStorage(key, rows)
      return
    }
  }
}

const CAT_BY_TABLE_KEY = { table_free: 'free', table_training: 'training', table_buddy: 'buddy' }

function addChange(changes, key, value) {
  if (!changes[key]) changes[key] = []
  const mark = typeof value === 'string' ? value : value.id + '|' + (value.category || '')
  const exists = changes[key].some((v) => (typeof v === 'string' ? v : v.id + '|' + (v.category || '')) === mark)
  if (!exists) changes[key].push(value)
}

/** 推送本地未同步数据 + 处理待删除队列；返回本次变化 id（供 sync_flags 做增量通知） */
async function pushLocalChanges(out, hints) {
  const changes = normalizeChanges(hints)
  const pushTasks = []

  // 1. 推送本地未同步过的记录（三张表）；等待全部推送完成，失败回退标记
  TABLE_KEYS.forEach((key) => {
    const rows = readStorage(key, [])
    if (!Array.isArray(rows)) return
    // hot.zip 生成的搭子属于本地静态数据，不推送到云端
    const unsynced = rows.filter(
      (r) => r && r.id && !r.cloudSynced && !r.fromHot && String(r.id).indexOf('hot-') !== 0
    )
    if (!unsynced.length) return
    out.pushed += unsynced.length
    // 标记后再推（异步）：避免重复推送（hot 静态搭子不参与标记与推送）
    const marked = rows.map((r) =>
      r && !r.cloudSynced && r.id && !r.fromHot && String(r.id).indexOf('hot-') !== 0
        ? Object.assign({}, r, { cloudSynced: true })
        : r
    )
    writeStorage(key, marked)
    unsynced.forEach((r) => {
      pushTasks.push(
        pushRecord(marked.find((x) => x.id === r.id)).then((ok) => {
          if (!ok) {
            resetCloudSynced(r.id)
            out.pushFailed++
            return
          }
          addChange(changes, 'records', { id: r.id, category: r.category || CAT_BY_TABLE_KEY[key] || '' })
        })
      )
    })
  })

  // 2. 推送本地未同步的留言；失败回退标记
  const msgs = readStorage(MSG_KEY, [])
  if (Array.isArray(msgs)) {
    const unsyncedMsgs = msgs.filter((m) => m && m.id && !m.cloudSynced)
    if (unsyncedMsgs.length) {
      const markedMsgs = msgs.map((m) => (m && !m.cloudSynced && m.id ? Object.assign({}, m, { cloudSynced: true }) : m))
      writeStorage(MSG_KEY, markedMsgs)
      unsyncedMsgs.forEach((m) => {
        pushTasks.push(
          pushMsg(markedMsgs.find((x) => x.id === m.id)).then((ok) => {
            if (!ok) {
              resetMsgSynced(m.id)
              out.pushFailed++
              return
            }
            addChange(changes, 'messages', m.id)
          })
        )
      })
    }
  }
  // 2b. 推送场馆补充表单（用户提交）与正式覆盖（管理员审核）
  venueInfo.supplements().filter((s) => s && s.id && !s.cloudSynced).forEach((s) => {
    const id = s.id
    const marked = Object.assign({}, s, { cloudSynced: true })
    venueInfo.markSupplementSynced(id, true)
    out.pushed++
    pushTasks.push(
      pushSupplement(marked).then((ok) => {
        if (!ok) {
          resetSupplementSynced(id)
          out.pushFailed++
          return
        }
        addChange(changes, 'supplements', id)
      })
    )
  })
  Object.keys(venueInfo.details()).forEach((id) => {
    const d = venueInfo.detailOf(id)
    if (!d || d.cloudSynced) return
    venueInfo.saveDetail(id, { cloudSynced: true })
    out.pushed++
    pushTasks.push(
      pushVenueDetail(id).then((ok) => {
        if (!ok) {
          resetDetailSynced(id)
          out.pushFailed++
          return
        }
        addChange(changes, 'details', id)
      })
    )
  })
  // 等待推送全部结束（成功 / 失败都继续后续步骤）
  await Promise.all(pushTasks)

  // 3. 处理待标记无效队列：云端打 isHistory 标记（不删除）；失败保留待下次重试
  const invIds = readStorage(PENDING_INVALIDS, [])
  if (invIds.length) {
    const rest = []
    for (const item of invIds) {
      const id = typeof item === 'string' ? item : item && item.id
      const cat = typeof item === 'string' ? recordCategory({ id }) : item && item.category
      const city = typeof item === 'string' ? '' : (item && item.city) || ''
      if (await invalidateRecord(id, cat, city)) {
        out.invalidated++
        addChange(changes, 'removedRecords', { id, category: cat || '' })
      } else rest.push(item)
    }
    writeStorage(PENDING_INVALIDS, rest)
  }
  const invMsgIds = readStorage(PENDING_MSG_INVALIDS, [])
  if (invMsgIds.length) {
    const restMsgs = []
    for (const item of invMsgIds) {
      const id = typeof item === 'string' ? item : item && item.id
      const city = typeof item === 'string' ? '' : (item && item.city) || ''
      if (await invalidateMsg(id, city)) {
        out.invalidated++
        addChange(changes, 'removedMessages', id)
      } else restMsgs.push(item)
    }
    writeStorage(PENDING_MSG_INVALIDS, restMsgs)
  }

  return normalizeChanges(changes)
}

async function doSyncAll(out) {
  const localChanges = await pushLocalChanges(out, takeChangeHints())

  // 4. 拉取云端记录合并到本地（多端一致：云端为准）
  //  - 远端标记 isHistory / 已物理删除 → 本地同步移除（其他端的删除在本机生效）
  //  - 远端有效记录：按 id 与内容去重合并；新增只收有效数据（历史 / 过期不进本机）
  //  - 拉取失败（网络）→ 跳过合并，本地数据保留
  //  - 拉取成功但远端为空（如云端数据被清空）→ 以云端为准：本地已同步记录全部移除
  // 记录与留言互不依赖：并发拉取，省掉一段串行网络往返
  const remoteMsgsPromise = pullMsgs()
  const remoteVenueInfoPromise = pullVenueInfo()
  const remote = await pullRecords()
  if (!remote) {
    return localChanges
  }
  // 场馆地址为空 / null / 未填写地址：用该坐标最近 POI 回填，并写回云端
  out.addressFilled = await backfillRemoteAddresses(remote)
  const remoteMap = {}
  remote.forEach((d) => {
    remoteMap[d.id] = d
  })
  const tableRows = {}
  TABLE_KEYS.forEach((key) => {
    const rows = readStorage(key, [])
    tableRows[key] = Array.isArray(rows) ? rows : []
  })
  const dirtyKeys = {}

  // 4a. 跨端删除同步：本地已同步的行，远端已标记历史或已物理删除 → 本地移除
  //     超级管理员客户端：服务器端数据为空（如刚清空重建分表）时不因远端缺失删除本地 storage
  const keepLocalOnMissing = isSuperAdminClient()
  TABLE_KEYS.forEach((key) => {
    const rows = tableRows[key]
    const kept = rows.filter((r) => {
      if (!r || !r.id || !r.cloudSynced) return true // 本地新增未推送成功 / 内置示例：保留
      const d = remoteMap[r.id]
      if (d && d.isHistory === true) return false // 其他端标记历史 → 本机同步移除
      if (!d) return keepLocalOnMissing // 远端缺失：超管客户端保留本地；其他端同步移除
      return true
    })
    if (kept.length !== rows.length) {
      out.removed += rows.length - kept.length
      tableRows[key] = kept
      dirtyKeys[key] = true
    }
  })

  // 4b. 合并远端有效记录
  const keyByCat = { free: 'table_free', training: 'table_training', buddy: 'table_buddy' }
  remote.forEach((doc) => {
    if (!isValidDoc(doc)) return // 历史 / 过期：不进本机（上面已同步移除本地已有行）
    let found = null
    let idx = -1
    for (const key of TABLE_KEYS) {
      const rows = tableRows[key]
      idx = rows.findIndex((r) => r && r.id === doc.id)
      if (idx >= 0) {
        found = key
        break
      }
    }
    const localRow = found ? tableRows[found][idx] : null
    let row = Object.assign({}, doc, { cloudSynced: true })
    if (doc.category !== 'buddy' && doc.venueCode) {
      const decoded = decodeVenueCode(doc.venueCode, localRow || doc)
      if (decoded) {
        // 保留云端所有字段（含 desc / images / video / voice），再叠加 code 解码出的条件字段；
        // media 是旧的派生字段：清空它，避免 images 删除后旧媒体被回退读取。
        row = Object.assign({}, doc, decoded, { media: [], cloudSynced: true })
      }
    }
    delete row._openid
    const targetKey = keyByCat[doc.category] || 'table_buddy'
    if (found) {
      // 旧数据曾按腾讯 category 落进 table_buddy：迁移到集合对应的表，
      // 否则会被「清除超过 2 小时的搭子」当成过期搭子清掉
      if (found !== targetKey) {
        tableRows[found].splice(idx, 1)
        tableRows[targetKey].push(row)
        dirtyKeys[found] = true
        dirtyKeys[targetKey] = true
        out.pulled++
      } else if (!tableRows[found][idx].cloudSynced && !contentEq(tableRows[found][idx], doc)) {
        // 本地刚修改、尚未推云成功：不能被旧云端内容覆盖
      } else if (!contentEq(tableRows[found][idx], doc)) {
        // 本地已有该 id：内容一致 → 跳过（避免重复写入与页面重建）
        tableRows[found][idx] = row
        dirtyKeys[found] = true
        out.pulled++
      }
    } else {
      // 远端有、本地没有：按集合对应的分类落到本地缓存
      tableRows[targetKey].push(row)
      dirtyKeys[targetKey] = true
      out.pulled++
    }
  })
  Object.keys(dirtyKeys).forEach((key) => writeStorage(key, tableRows[key]))
  // 云端合并直接写表 storage（绕过 table.js 写函数）→ 失效 allVenues 缓存，
  // 否则「附近搭子」页签的定时器会一直用合并前的旧数据渲染
  if (Object.keys(dirtyKeys).length) tableMod.invalidateCache()

  // 5. 拉取云端留言合并到本地（按 id 与内容去重，仅新增 / 变化的写入；跨端删除同步）
  //    拉取失败 → 跳过留言合并（本地数据保留）
  const remoteMsgs = await remoteMsgsPromise
  if (!remoteMsgs) {
    return localChanges
  }
  const local = readStorage(MSG_KEY, [])
  // 5a. 其他端标记历史 / 已物理删除的留言 → 本机同步移除
  //     超级管理员客户端：服务器端为空时不删除本地留言
  const keptMsgs = local.filter((m) => {
    if (!m || !m.id || !m.cloudSynced) return true
    const d = remoteMsgs.find((x) => x.id === m.id)
    if (d && d.isHistory === true) return false
    if (!d) return keepLocalOnMissing
    return true
  })
  if (keptMsgs.length !== local.length) {
    out.removed += local.length - keptMsgs.length
    writeStorage(MSG_KEY, keptMsgs)
    local.length = 0
    keptMsgs.forEach((m) => local.push(m))
  }
  if (remoteMsgs.length) {
    const map = {}
    local.forEach((m) => {
      if (m && m.id) map[m.id] = m
    })
    let msgDirty = false
    remoteMsgs.forEach((m) => {
      if (!isValidDoc(m)) return
      if (!map[m.id]) {
        const c = Object.assign({}, m, { cloudSynced: true })
        delete c._openid
        local.push(c)
        map[m.id] = c
        out.msgsPulled++
        msgDirty = true
      } else if (!contentEq(map[m.id], m)) {
        // 远端内容更新（如本人改密码外的字段变化）→ 以云端为准覆盖
        const i = local.findIndex((x) => x && x.id === m.id)
        if (i >= 0) {
          local[i] = Object.assign({}, m, { cloudSynced: true })
          delete local[i]._openid
          msgDirty = true
        }
      }
    })
    if (msgDirty) writeStorage(MSG_KEY, local)
  }

  // 6. 拉取场馆补充表单 / 正式覆盖：跨端一致，审核状态以云端为准
  const remoteVenueInfo = await remoteVenueInfoPromise
  if (remoteVenueInfo) {
    const localSupps = venueInfo.supplements()
    let suppDirty = false
    remoteVenueInfo.supplements.forEach((doc) => {
      const row = Object.assign({}, doc, { id: doc.id || doc._id, cloudSynced: true })
      delete row._openid
      const idx = localSupps.findIndex((s) => s && s.id === row.id)
      if (idx < 0) {
        localSupps.push(row)
        suppDirty = true
        out.venueInfoPulled++
      } else if (!contentEq(localSupps[idx], row)) {
        localSupps[idx] = row
        suppDirty = true
        out.venueInfoPulled++
      }
    })
    if (suppDirty) {
      // 批量结果直接落 storage（addSupplement 只用于单条）
      try {
        wx.setStorageSync(venueInfo.SUPPLEMENT_KEY, localSupps)
      } catch (e) {
        /* 忽略 */
      }
    }
    const localDetails = venueInfo.details()
    let detailDirty = false
    remoteVenueInfo.details.forEach((doc) => {
      const id = doc.venueId || doc.id
      if (!id || venueInfo.isImportedId(id)) return
      const row = Object.assign({}, doc, { cloudSynced: true })
      delete row._openid
      delete row.id
      delete row._id
      if (!localDetails[id] || !contentEq(localDetails[id], row)) {
        localDetails[id] = row
        detailDirty = true
        out.venueInfoPulled++
      }
    })
    if (detailDirty) {
      try {
        wx.setStorageSync(venueInfo.DETAIL_KEY, localDetails)
      } catch (e) {
        /* 忽略 */
      }
    }
    out.fullyPulled = true
  }

  return localChanges
}

/* ---------------- 按变化 id 增量同步 ---------------- */

async function mapLimit(items, limit, mapper) {
  const result = new Array(items.length)
  let cursor = 0
  const size = Math.min(limit, items.length)
  if (!size) return result
  const workers = []
  for (let i = 0; i < size; i++) {
    workers.push((async () => {
      while (cursor < items.length) {
        const idx = cursor++
        result[idx] = await mapper(items[idx], idx)
      }
    })())
  }
  await Promise.all(workers)
  return result
}

async function fetchDocsByIds(collectionName, ids, toRow) {
  const list = (ids || []).map((id) => String(id || '')).filter(Boolean)
  const results = await mapLimit(list, FETCH_CONCURRENCY, async (id) => {
    try {
      const res = await db().collection(collectionName).doc(id).get()
      const d = res && res.data
      return { ok: true, doc: d ? (toRow ? toRow(d, id) : Object.assign({}, d, { id })) : null }
    } catch (e) {
      return isDocNotFound(e) ? { ok: true, doc: null } : { ok: false }
    }
  })
  const docs = []
  const missing = []
  let failed = 0
  results.forEach((r, i) => {
    if (!r || !r.ok) {
      failed++
    } else if (r.doc) {
      docs.push(r.doc)
    } else {
      missing.push(list[i])
    }
  })
  return { docs, missing, failed }
}

const RECORD_CATEGORIES = ['free', 'training', 'buddy']

/** 变化 id 对应的候选集合：显式分类、本地所在表、id 前缀都尝试；全都不命中才按删除处理 */
function recordCandidates(item, tableRows) {
  const id = String((typeof item === 'string' ? item : item && item.id) || '')
  const list = []
  let certain = false
  const add = (cat) => {
    if (RECORD_CATEGORIES.indexOf(cat) < 0 || list.indexOf(cat) >= 0) return
    list.push(cat)
    certain = true
  }
  const explicit = item && typeof item === 'object' ? String(item.category || '') : ''
  add(explicit)
  const hit = tableRows && findTableRow(tableRows, id)
  if (hit) {
    const local = tableRows[hit.key][hit.idx]
    add((local && String(local.category || '')) || CAT_BY_TABLE_KEY[hit.key])
  }
  const m = id.match(/^(?:u|imp)-(free|training|buddy)-/)
  if (m) add(m[1])
  if (!list.length) return { list: RECORD_CATEGORIES.slice(), certain: false }
  return { list, certain }
}

async function fetchRecordDocs(items, tableRows) {
  const list = (items || []).filter(Boolean)
  const results = await mapLimit(list, FETCH_CONCURRENCY, async (item) => {
    const id = String((typeof item === 'string' ? item : item && item.id) || '')
    if (!id) return { ok: false }
    const candidates = recordCandidates(item, tableRows)
    for (const cat of candidates.list) {
      try {
        const res = await db().collection(recordCollection(cat)).doc(id).get()
        const d = res && res.data
        return { ok: true, doc: d ? Object.assign({}, d, { id, category: cat }) : null }
      } catch (e) {
        if (isDocNotFound(e)) continue
        return { ok: false }
      }
    }
    return candidates.certain ? { ok: true, doc: null } : { ok: true, uncertain: true }
  })
  const docs = []
  const missing = []
  const uncertain = []
  let failed = 0
  results.forEach((r, i) => {
    const id = typeof list[i] === 'string' ? list[i] : list[i] && list[i].id
    if (!r || !r.ok) failed++
    else if (r.doc) docs.push(r.doc)
    else if (r.uncertain) uncertain.push(id)
    else if (id) missing.push(id)
  })
  return { docs, missing, uncertain, failed }
}

function tableRowsSnapshot() {
  const rows = {}
  TABLE_KEYS.forEach((key) => {
    const v = readStorage(key, [])
    rows[key] = Array.isArray(v) ? v : []
  })
  return rows
}

function findTableRow(tableRows, id) {
  for (const key of TABLE_KEYS) {
    const idx = tableRows[key].findIndex((r) => r && r.id === id)
    if (idx >= 0) return { key, idx }
  }
  return null
}

function removeTableIds(tableRows, ids, out, dirtyKeys) {
  ;(ids || []).forEach((item) => {
    const id = typeof item === 'string' ? item : item && item.id
    if (!id) return
    const hit = findTableRow(tableRows, id)
    if (!hit) return
    const local = tableRows[hit.key][hit.idx]
    if (local && local.cloudSynced === false) return // 本地新增 / 修改尚未推云，不能被远端变化覆盖删除
    tableRows[hit.key].splice(hit.idx, 1)
    dirtyKeys[hit.key] = true
    out.removed++
  })
}

function upsertRemoteRecord(tableRows, doc, out, dirtyKeys) {
  if (!doc || !doc.id) return
  const id = doc.id
  if (!isValidDoc(doc)) {
    removeTableIds(tableRows, [id], out, dirtyKeys)
    return
  }
  const hit = findTableRow(tableRows, id)
  const localRow = hit ? tableRows[hit.key][hit.idx] : null
  let row = Object.assign({}, doc, { cloudSynced: true })
  if (doc.category !== 'buddy' && doc.venueCode) {
    const decoded = decodeVenueCode(doc.venueCode, localRow || doc)
    if (decoded) row = Object.assign({}, doc, decoded, { media: [], cloudSynced: true })
  }
  delete row._openid
  const keyByCat = { free: 'table_free', training: 'table_training', buddy: 'table_buddy' }
  const targetKey = keyByCat[doc.category] || 'table_buddy'
  if (!hit) {
    tableRows[targetKey].push(row)
    dirtyKeys[targetKey] = true
    out.pulled++
    return
  }
  if (hit.key !== targetKey) {
    tableRows[hit.key].splice(hit.idx, 1)
    tableRows[targetKey].push(row)
    dirtyKeys[hit.key] = true
    dirtyKeys[targetKey] = true
    out.pulled++
    return
  }
  if (localRow && !localRow.cloudSynced && !contentEq(localRow, doc)) return
  if (!localRow || !contentEq(localRow, doc)) {
    tableRows[hit.key][hit.idx] = row
    dirtyKeys[hit.key] = true
    out.pulled++
  }
}

function flushTableRows(tableRows, dirtyKeys) {
  const keys = Object.keys(dirtyKeys)
  if (!keys.length) return
  keys.forEach((key) => writeStorage(key, tableRows[key]))
  tableMod.invalidateCache()
}

function mergeRemoteRecords(docs, removed, out, tableRows) {
  const rows = tableRows || tableRowsSnapshot()
  const dirtyKeys = {}
  removeTableIds(rows, removed, out, dirtyKeys)
  ;(docs || []).forEach((doc) => upsertRemoteRecord(rows, doc, out, dirtyKeys))
  flushTableRows(rows, dirtyKeys)
}

function mergeRemoteMessages(docs, removedIds, out) {
  let local = readStorage(MSG_KEY, [])
  local = Array.isArray(local) ? local : []
  const removeSet = {}
  ;(removedIds || []).forEach((id) => {
    if (id) removeSet[String(id)] = true
  })
  let dirty = false
  if (Object.keys(removeSet).length) {
    const kept = local.filter((m) => !m || !m.id || !removeSet[m.id])
    if (kept.length !== local.length) {
      out.removed += local.length - kept.length
      local = kept
      dirty = true
    }
  }
  ;(docs || []).forEach((m) => {
    if (!m || !m.id) return
    const idx = local.findIndex((x) => x && x.id === m.id)
    if (!isValidDoc(m)) {
      if (idx >= 0) {
        local.splice(idx, 1)
        out.removed++
        dirty = true
      }
      return
    }
    const row = Object.assign({}, m, { cloudSynced: true })
    delete row._openid
    if (idx < 0) {
      local.push(row)
      out.msgsPulled++
      dirty = true
    } else if (!contentEq(local[idx], m)) {
      local[idx] = row
      out.msgsPulled++
      dirty = true
    }
  })
  if (dirty) writeStorage(MSG_KEY, local)
}

function mergeRemoteVenueInfo(suppDocs, detailDocs, removedSupp, removedDetail, out) {
  const supps = venueInfo.supplements()
  const suppRemoveSet = {}
  ;(removedSupp || []).forEach((id) => {
    if (id) suppRemoveSet[String(id)] = true
  })
  let suppDirty = false
  for (let i = supps.length - 1; i >= 0; i--) {
    if (supps[i] && suppRemoveSet[supps[i].id]) {
      supps.splice(i, 1)
      out.removed++
      suppDirty = true
    }
  }
  ;(suppDocs || []).forEach((doc) => {
    if (!doc) return
    const row = Object.assign({}, doc, { id: doc.id || doc._id, cloudSynced: true })
    delete row._openid
    if (!row.id) return
    if (!isValidDoc(doc)) {
      const idx = supps.findIndex((s) => s && s.id === row.id)
      if (idx >= 0) {
        supps.splice(idx, 1)
        out.removed++
        suppDirty = true
      }
      return
    }
    const idx = supps.findIndex((s) => s && s.id === row.id)
    if (idx < 0) {
      supps.push(row)
      out.venueInfoPulled++
      suppDirty = true
    } else if (!contentEq(supps[idx], row)) {
      supps[idx] = row
      out.venueInfoPulled++
      suppDirty = true
    }
  })
  if (suppDirty) {
    try {
      wx.setStorageSync(venueInfo.SUPPLEMENT_KEY, supps)
    } catch (e) { /* 忽略 */ }
  }

  const details = venueInfo.details()
  let detailDirty = false
  ;(removedDetail || []).forEach((id) => {
    if (id && details[id]) {
      delete details[id]
      out.removed++
      detailDirty = true
    }
  })
  ;(detailDocs || []).forEach((doc) => {
    if (!doc) return
    const id = doc.venueId || doc.id
    if (!id || venueInfo.isImportedId(id)) return
    if (!isValidDoc(doc)) {
      if (details[id]) {
        delete details[id]
        out.removed++
        detailDirty = true
      }
      return
    }
    const row = Object.assign({}, doc, { cloudSynced: true })
    delete row._openid
    delete row.id
    delete row._id
    if (!details[id] || !contentEq(details[id], row)) {
      details[id] = row
      out.venueInfoPulled++
      detailDirty = true
    }
  })
  if (detailDirty) {
    try {
      wx.setStorageSync(venueInfo.DETAIL_KEY, details)
    } catch (e) { /* 忽略 */ }
  }
}

/** 按 sync_flags.changes 拉取变化文档并更新本地 storage；任一关键 id 网络失败则不推进 rev，下轮重试 */
async function applyRemoteChanges(changes, rev, out) {
  const tableRows = tableRowsSnapshot()
  const city = currentCityName()
  const [records, msgs, supps, details] = await Promise.all([
    fetchRecordDocs(changes.records, tableRows),
    fetchDocsByIds(cityTable('messages', city), changes.messages),
    fetchDocsByIds(cityTable(COL_VENUE_SUPPLEMENTS, city), changes.supplements),
    fetchDocsByIds(cityTable(COL_VENUE_DETAILS, city), changes.details, (d, id) => Object.assign({}, d, { id }))
  ])
  if (records.failed || msgs.failed || supps.failed || details.failed) return false

  mergeRemoteRecords(
    records.docs,
    records.missing.concat(changes.removedRecords || []),
    out,
    tableRows
  )
  mergeRemoteMessages(
    msgs.docs,
    msgs.missing.concat(changes.removedMessages || []),
    out
  )
  mergeRemoteVenueInfo(
    supps.docs,
    details.docs,
    supps.missing.concat(changes.removedSupplements || []),
    details.missing.concat(changes.removedDetails || []),
    out
  )

  if (!out.notified && _onSynced && (out.pulled || out.msgsPulled || out.venueInfoPulled || out.removed)) {
    out.notified = true
    try {
      _onSynced(out)
    } catch (e) {
      /* 页面回调异常不阻断同步 */
    }
  }
  writeStorage(LAST_REV_KEY, rev)
  return true
}

/* ---------------- 后端管理（仅 admin） ---------------- */

/**
 * 管理员登录云端：校验密码（超级管理员缺省 123；普通管理员使用添加时设置的初始密码），
 * 通过后把当前用户 openid 记入 admin_config.openids 名单 —— 之后即可执行后端管理操作
 */
function adminLogin(password, name) {
  return new Promise((resolve) => {
    if (!ready()) {
      resolve({ ok: false, msg: '云开发未配置' })
      return
    }
    wx.cloud.callFunction({
      name: 'admin',
      data: { action: 'login', password, name: name || '' },
      success: (res) => resolve(res.result || { ok: false }),
      fail: (e) => {
        const err = (e && (e.errMsg || e.message)) || '未知错误'
        resolve({ ok: false, msg: '云函数调用失败：' + err })
      }
    })
  })
}

/** 修改云端管理员密码（超级管理员密码） */
function adminSetPassword(password) {
  return callAdmin('setPassword', { password })
}

/** 超级管理员：添加普通管理员账号（名称 + 初始密码 + 授权城市列表）到云端 */
function adminAddAccount(name, password, cities) {
  const list = Array.isArray(cities) ? cities : [String(cities || '').trim()].filter(Boolean)
  return callAdmin('addAdminAccount', { name, password, cities: list, city: list[0] || '' })
}

/** 超级管理员：标记删除普通管理员账号（云端同步） */
function adminDeleteAccount(name) {
  return callAdmin('deleteAdminAccount', { name: String(name || '').trim() })
}

/** 管理员把云端任意球场 / 场馆 / 搭子记录标记为历史数据（不删除）
 * category 决定操作哪张云端记录表；缺省时按 id 前缀推断 */
function adminMarkVenueInvalid(id, category) {
  return callAdmin('markVenueInvalid', { id, category: category || recordCategory({ id }) })
}

/** 管理员把云端任意搭子记录标记为历史数据（含关联留言标记，不删除） */
function adminMarkBuddyInvalid(id) {
  return callAdmin('markMsgsInvalidByBuddy', { buddyId: id }).then(() =>
    callAdmin('markVenueInvalid', { id, category: 'buddy' })
  )
}

/** 管理员把某条搭子关联的全部留言标记为历史数据（不删除） */
function adminMarkMsgsInvalidByBuddy(buddyId) {
  return callAdmin('markMsgsInvalidByBuddy', { buddyId })
}

/** 管理员把云端任意留言标记为历史数据（不删除） */
function adminMarkMsgInvalid(id) {
  return callAdmin('markMsgInvalid', { id })
}

/** 管理员把云端已过期数据标记为历史数据保留（不删除） */
function adminMarkExpired() {
  return callAdmin('markExpired', {})
}

/** 管理员查询历史数据统计（free / training / buddy / message） */
function adminHistoryStats() {
  return callAdmin('historyStats', {})
}

/**
 * 管理员每日统计报表：云端按用户数据逐日统计，追加写入 dating.log 并同步云端存储。
 * 每日最多记录一次；多日未记录时自动补齐缺失日期。不触发本地标脏 / 全量同步。
 */
function dailyStatsReport() {
  return new Promise((resolve) => {
    if (!ready()) {
      resolve({ ok: false, msg: '云开发未配置' })
      return
    }
    wx.cloud.callFunction({
      name: 'admin',
      data: { action: 'dailyStatsReport', city: currentCityName() },
      success: (res) => resolve((res && res.result) || { ok: false }),
      fail: (e) => {
        const err = (e && (e.errMsg || e.message)) || '未知错误'
        resolve({ ok: false, msg: '云函数调用失败：' + err })
      }
    })
  })
}

/** 管理员按分类一键删除历史数据：cat = free | training | buddy | message | all */
function adminDeleteHistory(cat) {
  return callAdmin('deleteHistory', { cat })
}

/** 管理员批量导入 / 更新云端球场场馆：records = [{ name, latitude, longitude, category }] */
function adminImportVenueRecords(records) {
  return callAdmin('importVenueRecords', { records })
}

/** 管理员数据备份：按所选分类导出 JSON 到云端 backup/，返回 fileID 与统计 */
function exportDataBackup(payload) {
  return callAdmin('exportDataBackup', payload)
}

/** 管理员登记上传到云端存储的 god.zip / hot.zip 文件信息（sync_flags/backup） */
function setBackupInfo(info) {
  return new Promise((resolve) => {
    if (!ready()) {
      resolve({ ok: false, msg: '云开发未配置' })
      return
    }
    wx.cloud.callFunction({
      name: 'admin',
      data: Object.assign({ action: 'setBackupInfo' }, info || {}),
      success: (res) => resolve((res && res.result) || { ok: false, msg: '云函数无返回' }),
      fail: (err) => resolve({ ok: false, msg: (err && (err.errMsg || err.message)) || '云函数调用失败' })
    })
  })
}

const ADMIN_DATA_ACTIONS = {
  updateVenueAddress: true,
  updateVenueRecord: true,
  markVenueInvalid: true,
  markMsgInvalid: true,
  markMsgsInvalidByBuddy: true,
  markUserInvalidByNick: true,
  deleteUserByNick: true,
  markExpired: true,
  deleteHistory: true,
  importVenueRecords: true
}

function callAdmin(action, data) {
  return new Promise((resolve) => {
    if (!ready()) {
      resolve({ ok: false, msg: '云开发未配置' })
      return
    }
    wx.cloud.callFunction({
      name: 'admin',
      data: Object.assign({ action, city: currentCityName() }, data || {}),
      success: (res) => {
        const result = res.result || { ok: false }
        // 管理端直接写云端：本地标脏并强制下一次全量拉回，兼容云函数未写 sync_flags 的情况
        if (result.ok) {
          markDirty()
          if (ADMIN_DATA_ACTIONS[action]) _forceNextFull = true
        }
        resolve(result)
      },
      fail: (e) => {
        const err = (e && (e.errMsg || e.message)) || '未知错误'
        resolve({ ok: false, msg: '云函数调用失败：' + err })
      }
    })
  })
}

/** 将补全后的场馆地址写入云端记录（仅允许写入缺失地址） */
function updateVenueAddress(id, category, address) {
  return callAdmin('updateVenueAddress', { id, category, address })
}

/** 管理员保存：直接写入正式云端场馆记录 */
function updateVenueRecord(id, category, patch) {
  return callAdmin('updateVenueRecord', { id, category, patch })
}

/**
 * 客户端从 god.zip 中匹配当前城市的文件生成 hotbuddy 后，把数据同步到云端搭子分表。
 * 仅当云端该城市搭子表为空时执行（清空数据表后的回填），分批调用 admin/syncHotBuddies 服务端写入。
 */
async function syncGodCityBuddies() {
  if (!ready()) return { ok: false, skipped: true, synced: 0 }
  const city = currentCityName()
  let rows = []
  try {
    rows = zipDataMod.cityGodBuddies(city)
  } catch (e) {
    rows = []
  }
  if (!rows || !rows.length) return { ok: true, skipped: true, synced: 0 }
  // 云端该城市搭子表已有数据：无需重复同步
  try {
    const probe = await db().collection(recordCollection('buddy', city)).limit(1).get()
    if (probe && probe.data && probe.data.length) {
      return { ok: true, skipped: true, synced: 0 }
    }
  } catch (e) {
    /* 集合不存在（刚被清空）→ 继续同步 */
  }
  let synced = 0
  let failed = 0
  const BATCH = 50
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH)
    const res = await new Promise((resolve) => {
      wx.cloud.callFunction({
        name: 'admin',
        data: { action: 'syncHotBuddies', city, rows: chunk },
        success: (r) => resolve((r && r.result) || { ok: false }),
        fail: () => resolve({ ok: false })
      })
    })
    if (res && res.ok) synced += Number(res.synced) || 0
    else failed += chunk.length
  }
  if (synced > 0) markDirty()
  return { ok: failed === 0, synced, failed }
}

/** 超管一键清空数据表：按城市代码分批删除已有城市分表并重建空表 */
function resetCityCollections(payload) {
  return new Promise((resolve) => {
    if (!ready()) {
      resolve({ ok: false, msg: '云开发未配置' })
      return
    }
    wx.cloud.callFunction({
      name: 'admin',
      data: Object.assign({ action: 'resetCityCollections', city: currentCityName() }, payload || {}),
      success: (res) => resolve((res && res.result) || { ok: false, msg: '云函数无返回' }),
      fail: (e) => {
        const err = (e && (e.errMsg || e.message)) || '未知错误'
        resolve({ ok: false, msg: '云函数调用失败：' + err })
      }
    })
  })
}

/** 推送失败的留言回退 cloudSynced 标记 */
function resetMsgSynced(id) {
  const msgs = readStorage(MSG_KEY, [])
  if (!Array.isArray(msgs)) return
  const idx = msgs.findIndex((m) => m && m.id === id)
  if (idx >= 0) {
    msgs[idx] = Object.assign({}, msgs[idx], { cloudSynced: false })
    writeStorage(MSG_KEY, msgs)
  }
}

/* ---------------- 用户账号（user 集合，type = 'account' 的账号文档） ---------------- */

/** 用户账号文档 id：按昵称确定性生成（同一个昵称在云端只有一个账号文档） */
function userAccountId(nick) {
  return 'uacc-' + encodeURIComponent(String(nick || '').trim())
}

/** 管理员查看用户数据详情：按昵称拉取云端账号文档（联系方式等）与登录文档（登录次数等） */
async function fetchUserDetail(nick) {
  const n = String(nick || '').trim()
  if (!ready() || !n) return { ok: false, account: null, login: null }
  const out = { ok: true, account: null, login: null }
  const city = currentCityName()
  try {
    const res = await db().collection('user').doc(userAccountId(n)).get()
    const d = (res && res.data) || null
    if (d && d.city && String(d.city).trim() !== city) {
      return { ok: false, msg: '该用户不属于当前城市', account: null, login: null }
    }
    out.account = d
  } catch (e) {
    if (!isDocNotFound(e)) out.ok = false
  }
  try {
    const res = await db().collection('user').doc(userSessionDocId(n)).get()
    const d = (res && res.data) || null
    if (d && d.city && String(d.city).trim() !== city) {
      return { ok: false, msg: '该用户不属于当前城市', account: null, login: null }
    }
    out.login = d
  } catch (e) {
    if (!isDocNotFound(e)) out.ok = false
  }
  return out
}

/** 管理端新增 / 更新用户：以昵称为文档 id 写入 user 集合（type = 'account'） */
async function pushUserAccount(profile) {
  if (!ready() || !profile || !profile.nickname) return false
  const nick = String(profile.nickname).trim()
  try {
    await db()
      .collection('user')
      .doc(userAccountId(nick))
      .set({
        data: {
          type: 'account',
          nickname: nick,
          city: String(profile.city || '').trim() || currentCityName(),
          avatar: profile.avatar || '',
          gender: profile.gender || '',
          intro: profile.intro || '',
          contact: profile.contact || '',
          createdAt: profile.createdAt || Date.now(),
          isHistory: false,
          updatedAt: Date.now()
        }
      })
    markDirty()
    return true
  } catch (e) {
    return false
  }
}

/**
 * 管理端用户列表同步：拉取云端 user 集合账号文档（type = 'account'），以云端为准合并本地注册用户列表。
 *  - 本地有、云端没有的用户 → 先补写入云端（使云端成为完整主库）
 *  - 云端已标记 isHistory 的用户 → 本地同步移除
 * 返回 true = 同步成功；false = 云端不可用 / 拉取失败（本地列表保留）
 */
async function refreshUsers(localUsers) {
  if (!ready()) {
    return false
  }
  const base = Array.isArray(localUsers) ? localUsers.filter((u) => u && u.nickname) : []
  const city = currentCityName()
  const inCity = (d) => {
    const c = String((d && d.city) || '').trim()
    return c ? c === city : city === '北京'
  }
  // 1) 本地有、云端没有的账号 → 补写云端
  try {
    const res = await db().collection('user').where({ type: 'account' }).limit(1000).get()
    const cloudMap = {}
    ;(res.data || []).forEach((d) => {
      if (inCity(d)) cloudMap[d.nickname] = d
    })
    for (const u of base) {
      const d = cloudMap[u.nickname]
      if (!d) {
        await pushUserAccount(u)
      } else if (d.isHistory === true) {
        // 云端已删除的用户 → 本地移除（在返回的列表里过滤掉）
        continue
      }
    }
    // 2) 以云端为准重建本地列表：云端非历史账号 + 本地与云端资料合并
    const merged = []
    ;(res.data || []).forEach((d) => {
      if (d.isHistory === true || !inCity(d)) return
      const local = base.find((u) => u.nickname === d.nickname) || {}
      merged.push({
        nickname: d.nickname,
        avatar: local.avatar || d.avatar || '',
        gender: local.gender || d.gender || '',
        intro: local.intro || d.intro || '',
        contact: local.contact || d.contact || '',
        createdAt: d.createdAt || local.createdAt || 0
      })
    })
    return merged
  } catch (e) {
    return false
  }
}

/** 管理端删除用户（云端）：标记 user 账号历史数据，并级联标记该用户的记录与留言为历史数据 */
async function adminMarkUserInvalidByNick(nick) {
  if (!ready() || !nick) return { ok: false, msg: '云端不可用或缺少昵称' }
  const result = await callAdmin('markUserInvalidByNick', { nick: String(nick).trim() })
  if (result.ok) markDirty()
  return result
}

/** 管理端彻底删除用户（云端）：从 user 集合删除该用户文档，并删除该用户发布的记录与留言 */
async function adminDeleteUserByNick(nick) {
  if (!ready() || !nick) return { ok: false, msg: '云端不可用或缺少昵称' }
  const result = await callAdmin('deleteUserByNick', { nick: String(nick).trim() })
  if (result.ok) markDirty()
  return result
}

/**
 * 用户自助注销：不新建任何文档，只在本次登录的那条登录文档（usess-*）上
 * 追加注销标记字段 isHistory + 注销时间 deregisterAt（该文档为本人创建，有写权限）。
 * 登录文档 id 在进入时即已记录（_userDocId）；登录文档未写入云端时无文档可标，仅打日志。
 */
async function markDeregister() {
  if (!ready()) return false
  const docId = _userDocId
  if (!docId) {
    return false
  }
  try {
    await db()
      .collection('user')
      .doc(docId)
      .update({ data: { isHistory: true, deregisterAt: Date.now() } })
    markDirty()
    return true
  } catch (e) {
    return false
  }
}

/* ---------------- 通用关键词 POI 云数据库（poiSync 云函数） ---------------- */

function callPoiSync(action, data) {
  return new Promise((resolve) => {
    if (!ready()) {
      resolve({ ok: false, msg: '云开发未配置' })
      return
    }
    wx.cloud.callFunction({
      name: 'poiSync',
      data: Object.assign({ action, city: currentCityName() }, data || {}),
      success: (res) => resolve(res.result || { ok: false }),
      fail: (e) => {
        const err = (e && (e.errMsg || e.message)) || '未知错误'
        resolve({ ok: false, msg: '云函数 poiSync 调用失败：' + err })
      }
    })
  })
}

/** 读取指定关键词集合的云端 POI（地图优先展示的数据源，云函数按城市序号分表） */
function listPois(collection, city) {
  return callPoiSync('list', { collection, city: city || currentCityName() })
}

/** 比对本次登录位置/时间与云端更新时间地点戳，决定是否要联网搜索 */
function checkPoiSync(collection, location, city) {
  const loc = location || {}
  return callPoiSync('check', {
    collection,
    city: city || currentCityName(),
    latitude: Number(loc.latitude) || 0,
    longitude: Number(loc.longitude) || 0
  })
}

/** 按 30 公里 / 3 个月规则批量同步腾讯 POI 到云端；自动分批，每批 100 条 */
async function upsertPois(collection, records, city) {
  const list = Array.isArray(records) ? records : []
  if (!list.length) return { ok: false, msg: '没有可同步的数据' }
  const total = { ok: true, created: 0, updated: 0, skipped: 0, failed: 0, msg: '' }
  for (let i = 0; i < list.length; i += 100) {
    const res = await callPoiSync('upsert', {
      collection,
      city: city || currentCityName(),
      records: list.slice(i, i + 100)
    })
    if (!res || !res.ok) {
      total.ok = false
      total.msg = (res && res.msg) || '同步失败'
      break
    }
    total.created += res.created || 0
    total.updated += res.updated || 0
    total.skipped += res.skipped || 0
    total.failed += res.failed || 0
  }
  return total
}

module.exports = {
  init,
  ready,
  syncAll,
  refreshBuddies,
  checkRecordValid,
  userLogin,
  userLogout,
  markDirty,
  clearDirty,
  onSynced,
  pushRecord,
  deleteSupplement,
  fetchUserDetail,
  updateVenueAddress,
  updateVenueRecord,
  invalidateRecord,
  invalidateMsg,
  invalidateMsgsByBuddy,
  pushMsg,
  markRecordInvalid,
  markMsgInvalid,
  adminLogin,
  adminSetPassword,
  adminAddAccount,
  adminDeleteAccount,
  adminMarkVenueInvalid,
  adminMarkBuddyInvalid,
  adminMarkMsgsInvalidByBuddy,
  adminMarkMsgInvalid,
  adminMarkUserInvalidByNick,
  adminDeleteUserByNick,
  markDeregister,
  pushUserAccount,
  refreshUsers,
  adminMarkExpired,
  adminHistoryStats,
  dailyStatsReport,
  adminDeleteHistory,
  adminImportVenueRecords,
  exportDataBackup,
  syncGodCityBuddies,
  resetCityCollections,
  setBackupInfo,
  listPois,
  checkPoiSync,
  upsertPois,
  CLOUD_ENV
}
