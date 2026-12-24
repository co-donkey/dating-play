/**
 * 微信云开发数据层：把本地搭子信息 / 留言 / 上传的音视频等保存到远端微信云服务器
 *
 * 云数据库集合（数据表）：
 *   城市相关表一律按 data/city.json 的三位城市序号分表：集合名 = 基础表名 + 城市序号，
 *   如 poi + 北京(001) → poi001、buddy_records + 北京(001) → buddy_records001。
 *   poi<code>          —— 所有场馆 / POI 数据的统一集合，行内 collection 字段区分基表
 *                        （freeTables=免费球场、Tablse=乒乓球馆、fit=健身馆…），
 *                        用户新增的球场 / 场馆也写这里（collection + source:'client_record'），
 *                        文档 id = "<基表>_<本地id>"（与 utils/poiLocal.js 一致）；
 *                        已不再有 freeTables<code> / Tablse<code> 等老分表。
 *   buddy_records<code> —— 搭子（buddy）运行时记录（文档 id = 本地 id）
 *   messages<code>      —— 搭子留言（_id = 留言 id）
 *   venue_supplements —— 用户在详情页提交的场馆描述 / 音视频补充表单（status = pending / approved / rejected）
 *   venue_details     —— 管理员审核后写入的正式场馆描述 / 音视频覆盖（_id = 场馆 id）
 *   history          —— 全局唯一的历史数据表（不按城市分表）：过期 / 成为历史的整条文档从主表迁来，
 *                        文档 id = "<来源集合名(含code)>_<原云端 _id>"（如 buddy_records001_b-1、messages002_m-1），
 *                        行内用 sourceCollection / sourceBase / cityCode / city / sourceDocId 区分来自哪个 code 的主表，
 *                        另有 category(free/training/buddy/message) / archiveReason / archivedAt；
 *                        仅在归档写入、管理员统计与清理时访问，不参与客户端同步拉取。
 *   sync_flags       —— 全局表，按城市分文档的同步标志：doc 'city_<三位城市序号>' =
 *                        { city, code, cities: [本次变化涉及的城市序号], rev, at, by,
 *                          scope: 'incremental' | 'baseline', changes: { 变化 id 索引 } }
 *                        （客户端只读当前城市这一个文档，并校验 cities 作用域含本城，非本城标志不触发同步）
 *                        （权限需设为「所有用户可读写」；另有全局单文档 archive_pending 作待归档计数提醒）
 *   admin_config     —— 全局表，后端管理员配置：
 *                        doc 'password' = { value: '123' }（管理员密码，缺省 123）
 *                        doc 'openids'  = { list: [...] }（已登录过云端的管理员 openid）
 *   user             —— 全局表，用户账号 / 登录文档（doc 上带 city 字段）
 * 云存储：头像 / 语音 / 视频 / 照片等媒体文件（fileID 可直接用于 image / video / audio 组件）
 *
 * 集合权限（云开发控制台手动设置）：
 *   poi<code> / buddy_records<code> / messages<code>：「所有用户可读，仅创建者可写」即可
 *   —— 本人可读写 / 标记无效自己的记录，别人的记录只能读；admin_config 仅服务端可读写（本地模式不使用）。
 *   物理删除主表由超管会话的本地异步归档执行，需主表具备删除权限（本地模式建议放宽为「所有用户可读写」）。
 *   venue_supplements<code> / venue_details<code>：「所有用户可读写」（提交补充 / 跨端同步审核结果）。
 *   history：全局唯一历史数据表（单表，不按城市分表），由客户端本地归档写入，不参与客户端常规同步拉取。
 *
 * 无效数据（历史数据）策略：
 *   poi<code> / buddy_records<code> / messages<code> 三类主表一视同仁：一旦判定过期（expireAt <= now）
 *   或成为历史（isHistory），整条写入唯一的 history 集合
 *   （行内 sourceCollection / sourceBase / cityCode / city / sourceDocId / category / archivedAt 标明来源、
 *    城市序号与分类，文档 id 也带来源集合名，保证不同 code 主表同名文档不冲突）。
 *   执行权集中在超级管理员：普通用户会话只做「本地清除 + sync_flags removed* 通知 + 打 isHistory 标记」，
 *   不删云端主表；归档由超管面板手动触发，客户端本地异步直读写（不调用云函数）
 *   扫当前城市主表的无效行 → 写 history → 删主表。history 不参与任何客户端常规拉取。
 *   这样普通客户端不承担权限不足 / 读配额超限风险，也不额外消耗读请求配额。
 *
 * 归档触发时机（提示与执行解耦，避免多端频发转移）：
 *   sync_flags 的 removed* 变化只用来通知各端「有新增」，同时在全局单文档 sync_flags/archive_pending
 *   里原子累计 count（getArchivePending 读取）。该计数仅作超管面板「归档过期数据」的提醒，
 *   不触发任何归档任务；没有定时触发器、没有登录自动执行、没有闲时自动清理，
 *   归档完全由超管在面板手动点一次执行一次，成功后由本地归档复位为 0；
 *   超管一直不操作时计数持续累计提醒，主表无效行也一直保留（各端仍按 isHistory / expireAt 过滤，不影响使用）。
 *
 * 后端管理：全项目不调用云函数，管理操作一律走客户端直读写 + 本地兜底；
 * 超管「归档过期数据」也走客户端异步归档
 * （callSuperAdminArchive 守卫：超管会话 + 手动操作，走直读写异步归档）。
 *
 * 客户端策略（索引驱动 + 城市作用域，本地 wx.storage 是同步渲染的数据源，离线可用）：
 *   业务集合全部按城市分表（<code>），sync_flags 也按城市分文档 city_<code> 且带 cities 作用域；
 *   客户端只读「当前登录城市」的这一个标志文档，非本城标志（即使 rev 变大）一律忽略。
 *   rev 变化时按 changes 里的 id 索引增量拉取并更新本地，不再整表分页扫描；
 *   只有本地数据为空（首次 / 切城市后缓存被清）、该城本地数据尚未就绪、
 *   或显式要求（开发者工具「强制全量同步」）才做一次「当前城市」基线拉取，
 *   绝不因为 83 个城市里其它城市的标志变化而读其它城市的数据。
 *   超管后台与归档（本地直读写）写库后，会判断本次处理涉及哪些城市，只更新这些城市的同步标志；
 *   客户端主动选择异地城市（顶部城市选择 / 超管切换城市 / 重新定位到异地）属于「明确提取要求」：
 *   requestCityData(城市) 会切到该城、清掉旧城缓存并只建立该城基线，拉取失败或读配额熔断也不忽略，
 *   由 60 秒监测在恢复后自动补拉；其它城市的数据仍一次都不读取。
 *   读请求配额用尽（LimitExceeded.OutOfReadRequestQuota）时全局熔断云端读取，冷却期内只用本地缓存、
 *   仍可推送本地变化，配额恢复后自动继续同步，避免重复全量拉取把配额越用越超。
 */

/** 云开发环境 ID：在「云开发控制台 - 设置 - 环境设置」查看，替换成自己的环境 ID */
const CLOUD_ENV = 'cloud1-d4g179qdffd9382ac'

/** 依赖云端服务的管理操作在纯本地模式下的统一返回（带 disabled / mode 标记，便于界面区分「本地模式」和「真失败」） */
function adminLocalUnavailable(action) {
  return {
    ok: false,
    disabled: true,
    mode: 'local',
    msg: '该操作本地模式不支持' + (action ? '：' + action : '')
  }
}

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
const { cityTable, cityCode, cityByCode, CITIES } = require('../data/venues')
/** 超级管理员 reset 用场馆种子数据（由 data/venues.json 生成的 JS 模块，小程序端可直接 require） */
const VENUES_SEED = require('../data/venuesSeed')
/** 场馆描述 / 音视频补充数据（正式覆盖 + 待审核表单） */
const venueInfo = require('./venueInfo')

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
/** 三类运行期记录对应的云端归属：
 *  - buddy（搭子）：仍按城市分表 buddy_records<code>；
 *  - free / training（用户新增的球场、场馆）：所有 POI 数据已统一到 poi<code>，
 *    行内 collection 字段区分 freeTables / Tablse（与 utils/poiLocal.js 的 POI_BASES 一致），
 *    不再存在 freeTables<code> / Tablse<code> 这些老分表。 */
const COL_FREE = 'freeTables'
const COL_TRAINING = 'Tablse'
const COL_BUDDY = 'buddy_records'
const COL_POI = 'poi'
const RECORD_COLLECTIONS = { free: COL_FREE, training: COL_TRAINING, buddy: COL_BUDDY }
/** 场馆信息补充：待审核表单（用户提交）与审核通过后的正式覆盖（管理员审核写入） */
const COL_VENUE_SUPPLEMENTS = 'venue_supplements'
const COL_VENUE_DETAILS = 'venue_details'

/**
 * 客户端 ↔ 云数据库大批量交互参数：
 * 数据量小时一次处理；数据量大时分批并发 + 批间让出主线程，避免一次性发起大量请求阻塞 UI / 内存峰值崩溃。
 */
const PUSH_BATCH_SIZE = 6        // 每批并发写入（记录 / 留言 / 补充 / 详情）
const INVALID_BATCH_SIZE = 6     // 每批并发标记无效
const MEDIA_UPLOAD_BATCH = 3     // 每条记录的图片上传并发上限
const MERGE_YIELD_EVERY = 150    // 合并远端数据时每处理多少条让出主线程一次
const USER_PULL_PAGE = 20        // 客户端单次 get 上限
const USER_PULL_CONCURRENCY = 4  // 用户列表分页拉取并发
const USER_PUSH_BATCH = 4        // 补写云端账号的并发上限
const MAX_LOGIN_SESSIONS = 200   // 单条登录文档最多保留的登录记录条数（防止数组无限增长）

/** 让出主线程一次，避免大批量同步循环长时间占用 JS 线程造成界面卡顿 */
function yieldToMain() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 分批异步执行：每批最多 size 个并发，批间让出主线程；返回按原顺序收集的结果 */
async function runBatched(items, size, worker) {
  const list = Array.isArray(items) ? items : []
  const n = Math.max(1, Number(size) || 1)
  const results = new Array(list.length)
  for (let i = 0; i < list.length; i += n) {
    const end = Math.min(i + n, list.length)
    const chunk = []
    for (let j = i; j < end; j++) chunk.push(j)
    await Promise.all(chunk.map(async (idx) => {
      results[idx] = await worker(list[idx], idx)
    }))
    if (end < list.length) await yieldToMain()
  }
  return results
}

/** 从记录内容或 id（u-/imp- + category）推断分类 */
function recordCategory(row) {
  if (row && (row.category === 'free' || row.category === 'training' || row.category === 'buddy')) {
    return row.category
  }
  const m = row && String(row.id || '').match(/^(?:u|imp)-(free|training|buddy)-/)
  return m ? m[1] : 'buddy'
}

/** 运行期记录的云端集合：搭子 → buddy_records<code>；球场 / 场馆 → 统一的 poi<code> */
function recordCollection(category, city) {
  const base = recordBase(category)
  return cityTable(base === COL_BUDDY ? base : COL_POI, city || currentCityName())
}

/** 记录分类对应的 POI 基表名（poi<code> 行内 collection 字段） */
function recordBase(category) {
  return RECORD_COLLECTIONS[category] || COL_BUDDY
}

/** 云端文档 id：poi<code> 内按 "<基表>_<本地id>" 命名（与 poiLocal.upsertPois 一致），
 *  搭子集合仍直接用本地 id。 */
function recordDocId(id, category) {
  const base = recordBase(category)
  return base === COL_BUDDY ? String(id) : base + '_' + String(id)
}

/** 留言本地缓存 key（与 pages/index/index.js 的 MSG_KEY 一致） */
const MSG_KEY = 'buddy_messages'
/**
 * 待归档（历史数据）的云端记录 / 留言 id 队列：
 * 普通用户的删除 / 不找了 / 过期会把整条文档迁入唯一的 history 表并从主表删除；
 * 归档失败的（如权限不足 / 网络异常）留在队列中，下次同步重试。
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
/** 本机在该城市已同步到的远端版本号（30 秒监测比对基准）：按城市分 key，避免切换城市串用 */
const LAST_REV_KEY_PREFIX = 'cloud_last_rev_'
function lastRevKey(city) {
  return LAST_REV_KEY_PREFIX + cityCode(city || currentCityName())
}
/** 数据同步标志文档 id：sync_flags 按城市分文档（city_<三位城市序号>），客户端只读取当前城市的标志 */
function syncFlagDocId(city) {
  return 'city_' + cityCode(city || currentCityName())
}

/**
 * 待归档提醒：sync_flags 里的全局单文档 archive_pending（不按城市分），
 * { count: 累计新增无效行提示数, lastArchiveAt: 最近一次归档时间, updatedAt }。
 * 只累计「提示有新增」，绝不作为触发归档的依据：多端快速更新这个数字也只是原子 inc，
 * 不会引发任何云函数调用或数据转移；由超管面板展示，操作后复位。
 */
const ARCHIVE_PENDING_DOC = 'archive_pending'
const ARCHIVE_PENDING_COLLECTION = 'sync_flags'

/** 本次变化里的新增无效行数（removedRecords + removedMessages） */
function pendingArchiveCount(changes) {
  const c = normalizeChanges(changes)
  const records = Array.isArray(c.removedRecords) ? c.removedRecords.length : 0
  const msgs = Array.isArray(c.removedMessages) ? c.removedMessages.length : 0
  return records + msgs
}

/** 累计待归档提示：原子 inc，多端并发安全；失败静默，不影响同步与界面 */
function noteArchivePending(n) {
  const count = Number(n) || 0
  if (count <= 0 || !ready() || readQuotaBlocked()) return
  try {
    const doc = db().collection(ARCHIVE_PENDING_COLLECTION).doc(ARCHIVE_PENDING_DOC)
    doc.update({ data: { count: db().command.inc(count), updatedAt: Date.now() } })
      .then((res) => {
        // 与 bumpRev 同理：部分基础库对不存在文档的 update 是静默空操作（stats.updated = 0），
        // 必须检测并转走 set 创建，否则提示计数永远建不出来
        const updated = res && res.stats ? Number(res.stats.updated) : 1
        if (updated === 0) {
          const err = new Error('document not exist (update no-op)')
          err.errCode = -502004
          throw err
        }
        return res
      })
      .catch((e) => {
        // 首次新增时文档还不存在：创建它。并发创建以最后一个为准，
        // count 只是提醒量级、不要求绝对精确；非「文档不存在」的失败一律静默跳过
        if (!isDocNotFound(e)) return
        doc.set({ data: { count, lastArchiveAt: 0, updatedAt: Date.now() } }).catch(() => {})
      })
  } catch (e) { /* 提示写失败不影响同步 */ }
}

/** 读取待归档累计提示（超管面板展示；文档不存在视为 0） */
async function getArchivePending() {
  const empty = { ok: false, count: 0, lastArchiveAt: 0 }
  if (!ready() || readQuotaBlocked()) return empty
  try {
    const res = await db().collection(ARCHIVE_PENDING_COLLECTION).doc(ARCHIVE_PENDING_DOC).get()
    const d = (res && res.data) || {}
    return { ok: true, count: Math.max(0, Number(d.count) || 0), lastArchiveAt: Number(d.lastArchiveAt) || 0 }
  } catch (e) {
    noteCloudError(e)
    return isDocNotFound(e) ? { ok: true, count: 0, lastArchiveAt: 0 } : empty
  }
}

/** 本地归档成功后复位累计提示：count 归零并记录执行时间（失败静默，不影响归档结果） */
function resetArchivePendingLocal() {
  if (!ready() || readQuotaBlocked()) return
  const now = Date.now()
  const doc = db().collection(ARCHIVE_PENDING_COLLECTION).doc(ARCHIVE_PENDING_DOC)
  try {
    doc.update({ data: { count: 0, lastArchiveAt: now, updatedAt: now } })
      .catch((e) => {
        // 文档不存在时创建它；非「文档不存在」的失败一律静默跳过
        if (!isDocNotFound(e)) return
        doc.set({ data: { count: 0, lastArchiveAt: now, updatedAt: now } }).catch(() => {})
      })
  } catch (e) { /* 复位失败不影响归档结果 */ }
}

/** 首次同步标志：默认 1 = 本地数据为空需建立当前城市基线；成功后写 0 */
const FIRST_SYNC_KEY = 'cloud_first_sync'
/** 上次基线拉取所在城市（诊断用；不再作为触发全量的依据） */
const LAST_CITY_KEY = 'cloud_sync_city'
/**
 * 按城市记录「该城本地基线已建立」：客户端明确选择 / 提取过该城并成功拉回后写 1。
 * 即使该城云端本来就是空的也不再反复分页拉取；切换城市或超管清空城市数据时复位。
 */
const CITY_BASELINE_KEY_PREFIX = 'cloud_city_baseline_'
function cityBaselineKey(city) {
  return CITY_BASELINE_KEY_PREFIX + cityCode(city || currentCityName())
}
function cityBaselineDone(city) {
  const v = readStorage(cityBaselineKey(city), 0)
  return v === 1 || v === '1' || v === true
}
function markCityBaselineDone(city) {
  writeStorage(cityBaselineKey(city), 1)
}
function clearCityBaseline(city) {
  try { wx.removeStorageSync(cityBaselineKey(city)) } catch (e) { /* 忽略 */ }
}
/** 本地三张表 + 留言缓存里是否已有该城市的数据行（无 city 的旧行按当前城市归属） */
function hasCityCache(city) {
  const want = String(city || '').trim() || currentCityName()
  const own = currentCityName()
  for (const key of TABLE_KEYS.concat([MSG_KEY])) {
    const list = readStorage(key, [])
    if (!Array.isArray(list)) continue
    if (list.some((r) => r && (String(r.city || '').trim() === want || (!r.city && want === own)))) return true
  }
  return false
}
/** 该城数据尚未就绪：需要一次「只拉该城」的基线，绝不等于 83 城全量 */
function cityPullNeeded(city) {
  const want = String(city || '').trim() || currentCityName()
  return !cityBaselineDone(want) && !hasCityCache(want)
}
/** 城市名 / 三位序号 → 城市名；不在城市表里的返回 ''（供「选择异地城市」显式提取时校验入参） */
function resolveCityName(v) {
  const s = String(v == null ? '' : v).trim()
  if (!s) return currentCityName()
  const hit = (CITIES || []).find((c) => c.name === s)
  if (hit) return String(hit.name)
  if (/^\d{1,3}$/.test(s)) {
    const obj = cityByCode(('000' + s).slice(-3))
    if (obj && obj.name) return String(obj.name)
  }
  return ''
}
/** 单次增量变化 id 上限：超过则只标 baseline（不会触发全量分页扫描），避免标志文档过大 */
const SYNC_CHANGE_LIMIT = 120
/** 本地标脏后延迟合并推送的等待时间（同一波保存只产生一次云端写入） */
const PUSH_DEBOUNCE_MS = 1200
/** 增量拉取并发数：与 pullAll 保持一致，避免瞬时大量 POST */
const FETCH_CONCURRENCY = 8
/** 媒体上传缓存：本地路径 → 云存储 fileID（避免重复上传同一文件） */
const UPLOAD_CACHE_KEY = 'cloud_upload_cache'
/** 媒体上传失败标记：上传失败一律返回 null，绝不把本地临时路径写进云端文档 */
const MEDIA_UPLOAD_FAILED = null
/** 失效云存储 fileID 黑名单 storage key：{ [fileID]: 标记时间戳 }，命中后不再加载 / 复用 */
const INVALID_MEDIA_KEY = 'cloud_invalid_media'
/** 失效 fileID 黑名单上限，防止长期累积膨胀 */
const INVALID_MEDIA_MAX = 500

let _inited = false
let _dirtyTimer = null
let _pushTimer = null
let _watcher = null
/** 同步进行中标记：避免 30 秒监测与写操作触发的同步重复执行 */
let _syncing = false
/** 本地标脏时携带的变更提示（管理端直接写云端等场景使用） */
let _pendingChangeHints = null
/** 本机管理端直接写云端后，下一次同步允许对当前城市做一次基线重建（不再叫「全量」）：
 *  仅在本地缓存为空或该标记命中时生效，且始终只拉当前城市分表 */
let _forceBaseline = false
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

/* ---------------- 云数据库「读请求数」配额熔断 ---------------- */

/**
 * 云开发环境读请求套餐额度用尽时，任何 get() 都返回
 * [LimitExceeded.OutOfReadRequestQuota] Read overrun（EXCEED REQUEST LIMIT）。
 * 这类错误重试 / 并发拉全表只会继续消耗配额并刷屏；且首次同步标记不会置 0，
 * 每次冷启动都会重新全量拉 4 个集合，形成「越超配额越拉、越拉越超」的循环。
 * 策略：一次命中即全局熔断所有云端读取，冷却期内只用本地缓存（推送写操作不受影响），
 * 冷却结束自动恢复探测；配额恢复后下一次同步自然补齐，不会把失败当成「远端为空」误删本地数据。
 */
const READ_QUOTA_COOLDOWN_MS = 30 * 60 * 1000
/**
 * 轮询型云端读取的最小间隔：地图拖动 / 切 tab / 页面刷新会高频调用 pollRemoteChanges，
 * 间隔内直接复用本地缓存，不再重复读 sync_flags（读配额溢出的主要放大器）。
 * 60 秒 watcher 大于该间隔，不受影响；写操作后的 syncAll 也不走这个闸门。
 */
const POLL_MIN_INTERVAL_MS = 30 * 1000
/** 读配额熔断解除后的惩罚期：期间轮询间隔拉长到 60 秒，避免刚恢复又被高频轮询刷爆 */
const QUOTA_RECOVERY_PENALTY_MS = 5 * 60 * 1000
let _readQuotaBlockedUntil = 0
let _readQuotaMsg = ''
let _lastPollAt = 0
let _quotaPenaltyUntil = 0

function isReadQuotaError(e) {
  const msg = String((e && (e.errMsg || e.message)) || e || '')
  return /OutOfReadRequestQuota|READ_REQUEST_QUOTA|EXCEED REQUEST LIMIT|读请求.*(超出|用尽|超限)|读取.*配额/i.test(msg)
}

/* ---------------- 客户端请求数限流（-405015） ---------------- */

/**
 * 云开发对单个客户端有请求计数保护：60 秒内请求过多会返回
 *   -405015 exceed max client request count, avoid infinite loop in your code and retry after 60s
 * 此时所有云端请求（数据库 / 云存储 / 云函数）都会直接失败，继续重试只会延长限流、并刷屏。
 * 策略：一次命中即全局暂停 65 秒，期间轮询 / 同步 / backup 写操作都直接跳过，不再发出任何请求。
 */
const CLIENT_LIMIT_COOLDOWN_MS = 65 * 1000
const CLIENT_LIMIT_TIP = '云开发请求过于频繁，请 60 秒后重试'
let _clientLimitedUntil = 0

function isClientRateLimitError(e) {
  const msg = String((e && (e.errMsg || e.message)) || e || '')
  return /-405015|exceed max client request count|avoid infinite loop in your code/i.test(msg)
}

function noteClientRateLimit(e) {
  const now = Date.now()
  if (_clientLimitedUntil > now) return
  _clientLimitedUntil = now + CLIENT_LIMIT_COOLDOWN_MS
  console.warn(
    '[cloud] 云开发客户端请求数超限(-405015)，' + Math.round(CLIENT_LIMIT_COOLDOWN_MS / 1000) +
    ' 秒内暂停所有云端请求（期间不再发出任何请求，请稍后重试）：',
    String((e && (e.errMsg || e.message)) || e || '')
  )
}

/** 是否处于 -405015 客户端限流冷却期（到期自动解除） */
function clientRateLimited() {
  if (!_clientLimitedUntil) return false
  if (Date.now() < _clientLimitedUntil) return true
  _clientLimitedUntil = 0
  console.warn('[cloud] 客户端请求限流冷却结束，恢复云端请求')
  return false
}

/** 云存储写入失败（存储空间已满 / 配额用尽 / 未开通写权限） */
function isCloudStorageError(e) {
  const msg = String((e && (e.errMsg || e.message)) || e || '')
  return /STORAGE_EXCEED|storage[\s_-]*(quota|limit|exceed|full)|exceed[\s_-]*storage|out[\s_-]*of[\s_-]*space|-501007|存储(空间)?(不足|已满|超限)|云存储.*(不足|超限)/i.test(msg)
}

/** 统一记录云端错误：-405015 进入 65 秒全局冷却；读配额超限进入 30 分钟熔断；云存储写失败单独提示 */
function noteCloudError(e) {
  if (isClientRateLimitError(e)) noteClientRateLimit(e)
  else if (isReadQuotaError(e)) { noteReadQuotaError(e) }
  else if (isCloudStorageError(e)) {
    console.warn('[cloud] 云存储写入失败（存储空间不足 / 配额用尽），媒体将无法上传：',
      String((e && (e.errMsg || e.message)) || e || ''))
  }
}

/** 把云端原始错误文本（含 -405015 长串）转成可展示的提示 */
function friendlyCloudError(e) {
  const msg = String((e && (e.errMsg || e.message)) || e || '')
  if (isClientRateLimitError(msg)) return CLIENT_LIMIT_TIP
  if (isReadQuotaError(msg)) return '云端读配额已用尽，已暂停读取并改用本地缓存'
  if (isCloudStorageError(msg)) return '云存储空间不足或配额用尽，媒体上传失败'
  return msg
}

/** 记录一次配额超限：只打一条清晰提示，后续集合静默跳过，不再逐条 console.error 刷屏 */
function noteReadQuotaError(e) {
  if (_readQuotaBlockedUntil > Date.now()) return
  _readQuotaMsg = String((e && (e.errMsg || e.message)) || e || '')
  _readQuotaBlockedUntil = Date.now() + READ_QUOTA_COOLDOWN_MS
  // 冷却结束后再惩罚一段时间：恢复瞬间若仍被高频轮询，很容易立刻再次溢出
  _quotaPenaltyUntil = _readQuotaBlockedUntil + QUOTA_RECOVERY_PENALTY_MS
  console.warn(
    '[cloud] 云开发「读请求数」配额已用尽，' + Math.round(READ_QUOTA_COOLDOWN_MS / 60000) +
    ' 分钟内暂停所有云端读取，改用本地缓存；配额恢复后自动重试。' +
    '可在云开发控制台查看用量 / 调整套餐：https://docs.cloudbase.net/error-code/basic/EXCEED_REQUEST_LIMIT',
    _readQuotaMsg
  )
}

/** 是否处于读配额熔断或 -405015 客户端限流冷却（到期自动解除，解除后下一次读取即为恢复探测） */
function readQuotaBlocked() {
  if (clientRateLimited()) return true
  if (!_readQuotaBlockedUntil) return false
  if (Date.now() < _readQuotaBlockedUntil) return true
  _readQuotaBlockedUntil = 0
  console.warn('[cloud] 读配额冷却结束，恢复云端读取')
  return false
}

/* ---------------- 数据库更改标志位（多端共用远端版本号 + 变化 id） ---------------- */

/**
 * 多客户端场景：sync_flags 按城市分文档 doc 'city_<三位序号>' 保存
 * { city, code, cities: [本次变化涉及的城市序号], rev, at, by,
 *   scope: 'incremental' | 'baseline', changes: { records, messages, ... } }。
 * 客户端每 60 秒只读当前城市（登录 / 设置城市）这一个文档：
 *   - 作用域判定（flagAppliesTo）：标志必须带城市标记、city/code 与当前城市一致、
 *     且 cities 作用域含当前城市序号；不满足即忽略，不因别城 rev 变大而更新本城数据；
 *   - rev 未变不发任何请求；rev 变化且 scope='incremental' 时按 changes 的 id 索引增量拉取；
 *   - scope='baseline'（无索引，如整表重置 / 归档删主表）：只有本地数据为空
 *     才做当前城市基线拉取；有缓存时仅推进 rev，不整表重建；
 *   - 变化 id 超过 SYNC_CHANGE_LIMIT 也只标 baseline，不会触发全量分页扫描。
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

/** 作用域里的城市统一成三位序号：接受城市名或 "001" / "1" 形式的序号 */
function scopeCode(v) {
  const s = String(v == null ? '' : v).trim()
  if (!s) return ''
  if (/^\d{1,3}$/.test(s)) return ('000' + s).slice(-3)
  return cityCode(s)
}

/** 本次变化涉及的城市序号列表（去重，且一定包含本城） */
function scopeCities(ownCode, extra) {
  const out = [ownCode]
  const list = Array.isArray(extra) ? extra : (extra ? [extra] : [])
  list.forEach((v) => {
    const c = scopeCode(v)
    if (c && out.indexOf(c) < 0) out.push(c)
  })
  return out
}

/** 远端版本号 +1，并写入本次变化 id 与城市作用域（去重：并发时只发一次，完成后补发） */
let _bumping = false
let _bumpPending = false
let _bumpPendingChanges = null
let _bumpPendingCity = ''
let _bumpWaiters = []
let _bumpWarned = false
function bumpRemoteRev(changes) {
  return bumpRemoteRevForCity(currentCityName(), changes)
}
/**
 * 抬某个城市的同步标志。
 * opts: { by: 来源标记, cities: 本次处理涉及的其它城市, scope: 强制 scope,
 *         skipPendingNote: 多城批量时避免重复累计待归档提示 }
 */
function bumpRemoteRevForCity(city, changes, opts) {
  if (!ready()) return Promise.resolve(false)
  const o = opts || {}
  const targetCity = String(city || '').trim() || currentCityName()
  const code = cityCode(targetCity)
  const docId = syncFlagDocId(targetCity)
  const norm = smallChanges(changes)
  const base = {
    city: targetCity,
    code,
    cities: scopeCities(code, o.cities),
    at: Date.now(),
    by: String(o.by || 'client'),
    scope: o.scope || (norm ? 'incremental' : 'baseline'),
    changes: norm
  }
  if (_bumping) {
    _bumpPending = true
    // 同步进行中又有新变化：同城合并变化 id；跨城市则保留最新城市（切换城市时极少发生）
    if (_bumpPendingCity && _bumpPendingCity !== targetCity) _bumpPendingChanges = null
    _bumpPendingCity = targetCity
    _bumpPendingChanges = appendChanges(_bumpPendingChanges, norm)
    return new Promise((resolve) => _bumpWaiters.push(resolve))
  }
  _bumping = true
  const finish = (ok) => {
    _bumping = false
    _bumpWaiters.splice(0).forEach((resolve) => resolve(ok))
    if (_bumpPending) {
      const pending = _bumpPendingChanges
      const pendingCity = _bumpPendingCity
      _bumpPending = false
      _bumpPendingChanges = null
      _bumpPendingCity = ''
      bumpRemoteRevForCity(pendingCity, pending)
    }
  }
  const update = () =>
    db().collection('sync_flags').doc(docId).update({
      data: Object.assign({ rev: db().command.inc(1) }, base)
    }).then((res) => {
      // 关键：部分基础库对「不存在的文档」执行 update 不抛错而是空操作（stats.updated = 0），
      // 若不检测就会误判成功，标志文档永远建不出来、各端永远收不到增量通知
      // （只在基线/清缓存时才能拉到新数据）。检测到空操作时抛「文档不存在」错误，转走下方 set 创建。
      const stats = res && res.stats
      const updated = stats ? Number(stats.updated) : null
      if (updated === 0) {
        const err = new Error('document not exist (update no-op)')
        err.errCode = -502004
        throw err
      }
      if (updated === null) {
        // 当前基础库的 update 返回值里没有 stats，无法直接判断：读回校验一次。
        // 读不到（rev 仍为 0）说明 update 是静默空操作，同样转走 set 创建。
        return db().collection('sync_flags').doc(docId).get().then((check) => {
          const rev = Number((check && check.data && check.data.rev) || 0)
          if (!(rev >= 1)) {
            const err = new Error('document not exist (update no-op, no stats)')
            err.errCode = -502004
            throw err
          }
          return res
        })
      }
      return res
    })
  const create = () =>
    db().collection('sync_flags').doc(docId).set({
      data: Object.assign({ rev: 1 }, base)
    })
  // 只在真正抬了 sync_flags 后累计一次「有新增」提示；bumpRev 已做并发合并，
  // 多端极端情况下也只是原子 inc 计数，不会触发任何归档动作
  const pendingCount = o.skipPendingNote ? 0 : pendingArchiveCount(changes)
  return update()
    .then(() => {
      console.log('[cloud.bumpRev] 同步标志已更新 doc=', docId, 'rev+1, 变化=', JSON.stringify(norm || {}))
      noteArchivePending(pendingCount); finish(true); return true
    })
    .catch((e) => {
      // 只有「文档不存在」才创建；网络 / 权限失败不能 set，否则会把 rev 重置为 1
      const msg = String((e && (e.errMsg || e.message || e.errCode)) || e)
      if (!isDocNotFound(e)) {
        console.error('[cloud.bumpRev] 抬标志失败（其他端收不到更新通知）doc=', docId, '，若提示集合/权限问题请到云开发控制台把 sync_flags 设为「所有用户可读写」：', msg)
        if (!_bumpWarned) _bumpWarned = true
        finish(false)
        return false
      }
      return create()
        .then(() => {
          console.log('[cloud.bumpRev] 同步标志已创建 doc=', docId, 'rev=1, 变化=', JSON.stringify(norm || {}))
          noteArchivePending(pendingCount); finish(true); return true
        })
        .catch((e2) => {
          console.error('[cloud.bumpRev] 创建同步标志失败（其他端收不到更新通知）doc=', docId, '，请到云开发控制台手动创建 sync_flags 集合并设为「所有用户可读写」：', String((e2 && (e2.errMsg || e2.message || e2.errCode)) || e2))
          if (!_bumpWarned) _bumpWarned = true
          finish(false)
          return false
        })
    })
}

/**
 * 按「本次处理涉及的城市」批量抬标志（超管后台 / 归档的客户端侧入口）。
 * 串行执行：bumpRemoteRevForCity 内部有并发合并锁，并发调用会互相覆盖。
 * 每个城市的标志都带完整 cities 作用域；只有第一个城市累计待归档提示，避免多城重复计数。
 */
async function bumpRemoteRevForCities(cities, changes, opts) {
  const list = []
  ;(Array.isArray(cities) ? cities : (cities ? [cities] : [])).forEach((c) => {
    let name = String(c || '').trim()
    if (/^\d{1,3}$/.test(name)) {
      const obj = cityByCode(('000' + name).slice(-3))
      name = obj ? String(obj.name || '') : ''
    }
    if (name && list.indexOf(name) < 0) list.push(name)
  })
  if (!list.length) list.push(currentCityName())
  const codes = scopeCities(cityCode(list[0]), list)
  let ok = 0
  for (let i = 0; i < list.length; i++) {
    const done = await bumpRemoteRevForCity(list[i], changes, Object.assign({}, opts || {}, {
      cities: codes, skipPendingNote: i > 0
    }))
    if (done) ok++
  }
  return ok
}

/**
 * 读取当前城市（登录城市 / 设置城市 start_city）的同步标志（含变化 id）。
 * 标志必须带城市标记、与当前城市一致、且 cities 作用域含本城才有效；否则 rev=-1，不触发同步。
 */
async function getRemoteSyncInfo(city) {
  const wantCity = String(city || '').trim() || currentCityName()
  const code = cityCode(wantCity)
  const invalid = {
    rev: -1, at: 0, scope: 'baseline', changes: null, city: wantCity, code,
    cities: [], by: '', valid: false
  }
  if (!ready() || readQuotaBlocked()) return invalid
  try {
    const res = await db().collection('sync_flags').doc(syncFlagDocId(wantCity)).get()
    const d = (res && res.data) || {}
    const flagCity = String(d.city || '').trim()
    const flagCode = String(d.code || '').trim()
    if (!flagCity || flagCity !== wantCity || (flagCode && flagCode !== code)) {
      console.warn('[cloud.syncInfo] 标志文档城市不匹配 doc=', syncFlagDocId(wantCity), 'flagCity=', flagCity, 'wantCity=', wantCity, 'flagCode=', flagCode)
      return invalid
    }
    // 旧版标志没有 cities 字段：视为只作用于本城；有则必须包含本城序号
    const cities = Array.isArray(d.cities) ? d.cities.map(scopeCode).filter(Boolean) : []
    if (cities.length && cities.indexOf(code) < 0) return invalid
    const changes = normalizeChanges(d.changes)
    let scope = d.scope === 'full' ? 'baseline' : d.scope // 兼容旧版 full 标志
    if (scope !== 'baseline' && scope !== 'incremental') scope = hasChanges(changes) ? 'incremental' : 'baseline'
    if (scope === 'incremental' && !hasChanges(changes)) scope = 'baseline'
    return {
      rev: Number(d.rev) || 0,
      at: Number(d.at) || 0,
      scope,
      changes,
      cities,
      by: String(d.by || ''),
      city: wantCity,
      code,
      valid: true
    }
  } catch (e) {
    const msg = String((e && (e.errMsg || e.message || e.errCode)) || e)
    if (isCollectionMissing(msg)) {
      console.error('[cloud.syncInfo] sync_flags 集合不存在 → 各端永远收不到更新通知。请到云开发控制台创建集合 sync_flags，权限设为「所有用户可读写」')
    } else if (isDocNotFound(e)) {
      console.warn('[cloud.syncInfo] 标志文档不存在 doc=', syncFlagDocId(wantCity), '→ 发布端还没有成功抬过标志，请检查发布端控制台的 [cloud.bumpRev] 日志')
    } else {
      console.error('[cloud.syncInfo] 读取标志失败：', msg)
    }
    noteCloudError(e)
    return invalid
  }
}

/** 同步标志是否作用于本城：city/code 一致 + cities 作用域含本城序号（非本城标志不更新本城数据） */
function flagAppliesTo(info, city) {
  if (!info || !info.valid) return false
  const wantCity = String(city || '').trim() || currentCityName()
  const code = cityCode(wantCity)
  if (info.city !== wantCity || info.code !== code) return false
  const list = Array.isArray(info.cities) ? info.cities : []
  return !list.length || list.map(scopeCode).indexOf(code) >= 0
}

/** 读取远端版本号；兼容旧调用点 */
async function getRemoteRev(city) {
  return (await getRemoteSyncInfo(city)).rev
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

/** 客户端每 60 秒只读一次 sync_flags：rev 未变不出网；变化后按 scope 走索引增量 / 当前城市基线。
 * 间隔取 60s 而非 30s：每客户端前台固定读消耗（约 1440 读/天）减半，降低「读配额用尽」概率；
 * 多端实时性损失可接受（写操作仍走推送 + 标脏立即同步，不依赖轮询）。
 * 连续失败时按次数退避（1 分钟 × 次数，封顶 5 分钟），避免权限等永久性失败导致无限循环读写 */
let _failStreak = 0
let _retryNotBefore = 0
function startWatcher() {
  if (_watcher) return
  _watcher = setInterval(() => {
    pollRemoteChanges().catch(() => {})
  }, 60000)
}

async function pollRemoteChanges() {
  if (!ready() || _syncing || Date.now() < _retryNotBefore || readQuotaBlocked()) return
  // 轮询闸门：任何来源（60 秒 watcher / refreshBuddies / 页面切 tab / 地图拖动）在最小间隔内
  // 都不再发云端读；读配额熔断解除后的惩罚期内间隔翻倍。首次调用与写操作后的 syncAll 不受限。
  const now = Date.now()
  const minGap = now < _quotaPenaltyUntil ? 60000 : POLL_MIN_INTERVAL_MS
  if (now - _lastPollAt < minGap) return
  _lastPollAt = now
  // 客户端明确选择了异地城市 / 首次 / 切城市后缓存被清：该城数据尚未就绪就补一次「只拉该城」基线。
  // 拉取失败或读配额熔断也不忽略：熔断结束、退避结束后由本监测自动补拉该城数据。
  if (cityPullNeeded(currentCityName())) {
    syncAll({ forceFull: true }).catch(() => {})
    return
  }
  // 本地还有未推送数据：先合并推送一次，推送后本机会抬 rev，无需再拉取同一版本
  if (isDirty()) {
    await syncAll()
    return
  }
  const currentCity = currentCityName()
  const info = await getRemoteSyncInfo(currentCity)
  // 作用域判定：非本城 / 作用域不含本城的标志，即使 rev 变大也不更新本城数据
  if (!flagAppliesTo(info, currentCity) || info.rev < 0) {
    console.log('[cloud.poll] 忽略远端标志 city=', currentCity, 'rev=', info.rev, 'valid=', info.valid, 'scope=', info.scope, 'cities=', JSON.stringify(info.cities || []))
    return
  }
  const last = Number(readStorage(lastRevKey(currentCity), 0)) || 0
  if (info.rev <= last) return
  console.log('[cloud.poll] 检测到远端更新 city=', currentCity, 'rev=', info.rev, '（本地已同步到', last, '）scope=', info.scope)
  if (info.scope === 'baseline') {
    // 无索引标志（整表重置 / 归档删主表）：该城数据尚未就绪才建「当前城市」基线；
    // 已就绪时仅推进 rev，绝不因为别城标志变化而整表分页扫描
    if (cityPullNeeded(currentCity)) await syncAll({ forceFull: true })
    else writeStorage(lastRevKey(currentCity), info.rev)
    return
  }
  const out = emptySyncOut()
  const ok = await applyRemoteChanges(info.changes, info.rev, out)
  console.log('[cloud.poll] 增量拉取完成 ok=', ok, 'pulled=', out.pulled, 'removed=', out.removed, '变化=', JSON.stringify(info.changes || {}))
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

/** 读取失效 fileID 黑名单 */
function readInvalidMedia() {
  const v = readStorage(INVALID_MEDIA_KEY, {})
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
}

/** 判断 fileID 是否已被标记为失效（不应再加载或复用） */
function isInvalidMedia(fileID) {
  const id = String(fileID || '')
  if (!id || id.indexOf('cloud://') !== 0) return false
  return !!readInvalidMedia()[id]
}

/** 标记 fileID 失效：加入黑名单，并清理上传缓存里指向它的映射，避免下次复用失效 ID */
function markInvalidMedia(fileID) {
  const id = String(fileID || '')
  if (id.indexOf('cloud://') !== 0) return false
  const bad = readInvalidMedia()
  if (!bad[id]) {
    bad[id] = Date.now()
    const keys = Object.keys(bad)
    if (keys.length > INVALID_MEDIA_MAX) {
      keys.sort((a, b) => bad[a] - bad[b]).slice(0, keys.length - INVALID_MEDIA_MAX).forEach((k) => delete bad[k])
    }
    writeStorage(INVALID_MEDIA_KEY, bad)
  }
  const cache = readStorage(UPLOAD_CACHE_KEY, {}) || {}
  let changed = false
  Object.keys(cache).forEach((p) => {
    if (cache[p] === id) { delete cache[p]; changed = true }
  })
  if (changed) writeStorage(UPLOAD_CACHE_KEY, cache)
  return true
}

/** 单个媒体文件上传到云存储，返回 fileID；失败返回 MEDIA_UPLOAD_FAILED（null），绝不返回本地路径。
 * 上传前先查本地缓存（本地路径 → fileID），命中但 fileID 已失效时删除缓存重新上传 */
function uploadMedia(path) {
  return new Promise((resolve) => {
    const p = String(path || '')
    // 只有真实本地文件路径（wxfile:// / http://usr / http://tmp）才需要上传；
    // cloud:// 已是云存储、https 网络地址、以及 /assets/ 等包内资源一律原样返回，不上传
    if (!p || /^cloud:\/\//.test(p) || !isLocalFilePath(p)) {
      resolve(path)
      return
    }
    if (!ready()) {
      resolve(MEDIA_UPLOAD_FAILED)
      return
    }
    const cache = readStorage(UPLOAD_CACHE_KEY, {}) || {}
    if (cache[path]) {
      if (!isInvalidMedia(cache[path])) {
        resolve(cache[path])
        return
      }
      delete cache[path]
      writeStorage(UPLOAD_CACHE_KEY, cache)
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
          resolve(res.fileID)
        } else {
          resolve(MEDIA_UPLOAD_FAILED)
        }
      },
      fail: (e) => {
        noteCloudError(e)
        resolve(MEDIA_UPLOAD_FAILED)
      }
    })
  })
}

/** 图片数组分批上传：限制并发并批间让出主线程，避免多张图片同时上传卡顿 / 内存飙升；过滤上传失败项 */
async function uploadMediaList(list) {
  const arr = Array.isArray(list) ? list : []
  if (!arr.length) return []
  const out = []
  for (let i = 0; i < arr.length; i += MEDIA_UPLOAD_BATCH) {
    const chunk = arr.slice(i, i + MEDIA_UPLOAD_BATCH)
    const uploaded = await Promise.all(chunk.map((p) => uploadMedia(p)))
    uploaded.forEach((v) => { if (v !== MEDIA_UPLOAD_FAILED) out.push(v) })
    if (i + MEDIA_UPLOAD_BATCH < arr.length) await yieldToMain()
  }
  return out
}

/** 把上传结果归一化：失败标记 / 已失效 fileID 一律置空，避免写脏云端 */
function normalizeUploadedMedia(v) {
  if (v === MEDIA_UPLOAD_FAILED || v == null) return ''
  const s = String(v)
  return isInvalidMedia(s) ? '' : s
}

/** 把记录中的媒体字段（头像 / 语音 / 视频 / 封面 / 照片数组）上传到云存储 */
async function uploadRowMedia(row) {
  const out = Object.assign({}, row)
  out.avatar = normalizeUploadedMedia(await uploadMedia(row.avatar))
  out.voice = normalizeUploadedMedia(await uploadMedia(row.voice))
  out.video = normalizeUploadedMedia(await uploadMedia(row.video))
  out.videoThumb = normalizeUploadedMedia(await uploadMedia(row.videoThumb))
  out.images = await uploadMediaList(row.images)
  return out
}

/** 场馆补充表单 / 正式覆盖里的音视频上传 */
async function uploadVenueInfoMedia(item) {
  const out = Object.assign({}, item)
  out.voice = normalizeUploadedMedia(await uploadMedia(out.voice))
  out.video = normalizeUploadedMedia(await uploadMedia(out.video))
  out.videoThumb = normalizeUploadedMedia(await uploadMedia(out.videoThumb))
  out.images = await uploadMediaList(out.images)
  return out
}

/** 把对象里所有等于 fileID 的媒体字段置空（含 images / media 数组元素）；
 *  返回是否发生修改。用于「检测到文件丢失 → 置空该对象 url → 防止下次加载」 */
const MEDIA_TEXT_FIELDS = ['avatar', 'voice', 'video', 'videoThumb', 'fromAvatar', 'poster']
function cleanMediaRefsInObject(obj, fileID) {
  if (!obj || typeof obj !== 'object') return false
  let changed = false
  MEDIA_TEXT_FIELDS.forEach((k) => {
    if (obj[k] === fileID) { obj[k] = ''; changed = true }
  })
  if (Array.isArray(obj.images)) {
    const next = obj.images.map((u) => (u === fileID ? '' : u)).filter(Boolean)
    if (next.length !== obj.images.length) { obj.images = next; changed = true }
  }
  if (Array.isArray(obj.media)) {
    const next = []
    obj.media.forEach((m) => {
      if (!m) return
      if (typeof m === 'string') { if (m !== fileID) next.push(m); else changed = true; return }
      if (m.url === fileID) { changed = true; return }
      next.push(m)
    })
    if (changed && next.length !== obj.media.length) obj.media = next
  }
  return changed
}

/** 清理所有本地存储（三张表 / 留言 / 场馆补充与详情）里指向失效 fileID 的引用，
 *  写回本地并标脏 → 下次同步自然把置空后的字段覆盖到云端文档，避免各端反复加载失效文件 */
function clearMissingMediaRefs(fileID) {
  const id = String(fileID || '')
  if (id.indexOf('cloud://') !== 0) return 0
  markInvalidMedia(id)
  let cleared = 0
  const cleanList = (key, isTable) => {
    const list = readStorage(key, [])
    if (!Array.isArray(list) || !list.length) return
    let changed = false
    list.forEach((row) => {
      if (row && cleanMediaRefsInObject(row, id)) { changed = true; cleared++ }
    })
    if (changed) {
      if (isTable) writeTableStorage(key, list)
      else writeStorage(key, list)
    }
  }
  TABLE_KEYS.forEach((k) => cleanList(k, true))
  cleanList(MSG_KEY, false)
  cleanList(venueInfo.SUPPLEMENT_KEY, false)
  // 场馆详情是以 id 为键的对象字典
  const details = readStorage(venueInfo.DETAIL_KEY, {})
  if (details && typeof details === 'object' && !Array.isArray(details)) {
    let changed = false
    Object.keys(details).forEach((k) => {
      if (details[k] && cleanMediaRefsInObject(details[k], id)) { changed = true; cleared++ }
    })
    if (changed) writeStorage(venueInfo.DETAIL_KEY, details)
  }
  if (cleared) {
    tableMod.invalidateCache()
    markDirty() // 把置空后的记录推到云端，清理云端文档内的失效 fileID
  }
  return cleared
}

/** 渲染层检测到媒体文件丢失时调用：标记失效 + 清理本地/云端对该 fileID 的引用 */
function reportMissingMedia(fileID) {
  const id = String(fileID || '')
  if (id.indexOf('cloud://') !== 0) return 0
  return clearMissingMediaRefs(id)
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
    noteCloudError(e)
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
    noteCloudError(e)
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
/** 最近一次 pushRecord 失败的错误文本：供批量上传识别云开发限流（-405015）等平台级错误 */
let lastPushError = ''
function getLastPushError() { return lastPushError }

async function pushRecord(row) {
  if (!ready() || !row || !row.id) return false
  const cat = recordCategory(row)
  try {
    const data = await uploadRowMedia(row)
    data.city = String(row.city || '').trim() || currentCityName()
    if (cat !== 'buddy') {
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
      // 所有场馆数据统一进 poi<code>：行内 collection 标记基表，本地 id 保留供 POI 链路转 venue
      data.collection = recordBase(cat)
      data.source = 'client_record'
      data.id = row.id
    }
    data.cloudSynced = true
    const col = recordCollection(cat, data.city)
    await db().collection(col).doc(recordDocId(row.id, cat)).set({ data })
    // 同步过程内部不再 markDirty / 抬远端 rev（避免同步自身触发下一轮同步形成循环）；
    // 其他端的通知由 syncAll 成功后统一 bump 一次
    console.log('[cloud.pushRecord 成功]', row && row.id, '→ 集合:', col, ', city=', data.city)
    return true
  } catch (e) {
    lastPushError = String((e && (e.errMsg || e.message || e.errCode)) || e)
    noteCloudError(e)
    const col = recordCollection(cat, String((row && row.city) || ''))
    const errMsg = String((e && (e.errMsg || e.message || e.errCode)) || e)
    // 区分「集合不存在」（需到云开发控制台手动创建）与「权限不足」（需放宽为所有用户可读写）
    if (isCollectionMissing(errMsg)) {
      console.error('[cloud.pushRecord 失败] 集合不存在，请到云开发控制台手动创建集合「' + col + '」并设为「所有用户可读，仅创建者可写」：', row && row.id, errMsg)
    } else if (/permission|denied|unauthorized|forbidden/i.test(errMsg)) {
      console.error('[cloud.pushRecord 失败] 集合「' + col + '」权限不足，请在云开发控制台放宽权限：', row && row.id, errMsg)
    } else {
      console.error('[cloud.pushRecord 失败]', row && row.id, '集合:', col, e)
    }
    return false
  }
}

/** 普通用户只检索有效数据：排除历史标记与已过期记录（无效行会被归档到历史表） */
function isValidDoc(d) {
  if (!d) return false
  if (d.isHistory === true) return false
  if (d.expireAt && Number(d.expireAt) <= Date.now()) return false
  return true
}

/* ---------------- 无效数据归档（全局唯一历史数据表 history） ---------------- */

/**
 * 主表只保留有效数据：一旦判定过期（expireAt <= now）或成为历史（isHistory），
 * 就把整条文档写入唯一的 history 集合，再从主表物理删除。
 * history 全局单表、不按城市分表：文档 id 前缀与行内 sourceCollection / sourceBase /
 * cityCode / city / sourceDocId 都标明来自哪张 <code> 主表，管理员可按 cityCode 分城市统计 / 清理。
 * history 不参与任何客户端常规拉取（全量 / 增量 / 30 秒轮询都不读它），
 * 只在归档写入、管理员统计 / 清理、主动归档过期数据时访问；
 * 主表体积不再随历史数据无限增长，全量分页次数与读请求数随之下降。
 *
 * 归档顺序为「先写历史表，再删主表」：写成功但删除失败时主表保留该行，
 * 下次执行重试（历史表 set 幂等覆盖），不会丢数据。
 *
 * 执行权：物理转移统一由超管面板手动触发的本地异步归档（archiveInvalidLocal）执行，
 * 走下方 archiveCloudDoc / archiveDocBySource / archivePoiInvalidDocs 等客户端直读写函数
 * （不调用云函数，archiveCloudDoc 有超管会话守卫）。
 * 普通用户同步只走 noticeInvalidEntries：写 sync_flags removed* 通知各端，不删主表。
 */
const HISTORY_COLLECTION = 'history'
const ARCHIVE_BATCH_SIZE = 8
/** 云存储 deleteFile 单次上限（微信限制 50）；清理历史数据时批量删除关联 media/ 文件 */
const MEDIA_DELETE_BATCH = 20
let _lastArchiveError = ''

/** 来源集合名末尾的三位城市序号；无序号时按当前城市兜底 */
function collectionCityCode(collectionName) {
  const m = String(collectionName || '').match(/(\d{3})$/)
  return m ? m[1] : cityCode(currentCityName())
}

function invalidReason(d) {
  if (!d) return ''
  if (d.isHistory === true) return 'history'
  if (d.expireAt && Number(d.expireAt) <= Date.now()) return 'expired'
  return ''
}

/** 历史表行的分类（管理员统计 / 按分类清理用：free / training / buddy / message） */
function archiveCategory(collectionName, doc) {
  const base = String(collectionName || '').replace(/\d{3}$/, '')
  if (base === 'messages') return 'message'
  if (base === 'buddy_records') return 'buddy'
  if (base === 'poi') {
    const c = doc && (doc.collection || doc.category)
    if (c === 'freeTables' || c === 'free') return 'free'
    if (c === 'Tablse' || c === 'training') return 'training'
  }
  return recordCategory(doc)
}

/** 历史表文档 id：来源集合名(含城市 code) + 原云端 _id，
 *  保证不同 code 主表中同名文档（以及不同基表）不会互相覆盖 */
function archiveDocId(collectionName, docId) {
  return String(collectionName || '') + '_' + String(docId)
}

/** 归档行带上来源与城市序号：单表内即可区分来自不同 code 主表的数据 */
function buildArchiveData(collectionName, doc, reason, city) {
  const data = Object.assign({}, doc)
  delete data._id      // 云端系统字段，set 时不能携带
  delete data._openid
  const id = String(doc._id || doc.id || '')
  const code = collectionCityCode(collectionName)
  const cityObj = cityByCode(code)
  data.sourceCollection = collectionName
  data.sourceBase = String(collectionName || '').replace(/\d{3}$/, '')
  data.cityCode = code
  data.city = (cityObj && cityObj.name) || city || currentCityName()
  data.sourceDocId = id
  data.category = archiveCategory(collectionName, doc)
  data.archivedAt = Date.now()
  data.archiveReason = reason || invalidReason(doc) || 'history'
  data.isHistory = true
  data.invalidAt = Number(doc.invalidAt) || data.archivedAt
  return data
}

/** 归档单条云端文档：写历史表 → 删除主表。失败返回 false（主表保留，下次重试）
 *  注意：由超管面板手动触发的本地异步归档（archiveInvalidLocal）调用；
 *  有超管会话守卫，普通用户会话一律拒绝，避免权限被客户端扩散。 */
async function archiveCloudDoc(collectionName, doc, city) {
  if (!isSuperAdminClient() || !ready() || !doc || readQuotaBlocked()) return false
  const docId = String(doc._id || doc.id || '')
  if (!docId) return false
  const targetCity = city || currentCityName()
  try {
    await db()
      .collection(HISTORY_COLLECTION)
      .doc(archiveDocId(collectionName, docId))
      .set({ data: buildArchiveData(collectionName, doc, invalidReason(doc), targetCity) })
  } catch (e) {
    _lastArchiveError = '写历史表 ' + HISTORY_COLLECTION +
      ' 失败（需在云开发控制台创建该集合并设为「所有用户可读写」）：' +
      String((e && (e.errMsg || e.message)) || e)
    // 历史表不可用时退化为打历史标记，各端仍会过滤，不会反复拉同一条无效数据
    try {
      await db().collection(collectionName).doc(docId)
        .update({ data: { isHistory: true, invalidAt: Date.now() } })
    } catch (e2) { /* 权限不足：留待下次同步重试 */ }
    return false
  }
  try {
    await db().collection(collectionName).doc(docId).remove()
  } catch (e) {
    if (!isDocNotFound(e)) {
      _lastArchiveError = '删除主表失败（需把集合权限设为「所有用户可读写」）：' +
        String((e && (e.errMsg || e.message)) || e)
      // 兜底：至少打上历史标记，让各端继续过滤（权限不足时更新也可能失败，忽略）
      try {
        await db().collection(collectionName).doc(docId)
          .update({ data: { isHistory: true, invalidAt: Date.now() } })
      } catch (e2) { /* 权限不足：留待下次全量同步重试 */ }
      return false
    }
  }
  return true
}

/** 按「集合 + 文档 id」读取后归档（待标记无效队列 / 管理员单条标记用） */
async function archiveDocBySource(collectionName, docId, city) {
  if (!ready() || !docId || readQuotaBlocked()) return false
  try {
    const res = await db().collection(collectionName).doc(docId).get()
    const d = res && res.data
    if (!d) return true // 主表已无该文档：视为清理完成
    return await archiveCloudDoc(collectionName, Object.assign({}, d, { _id: docId }), city)
  } catch (e) {
    if (isDocNotFound(e)) return true
    noteCloudError(e)
    return false
  }
}

/** 批量归档拉回的无效行，返回被删除的 id 与供 sync_flags 通知其他端的 changes */
async function archiveInvalidEntries(entries) {
  const list = (entries || []).filter((x) => x && x.collection && x.doc && invalidReason(x.doc))
  const changes = {}
  if (!list.length || !ready() || readQuotaBlocked()) return { archived: [], changes }
  const results = await runBatched(list, ARCHIVE_BATCH_SIZE, async (item) => {
    const ok = await archiveCloudDoc(item.collection, item.doc, item.city)
    if (!ok) return null
    const id = String(item.doc._id || item.doc.id || '')
    const cat = archiveCategory(item.collection, item.doc)
    if (cat === 'message') addChange(changes, 'removedMessages', id)
    else addChange(changes, 'removedRecords', { id, category: cat })
    return id
  })
  return { archived: results.filter(Boolean), changes }
}

/**
 * poi<code> 中判定无效的存量行也迁入唯一的 history 表并从主表删除。
 * POI 链路（utils/poiLocal.js）不走 pullRecords，不能靠全量拉回顺带归档；
 * 这里按条件精准查询「isHistory / 已过期」的行，不做全表分页扫描，尽量少耗读请求。
 * 归档后 poiLocal 的 where({isHistory: neq(true)}) 自然少拉数据。
 */
async function archivePoiInvalidDocs(city) {
  if (!ready() || readQuotaBlocked()) return { archived: [] }
  const col = cityTable(COL_POI, city || currentCityName())
  const _ = db().command
  const queries = [{ isHistory: true }, { expireAt: _.lte(Date.now()) }]
  let archived = []
  for (const where of queries) {
    // 每轮都从第一页开始：删掉一条后后面的行会前移；某轮无任何成功即停止，避免失败时死循环
    for (let round = 0; round < 20; round++) {
      let res
      try {
        res = await db().collection(col).where(where).limit(PULL_PAGE).get()
      } catch (e) {
        noteCloudError(e)
        break // 集合不存在 / 读取失败：留待下次全量同步
      }
      const rows = (res && res.data) || []
      if (!rows.length) break
      const okIds = await runBatched(rows, ARCHIVE_BATCH_SIZE, async (d) => {
        const ok = await archiveCloudDoc(col, Object.assign({}, d), city)
        return ok ? String(d._id || d.id || '') : null
      })
      const done = okIds.filter(Boolean)
      archived = archived.concat(done)
      if (!done.length || rows.length < PULL_PAGE) break
      await yieldToMain()
    }
  }
  return { archived }
}

/* ---------------- 超级管理员专属：归档通道（本地异步直读写，不调用云函数） ---------------- */

let _superArchiveRunning = false
let _lastSuperArchive = null

/** 本地待归档队列 → 云端 { collection, docId } 列表，交给本地归档统一转移 */
function pendingArchiveTargets() {
  const out = []
  const seen = {}
  const city = currentCityName()
  const push = (collection, docId) => {
    const key = String(collection) + '|' + String(docId)
    if (!docId || seen[key]) return
    seen[key] = true
    out.push({ collection: String(collection), docId: String(docId) })
  }
  ;(readStorage(PENDING_INVALIDS, []) || []).forEach((item) => {
    const id = typeof item === 'string' ? item : item && item.id
    if (!id) return
    const cat = typeof item === 'string' ? recordCategory({ id }) : (item && item.category) || recordCategory({ id })
    const c = typeof item === 'string' ? city : (item && item.city) || city
    push(recordCollection(cat, c), recordDocId(id, cat))
  })
  ;(readStorage(PENDING_MSG_INVALIDS, []) || []).forEach((item) => {
    const id = typeof item === 'string' ? item : item && item.id
    if (!id) return
    const c = typeof item === 'string' ? city : (item && item.city) || city
    push(cityTable('messages', c), id)
  })
  return out
}

/** 本地归档成功转移后，把对应项从本地待归档队列移除 */
function clearPendingArchiveTargets(cleared) {
  const done = {}
  ;(cleared || []).forEach((x) => {
    if (x && x.docId) done[String(x.collection) + '|' + String(x.docId)] = true
  })
  if (!Object.keys(done).length) return
  const city = currentCityName()
  const keyOf = (item, isMsg) => {
    const id = typeof item === 'string' ? item : item && item.id
    if (!id) return ''
    const c = typeof item === 'string' ? city : (item && item.city) || city
    if (isMsg) return cityTable('messages', c) + '|' + String(id)
    const cat = typeof item === 'string' ? recordCategory({ id }) : (item && item.category) || recordCategory({ id })
    return recordCollection(cat, c) + '|' + recordDocId(id, cat)
  }
  const clean = (key, isMsg) => {
    const list = readStorage(key, []) || []
    const kept = list.filter((item) => !done[keyOf(item, isMsg)])
    if (kept.length !== list.length) writeStorage(key, kept)
  }
  clean(PENDING_INVALIDS, false)
  clean(PENDING_MSG_INVALIDS, true)
}

/**
 * 本地归档（客户端直读写，不调用云函数）：
 * 按待归档队列逐条「先写 history 再删主表」，并顺带迁出当前城市 poi<code> 的存量无效行。
 * 全程为异步数据库操作（Promise），失败项保留、下次手动归档重试；
 * 返回 { ok, archived, cleared }，cleared 用于清掉本地待归档队列。
 */
async function archiveInvalidLocal() {
  const city = currentCityName()
  const pending = pendingArchiveTargets()
  const cleared = []
  let archived = 0
  await runBatched(pending, ARCHIVE_BATCH_SIZE, async (item) => {
    if (readQuotaBlocked()) return
    const ok = await archiveDocBySource(item.collection, item.docId, city)
    if (ok) {
      archived += 1
      cleared.push({ collection: item.collection, docId: item.docId })
    }
  })
  if (!readQuotaBlocked()) {
    const poi = await archivePoiInvalidDocs(city)
    archived += (poi.archived || []).length
  }
  resetArchivePendingLocal() // 复位累计提醒计数，并记录本次执行时间（失败静默）
  return { ok: true, mode: 'local', archived, cleared }
}

/**
 * 触发超管归档（本地异步直读写，不调用云函数）：
 * 普通用户会话直接跳过，只有超级管理员在面板手动点击「归档过期数据」时才执行（登录不自动触发）。
 * 失败项保留、下次重试；异常转成结构化结果，不抛异常、不阻断同步。
 */
function callSuperAdminArchive() {
  if (!isSuperAdminClient()) {
    return Promise.resolve({ ok: false, skipped: true, msg: '非超级管理员会话，不触发归档' })
  }
  if (!ready()) return Promise.resolve({ ok: false, msg: '云开发未就绪' })
  if (_superArchiveRunning) return Promise.resolve({ ok: false, skipped: true, msg: '归档任务正在执行' })
  _superArchiveRunning = true

  return archiveInvalidLocal().then(
    (result) => {
      _superArchiveRunning = false
      const r = result || { ok: false, msg: '本地归档无返回' }
      _lastSuperArchive = Object.assign({ at: Date.now() }, r)
      if (r.ok) {
        clearPendingArchiveTargets(r.cleared)
        markDirty() // 抬 sync_flags，让其他端感知主表已被清理
      }
      return r
    },
    (e) => {
      _superArchiveRunning = false
      const r = { ok: false, mode: 'local', msg: '本地归档异常：' + String((e && (e.errMsg || e.message)) || e) }
      _lastSuperArchive = Object.assign({ at: Date.now() }, r)
      return r
    }
  )
}

/**
 * 普通用户同步时：拉回的无效行只写进 sync_flags 的 removed* 通知各端，不删云端主表。
 * 物理转移（整条写 history + 删主表）统一由超管面板手动触发的本地异步归档执行；
 * 普通用户同步不删主表，也不承担权限不足 / 读配额超限风险。
 */
function noticeInvalidEntries(entries) {
  const changes = {}
  const list = (entries || []).filter((x) => x && x.doc && invalidReason(x.doc))
  list.forEach((item) => {
    const id = String(item.doc._id || item.doc.id || '')
    const cat = archiveCategory(item.collection, item.doc)
    if (cat === 'message') addChange(changes, 'removedMessages', id)
    else addChange(changes, 'removedRecords', { id, category: cat })
  })
  return { noticed: list.length, changes }
}

/** 本地三张表与留言缓存：判定过期 / 历史的行直接从本地数据表清除（本地不另存历史表） */
function pruneLocalInvalidRows() {
  let removed = 0
  TABLE_KEYS.forEach((key) => {
    const rows = readStorage(key, [])
    if (!Array.isArray(rows) || !rows.length) return
    const kept = rows.filter((r) => !r || !r.id || isValidDoc(r))
    if (kept.length !== rows.length) {
      removed += rows.length - kept.length
      writeStorage(key, kept)
    }
  })
  const msgs = readStorage(MSG_KEY, [])
  if (Array.isArray(msgs) && msgs.length) {
    const keptMsgs = msgs.filter((m) => !m || !m.id || isValidDoc(m))
    if (keptMsgs.length !== msgs.length) {
      removed += msgs.length - keptMsgs.length
      writeStorage(MSG_KEY, keptMsgs)
    }
  }
  if (removed) tableMod.invalidateCache()
  return removed
}

/** 分页拉取整个集合：小程序端单次 get 上限 20 条。
 * 先取第一页：数据少时一次请求即结束；数据多时低并发分批推进。
 * 并发从 8 降到 3 并加轮间间隔：8 并发分页极易触发客户端请求数限流（-405015），
 * 一旦某一页失败整次 pullAll 返回 null → doSyncAll 直接跳过合并 → 冷启动一条搭子都写不进本地。
 * 单页失败按限流 / 普通错误分别退避重试，仍失败才放弃（调用方不会把失败当作"远端为空"误删本地）。 */
const PULL_PAGE = 20
const PULL_CONCURRENCY = 3
const PULL_ROUND_GAP_MS = 60
const PULL_RETRY_MAX = 3
let _lastPullError = ''
/** 本会话遇到过「集合不存在」的云端集合名（诊断用；集合不存在 = 该集合 0 条记录，不是同步失败） */
let _missingCollections = {}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 云数据库集合尚未创建：get() 会报 COLLECTION_NOT_EXIST / Db or Table not exist。
 * 这与「拉取失败」语义完全不同——集合不存在即该城市该类记录为 0 条，
 * 绝不能因此让整个全量同步放弃（旧行为会让三张本地表全部写不进、首次同步永远待完成）。 */
function isCollectionMissing(msg) {
  return /COLLECTION_NOT_EXIST|Db or Table not exist|ResourceNotFound|not\s*exist|notexist|不存在|table\s+not\s+found/i
    .test(String(msg || ''))
}

function markCollectionMissing(name) {
  _missingCollections[name] = true
  // 之前若把该集合记成拉取错误，既然已按空集合处理就清掉，避免诊断一直显示旧错误
  if (String(_lastPullError).indexOf(name + '：') === 0) _lastPullError = ''
  console.warn('[cloud.pullAll] 集合不存在，按 0 条记录处理：' + name)
}

async function pullAll(collectionName) {
  // 熔断期内不再发任何读请求（返回 null = 拉取失败，调用方跳过合并，本地缓存保持原样）
  if (readQuotaBlocked()) return null
  const all = []
  // 只拉有效记录：排除 isHistory=true（已标历史、待归档到 history 表），大幅降低全量分页读请求数。
  // 历史记录不再被拉回，改由合并阶段「远端缺失 → 本地移除」同步删除（与 POI 链路 where isHistory neq(true) 一致）
  const query = (s) =>
    db().collection(collectionName).where({ isHistory: cmd().neq(true) }).orderBy('_id', 'asc').skip(s).limit(PULL_PAGE).get()
  const queryWithRetry = async (s) => {
    let lastErr = null
    for (let attempt = 0; attempt < PULL_RETRY_MAX; attempt++) {
      try {
        return await query(s)
      } catch (e) {
        lastErr = e
        const msg = String((e && (e.errMsg || e.message)) || e)
        // 集合不存在重试也不会出现，立即退出，省掉 3 次无谓退避
        if (isCollectionMissing(msg)) throw e
        // 客户端请求数超限（-405015）：限流期内重试只会继续失败并延长限流，立即停止本轮拉取
        if (isClientRateLimitError(msg)) {
          noteClientRateLimit(msg)
          throw e
        }
        // 读配额超限（套餐额度用尽）：重试只会继续失败并消耗请求，
        // 立即全局熔断所有云端读取，冷却期内只用本地缓存
        if (isReadQuotaError(msg)) {
          noteReadQuotaError(msg)
          throw e
        }
        const limited = /exceed|frequency|throttl|too many|limit/i.test(msg)
        await sleep(limited ? 600 * (attempt + 1) : 150 * (attempt + 1))
      }
    }
    throw lastErr || new Error('pullAll page failed at ' + s)
  }
  try {
    const first = await queryWithRetry(0)
    const firstData = (first && first.data) || []
    for (let i = 0; i < firstData.length; i++) all.push(firstData[i])
    if (firstData.length < PULL_PAGE) {
      _lastPullError = ''
      return all.map((d) => Object.assign({}, d, { id: d._id }))
    }
    let skip = PULL_PAGE
    for (;;) {
      const skips = []
      for (let i = 0; i < PULL_CONCURRENCY; i++) skips.push(skip + i * PULL_PAGE)
      const batches = await Promise.all(skips.map(queryWithRetry))
      let short = false
      batches.forEach((res) => {
        const data = (res && res.data) || []
        for (let i = 0; i < data.length; i++) all.push(data[i])
        if (data.length < PULL_PAGE) short = true
      })
      if (short) break
      skip += PULL_CONCURRENCY * PULL_PAGE
      // 轮间让出主线程并控制请求速率，避免连续大量请求阻塞界面 / 触发限流
      await sleep(PULL_ROUND_GAP_MS)
    }
    _lastPullError = ''
    return all.map((d) => Object.assign({}, d, { id: d._id }))
  } catch (e) {
    const msg = String((e && (e.errMsg || e.message)) || e)
    if (isCollectionMissing(msg)) {
      markCollectionMissing(collectionName)
      const empty = []
      empty.missing = true // 调用方可据此跳过该分类的「远端为空」删除同步
      return empty
    }
    if (isClientRateLimitError(msg)) {
      noteClientRateLimit(msg)
      _lastPullError = collectionName + '：' + CLIENT_LIMIT_TIP
      return null
    }
    if (isReadQuotaError(msg)) {
      noteReadQuotaError(msg)
      _lastPullError = collectionName + '：读请求配额用尽，已暂停云端读取（本地缓存可用）'
      // 全局提示已打过，不再逐集合 console.error 刷屏
      return null
    }
    _lastPullError = collectionName + '：' + msg
    console.error('[cloud.pullAll 失败]', _lastPullError)
    return null
  }
}

/** 本会话被判定为「不存在、按空集合处理」的云端集合名列表（诊断用） */
function getMissingCollections() {
  return Object.keys(_missingCollections)
}

/** 拉取云端运行期记录（含历史标记，供多端删除同步；新增合并时再按有效性过滤）。
 * 场馆类数据已全部并入 poi<code>，由 poiLocal / _loadTabPoiVenues 读取并转成场馆，
 * 不再存在 freeTables<code> / Tablse<code> 分表；这里只拉搭子集合 buddy_records<code>。
 * 某一张表失败只跳过该分类，其余照常合并；全部失败才返回 null
 * （避免把「拉取失败」当成「远端为空」误删本地缓存）。 */
async function pullRecords() {
  if (!ready()) return null
  const city = currentCityName()
  const cols = [cityTable(COL_BUDDY, city)]
  const categoryByCol = {}
  categoryByCol[cols[0]] = 'buddy'
  const all = []
  const seen = {}
  const counts = {}
  const failedCats = []
  const missingCats = []
  for (const col of cols) {
    const rows = await pullAll(col)
    if (!rows) {
      failedCats.push(categoryByCol[col])
      continue
    }
    if (rows.missing) missingCats.push(categoryByCol[col])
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
  if (failedCats.length === cols.length) return null
  // 数组附加元信息（不参与 forEach / JSON 序列化），供 doSyncAll 精确跳过受影响分类
  all.failedCats = failedCats
  all.missingCats = missingCats
  return all
}

/** 使云端记录无效：只打 isHistory 标记（不删主表）；物理转移由超管本地归档统一执行。
 *  无写权限（他人创建）时返回 false，留在待归档队列，随本地归档的 pending 一起转移。 */
async function invalidateRecord(id, category, city) {
  if (!ready() || !id) return false
  const cat = category || recordCategory({ id })
  const col = recordCollection(cat, city)
  try {
    await db().collection(col).doc(recordDocId(id, cat))
      .update({ data: { isHistory: true, invalidAt: Date.now() } })
    // 同步过程内部不再 markDirty / 抬远端 rev（理由同 pushRecord）
    return true
  } catch (e) {
    return isDocNotFound(e) // 主表已无该文档：视为处理完成
  }
}

/** 检查云端单条记录是否有效：存在、未标记历史（isHistory）、未过期（expireAt）。
 * 返回 true = 有效（或无法判定，不阻断操作）；false = 云端已删除 / 标记历史 / 已过期 */
async function checkRecordValid(id, category, city) {
  if (!ready() || !id || readQuotaBlocked()) return true
  const cat = category || recordCategory({ id })
  const col = recordCollection(cat, city)
  try {
    const res = await db().collection(col).doc(recordDocId(id, cat)).get()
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
  // 场馆表还没拉到 / 写入失败时不能据此判定「关联场馆丢失」，
  // 否则会把全部 cloudSynced 搭子一次性从本地删掉（表现为冷启动没有搭子数据）。
  if (!Object.keys(venueMap).length) return
  const venueValid = (locId) => {
    if (!locId || String(locId).indexOf('u-') !== 0) return true
    const row = venueMap[locId]
    return !!row && row.isHistory !== true && !(row.expireAt && Number(row.expireAt) <= Date.now())
  }
  const rows = readStorage('table_buddy', [])
  if (!Array.isArray(rows)) return
  const kept = rows.filter((r) => !r || !r.id || !r.cloudSynced || venueValid(r.locId))
  // 兜底：一次要删掉全部搭子时宁可不删，等下次场馆数据齐了再判
  if (kept.length !== rows.length && kept.length === 0) return
  if (kept.length !== rows.length) {
    writeStorage('table_buddy', kept)
    tableMod.invalidateCache()
  }
}

/**
 * 保存搭子前 / 切到搭子列表时刷新：
 * 首次进入或客户端选择了异地城市且该城数据尚未就绪：只建立该城基线；
 * 之后只检查 sync_flags 变化标志并按 id 增量更新，
 * rev 未变化则直接使用本地 storage 缓存，避免每次切页都分页拉 6 个集合。
 * 返回 true = 本地缓存已就绪；false = 云端不可用 / 该城同步失败。
 */
async function refreshBuddies() {
  if (!ready()) return false
  try {
    if (cityPullNeeded(currentCityName())) {
      await syncAll({ forceFull: true })
      pruneInvalidBuddyLinks()
      return cityBaselineDone(currentCityName())
    }
    if (firstSyncNeeded()) markFirstSyncDone()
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
/** 本次登录会话的唯一令牌：用于「同名异地登录」检测与强制前次下线 */
let _userToken = null
/** 本次登录的本地时间戳：被踢检测用它与云端 lastLoginAt 比较（本机写入失败时也能检测） */
let _userLoginAt = 0

/** 生成本次登录会话的唯一令牌 */
function genSessionToken() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

/** 本地缓存的「本机登录会话」：记录最近一次登录的 docId / token，退后台后仍可据此识别自己的会话、检测是否被异地登录踢下线 */
const LOGIN_SESSION_KEY = 'cloud_login_session'

/** 登录文档 id：按昵称确定性生成 —— 同一用户永远只有这一条登录文档 */
function userSessionDocId(nick) {
  return 'ulog-' + encodeURIComponent(String(nick || '').trim())
}

/**
 * 获取登录者公网 IP：普通用户登录不调用云函数，本机无法直接取公网 IP，返回空字符串。
 * （登录记录仍异步直写云数据库 user 表，lastIp / sessions.ip 留空不阻断记录）
 */
function fetchLoginIp() {
  return Promise.resolve('')
}

/** 用户进入小程序：在**该用户的原登录文档**（ulog-昵称）上追加本次登录记录。
 * 文档结构：基本信息 + sessions 数组（[{ token, loginAt, exitAt, ip, latitude, longitude }]，每次登录追加一项，退出时回写对应 exitAt）。
 * 流程：先判断 docId 文档是否存在（get 不存在报 -502004 / not exist）→ 不存在先生成空文档 →
 * 再写入本次登录时间；同名异地登录时，把仍「未退出」的旧会话（不同 token）标记被踢（exitAt + kicked）强制前次下线。
 * 返回 { kicked, prevLatitude, prevLongitude, prevLoginAt }；集合不存在 / 云端不可用 / 权限不足时仅打日志，不阻断进入 */
async function userLogin(profile, location) {
  console.log('[cloud][userLogin] 进入, ready=', ready(), ', nick=', (profile && profile.nickname) || '')
  if (!ready() || !profile || !profile.nickname) return null
  const nick = String(profile.nickname || '').trim()
  const docId = userSessionDocId(nick)
  const loginAt = Date.now()
  const token = genSessionToken()
  const loginLat = location && isFinite(Number(location.latitude)) ? Number(location.latitude) : 0
  const loginLng = location && isFinite(Number(location.longitude)) ? Number(location.longitude) : 0
  _userDocId = docId
  _userSessionIdx = -1
  _userToken = token
  _userLoginAt = loginAt
  // 先落本机会话记录（含登录时间）：即使登录文档写入失败（如权限不足、并发覆盖），
  // 被踢检测仍可只靠「读云端 lastLoginAt」工作，不再依赖自己的会话出现在文档里
  try {
    wx.setStorageSync(LOGIN_SESSION_KEY, { docId: docId, token: token, nick: nick, loginAt: loginAt })
  } catch (e) {
    /* 忽略存储失败 */
  }

  // 0) 获取登录者公网 IP（普通用户登录不调用云函数，留空，不阻断登录记录）
  const ip = await fetchLoginIp()

  // 1) 先判断登录文档是否存在：get 不存在（-502004 / not exist）→ 置 exists = false
  let sessions = []
  let exists = true
  try {
    const res = await db().collection('user').doc(docId).get()
    sessions = Array.isArray((res && res.data && res.data.sessions)) ? res.data.sessions : []
  } catch (e) {
    if (isDocNotFound(e)) {
      // 文档不存在 → 后面先生成空文档
      exists = false
    } else {
      // 网络 / 权限等其他错误：不写入登录记录，仅打日志
      console.warn('[cloud][userLogin] 读取登录文档失败（可能是权限/网络）:', (e && (e.errMsg || e.message)) || e)
      _userDocId = null
      _userToken = null
      return null
    }
  }

  // 首登时间沿用原文档首条登录记录（读取后即固化，避免后续 map 改写影响）
  const firstLoginAt = exists && sessions.length
    ? (Number(sessions[0] && sessions[0].loginAt) || loginAt)
    : loginAt

  // 2) 同名异地登录检测：仍「未退出」的旧会话（不同 token）→ 标记被踢下线（exitAt + kicked）
  let kicked = false
  let prevLatitude = 0
  let prevLongitude = 0
  let prevLoginAt = 0
  sessions = sessions.map((s) => {
    if (!s) return s
    if (!s.exitAt && s.token !== token) {
      kicked = true
      prevLatitude = Number(s.latitude) || prevLatitude
      prevLongitude = Number(s.longitude) || prevLongitude
      prevLoginAt = Number(s.loginAt) || prevLoginAt
      return Object.assign({}, s, { exitAt: loginAt, kicked: true })
    }
    return s
  })

  // 3) 追加本次会话；登录次数很多时截断只保留最近 MAX_LOGIN_SESSIONS 条，避免文档体积持续增长
  const newSession = {
    token: token,
    loginAt: loginAt,
    exitAt: 0,
    ip: ip,
    latitude: loginLat,
    longitude: loginLng
  }
  sessions.push(newSession)
  if (sessions.length > MAX_LOGIN_SESSIONS) {
    sessions = sessions.slice(sessions.length - MAX_LOGIN_SESSIONS)
  }
  _userSessionIdx = sessions.length - 1

  try {
    if (!exists) {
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
            sessions: sessions
          }
        })
    } else {
      await db()
        .collection('user')
        .doc(docId)
        .update({
          data: {
            updatedAt: loginAt,
            city: String(profile.city || '').trim() || currentCityName(),
            firstLoginAt: firstLoginAt,
            lastIp: ip,
            lastLoginLatitude: loginLat,
            lastLoginLongitude: loginLng,
            lastLoginAt: loginAt,
            sessions: sessions
          }
        })
    }
    // 登录文档只是本机会话信息，不抬远端 rev / 不触发数据同步（避免无谓的全量读写）
  } catch (e) {
    console.warn('[cloud][userLogin] 登录文档写入失败（可能是权限/网络）:', (e && (e.errMsg || e.message)) || e)
    _userDocId = null
    _userToken = null
    _userSessionIdx = -1
    return null
  }
  console.log('[cloud][userLogin] 完成, kicked=', kicked, ', sessions 数=', sessions.length)
  return kicked
    ? { kicked: true, prevLatitude: prevLatitude, prevLongitude: prevLongitude, prevLoginAt: prevLoginAt }
    : { kicked: false }
}

/** 用户退出（退到后台 / 页面卸载）：在原登录文档的本次登录记录上补写退出时间。
 * 优先按本次会话令牌精确定位（被同名异地登录踢下线时其 exitAt 已被写，跳过不回写，避免误伤新会话）；
 * 找不到令牌时回退下标 / 最后一条未退出的记录 */
async function userLogout() {
  if (!ready() || !_userDocId) return
  const docId = _userDocId
  const idx = _userSessionIdx
  const token = _userToken
  _userDocId = null
  _userToken = null
  _userSessionIdx = -1
  try {
    // 读原文档 → 回写本次会话的 exitAt → 整体更新 sessions（避免数组下标点号路径的兼容问题）
    const res = await db().collection('user').doc(docId).get()
    const sessions = Array.isArray((res && res.data && res.data.sessions)) ? res.data.sessions : []
    let patched = false
    const byToken = token ? sessions.findIndex((s) => s && s.token === token) : -1
    if (byToken >= 0) {
      if (!sessions[byToken].exitAt) { sessions[byToken].exitAt = Date.now(); patched = true }
    } else if (idx >= 0 && sessions[idx] && !sessions[idx].exitAt) {
      sessions[idx].exitAt = Date.now()
      patched = true
    } else {
      // 兜底：补写最后一条还没退出时间的记录
      for (let i = sessions.length - 1; i >= 0; i--) {
        if (sessions[i] && !sessions[i].exitAt) {
          sessions[i].exitAt = Date.now()
          patched = true
          break
        }
      }
    }
    if (patched) {
      await db()
        .collection('user')
        .doc(docId)
        .update({ data: { sessions: sessions, updatedAt: Date.now() } })
    }
    // 退出时间只写本机登录文档，不抬远端 rev / 不触发数据同步
  } catch (e) {
  }
}

/** 校验本次会话是否被同名异地登录强制下线。两个判定信号：
 * 1) 主判定（只依赖「读」，本机登录文档写入失败 / 被并发覆盖时依然有效）：
 *    云端登录文档的 lastLoginAt 晚于本机本次登录时间 → 有同名账号在本机之后登录 → 本机被顶下线；
 * 2) 辅判定：文档里自己的会话被新登录显式标记 kicked: true。 */
async function checkKicked() {
  if (!ready()) return { kicked: false }
  let docId = _userDocId
  let token = _userToken
  let myLoginAt = _userLoginAt
  // 退后台后 userLogout 会清空内存态：从本地缓存恢复，保证「前次登录」的客户端仍能持续检测
  if (!docId || !myLoginAt) {
    try {
      const s = wx.getStorageSync(LOGIN_SESSION_KEY)
      if (s && s.docId) {
        docId = s.docId
        token = s.token || token
        myLoginAt = Number(s.loginAt) || myLoginAt
      }
    } catch (e) {
      /* 忽略 */
    }
  }
  if (!docId || !myLoginAt) return { kicked: false }
  try {
    const res = await db().collection('user').doc(docId).get()
    const d = (res && res.data) || null
    if (!d) return { kicked: false }
    const sessions = Array.isArray(d.sessions) ? d.sessions : []
    const mine = token ? sessions.find((s) => s && s.token === token) : null
    const marked = !!(mine && mine.kicked === true)
    // 主判定：云端最近登录时间晚于本机本次登录 → 有同名账号在之后登录过（只读即可判定）
    const lastLoginAt = Number(d.lastLoginAt) || 0
    const superseded = lastLoginAt > myLoginAt
    console.log('[cloud][checkKicked] 轮询: sessions=', sessions.length,
      ', 找到本机会话=', !!mine, ', 本机会话被踢=', marked,
      ', 云端lastLoginAt=', lastLoginAt, ', 本机loginAt=', myLoginAt, ', 被顶下线=', superseded)
    if (superseded || marked) {
      console.log('[cloud][checkKicked] 检测到本机已被同名异地登录顶下线')
    }
    return { kicked: superseded || marked }
  } catch (e) {
    console.warn('[cloud][checkKicked] 读取登录文档失败（可能是权限/网络）:', (e && (e.errMsg || e.message)) || e)
    return { kicked: false }
  }
}

/** 清理本机登录会话（退出登录 / 被强制下线时调用）：清空内存令牌与本地缓存，停止异地踢下线检测 */
function clearLoginSession() {
  _userDocId = null
  _userToken = null
  _userSessionIdx = -1
  _userLoginAt = 0
  try {
    wx.removeStorageSync(LOGIN_SESSION_KEY)
  } catch (e) {
    /* 忽略 */
  }
}

/* ---------------- 留言已读游标 ---------------- */

/** 在线判定窗口：最近 5 分钟内有登录 / 活动视为在线 */
const PRESENCE_WINDOW = 5 * 60 * 1000

/** 由登录文档计算在线状态：{ online, lastActiveAt }；无文档返回 null */
function presenceFromDoc(d) {
  if (!d) return null
  const sessions = Array.isArray(d.sessions) ? d.sessions : []
  const last = sessions.length ? sessions[sessions.length - 1] : null
  // 最后一次活动：会话已退出取 exitAt，未退出（在线或异常退出）取 loginAt
  const lastActive = last
    ? (Number(last.exitAt) || Number(last.loginAt) || 0)
    : (Number(d.lastLoginAt) || Number(d.updatedAt) || Number(d.createdAt) || 0)
  return {
    online: !!lastActive && (Date.now() - lastActive) < PRESENCE_WINDOW,
    lastActiveAt: lastActive || 0
  }
}

/** 拉取对方的登录文档（ulog-<peer>），判定在线状态：{ online, lastActiveAt }；拉不到返回 null */
async function pullPeerPresence(peer) {
  if (!ready() || !peer) return null
  try {
    const res = await db().collection('user').doc(userSessionDocId(peer)).get()
    return presenceFromDoc((res && res.data) || null)
  } catch (e) {
    return null
  }
}

/**
 * 批量拉取多个对方的登录文档，判定在线状态。
 * 一次 where(_id in) 查询取回所有文档，返回 { '<peer>': { online, lastActiveAt } | null }。
 */
async function pullPeerPresences(peers) {
  const list = (peers || []).map((p) => String(p || '').trim()).filter(Boolean)
  const out = {}
  if (!ready() || !list.length) return out
  list.forEach((p) => { out[p] = null })
  try {
    const ids = list.map(userSessionDocId)
    const res = await db().collection('user').where({ _id: cmd().in(ids) }).get()
    const arr = (res && res.data) || []
    const map = {}
    arr.forEach((d) => { if (d && d._id) map[d._id] = d })
    list.forEach((p) => { out[p] = presenceFromDoc(map[userSessionDocId(p)] || null) })
  } catch (e) {
    // 拉取失败：保持 null，页面按离线处理
  }
  return out
}

/**
 * 已读游标：每条留言不再逐个维护 seen，改为按「会话」记一个最后读到的时间戳。
 * 游标写进用户自己的登录文档（ulog-<昵称>）的 msgRead 字段：
 *   msgRead: { '<encodeURIComponent(peer)>': <最后读到的 sentAt 时间戳>, ... }
 * 用户是 ulog-<昵称> 文档的创建者，天然有写权限（留言集合「仅创建者可写」管不到这里），
 * 因此已读状态可以真正落云端；游标只增不减，合并时取 max，天然幂等。
 */

/** 写一条已读游标到云端（读-合并-写）；失败返回 false（本地游标仍生效，跨端同步下次再试） */
async function pushMsgReadCursor(nick, peer, at) {
  if (!ready() || !nick || !peer || !at) return false
  const docId = userSessionDocId(nick)
  const key = encodeURIComponent(String(peer).trim())
  try {
    let msgRead = {}
    try {
      const res = await db().collection('user').doc(docId).get()
      msgRead = (res && res.data && res.data.msgRead) || {}
    } catch (e) {
      if (isDocNotFound(e)) return false // 登录文档尚未建立：放弃本次云同步，本地游标仍生效
      return false
    }
    msgRead[key] = Math.max(Number(at) || 0, Number(msgRead[key]) || 0)
    await db().collection('user').doc(docId).update({ data: { msgRead, updatedAt: Date.now() } })
    return true
  } catch (e) {
    return false
  }
}

/** 拉取自己的已读游标（从登录文档 msgRead）；失败返回 null（调用方跳过） */
async function pullMsgRead(nick) {
  if (!ready() || !nick) return null
  const docId = userSessionDocId(nick)
  try {
    const res = await db().collection('user').doc(docId).get()
    const raw = (res && res.data && res.data.msgRead) || null
    if (!raw) return {}
    const out = {}
    Object.keys(raw).forEach((k) => {
      let name = k
      try {
        name = decodeURIComponent(k)
      } catch (e) {
        name = k
      }
      out[name] = Number(raw[k]) || 0
    })
    return out
  } catch (e) {
    return null
  }
}

/** 标为未读：把云端已读游标重置为 0（下次拉取合并后本机也回到未读）；失败返回 false */
async function resetMsgReadCursor(nick, peer) {
  if (!ready() || !nick || !peer) return false
  const docId = userSessionDocId(nick)
  const key = encodeURIComponent(String(peer).trim())
  try {
    let msgRead = {}
    try {
      const res = await db().collection('user').doc(docId).get()
      msgRead = (res && res.data && res.data.msgRead) || {}
    } catch (e) {
      if (isDocNotFound(e)) return false // 登录文档尚未建立：跳过，本地游标已重置
      return false
    }
    msgRead[key] = 0
    await db().collection('user').doc(docId).update({ data: { msgRead, updatedAt: Date.now() } })
    return true
  } catch (e) {
    return false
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
    noteCloudError(e)
    return false
  }
}

/** 拉取云端全部留言；失败返回 null（与记录一致，避免误判远端为空） */
async function pullMsgs() {
  if (!ready()) return null
  return pullAll(cityTable('messages', currentCityName()))
}

/** 使云端留言无效：只打 isHistory 标记（不删主表）；物理转移由超管本地归档统一执行 */
async function invalidateMsg(id, city) {
  if (!ready() || !id) return false
  const col = cityTable('messages', city || currentCityName())
  try {
    await db().collection(col).doc(id)
      .update({ data: { isHistory: true, invalidAt: Date.now() } })
    // 同步过程内部不再 markDirty / 抬远端 rev（理由同 pushRecord）
    return true
  } catch (e) {
    return isDocNotFound(e)
  }
}

/** 按搭子记录 id 批量标记关联留言无效（仅创建者自己的留言有权限；随后由全量同步归档） */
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

/**
 * 本地表缓存的暖场记录保留字段（与 warmBuddyLocal.js 的 WARM_LOCAL_FIELDS 一致）。
 * 云端拉回的搭子可达数千条，完整字段整包超过 wx.setStorageSync 单 key 1MB 上限；
 * 大字段 / 媒体在列表展示层都有兜底，可安全丢弃。
 */
const SLIM_HOT_FIELDS = [
  'id', 'category', 'price', 'gender', 'avatar', 'name', 'subtitle', 'sport',
  'locId', 'venueKey', 'address', 'latitude', 'longitude', 'city',
  'createdAt', 'updatedAt', 'meetAt', 'meetTs', 'expireAt',
  'fromHot', 'hotSource', 'warmDay', 'warmSlot', 'cloudSynced', 'isHistory'
]

let _lastStorageError = ''

function slimHotRow(row) {
  const out = {}
  SLIM_HOT_FIELDS.forEach((k) => {
    const v = row[k]
    if (v !== '' && v !== null && v !== undefined) out[k] = v
  })
  return out
}

/**
 * 写本地表缓存（table_* 数组）：完整写入 → 精简暖场字段 → 二分截断暖场记录
 * → 最后连普通记录也截断，保证任何情况都不会「一条都写不进去」。
 * 普通用户记录（含媒体字段）优先级最高，只有 fromHot 暖场记录会被精简 / 先截断。
 */
function writeTableStorage(key, list) {
  const write = (rows) => {
    try {
      wx.setStorageSync(key, rows)
      return true
    } catch (e) {
      return false
    }
  }
  // 前置预估：体积安全直接完整写入，省掉「先写满 1MB 失败」这一次探测开销
  if (tableMod.estimateStorageSize(list) <= tableMod.STORAGE_SAFE && write(list)) {
    _lastStorageError = ''
    return { ok: true, mode: 'full', kept: list.length, total: list.length }
  }
  // 超限：普通用户记录完整保留 + 暖场记录精简字段
  const others = list.filter((r) => !r || r.fromHot !== true)
  const hot = list.filter((r) => r && r.fromHot === true).map(slimHotRow)
  if (write(others.concat(hot))) {
    _lastStorageError = hot.length ? '暖场记录已精简 ' + hot.length + ' 条' : ''
    console.warn('[cloud] ' + key + ' 精简暖场字段后写入成功，条数=', others.length + hot.length)
    return { ok: true, mode: hot.length ? 'slim' : 'full', kept: others.length + hot.length, total: list.length }
  }
  // 精简后仍超限：按体积估算直接算出暖场最多保留条数（最近优先），替代二分试错
  const othersSize = tableMod.estimateStorageSize(others)
  const hotSize = tableMod.estimateStorageSize(hot)
  const perHot = hot.length ? hotSize / hot.length : 0
  const keep = perHot > 0 ? Math.max(0, Math.floor((tableMod.STORAGE_SAFE - othersSize) / perHot)) : 0
  const keptHot = hot.slice(Math.max(0, hot.length - keep))
  if (write(others.concat(keptHot))) {
    _lastStorageError = '本地仅缓存 ' + (others.length + keptHot.length) + '/' + list.length + ' 条'
    console.warn('[cloud] ' + key + ' 超限，本地仅缓存 ' + (others.length + keptHot.length) + '/' + list.length + ' 条（完整数据以云端为准）')
    return { ok: true, mode: 'truncated', kept: others.length + keptHot.length, total: list.length }
  }
  // 估算不准等原因仍失败：回退二分（固定普通记录先截暖场，再不行才截普通记录）
  const maxFit = (base, pool) => {
    let lo = 0
    let hi = pool.length
    let kept = 0
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (write(base.concat(pool.slice(0, mid)))) {
        kept = mid
        lo = mid
      } else {
        hi = mid - 1
      }
    }
    return kept
  }
  const kept = maxFit(others, hot)
  if (kept > 0 || write(others)) {
    _lastStorageError = '本地仅缓存 ' + (others.length + kept) + '/' + list.length + ' 条'
    console.warn('[cloud] ' + key + ' 仅缓存 ' + kept + '/' + hot.length +
      ' 条暖场记录（storage 上限），完整数据以云端为准')
    return { ok: true, mode: 'truncated', kept: others.length + kept, total: list.length }
  }
  // 普通记录本身超限（媒体字段很多）：二分截断普通记录（最近优先）
  const keptOthers = maxFit([], others.slice().reverse())
  if (keptOthers > 0) {
    _lastStorageError = '普通记录超限，仅缓存最近 ' + keptOthers + '/' + others.length + ' 条'
    console.warn('[cloud] ' + key + ' 普通记录超 1MB，仅缓存最近 ' + keptOthers + ' 条')
    return { ok: true, mode: 'truncated-user', kept: keptOthers, total: list.length }
  }
  console.error('[cloud] ' + key + ' 写入彻底失败，本地缓存不可用；云端数据不受影响')
  return { ok: false, mode: 'failed', kept: 0, total: list.length }
}

function writeStorage(key, value) {
  // 三张记录表都是可能超过 1MB 的数组，统一走分级兜底，避免静默丢数据
  if (/^table_/.test(key) && Array.isArray(value)) {
    return !!writeTableStorage(key, value).ok
  }
  try {
    wx.setStorageSync(key, value)
    _lastStorageError = ''
    return true
  } catch (e) {
    _lastStorageError = (e && (e.errMsg || e.message)) || String(e)
    console.error('[cloud] 写入 ' + key + ' 失败：' + _lastStorageError)
    return false
  }
}

/**
 * 本地缓存诊断：三张表条数 / 暖场条数 / 未推云端条数 / 估算字节数，
 * 加上云开发状态、同步基准与最近一次写入错误。供开发者工具「搭子数据诊断」展示。
 */
function getStorageDiagnostics() {
  const info = {
    ready: ready(),
    city: currentCityName(),
    firstSync: firstSyncNeeded(),
    dirty: isDirty(),
    lastError: _lastStorageError || '',
    lastPullError: _lastPullError || '',
    collections: {
      buddy: cityTable(COL_BUDDY, currentCityName()),
      poi: cityTable(COL_POI, currentCityName()),
      syncFlag: syncFlagDocId()
    },
    missingCollections: getMissingCollections(),
    keys: {}
  }
  TABLE_KEYS.forEach((key) => {
    const rows = readStorage(key, [])
    const list = Array.isArray(rows) ? rows : []
    let hot = 0
    let unsynced = 0
    let bytes = -1
    try { bytes = JSON.stringify(list).length } catch (e) { /* 忽略循环引用 */ }
    list.forEach((r) => {
      if (r && r.fromHot === true) hot++
      if (r && r.cloudSynced === false) unsynced++
    })
    info.keys[key] = { count: list.length, hot, unsynced, bytes }
  })
  return info
}

/** 开发者工具「强制全量同步」：客户端明确的提取要求，仅重建「当前城市」基线缓存。
 *  常规冷启动 / 切城市不会走这里，只有本地数据为空或用户显式点击才会拉当前城市分表。 */
async function forceFullReload() {
  const out = await syncAll({ forceFull: true })
  tableMod.invalidateCache()
  return out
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

/** 地址回填失败（多为无权限写他人记录）后的重试间隔：避免每次同步重复逆地理编码 */
const ADDR_BACKFILL_RETRY_MS = 6 * 60 * 60 * 1000

/** 同步拉取到的场馆地址缺失时，用最近 POI 回填本地与云端（仅直连云数据库，不调用云函数） */
async function backfillRemoteAddresses(remote) {
  if (!Array.isArray(remote)) return 0
  const done = readStorage(ADDR_BACKFILL_KEY, {}) || {}
  const now = Date.now()
  const targets = remote.filter((d) => {
    if (!d || (d.category !== 'free' && d.category !== 'training')) return false
    if (!missingVenueAddress(d.address)) return false
    const mark = done[d.id]
    if (mark === true || mark === 1) return false
    if (typeof mark === 'number' && now - mark < ADDR_BACKFILL_RETRY_MS) return false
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
          await db().collection(recordCollection(doc.category, doc.city))
            .doc(recordDocId(doc.id, doc.category)).update({
              data: { address, updatedAt: Date.now() }
            })
          updated = true
        } catch (e) {
        }
        if (updated) {
          done[doc.id] = true
          filled++
        } else {
          // 直写失败（无权限写他人记录）：记录失败时间，间隔一段时间再重试，不调用云函数
          done[doc.id] = Date.now()
        }
      })
    )
    if (i + 10 < targets.length) await yieldToMain()
  }
  writeStorage(ADDR_BACKFILL_KEY, done)
  return filled
}

/** 本地删除记录：加入待归档队列，下次同步时把云端整条迁入 history 并从主表删除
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
    archived: 0,
    pendingArchive: 0,
    fullyPulled: false,
    notified: false,
    // 诊断：本次是否做当前城市基线拉取 / 按索引增量 / 因作用域或缓存跳过拉数据
    baseline: false,
    indexApplied: false,
    scopeSkipped: false,
    // 本次同步的目标城市、是否因「该城数据未就绪」自动建基线（选择异地城市）
    city: '',
    cityBaseline: false
  }
}

function mergeSyncOut(out, src) {
  if (!src) return
  ;['pushed', 'pushFailed', 'pulled', 'msgsPulled', 'venueInfoPulled', 'removed', 'invalidated', 'addressFilled', 'archived', 'pendingArchive']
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
 * 索引驱动同步：本地有缓存时只按 sync_flags.changes 的 id 索引增量拉取，
 * 绝不因标志被置新值而整表重建；只有本地数据为空（首次 / 切城市后缓存被清）、
 * 客户端明确选择了异地城市（该城本地数据尚未就绪），或显式要求
 * （开发者工具「强制全量同步」）才做一次「当前城市」基线拉取。
 * 同步标志带 cities 作用域，非本城标志直接忽略；其它城市集合一次都不读。
 */
async function syncAll(options) {
  const out = emptySyncOut()
  if (!ready()) {
    console.warn('[cloud.syncAll] 跳过：云端未初始化（ready=false），本地数据不会推送到云端')
    return out
  }
  // 客户端请求数超限（-405015）或读配额熔断冷却期内：一次云端请求都不发，
  // 直接跳过本次同步，避免 dirty 清不掉导致每轮轮询重复推送失败、刷屏并延长限流
  if (clientRateLimited() || readQuotaBlocked()) {
    console.warn('[cloud.syncAll] 跳过：限流 clientRateLimited=', clientRateLimited(), ', readQuotaBlocked=', readQuotaBlocked())
    return out
  }
  const syncCity = currentCityName()
  const explicit = !!(options && (options.forceFull || options.baseline))
  const quotaBlocked = readQuotaBlocked()
  const lastRev0 = Number(readStorage(lastRevKey(syncCity), 0)) || 0
  // 不再用 lastRev0<=0 / 城市变化触发全量：那些场景已有本地缓存，按索引增量即可。
  // 但「选择的城市本地数据尚未就绪」属于客户端明确提取要求，必须只拉该城一次基线。
  // 读配额熔断期内禁止基线：否则每次冷启动都会重复拉 4 个集合，配额越用越超；
  // 熔断结束后由 pollRemoteChanges 自动补拉，不会无限期忽略该城。
  const adminBaseline = _forceBaseline
  const cityNeeded = cityPullNeeded(syncCity)
  const baseline = !quotaBlocked && (explicit || adminBaseline || cityNeeded)
  out.city = syncCity
  out.cityBaseline = !!(baseline && cityNeeded && !explicit)
  console.log('[loc][cloud.syncAll] start_city=', syncCity, 'baseline=', explicit, 'city_needed=', cityNeeded)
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
    let pulledRev = 0
    _forceBaseline = false
    out.fullSync = !quotaBlocked && baseline
    out.baseline = out.fullSync
    if (!quotaBlocked && baseline) {
      // 本地数据为空 / 显式提取要求 / 本机管理端整表写入：只拉当前城市分表
      changes = await doSyncAll(out)
    } else {
      // 常规运行：先推送本地变化（无本地变化时不发数据请求）
      changes = await pushLocalChanges(out, takeChangeHints())
      // 检测同步标识：rev 未变直接用本地缓存；变化时按 changes 索引增量拉取
      // 作用域判定：非本城 / cities 不含本城的标志一律忽略
      const last = Number(readStorage(lastRevKey(syncCity), 0)) || 0
      const remote = await getRemoteSyncInfo(syncCity)
      if (!readQuotaBlocked() && flagAppliesTo(remote, syncCity) && remote.rev >= 0 && remote.rev > last) {
        if (remote.scope === 'baseline') {
          if (cityPullNeeded(syncCity) && !readQuotaBlocked()) {
            // 该城数据尚未就绪（含客户端明确选择异地城市）：只建「当前城市」基线，
            // 不因为别城标志或本地有旧城缓存就忽略该城数据
            out.fullSync = true
            out.baseline = true
            changes = await doSyncAll(out)
            if (remoteReady) pulledRev = remote.rev
          } else {
            // 该城已就绪却收到无索引标志：仅推进本城 rev，不整表重建、不读其它城市
            out.scopeSkipped = true
            writeStorage(lastRevKey(syncCity), remote.rev)
          }
        } else {
          out.indexApplied = true
          const pullOut = emptySyncOut()
          remoteReady = await applyRemoteChanges(remote.changes, remote.rev, pullOut)
          mergeSyncOut(out, pullOut)
        }
      } else {
        out.scopeSkipped = true
      }
    }
    // 只有成功写入云端的变化才写进 sync_flags；失败项仍保留在本地队列里重试
    const wrote = hasChanges(changes) || out.pushed > 0 || out.invalidated > 0
    let bumped = true
    if (wrote) {
      bumped = await bumpRemoteRevForCity(syncCity, changes)
    } else if (hadDirty) {
      // 来源不明的变化（老版本写入等）→ 只抬本城标志（scope=baseline，无索引）
      bumped = await bumpRemoteRevForCity(syncCity, null)
    }
    if (bumped && (wrote || hadDirty || baseline)) {
      const rev = await getRemoteRev(syncCity)
      if (rev >= 0) writeStorage(lastRevKey(syncCity), rev)
    }
    // 本地为空收到 baseline 标志做当前城市基线拉取后，推进到本次远端 rev 避免重复
    if (pulledRev && pulledRev > (Number(readStorage(lastRevKey(syncCity), 0)) || 0)) {
      writeStorage(lastRevKey(syncCity), pulledRev)
    }
    if (out.pushFailed > 0 || !remoteReady || !bumped) {
      _failStreak++
      _retryNotBefore = Date.now() + Math.min(_failStreak * 60000, 300000)
    } else {
      const keptDirty = !clearDirtyIfUnchanged(startedAt)
      if (!keptDirty && baseline && out.fullyPulled === true) markFirstSyncDone()
      if (baseline && out.fullyPulled === true) {
        writeStorage(LAST_CITY_KEY, syncCity)
        // 该城基线已就绪：即使云端为空也不再反复分页拉取，切走再切回时会重新建立
        markCityBaselineDone(syncCity)
      }
      // 本地已有缓存与同步基准的升级场景：走索引增量分支成功后清除首次标记
      if (firstSyncNeeded() && !baseline && lastRev0 > 0) markFirstSyncDone()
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

/**
 * 推送本地未同步数据 + 处理待删除队列；返回本次变化 id（供 sync_flags 做增量通知）。
 * 数据量大时分批并发推送 + 批间让出主线程，避免一次性发起大量请求阻塞界面 / 内存峰值。
 */
async function pushLocalChanges(out, hints) {
  // 限流（-405015）/ 读配额熔断冷却期内不发推送请求：失败项已回退 cloudSynced=false，
  // 若继续重推只会延长限流并把 dirty 钉死，等冷却结束后由下一轮同步自然补推
  if (clientRateLimited() || readQuotaBlocked()) return {}
  const changes = normalizeChanges(hints)
  const pushJobs = []

  // 1. 推送本地未同步过的记录（三张表）；分批异步推送，失败回退标记
  for (const key of TABLE_KEYS) {
    const rows = readStorage(key, [])
    if (!Array.isArray(rows)) continue
    // 非用户发布的静态搭子属于本地数据，不推送到云端
    const unsynced = rows.filter(
      (r) => r && r.id && !r.cloudSynced && !r.fromHot && String(r.id).indexOf('hot-') !== 0
    )
    if (!unsynced.length) continue
    out.pushed += unsynced.length
    console.log('[cloud.pushLocalChanges] 待推送记录', unsynced.length, '条，表:', key, '，ids=', unsynced.map((r) => r.id).join(','))
    // 标记后再推（异步）：避免重复推送（静态搭子不参与标记与推送）
    const marked = rows.map((r) =>
      r && !r.cloudSynced && r.id && !r.fromHot && String(r.id).indexOf('hot-') !== 0
        ? Object.assign({}, r, { cloudSynced: true })
        : r
    )
    writeStorage(key, marked)
    // 预建 id 索引：数据量大时避免每条都遍历整表查找
    const markedMap = {}
    for (let i = 0; i < marked.length; i++) {
      const x = marked[i]
      if (x && x.id) markedMap[x.id] = x
    }
    unsynced.forEach((r) => {
      const row = markedMap[r.id] || Object.assign({}, r, { cloudSynced: true })
      pushJobs.push(() =>
        pushRecord(row).then((ok) => {
          if (!ok) {
            resetCloudSynced(r.id)
            out.pushFailed++
            return
          }
          addChange(changes, 'records', { id: r.id, category: r.category || CAT_BY_TABLE_KEY[key] || '' })
        })
      )
    })
  }

  // 2. 推送本地未同步的留言；失败回退标记
  const msgs = readStorage(MSG_KEY, [])
  if (Array.isArray(msgs)) {
    const unsyncedMsgs = msgs.filter((m) => m && m.id && !m.cloudSynced)
    if (unsyncedMsgs.length) {
      const markedMsgs = msgs.map((m) => (m && !m.cloudSynced && m.id ? Object.assign({}, m, { cloudSynced: true }) : m))
      writeStorage(MSG_KEY, markedMsgs)
      const markedMsgMap = {}
      for (let i = 0; i < markedMsgs.length; i++) {
        const x = markedMsgs[i]
        if (x && x.id) markedMsgMap[x.id] = x
      }
      unsyncedMsgs.forEach((m) => {
        const row = markedMsgMap[m.id] || Object.assign({}, m, { cloudSynced: true })
        pushJobs.push(() =>
          pushMsg(row).then((ok) => {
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
    pushJobs.push(() =>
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
    pushJobs.push(() =>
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
  // 分批推送（每批并发 PUSH_BATCH_SIZE，批间让出主线程）；成功 / 失败都继续后续步骤
  if (pushJobs.length) await runBatched(pushJobs, PUSH_BATCH_SIZE, (job) => job())

  // 3. 处理待标记无效队列：只打 isHistory 标记并通知各端；物理转移由超管本地归档执行，
  //    无写权限的（他人创建）留在队列，登录超管时随 pending 交给本地归档统一转移
  const invIds = readStorage(PENDING_INVALIDS, [])
  if (invIds.length) {
    const rest = new Array(invIds.length)
    await runBatched(invIds, INVALID_BATCH_SIZE, async (item, idx) => {
      const id = typeof item === 'string' ? item : item && item.id
      const cat = typeof item === 'string' ? recordCategory({ id }) : item && item.category
      const city = typeof item === 'string' ? '' : (item && item.city) || ''
      if (await invalidateRecord(id, cat, city)) {
        out.invalidated++
        addChange(changes, 'removedRecords', { id, category: cat || '' })
      } else rest[idx] = item
    })
    writeStorage(PENDING_INVALIDS, rest.filter((x) => x !== undefined))
  }
  const invMsgIds = readStorage(PENDING_MSG_INVALIDS, [])
  if (invMsgIds.length) {
    const restMsgs = new Array(invMsgIds.length)
    await runBatched(invMsgIds, INVALID_BATCH_SIZE, async (item, idx) => {
      const id = typeof item === 'string' ? item : item && item.id
      const city = typeof item === 'string' ? '' : (item && item.city) || ''
      if (await invalidateMsg(id, city)) {
        out.invalidated++
        addChange(changes, 'removedMessages', id)
      } else restMsgs[idx] = item
    })
    writeStorage(PENDING_MSG_INVALIDS, restMsgs.filter((x) => x !== undefined))
  }

  return normalizeChanges(changes)
}

async function doSyncAll(out) {
  const localChanges = await pushLocalChanges(out, takeChangeHints())
  // 本地表 / 留言缓存：过期或历史行直接清除，不等云端，避免本地缓存持续膨胀
  pruneLocalInvalidRows()
  // 读配额熔断期内只保留推送，不再并发拉 4 个集合（避免继续消耗配额 / 刷屏）
  if (readQuotaBlocked()) return localChanges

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
  /** 拉回主表中判定过期 / 成为历史的存量行：只通知各端，不删云端主表、不发云函数 */
  const noticeAndReturn = async (msgs) => {
    const city = currentCityName()
    const entries = []
    ;(remote || []).forEach((doc) => {
      if (invalidReason(doc)) entries.push({ collection: cityTable(COL_BUDDY, city), doc, city })
    })
    ;(Array.isArray(msgs) ? msgs : []).forEach((doc) => {
      if (invalidReason(doc)) entries.push({ collection: cityTable('messages', city), doc, city })
    })
    const res = noticeInvalidEntries(entries)
    if (res.noticed) out.pendingArchive = (out.pendingArchive || 0) + res.noticed
    return appendChanges(localChanges, res.changes)
  }
  const failedCats = remote.failedCats || []
  const missingCats = remote.missingCats || []
  const keyByCat = { free: 'table_free', training: 'table_training', buddy: 'table_buddy' }
  // 某个分类本次没拿到可信的远端全量视图（拉取失败 / 集合尚未创建）时，
  // 跳过该分类的「远端缺失即删本地」，否则会把本地已有数据一次性清光
  // table_free / table_training 的云端源已迁移到 poi<code>（由 POI 链路负责），
  // 不能拿空的记录表判定「远端缺失」，否则会误删本机新增的球场 / 场馆
  const skipKeys = { table_free: true, table_training: true }
  failedCats.concat(missingCats).forEach((c) => { skipKeys[keyByCat[c] || 'table_buddy'] = true })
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
  //     超级管理员客户端：增量同步时服务器端数据为空则保留本地，避免误删；
  //     但收到 full 标志（如一键清空数据表）时必须以云端为准清掉本地数据。
  const keepLocalOnMissing = isSuperAdminClient() && !out.fullSync
  for (const key of TABLE_KEYS) {
    if (skipKeys[key]) continue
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
    if (rows.length > MERGE_YIELD_EVERY) await yieldToMain()
  }

  // 4b. 合并远端有效记录（大数据量：预建 id → 表/下标索引，分批处理并让出主线程）
  const buildLocMap = () => {
    const loc = {}
    for (const key of TABLE_KEYS) {
      const rows = tableRows[key]
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i]
        if (r && r.id) loc[r.id] = { key, idx: i }
      }
    }
    return loc
  }
  let locMap = buildLocMap()
  for (let i = 0; i < remote.length; i++) {
    const doc = remote[i]
    if (!isValidDoc(doc)) continue // 历史 / 过期：不进本机（上面已同步移除本地已有行）
    const loc = locMap[doc.id]
    const found = loc ? loc.key : null
    const idx = loc ? loc.idx : -1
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
        locMap = buildLocMap() // 迁移改变数组下标，重建索引（极少发生）
      } else if (!localRow.cloudSynced && !contentEq(localRow, doc)) {
        // 本地刚修改、尚未推云成功：不能被旧云端内容覆盖
      } else if (!contentEq(localRow, doc)) {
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
      locMap[doc.id] = { key: targetKey, idx: tableRows[targetKey].length - 1 }
    }
    if ((i + 1) % MERGE_YIELD_EVERY === 0) await yieldToMain()
  }
  Object.keys(dirtyKeys).forEach((key) => writeStorage(key, tableRows[key]))
  // 云端合并直接写表 storage（绕过 table.js 写函数）→ 失效 allVenues 缓存，
  // 否则「附近搭子」页签的定时器会一直用合并前的旧数据渲染
  if (Object.keys(dirtyKeys).length) tableMod.invalidateCache()

  // 5. 拉取云端留言合并到本地（按 id 与内容去重，仅新增 / 变化的写入；跨端删除同步）
  //    拉取失败 → 跳过留言合并（本地数据保留）
  const remoteMsgs = await remoteMsgsPromise
  if (!remoteMsgs) {
    return noticeAndReturn(null)
  }
  const local = readStorage(MSG_KEY, [])
  const localMsgs = Array.isArray(local) ? local : []
  // 5a. 其他端标记历史 / 已物理删除的留言 → 本机同步移除
  //     超级管理员客户端：服务器端为空时不删除本地留言
  // 先建远端 id 索引，避免每条本地留言都遍历整个远端列表（数据大时 O(n²) 阻塞）
  const remoteMsgMap = {}
  for (let i = 0; i < remoteMsgs.length; i++) {
    const m = remoteMsgs[i]
    if (m && m.id) remoteMsgMap[m.id] = m
  }
  const keptMsgs = localMsgs.filter((m) => {
    if (!m || !m.id || !m.cloudSynced) return true
    const d = remoteMsgMap[m.id]
    if (d && d.isHistory === true) return false
    if (!d) return keepLocalOnMissing
    return true
  })
  let msgDirty = keptMsgs.length !== localMsgs.length
  if (msgDirty) out.removed += localMsgs.length - keptMsgs.length
  if (remoteMsgs.length) {
    const idxMap = {}
    keptMsgs.forEach((m, i) => {
      if (m && m.id) idxMap[m.id] = i
    })
    for (let i = 0; i < remoteMsgs.length; i++) {
      const m = remoteMsgs[i]
      if (isValidDoc(m)) {
        const idx = idxMap[m.id]
        if (idx === undefined) {
          const c = Object.assign({}, m, { cloudSynced: true })
          delete c._openid
          keptMsgs.push(c)
          idxMap[m.id] = keptMsgs.length - 1
          out.msgsPulled++
          msgDirty = true
        } else if (!contentEq(keptMsgs[idx], m)) {
          // 远端内容更新（如本人改密码外的字段变化）→ 以云端为准覆盖
          const c = Object.assign({}, m, { cloudSynced: true })
          delete c._openid
          keptMsgs[idx] = c
          msgDirty = true
        }
      }
      if ((i + 1) % MERGE_YIELD_EVERY === 0) await yieldToMain()
    }
  }
  if (msgDirty) writeStorage(MSG_KEY, keptMsgs)

  // 6. 拉取场馆补充表单 / 正式覆盖：跨端一致，审核状态以云端为准（分批合并并让出主线程）
  const remoteVenueInfo = await remoteVenueInfoPromise
  if (remoteVenueInfo) {
    const localSupps = venueInfo.supplements()
    const suppIdxMap = {}
    localSupps.forEach((s, i) => {
      if (s && s.id) suppIdxMap[s.id] = i
    })
    let suppDirty = false
    const remoteSupps = remoteVenueInfo.supplements || []
    for (let i = 0; i < remoteSupps.length; i++) {
      const doc = remoteSupps[i]
      const row = Object.assign({}, doc, { id: doc.id || doc._id, cloudSynced: true })
      delete row._openid
      const idx = suppIdxMap[row.id] === undefined ? -1 : suppIdxMap[row.id]
      if (idx < 0) {
        localSupps.push(row)
        suppIdxMap[row.id] = localSupps.length - 1
        suppDirty = true
        out.venueInfoPulled++
      } else if (!contentEq(localSupps[idx], row)) {
        localSupps[idx] = row
        suppDirty = true
        out.venueInfoPulled++
      }
      if ((i + 1) % MERGE_YIELD_EVERY === 0) await yieldToMain()
    }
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
    const remoteDetails = remoteVenueInfo.details || []
    for (let i = 0; i < remoteDetails.length; i++) {
      const doc = remoteDetails[i]
      const id = doc.venueId || doc.id
      if (!id || venueInfo.isImportedId(id)) continue
      const row = Object.assign({}, doc, { cloudSynced: true })
      delete row._openid
      delete row.id
      delete row._id
      if (!localDetails[id] || !contentEq(localDetails[id], row)) {
        localDetails[id] = row
        detailDirty = true
        out.venueInfoPulled++
      }
      if ((i + 1) % MERGE_YIELD_EVERY === 0) await yieldToMain()
    }
    if (detailDirty) {
      try {
        wx.setStorageSync(venueInfo.DETAIL_KEY, localDetails)
      } catch (e) {
        /* 忽略 */
      }
    }
    out.fullyPulled = failedCats.length === 0
  }

  return noticeAndReturn(remoteMsgs)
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
    if (readQuotaBlocked()) return { ok: false }
    try {
      const res = await db().collection(collectionName).doc(id).get()
      const d = res && res.data
      return { ok: true, doc: d ? (toRow ? toRow(d, id) : Object.assign({}, d, { id })) : null }
    } catch (e) {
      if (isReadQuotaError(e) || isClientRateLimitError(e)) { noteCloudError(e); return { ok: false } }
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
      if (readQuotaBlocked()) return { ok: false }
      try {
        const res = await db().collection(recordCollection(cat))
          .doc(recordDocId(id, cat)).get()
        const d = res && res.data
        return { ok: true, doc: d ? Object.assign({}, d, { id, category: cat }) : null }
      } catch (e) {
        if (isReadQuotaError(e) || isClientRateLimitError(e)) { noteCloudError(e); return { ok: false } }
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
  // 无效 / 过期文档先并入删除集合，避免逐条 splice 造成 O(n²) 移动
  ;(docs || []).forEach((m) => {
    if (m && m.id && !isValidDoc(m)) removeSet[String(m.id)] = true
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
  const idxMap = {}
  local.forEach((m, i) => {
    if (m && m.id) idxMap[m.id] = i
  })
  ;(docs || []).forEach((m) => {
    if (!m || !m.id || !isValidDoc(m)) return
    const idx = idxMap[m.id]
    const row = Object.assign({}, m, { cloudSynced: true })
    delete row._openid
    if (idx === undefined) {
      local.push(row)
      idxMap[m.id] = local.length - 1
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
  const suppDocsList = suppDocs || []
  ;(suppDocsList).forEach((doc) => {
    if (!doc) return
    const id = doc.id || doc._id
    if (id && !isValidDoc(doc)) suppRemoveSet[String(id)] = true
  })
  let suppDirty = false
  for (let i = supps.length - 1; i >= 0; i--) {
    if (supps[i] && suppRemoveSet[supps[i].id]) {
      supps.splice(i, 1)
      out.removed++
      suppDirty = true
    }
  }
  const suppIdxMap = {}
  supps.forEach((s, i) => {
    if (s && s.id) suppIdxMap[s.id] = i
  })
  suppDocsList.forEach((doc) => {
    if (!doc) return
    const row = Object.assign({}, doc, { id: doc.id || doc._id, cloudSynced: true })
    delete row._openid
    if (!row.id || !isValidDoc(doc)) return
    const idx = suppIdxMap[row.id] === undefined ? -1 : suppIdxMap[row.id]
    if (idx < 0) {
      supps.push(row)
      suppIdxMap[row.id] = supps.length - 1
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
  if (readQuotaBlocked()) return false
  const tableRows = tableRowsSnapshot()
  const city = currentCityName()
  const [records, msgs, supps, details] = await Promise.all([
    fetchRecordDocs(changes.records, tableRows),
    fetchDocsByIds(cityTable('messages', city), changes.messages),
    fetchDocsByIds(cityTable(COL_VENUE_SUPPLEMENTS, city), changes.supplements),
    fetchDocsByIds(cityTable(COL_VENUE_DETAILS, city), changes.details, (d, id) => Object.assign({}, d, { id }))
  ])
  if (records.failed || msgs.failed || supps.failed || details.failed) return false

  // 增量拉回的文档若已判定过期 / 成为历史：只通知各端（不删主表、不发云函数）；
  // 下面的合并会按 removed* / isValidDoc 把该行从本地移除。
  const archiveEntries = []
  ;(records.docs || []).forEach((d) => {
    if (!invalidReason(d)) return
    const cat = recordCategory(d)
    archiveEntries.push({
      collection: recordCollection(cat, city),
      doc: Object.assign({}, d, { _id: recordDocId(String(d.id || ''), cat) }),
      city
    })
  })
  ;(msgs.docs || []).forEach((d) => {
    if (!invalidReason(d)) return
    archiveEntries.push({
      collection: cityTable('messages', city),
      doc: Object.assign({}, d, { _id: d.id }),
      city
    })
  })
  if (archiveEntries.length) {
    const res = noticeInvalidEntries(archiveEntries)
    out.pendingArchive = (out.pendingArchive || 0) + res.noticed
  }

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
  writeStorage(lastRevKey(currentCityName()), rev)
  return true
}

/* ---------------- 后端管理（仅 admin） ---------------- */

/**
 * 管理员登录：页面 doAdminLogin 已完成本地密码 / 管理员名称校验，这里不再向云端登记 openid。
 * 返回 ok 让登录流程继续；mode:'local' 让页面跳过「服务端城市绑定」覆盖，保留本地绑定。
 */
function adminLogin(password, name) {
  return Promise.resolve({ ok: true, mode: 'local', local: true })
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

/**
 * 管理端操作「本地优先」：客户端能直写云端就直写，
 * 遇到无写权限（记录由他人创建）等失败再回退到 callAdmin 的不可用结果。
 * 成功后标脏 + 数据类操作按涉及城市更新同步标志。
 */
function adminLocalFirst(action, data, localFn) {
  return (async () => {
    try {
      if (await localFn()) {
        markDirty()
        // 判断本次处理涉及哪些城市 → 只更新这些城市的同步标志（带 cities 作用域）
        if (ADMIN_DATA_ACTIONS[action]) await notifyAdminCities(action, data)
        return { ok: true, mode: 'local' }
      }
    } catch (e) {
      /* 客户端直写失败：回退到不可用结果 */
    }
    return callAdmin(action, data)
  })()
}

/** 管理员把云端任意球场 / 场馆 / 搭子记录标记为历史数据（不删除）
 * 客户端有写权限时直写 isHistory，不调用云函数 */
function adminMarkVenueInvalid(id, category) {
  const cat = category || recordCategory({ id })
  return adminLocalFirst('markVenueInvalid', { id, category: cat }, () =>
    invalidateRecord(id, cat)
  )
}

/** 管理员把云端任意搭子记录标记为历史数据（含关联留言标记，不删除） */
async function adminMarkBuddyInvalid(id) {
  const a = await adminLocalFirst('markMsgsInvalidByBuddy', { buddyId: id }, () =>
    invalidateMsgsByBuddy(id)
  )
  const b = await adminLocalFirst('markVenueInvalid', { id, category: 'buddy' }, () =>
    invalidateRecord(id, 'buddy')
  )
  // 与原实现一致：留言标记失败不阻断记录标记，最终以记录结果为准
  return { ok: !!(b && b.ok), msgs: a, record: b }
}

/** 管理员「归档过期数据」：仅超级管理员会话可触发本地异步归档，
 *  客户端直读写扫当前城市主表 + 写 history + 删主表，不调用云函数。 */
function adminMarkExpired() {
  if (!isSuperAdminClient()) {
    return Promise.resolve({ ok: false, msg: '仅超级管理员可执行归档' })
  }
  return callSuperAdminArchive().then((r) => {
    if (r.ok) return { ok: true, msg: '已归档 ' + (Number(r.archived) || 0) + ' 条到 history', archived: Number(r.archived) || 0 }
    return r
  })
}

/** 管理员查询历史数据统计：唯一 history 表按 category 计数（历史表不参与常规拉取）。
 *  scope 省略 = 只统计当前城市（按行内 cityCode 过滤）；'all' = 统计全部城市。 */
async function adminHistoryStats(scope) {
  const stats = { free: 0, training: 0, buddy: 0, message: 0 }
  const code = scope === 'all' ? '' : cityCode(currentCityName())
  if (!ready() || readQuotaBlocked()) {
    return { ok: false, msg: '云开发未就绪或读配额熔断中', stats, cityCode: code || 'all' }
  }
  const col = db().collection(HISTORY_COLLECTION)
  await Promise.all(Object.keys(stats).map(async (cat) => {
    try {
      const res = await col.where(code ? { category: cat, cityCode: code } : { category: cat }).count()
      stats[cat] = Number(res && res.total) || 0
    } catch (e) {
      // 集合不存在 / 读配额熔断：按 0 计，不阻断其它分类
      noteCloudError(e)
    }
  }))
  return { ok: true, stats, cityCode: code || 'all' }
}

/**
 * 管理员每日统计报表：本地模式无云端统计，直接返回不可用结果，界面据此提示。
 * 不触发本地标脏 / 全量同步。
 */
function dailyStatsReport() {
  return Promise.resolve(adminLocalUnavailable('dailyStatsReport'))
}

/** 从历史文档里收集其独占的、单独存放在云存储 media/ 的媒体 fileID。
 *  排除 avatar / fromAvatar：用户注册头像可能被多条记录、留言、账号共享引用，
 *  删历史数据时不能删共享头像，否则会连带破坏仍有效的记录 / 留言。 */
function collectHistoryMediaFileIDs(doc) {
  const ids = {}
  const add = (v) => {
    const s = String(v || '')
    if (s.indexOf('cloud://') === 0 && s.indexOf('/media/') >= 0) ids[s] = true
  }
  if (!doc || typeof doc !== 'object') return []
  ;['voice', 'video', 'videoThumb'].forEach((k) => add(doc[k]))
  const addList = (arr) => {
    if (!Array.isArray(arr)) return
    arr.forEach((m) => {
      if (!m) return
      if (typeof m === 'string') add(m)
      else add(m.url)
    })
  }
  addList(doc.images)
  addList(doc.media)
  return Object.keys(ids)
}

/** 批量删除云存储 media/ 文件并清理失效 fileID 黑名单 / 上传缓存映射；
 *  返回实际删除的文件数。失败静默，不阻断历史数据清理。 */
async function deleteHistoryMediaFiles(fileIDs) {
  const ids = Array.isArray(fileIDs) ? fileIDs : []
  if (!ids.length || !wx.cloud || typeof wx.cloud.deleteFile !== 'function') return 0
  let deleted = 0
  for (let i = 0; i < ids.length; i += MEDIA_DELETE_BATCH) {
    const chunk = ids.slice(i, i + MEDIA_DELETE_BATCH)
    try {
      const res = await wx.cloud.deleteFile({ fileList: chunk })
      const list = (res && res.fileList) || []
      list.forEach((f) => {
        const id = String((f && f.fileID) || '')
        if (!id) return
        if (f.status === 0 || f.errCode === 0) {
          deleted++
          markInvalidMedia(id) // 清上传缓存映射 + 记入失效黑名单，避免下次加载 / 复用
        }
      })
    } catch (e) { /* 删除失败静默：留在云存储，下次清理或由失效黑名单拦截 */ }
    if (i + MEDIA_DELETE_BATCH < ids.length) await yieldToMain()
  }
  return deleted
}

/** 管理员按分类清理历史表：cat = free | training | buddy | message | all
 *  scope 省略 = 只清理当前城市（按行内 cityCode 过滤，避免误删其他城市）；'all' = 全部城市。
 *  只读写 history（管理员主动操作，不属于客户端常规拉取）；
 *  小程序端不支持 where().remove()，故分页取 id 后逐条 doc().remove()。
 *  同时清理这些历史文档独占的云存储 media/ 媒体文件，避免留下孤儿文件。 */
async function adminDeleteHistory(cat, scope) {
  if (!ready() || readQuotaBlocked()) {
    return { ok: false, msg: '云开发未就绪或读配额熔断中' }
  }
  const cats = cat === 'all' || !cat
    ? ['free', 'training', 'buddy', 'message']
    : [String(cat)]
  const code = scope === 'all' ? '' : cityCode(currentCityName())
  const col = db().collection(HISTORY_COLLECTION)
  let deleted = 0
  const mediaFileIDs = {}
  for (const c of cats) {
    let skip = 0
    for (;;) {
      let res
      try {
        res = await col.where(code ? { category: c, cityCode: code } : { category: c })
          .orderBy('_id', 'asc').skip(skip).limit(PULL_PAGE).get()
      } catch (e) {
        noteCloudError(e)
        break // 集合不存在 / 读取失败：该分类按 0 条处理
      }
      const rows = (res && res.data) || []
      if (!rows.length) break
      const rowById = {}
      rows.forEach((d) => {
        const id = String((d && (d._id || d.id)) || '')
        if (id) rowById[id] = d
      })
      const ids = Object.keys(rowById)
      await runBatched(ids, ARCHIVE_BATCH_SIZE, async (id) => {
        try {
          await col.doc(id).remove()
          deleted++
          // 仅在文档成功删除后，收集其独占的云存储媒体文件待清理
          collectHistoryMediaFileIDs(rowById[id]).forEach((f) => { mediaFileIDs[f] = true })
        } catch (e) { /* 删除失败保留，下次清理重试；媒体文件也保留 */ }
      })
      if (rows.length < PULL_PAGE) break
      skip += PULL_PAGE
      await yieldToMain()
    }
  }
  // 清理已删历史文档关联的 media/ 文件，避免云存储孤儿文件堆积
  const deletedMedia = await deleteHistoryMediaFiles(Object.keys(mediaFileIDs))
  return {
    ok: true,
    msg: '已清理 ' + (code || '全部城市') + ' ' + deleted + ' 条历史数据' +
      (deletedMedia ? '，删除关联媒体 ' + deletedMedia + ' 个' : ''),
    deleted,
    deletedMedia,
    cityCode: code || 'all'
  }
}

/** 管理员数据备份：按所选分类导出 JSON 到云端 backup/，返回 fileID 与统计 */
function exportDataBackup(payload) {
  return callAdmin('exportDataBackup', payload)
}

/** 云存储 fileID 前缀（cloud://env.bucket/），用于从 fileID 推导云存储根路径 */
function filePrefixOfId(fileID) {
  const s = String(fileID || '')
  const start = s.indexOf('cloud://') === 0 ? 8 : 0
  const slash = s.indexOf('/', start)
  return slash > 0 ? s.slice(0, slash + 1) : ''
}

/** 管理员登记上传到云端存储的封面 / 欢迎视频 / 轮播 logo 文件信息（直写 sync_flags/backup，不调用云函数） */
function setBackupInfo(info) {
  const payload = info || {}
  const welcomeFileID = String(payload.welcomeFileID || '').trim()
  const coverFileID = String(payload.coverFileID || '').trim()
  const hasLogoField = Array.isArray(payload.logoFileIDs)
  const logoFileIDs = hasLogoField
    ? payload.logoFileIDs.map((v) => String(v || '').trim()).filter(Boolean)
    : []
  if (!welcomeFileID && !coverFileID && !logoFileIDs.length && !hasLogoField) {
    return Promise.resolve({ ok: false, msg: '缺少文件信息' })
  }
  if (clientRateLimited()) return Promise.resolve({ ok: false, msg: CLIENT_LIMIT_TIP })
  if (!ready()) return Promise.resolve({ ok: false, msg: '云开发未配置' })
  const city = String(payload.city || '').trim()
  const col = db().collection('sync_flags')
  const apply = (target, now) => {
    if (welcomeFileID) {
      target.welcomeFileID = welcomeFileID
      target.welcomeCloudPath = String(
        payload.welcomeCloudPath || (city ? 'backup/welcome_' + city + '.mp4' : 'backup/welcome.mp4')
      )
      target.welcomeUpdatedAt = now
      // 上传欢迎视频即视为启用（覆盖之前的「关闭欢迎视频」标记）
      target.welcomeVideoOn = true
    }
    if (coverFileID) {
      target.coverFileID = coverFileID
      target.coverCloudPath = String(
        payload.coverCloudPath || (city ? 'backup/cover_' + city + '.jpg' : 'backup/cover.jpg')
      )
      target.coverType = String(payload.coverType || 'image')
      target.coverUpdatedAt = now
    }
    if (hasLogoField) {
      target.logoFileIDs = logoFileIDs
      target.logoCloudPaths = Array.isArray(payload.logoCloudPaths)
        ? payload.logoCloudPaths.map((v) => String(v || '')).filter(Boolean)
        : []
      target.logosUpdatedAt = now
    }
    target.updatedAt = now
  }
  return (async () => {
    let prev = {}
    try {
      const old = await col.doc('backup').get()
      prev = (old && old.data) || {}
    } catch (e) {
      if (!isDocNotFound(e)) {
        noteCloudError(e)
        return { ok: false, msg: friendlyCloudError(e) || '读取备份信息失败' }
      }
      prev = {}
    }
    delete prev._id
    delete prev._openid
    const now = Date.now()
    const next = Object.assign({}, prev, {
      root:
        filePrefixOfId(welcomeFileID) ||
        filePrefixOfId(coverFileID) ||
        filePrefixOfId(logoFileIDs[0] || '') ||
        prev.root ||
        '',
      updatedAt: now
    })
    if (city) {
      const cities = Object.assign({}, prev.cities || {})
      const entry = Object.assign({}, cities[city] || {})
      apply(entry, now)
      cities[city] = entry
      next.cities = cities
    } else {
      apply(next, now)
    }
    try {
      await col.doc('backup').set({ data: next })
    } catch (e) {
      noteCloudError(e)
      return { ok: false, msg: friendlyCloudError(e) || '保存备份信息失败' }
    }
    const resultEntry = city ? (next.cities && next.cities[city]) || {} : next
    return {
      ok: true,
      msg: '备份文件信息已登记',
      city,
      welcomeFileID: resultEntry.welcomeFileID || '',
      coverFileID: resultEntry.coverFileID || '',
      logoFileIDs: resultEntry.logoFileIDs || []
    }
  })()
}

/** 管理员登记欢迎词文本到 sync_flags/backup（按城市绑定；city 为空表示超级管理员通用） */
function setWelcomeInfo(info) {
  const payload = info || {}
  const city = String(payload.city || '').trim()
  const on = !!payload.on
  const text = on ? String(payload.text || '').slice(0, 20) : ''
  if (clientRateLimited()) return Promise.resolve({ ok: false, msg: CLIENT_LIMIT_TIP })
  if (!ready()) return Promise.resolve({ ok: false, msg: '云开发未配置' })
  const col = db().collection('sync_flags')
  return (async () => {
    let prev = {}
    try {
      const old = await col.doc('backup').get()
      prev = (old && old.data) || {}
    } catch (e) {
      if (!isDocNotFound(e)) {
        noteCloudError(e)
        return { ok: false, msg: friendlyCloudError(e) || '读取备份信息失败' }
      }
      prev = {}
    }
    delete prev._id
    delete prev._openid
    const now = Date.now()
    const next = Object.assign({}, prev, { updatedAt: now })
    if (city) {
      const cities = Object.assign({}, prev.cities || {})
      const entry = Object.assign({}, cities[city] || {})
      entry.welcomeOn = on
      entry.welcomeText = text
      entry.welcomeUpdatedAt = now
      cities[city] = entry
      next.cities = cities
    } else {
      next.welcomeOn = on
      next.welcomeText = text
      next.welcomeUpdatedAt = now
    }
    try {
      await col.doc('backup').set({ data: next })
    } catch (e) {
      noteCloudError(e)
      return { ok: false, msg: friendlyCloudError(e) || '保存欢迎词失败' }
    }
    return { ok: true, msg: '欢迎词已保存', city, on, text }
  })()
}

/** 清除某项配置（cover/welcome/logo/welcomeText）：city 非空清除城市专属，city 为空清除通用（根字段）。返回被清除的云文件 ID 列表 */
function clearCityBackupInfo(info) {
  const payload = info || {}
  const city = String(payload.city || '').trim()
  const fields = Array.isArray(payload.fields) ? payload.fields : []
  if (!fields.length) return Promise.resolve({ ok: false, msg: '参数无效' })
  if (clientRateLimited()) return Promise.resolve({ ok: false, msg: CLIENT_LIMIT_TIP })
  if (!ready()) return Promise.resolve({ ok: false, msg: '云开发未配置' })
  const col = db().collection('sync_flags')
  return (async () => {
    let prev = {}
    try {
      const old = await col.doc('backup').get()
      prev = (old && old.data) || {}
    } catch (e) {
      if (!isDocNotFound(e)) {
        noteCloudError(e)
        return { ok: false, msg: friendlyCloudError(e) || '读取备份信息失败' }
      }
      prev = {}
    }
    delete prev._id
    delete prev._openid
    const removedFileIDs = []
    const applyDelete = (entry, f) => {
      if (f === 'cover') {
        if (entry.coverFileID) removedFileIDs.push(entry.coverFileID)
        delete entry.coverFileID
        delete entry.coverCloudPath
        delete entry.coverType
        delete entry.coverUpdatedAt
      } else if (f === 'welcome') {
        if (entry.welcomeFileID) removedFileIDs.push(entry.welcomeFileID)
        delete entry.welcomeFileID
        delete entry.welcomeCloudPath
        delete entry.welcomeUpdatedAt
      } else if (f === 'logo') {
        if (Array.isArray(entry.logoFileIDs)) {
          entry.logoFileIDs.forEach((id) => {
            if (id) removedFileIDs.push(id)
          })
        }
        delete entry.logoFileIDs
        delete entry.logoCloudPaths
        delete entry.logosUpdatedAt
      } else if (f === 'welcomeText') {
        delete entry.welcomeOn
        delete entry.welcomeText
        delete entry.welcomeUpdatedAt
      }
    }
    const next = Object.assign({}, prev, { updatedAt: Date.now() })
    if (city) {
      const cities = Object.assign({}, prev.cities || {})
      const entry = Object.assign({}, cities[city] || {})
      fields.forEach((f) => applyDelete(entry, f))
      cities[city] = entry
      next.cities = cities
    } else {
      fields.forEach((f) => applyDelete(next, f))
    }
    try {
      await col.doc('backup').set({ data: next })
    } catch (e) {
      noteCloudError(e)
      return { ok: false, msg: friendlyCloudError(e) || '清除配置失败' }
    }
    return { ok: true, msg: '已清除', city, fields, removedFileIDs }
  })()
}

/**
 * 管理员 / 超级管理员：设置欢迎视频开关（welcomeVideoOn）。
 * on=true 启用（播放欢迎视频）；on=false 关闭（启动时不播放欢迎视频，也不播放默认欢迎视频）。
 * 存 sync_flags/backup 的根字段（通用）或 cities[city]（城市专属），客户端启动时直读。
 */
function setVideoOn(info) {
  const payload = info || {}
  const city = String(payload.city || '').trim()
  const on = !!payload.on
  if (clientRateLimited()) return Promise.resolve({ ok: false, msg: CLIENT_LIMIT_TIP })
  if (!ready()) return Promise.resolve({ ok: false, msg: '云开发未配置' })
  const col = db().collection('sync_flags')
  return (async () => {
    let prev = {}
    try {
      const old = await col.doc('backup').get()
      prev = (old && old.data) || {}
    } catch (e) {
      if (!isDocNotFound(e)) {
        noteCloudError(e)
        return { ok: false, msg: friendlyCloudError(e) || '读取备份信息失败' }
      }
      prev = {}
    }
    delete prev._id
    delete prev._openid
    const next = Object.assign({}, prev, { updatedAt: Date.now() })
    if (city) {
      const cities = Object.assign({}, prev.cities || {})
      const entry = Object.assign({}, cities[city] || {})
      entry.welcomeVideoOn = on
      cities[city] = entry
      next.cities = cities
    } else {
      next.welcomeVideoOn = on
    }
    try {
      await col.doc('backup').set({ data: next })
    } catch (e) {
      noteCloudError(e)
      return { ok: false, msg: friendlyCloudError(e) || '保存欢迎视频开关失败' }
    }
    return { ok: true, msg: on ? '欢迎视频已启用' : '欢迎视频已关闭', city, on }
  })()
}

/** 登记默认轮播 logo 的 fileID 列表（存 sync_flags/backup.defaultLogoFileIDs，客户端直读，不调云函数） */
/**
 * 管理员 / 超级管理员：按城市保存广播计划（存 sync_flags 的 broadcast doc 的 byCity 字段）。
 * plan = { items: [{id,text,images,video,videoThumb,voice,voiceDuration,mode}], durationDays, perDay, intervalMin, startAt }
 * 媒体的本地临时路径会先上传云端换成 fileID，保证所有用户跨设备可见。
 * 只写 byCity[city]，不同城市的广播互不覆盖。
 */
async function saveCityBroadcastPlan(city, plan) {
  if (!ready()) return { ok: false, msg: '云开发未配置' }
  const key = String(city || '').trim()
  if (!key) return { ok: false, msg: '未选择发布城市' }
  const src = plan || {}
  const items = Array.isArray(src.items) ? src.items : []
  const col = db().collection('sync_flags')
  try {
    // 逐条上传媒体（图片/视频/语音/封面）
    const uploaded = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i] || {}
      const row = await uploadRowMedia({
        images: Array.isArray(it.images) ? it.images : [],
        video: it.video || '',
        videoThumb: it.videoThumb || '',
        voice: it.voice || ''
      })
      uploaded.push({
        id: String(it.id || ('bc' + i)),
        text: String(it.text || ''),
        images: row.images || [],
        video: row.video || '',
        videoThumb: row.videoThumb || '',
        voice: row.voice || '',
        voiceDuration: Number(it.voiceDuration) || 0,
        mode: it.mode === 'message' ? 'message' : 'popup',
        // 发布者标记：缺省按超级管理员发布处理，普通管理员不能增删改超管广播
        owner: String(it.owner || 'super')
      })
    }
    const one = {
      items: uploaded,
      durationDays: Number(src.durationDays) || 0,
      perDay: Math.min(99, Math.max(0, Number(src.perDay) || 0)),
      intervalMin: Math.min(1440, Math.max(0, Number(src.intervalMin) || 0)),
      popupAutoCloseSec: src.popupAutoCloseSec === undefined || src.popupAutoCloseSec === null || src.popupAutoCloseSec === ''
        ? 60 : Math.min(3600, Math.max(0, Number(src.popupAutoCloseSec) || 0)),
      startAt: Number(src.startAt) || Date.now(),
      updatedAt: Date.now()
    }
    const field = 'byCity.' + key
    const data = { updatedAt: Date.now() }
    data[field] = one
    try {
      await col.doc('broadcast').update({ data })
    } catch (e) {
      // 文档还不存在：创建后再写入该城市
      if (!isDocNotFound(e)) throw e
      const byCity = {}
      byCity[key] = one
      await col.doc('broadcast').set({ data: { byCity: byCity, updatedAt: Date.now() } })
    }
    return { ok: true, msg: '广播计划已保存', items: uploaded.length, city: key, plan: one }
  } catch (e) {
    return { ok: false, msg: (e && (e.errMsg || e.message)) || '保存广播计划失败' }
  }
}

/**
 * 超级管理员：保存「全局广播信息」（旧格式，broadcast 文档直接存 items）。
 * 全局广播随每个城市的计划一起下发给用户端（globalItems），不写入 byCity，
 * 因此不会被普通管理员按城市发布时覆盖或丢失。
 * 只更新 items / updatedAt 两个字段，byCity 各城市计划保持原样。
 */
async function saveGlobalBroadcastPlan(items) {
  if (!ready()) return { ok: false, msg: '云开发未配置' }
  const src = Array.isArray(items) ? items : []
  const col = db().collection('sync_flags')
  try {
    const uploaded = []
    for (let i = 0; i < src.length; i++) {
      const it = src[i] || {}
      const row = await uploadRowMedia({
        images: Array.isArray(it.images) ? it.images : [],
        video: it.video || '',
        videoThumb: it.videoThumb || '',
        voice: it.voice || ''
      })
      uploaded.push({
        id: String(it.id || ('bcg' + i)),
        text: String(it.text || ''),
        images: row.images || [],
        video: row.video || '',
        videoThumb: row.videoThumb || '',
        voice: row.voice || '',
        voiceDuration: Number(it.voiceDuration) || 0,
        mode: it.mode === 'message' ? 'message' : 'popup',
        owner: String(it.owner || 'super')
      })
    }
    const data = { items: uploaded, updatedAt: Date.now() }
    try {
      await col.doc('broadcast').update({ data })
    } catch (e) {
      // 文档还不存在：新建（带上空的 byCity，不影响后续按城市发布）
      if (!isDocNotFound(e)) throw e
      await col.doc('broadcast').set({ data: Object.assign({ byCity: {} }, data) })
    }
    return { ok: true, msg: '全局广播信息已保存', items: uploaded.length }
  } catch (e) {
    return { ok: false, msg: (e && (e.errMsg || e.message)) || '保存全局广播信息失败' }
  }
}

/** 兼容旧调用：从 plan.city 取城市后按城市保存 */
async function saveBroadcastPlan(plan) {
  return saveCityBroadcastPlan(String((plan && plan.city) || '').trim(), plan)
}

/**
 * 拉取广播计划：
 * - 传 city：只返回该城市的计划（供用户端播放 / 管理员编辑），无该城市计划返回空 items 标记
 * - 不传 city：返回整个文档（含 byCity，仅供超级管理员查看所有城市广播）
 * 旧格式（文档直接存 items 的「全局广播」）作为 globalItems 附带下发给城市：
 * 用户端合并进播放队列（不进管理员编辑区、不参与城市保存），避免按城市发布后全局广播丢失。
 */
async function pullBroadcastPlan(city) {
  if (!ready()) return null
  try {
    const res = await db().collection('sync_flags').doc('broadcast').get()
    const doc = (res && res.data) || null
    if (!doc) return null
    const key = String(city || '').trim()
    if (!key) return doc
    const byCity = doc.byCity && typeof doc.byCity === 'object' ? doc.byCity : null
    // 旧格式（文档直接存 items）的全局广播：单独作为 globalItems 附带返回，
    // 供用户端合并播放；不混进 items，管理员编辑区 / 城市保存仍只认 items，权限边界不变。
    // 普通管理员按城市发布后 byCity 非空，全局广播也不能因此丢失。
    const globalItems = Array.isArray(doc.items) ? doc.items : []
    // 该城市暂无计划时返回空 items 标记并补默认播放规则（perDay/intervalMin/startAt），
    // 方便客户端清掉本地旧缓存；同时保证全局广播在「从未发布过该城市计划」的城市也能正常轮播
    const fallback = { items: [], city: key, perDay: 2, intervalMin: 5, popupAutoCloseSec: 60, startAt: 0 }
    if (byCity) return Object.assign({}, byCity[key] || fallback, { city: key, globalItems: globalItems })
    return Object.assign({}, fallback, { globalItems: globalItems })
  } catch (e) {
    return null
  }
}

function setDefaultLogos(fileIDs) {
  const list = Array.isArray(fileIDs)
    ? fileIDs.map((v) => String(v || '').trim()).filter(Boolean)
    : []
  if (clientRateLimited()) return Promise.resolve({ ok: false, msg: CLIENT_LIMIT_TIP })
  if (!ready()) return Promise.resolve({ ok: false, msg: '云开发未配置' })
  const col = db().collection('sync_flags')
  return (async () => {
    let prev = {}
    try {
      const old = await col.doc('backup').get()
      prev = (old && old.data) || {}
    } catch (e) {
      if (!isDocNotFound(e)) {
        noteCloudError(e)
        return { ok: false, msg: friendlyCloudError(e) || '读取备份信息失败' }
      }
      prev = {}
    }
    delete prev._id
    delete prev._openid
    const next = Object.assign({}, prev, {
      defaultLogoFileIDs: list,
      updatedAt: Date.now()
    })
    try {
      await col.doc('backup').set({ data: next })
    } catch (e) {
      noteCloudError(e)
      return { ok: false, msg: friendlyCloudError(e) || '保存默认logo失败' }
    }
    return { ok: true, msg: '默认logo已保存', defaultLogoFileIDs: list }
  })()
}

/**
 * 开发者从电脑端直接放进云存储的图片清单文件（相对云存储根路径）。
 * 客户端 wx.cloud 没有列举目录的 API，也不想为此调云函数，于是约定：电脑端上传图片时
 * 顺带把一份 _index.json 放进 default/logo/，小程序用 downloadFile 读它即可把「无上传记录」
 * 的文件引进来。格式：{"files":["a.png","sub/b.jpg"]} 或 ["a.png",...] 或每行一个文件名的纯文本。
 */
const DEFAULT_LOGO_INDEX_PATH = 'default/logo/_index.json'

/** 解析清单文件内容，返回去重后的云存储 Key 列表 */
function parseLogoIndex(text) {
  const raw = String(text || '').trim()
  if (!raw) return []
  let names = []
  if (raw.charAt(0) === '{' || raw.charAt(0) === '[') {
    try {
      const obj = JSON.parse(raw)
      const arr = Array.isArray(obj) ? obj : (obj && Array.isArray(obj.files) ? obj.files : [])
      names = arr.map((v) => String(v || '').trim())
    } catch (e) {
      names = []
    }
  }
  if (!names.length) names = raw.split(/[\r\n,]+/)
  const seen = {}
  return names
    .map((v) => String(v || '').replace(/^\s*['"]|['"]\s*$/g, '').trim())
    .map((v) => v.replace(/^\/+/, ''))
    .filter((v) => {
      if (!v || v.charAt(0) === '#' || /^_index\.json$/i.test(v)) return false
      if (seen[v]) return false
      seen[v] = 1
      return true
    })
}

/** 下载 cloud:// 根路径下的清单文件，返回文本；失败返回空串（静默降级） */
function downloadLogoIndex(prefix) {
  return new Promise((resolve) => {
    if (!prefix || !wx.cloud || typeof wx.cloud.downloadFile !== 'function') {
      resolve('')
      return
    }
    const fileID = prefix + DEFAULT_LOGO_INDEX_PATH
    try {
      wx.cloud.downloadFile({
        fileID,
        success: (res) => {
          const path = res && res.tempFilePath
          if (!path) { resolve(''); return }
          try {
            resolve(String(wx.getFileSystemManager().readFileSync(path, 'utf8') || ''))
          } catch (e) {
            resolve('')
          }
        },
        fail: () => resolve('')
      })
    } catch (e) {
      resolve('')
    }
  })
}

/**
 * 读取默认轮播 logo 清单，返回 { fileIDs, enumerated, cloudCount, msg }。全程不调用云函数：
 *  - 默认直读 sync_flags/backup 的登记清单（覆盖手机相册上传的文件）；
 *  - options.enumerate = true 时，额外下载默认目录里的 _index.json 清单文件，
 *    把开发者电脑端直接放进云存储、没有小程序上传记录的文件换算成 fileID 合并进来。
 * 读不到 / 失败时静默降级，登记清单照常返回，不影响手机上传路径。
 */
function listDefaultLogoKeys(options) {
  const fallback = { fileIDs: [], enumerated: false, cloudCount: 0, msg: '' }
  if (!ready()) return Promise.resolve(fallback)
  const needEnum = !!(options && options.enumerate)
  return (async () => {
    let ids = []
    let root = ''
    try {
      const res = await db().collection('sync_flags').doc('backup').get()
      const d = (res && res.data) || {}
      ids = Array.isArray(d.defaultLogoFileIDs)
        ? d.defaultLogoFileIDs.map((v) => String(v || '').trim()).filter(Boolean)
        : []
      if (!ids.length) {
        // 兼容旧数据：城市级 logo 登记
        const entry = d.cities && d.cities[currentCityName()]
        if (Array.isArray(entry && entry.logoFileIDs)) {
          ids = entry.logoFileIDs.map((v) => String(v || '').trim()).filter(Boolean)
        }
      }
      root = String(d.root || filePrefixOfId(ids[0] || '') || '').trim()
    } catch (e) {
      /* 配置文档缺失 / 权限不足：只走本地已登记清单 */
    }
    // 兜底：backupInfo 探测过云存储根路径并缓存在本地
    if (!root) {
      try { root = String(wx.getStorageSync('cloud_storage_root') || '').trim() } catch (e) { /* 忽略 */ }
    }
    const fileIDs = []
    const add = (id) => {
      const s = String(id || '').trim()
      if (s && fileIDs.indexOf(s) < 0) fileIDs.push(s)
    }
    ids.forEach(add)
    const out = { fileIDs, enumerated: false, cloudCount: 0, msg: '' }
    if (!needEnum) return out
    const prefix = root ? (/\/$/.test(root) ? root : root + '/') : ''
    if (!prefix) {
      out.msg = '未获取到云存储根路径，无法换算清单文件'
      return out
    }
    const names = parseLogoIndex(await downloadLogoIndex(prefix))
    names.forEach((key) => {
      // 已经是完整 fileID 的直接登记；其余按 default/logo/ 目录下的相对路径拼
      if (/^cloud:\/\//i.test(key)) { add(key); return }
      add(prefix + (/^default\/logo\//i.test(key) ? key : 'default/logo/' + key))
    })
    out.fileIDs = fileIDs
    out.cloudCount = names.length
    out.enumerated = names.length > 0
    if (!names.length) out.msg = '未读到云端清单 ' + DEFAULT_LOGO_INDEX_PATH
    return out
  })()
}

const ADMIN_DATA_ACTIONS = {
  updateVenueRecord: true,
  markVenueInvalid: true,
  markMsgInvalid: true,
  markMsgsInvalidByBuddy: true,
  markUserInvalidByNick: true,
  deleteUserByNick: true,
  markExpired: true,
  deleteHistory: true
}

/** 管理端操作的影响范围：只更新「本次处理涉及的那些城市」的同步标志。
 *  能从 data 明确取到 id 时给出索引（其它端按 id 增量拉取）；
 *  批量 / 无索引操作标 baseline，其它端有缓存时只推进 rev，不整表重建。 */
function adminActionScope(action, data) {
  const d = data || {}
  const cities = []
  const push = (v) => {
    let name = String(v || '').trim()
    if (/^\d{1,3}$/.test(name)) {
      const obj = cityByCode(('000' + name).slice(-3))
      name = obj ? String(obj.name || '') : ''
    }
    if (name && cities.indexOf(name) < 0) cities.push(name)
  }
  ;(Array.isArray(d.cities) ? d.cities : (d.cities ? [d.cities] : [])).forEach(push)
  if (d.city) push(d.city)
  if (!cities.length) cities.push(currentCityName())
  const changes = {}
  const id = String(d.id || d.venueId || '')
  if (id && (action === 'updateVenueRecord' || action === 'markVenueInvalid')) {
    changes.records = [{ id, category: d.category || recordCategory({ id }) }]
  }
  const msgId = String(d.id || '')
  if (msgId && action === 'markMsgInvalid') changes.messages = [msgId]
  return { cities, changes }
}

/** 管理端写云端成功后：按涉及城市抬带作用域的同步标志（不做全量强制） */
function notifyAdminCities(action, data) {
  // markExpired 触发的归档会自己按涉及城市更新标志；history / user 表不参与主表同步
  if (!ADMIN_DATA_ACTIONS[action] || action === 'markExpired' || action === 'deleteHistory' ||
      action === 'markUserInvalidByNick' || action === 'deleteUserByNick') return Promise.resolve(0)
  const scope = adminActionScope(action, data)
  const noIndex = !hasChanges(scope.changes)
  if (noIndex && scope.cities.indexOf(currentCityName()) >= 0) _forceBaseline = true
  return bumpRemoteRevForCities(scope.cities, scope.changes, {
    by: 'admin', scope: noIndex ? 'baseline' : undefined
  })
}

function callAdmin(action, data) {
  // 所有管理端 action 共用这一入口：本地模式无云端服务，直接给不可用结果。
  // 有本地直读写路径的 action 已由 adminLocalFirst 优先处理，走到这里即本地无法覆盖。
  return Promise.resolve(adminLocalUnavailable(action))
}

/**
 * 将补全后的场馆地址直写云端记录（仅允许写入原本缺失的地址，不调用云函数）。
 * 云端异步交互：直读记录 → 直写地址 → 抬 sync_flags 通知其他端增量拉取；
 * 无权限写他人记录时返回失败，本地展示已由调用方缓存，不阻断页面。
 */
async function updateVenueAddress(id, category, address) {
  if (!ready()) return { ok: false, msg: '云开发未配置' }
  const addr = String(address || '').trim()
  if (!id || !addr || missingVenueAddress(addr)) return { ok: false, msg: '缺少记录 id 或有效地址' }
  if (category !== 'free' && category !== 'training') return { ok: false, msg: '只支持球场 / 场馆地址回填' }
  const city = currentCityName()
  const col = recordCollection(category, city)
  const docId = recordDocId(id, category)
  try {
    const res = await db().collection(col).doc(docId).get()
    const doc = res && res.data
    if (!doc) return { ok: false, msg: '云端记录不存在' }
    const docCity = String(doc.city || '').trim()
    if (docCity && docCity !== city) return { ok: false, msg: '城市不匹配，无权补写该记录' }
    if (!missingVenueAddress(doc.address)) return { ok: true, updated: false }
    await db().collection(col).doc(docId).update({
      data: { address: addr, city, updatedAt: Date.now() }
    })
    bumpRemoteRev({ records: [{ id, category }] }).catch(() => {})
    return { ok: true, updated: true }
  } catch (e) {
    return { ok: false, msg: (e && (e.errMsg || e.message)) || '地址回填失败' }
  }
}

/** 管理员保存：直接写入正式云端场馆记录 */
function updateVenueRecord(id, category, patch) {
  return callAdmin('updateVenueRecord', { id, category, patch })
}

/** 超管一键清空数据表：按城市代码分批删除已有城市分表并重建空表 */
/** 云开发连通性诊断：直读一条配置文档探测，不调用云函数 */
function pingAdmin() {
  return new Promise((resolve) => {
    if (!ready()) {
      resolve({ ok: false, mode: 'client', msg: '云开发未配置' })
      return
    }
    try {
      db()
        .collection('sync_flags')
        .doc('backup')
        .get()
        .then(() => resolve({ ok: true, mode: 'client', envId: CLOUD_ENV, msg: '云数据库连接正常' }))
        .catch((e) => {
          const err = (e && (e.errMsg || e.message)) || '未知错误'
          // 文档不存在也算连通成功（能正常收到数据库响应）
          if (isDocNotFound(e)) {
            resolve({ ok: true, mode: 'client', envId: CLOUD_ENV, msg: '云数据库连接正常（暂无配置文档）' })
          } else {
            resolve({ ok: false, mode: 'client', msg: '云数据库探测失败：' + err })
          }
        })
    } catch (e) {
      const err = (e && (e.errMsg || e.message)) || '未知错误'
      resolve({ ok: false, mode: 'client', msg: '云数据库探测异常：' + err })
    }
  })
}

function resetCityCollections(payload) {
  // 本地模式无云端服务，直接返回不可用结果；本地重置请用 resetCityPoiData
  return Promise.resolve(adminLocalUnavailable('resetCityCollections'))
}

/** 超级管理员：本地重置所选城市的场馆数据（写缓存 + 异步直写云端，不调用云函数） */
async function resetCityPoiData(payload) {
  const data = payload || {}
  const rawCities = Array.isArray(data.cities) ? data.cities : (data.cities ? [data.cities] : [])
  const cities = []
  rawCities.forEach((c) => {
    const name = String(c || '').trim()
    if (name && cities.indexOf(name) < 0) cities.push(name)
  })
  const rawBases = Array.isArray(data.bases) ? data.bases : (data.bases ? [data.bases] : [])
  const bases = []
  rawBases.forEach((b) => {
    const s = String(b || '').trim()
    const mapped = s === 'free' ? 'freeTables' : (s === 'training' ? 'Tablse' : s)
    if ((mapped === 'freeTables' || mapped === 'Tablse') && bases.indexOf(mapped) < 0) bases.push(mapped)
  })
  if (!cities.length) return { ok: false, msg: '请选择城市' }
  if (!bases.length) return { ok: false, msg: '请选择场馆数据' }
  // 城市 × 数据表组合有限并发 2（runBatched 批间让出主线程），
  // 替代逐组串行 await；并发度保持低位以免触发云开发请求计数上限
  const jobs = []
  cities.forEach((city) => bases.forEach((base) => jobs.push({ city, base })))
  const results = (await runBatched(jobs, 2, async (job) => {
    const rows = VENUES_SEED.filter((row) => {
      const rowCity = String((row && row.city) || '北京').trim()
      const rowBase = String((row && row.category || '').trim()) === 'free' ? 'freeTables' : 'Tablse'
      return rowCity === job.city && rowBase === job.base
    })
    const res = await poiLocal.resetPoi(job.base, rows, job.city)
    return { city: job.city, base: job.base, created: res.created, failed: res.failed }
  })).filter(Boolean)
  const created = results.reduce((n, r) => n + (r.created || 0), 0)
  const failed = results.reduce((n, r) => n + (r.failed || 0), 0)
  // 只更新本次重置涉及城市的同步标志（POI 链路另有 sync_flags/poi 与 poi_meta 判定）
  if (!failed) {
    await bumpRemoteRevForCities(cities, null, { by: 'admin', scope: 'baseline' }).catch(() => {})
    if (cities.indexOf(currentCityName()) >= 0) _forceBaseline = true
  }
  return {
    ok: failed === 0,
    msg: '本地已重置：写入缓存 ' + created + ' 条，后台更新云端中',
    results
  }
}

/** 超级管理员：批量设置数据库集合权限（plan:true 取计划，only:[...] 分批执行） */
function setCollectionAcl(payload) {
  return callAdmin('setCollectionAcl', payload || {})
}

/** 超级管理员：批量设置云存储某目录下所有文件的 ACL（public-read，所有用户可读） */
function setStorageAcl(payload) {
  return callAdmin('setStorageAcl', payload || {})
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
  // 账号 / 登录文档里的头像可能是 cloud:// fileID，先解析成临时 https 地址再返回，
  // 否则详情页 <image> 无法直接渲染 cloud:// 地址导致头像空白（列表页 refreshUsers 已做同样处理）
  try {
    const resolved = await resolveUserAvatars([out.account, out.login])
    if (resolved[0]) out.account = resolved[0]
    if (resolved[1]) out.login = resolved[1]
  } catch (e) {
    /* 解析失败保留原始值，不阻断详情展示 */
  }
  return out
}

/** 检查云端是否存在该用户名（账号文档 uacc-*）：用户登录时判断是否已注册，并带回账号资料 */
async function checkUserExists(nick) {
  const n = String(nick || '').trim()
  if (!ready() || !n) return { ok: false, exists: false, account: null }
  try {
    const res = await db().collection('user').doc(userAccountId(n)).get()
    const d = (res && res.data) || null
    const account = d && !d.isHistory ? d : null
    return { ok: true, exists: !!account, account }
  } catch (e) {
    if (isDocNotFound(e)) return { ok: true, exists: false, account: null }
    return { ok: false, exists: false, account: null }
  }
}

/* ---------------- 云端管理员名单（客户端可读写，仅名称无密码） ---------------- */

/** 管理员名单云端文档 id：存 sync_flags 集合（「所有用户可读写」），仅存名称、不存密码 */
function adminListDocId() {
  return 'admin_accounts'
}

/** 把管理员名称列表写入云端（客户端可读写，不含密码），供各端登录识别管理员 */
async function pushAdminNames(names) {
  if (!ready()) return false
  const list = (Array.isArray(names) ? names : [])
    .map((n) => String(n || '').trim())
    .filter(Boolean)
  try {
    await db()
      .collection('sync_flags')
      .doc(adminListDocId())
      .set({ data: { names: list, updatedAt: Date.now() } })
    return true
  } catch (e) {
    return false
  }
}

/** 读取云端管理员名单（仅名称，不返回密码）：
 *  - 主源：admin_config/accounts（后端管理员账号，含 password，此处只取 name）
 *  - 辅助源：sync_flags/admin_accounts（本端同步的仅名称名单）
 *  两者任一只读成功即返回 ok=true，取并集。 */
async function fetchAdminNames() {
  if (!ready()) return { ok: false, names: [] }
  const names = []
  let ok = false

  // 主源：云端管理员账号名单（admin_config/accounts，doc 结构 { list: [{ name, password, ... }] }）
  try {
    const res = await db().collection('admin_config').doc('accounts').get()
    const d = (res && res.data) || null
    const list = (d && Array.isArray(d.list)) ? d.list : []
    list.forEach((a) => {
      if (a && !a.deleted && !a.isHistory) {
        const n = String(a.name || '').trim()
        if (n && names.indexOf(n) < 0) names.push(n)
      }
    })
    ok = true
  } catch (e) {
    // admin_config 不可读（如权限为服务端只读）：忽略，继续读辅助源
  }

  // 辅助源：本端同步的管理员名单（sync_flags/admin_accounts，仅名称）
  try {
    const res = await db().collection('sync_flags').doc(adminListDocId()).get()
    const d = (res && res.data) || null
    const list = (d && Array.isArray(d.names)) ? d.names : []
    list.forEach((n) => {
      const v = String(n || '').trim()
      if (v && names.indexOf(v) < 0) names.push(v)
    })
    ok = true
  } catch (e) {
    // 文档不存在或不可读：忽略
  }

  return { ok, names }
}

/** 校验某个名称是否在云端管理员名单内（仅名称，不校验密码） */
async function checkAdminName(name) {
  const n = String(name || '').trim().toLowerCase()
  if (!n) return { ok: false, isAdmin: false }
  const res = await fetchAdminNames()
  if (!res.ok) return { ok: false, isAdmin: false }
  return { ok: true, isAdmin: res.names.some((x) => x.toLowerCase() === n) }
}

/** 管理端新增 / 更新用户：以昵称为文档 id 写入 user 集合（type = 'account'）。
 * 头像先上传到云存储取 fileID 再写云端，保证跨设备可见；内置 /assets/ 头像原样保留（包内资源无需上传） */
async function pushUserAccount(profile) {
  if (!ready() || !profile || !profile.nickname) {
    console.warn('[cloud][pushUserAccount] 跳过：ready=', ready(), ', profile=', profile && profile.nickname)
    return false
  }
  const nick = String(profile.nickname).trim()
  try {
    const avatar = normalizeUploadedMedia(await uploadMedia(profile.avatar))
    if (!avatar) {
      console.warn('[cloud][pushUserAccount] 头像为空：原始=', String(profile.avatar || '').slice(0, 60), '，上传后=', avatar)
    }
    await db()
      .collection('user')
      .doc(userAccountId(nick))
      .set({
        data: {
          type: 'account',
          nickname: nick,
          city: String(profile.city || '').trim() || currentCityName(),
          avatar,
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
    console.error('[cloud][pushUserAccount] 失败:', nick, (e && (e.errMsg || e.message || e.errCode)) || e)
    return false
  }
}

/** 把用户列表里的 cloud:// 头像 fileID 批量解析为临时 https 地址（单次最多 50 个），跨端可显示；
 * 解析失败 / 非 cloud:// 头像原样保留 */
function resolveUserAvatars(users) {
  const list = Array.isArray(users) ? users : []
  const ids = []
  list.forEach((u) => {
    const a = String((u && u.avatar) || '')
    if (a.indexOf('cloud://') === 0 && ids.indexOf(a) < 0) ids.push(a)
  })
  if (!ids.length || !wx.cloud || typeof wx.cloud.getTempFileURL !== 'function') {
    return Promise.resolve(list)
  }
  const map = {}
  const batches = []
  for (let i = 0; i < ids.length; i += 50) batches.push(ids.slice(i, i + 50))
  return Promise.all(
    batches.map(
      (batch) =>
        new Promise((resolve) => {
          wx.cloud.getTempFileURL({
            fileList: batch,
            success: (res) => {
              ;((res && res.fileList) || []).forEach((f) => {
                if (f && f.fileID && f.tempFileURL) map[f.fileID] = f.tempFileURL
              })
              resolve()
            },
            fail: () => resolve()
          })
        })
    )
  ).then(() =>
    list.map((u) => {
      if (!u || !map[u.avatar]) return u
      return Object.assign({}, u, { avatar: map[u.avatar] })
    })
  )
}

/**
 * 管理端用户列表同步：拉取云端 user 集合账号文档（type = 'account'），以云端为准合并本地注册用户列表。
 *  - 本地有、云端没有的用户 → 先补写入云端（使云端成为完整主库）
 *  - 云端已标记 isHistory 的用户 → 本地同步移除
 * @param {Array} localUsers 本地注册用户列表
 * @param {Array|null} cities 可见城市列表：null / 空数组 = 全部城市（超级管理员）；数组 = 仅这些城市（普通管理员按授权城市过滤）
 * 返回 false = 同步失败；数组 = 合并后的用户列表
 */
async function refreshUsers(localUsers, cities) {
  if (!ready()) {
    return false
  }
  const base = Array.isArray(localUsers) ? localUsers.filter((u) => u && u.nickname) : []
  // 可见城市：null / 空 = 全部；数组 = 仅这些城市（未标注城市的账号按北京处理）
  const cityList = Array.isArray(cities) && cities.length
    ? cities.map((c) => String(c || '').trim()).filter(Boolean)
    : null
  const inCity = (d) => {
    if (!cityList) return true
    const c = String((d && d.city) || '').trim() || '北京'
    return cityList.indexOf(c) >= 0
  }
  // 1) 分页拉取云端账号：小程序单次 get 上限 20 条，数据多时分批并发 + 批间让出主线程
  const cloudDocs = []
  const query = (s) =>
    db().collection('user').where({ type: 'account' }).orderBy('_id', 'asc').skip(s).limit(USER_PULL_PAGE).get()
  if (readQuotaBlocked()) return false
  try {
    const first = await query(0)
    const firstData = (first && first.data) || []
    for (let i = 0; i < firstData.length; i++) cloudDocs.push(firstData[i])
    if (firstData.length >= USER_PULL_PAGE) {
      let skip = USER_PULL_PAGE
      for (;;) {
        const skips = []
        for (let i = 0; i < USER_PULL_CONCURRENCY; i++) skips.push(skip + i * USER_PULL_PAGE)
        const pages = await Promise.all(skips.map((s) => query(s).catch(() => null)))
        let short = false
        pages.forEach((res) => {
          const data = (res && res.data) || []
          for (let i = 0; i < data.length; i++) cloudDocs.push(data[i])
          if (data.length < USER_PULL_PAGE) short = true
        })
        if (short) break
        skip += USER_PULL_CONCURRENCY * USER_PULL_PAGE
        await yieldToMain()
      }
    }
  } catch (e) {
    noteCloudError(e)
    return false
  }
  // 2) 本地有、云端没有的账号 → 分批异步补写云端（避免一次性并发大量写入）
  const cloudMap = {}
  cloudDocs.forEach((d) => {
    if (inCity(d)) cloudMap[d.nickname] = d
  })
  const baseMap = {}
  base.forEach((u) => {
    baseMap[u.nickname] = u
  })
  const needPush = []
  base.forEach((u) => {
    if (!cloudMap[u.nickname]) needPush.push(u)
  })
  if (needPush.length) {
    await runBatched(needPush, USER_PUSH_BATCH, (u) => pushUserAccount(u))
  }
  // 3) 以云端为准重建本地列表：云端非历史账号 + 本地与云端资料合并
  const merged = []
  for (let i = 0; i < cloudDocs.length; i++) {
    const d = cloudDocs[i]
    if (d.isHistory === true || !inCity(d)) continue
    const local = baseMap[d.nickname] || {}
    merged.push({
      nickname: d.nickname,
      avatar: local.avatar || d.avatar || '',
      gender: local.gender || d.gender || '',
      intro: local.intro || d.intro || '',
      contact: local.contact || d.contact || '',
      createdAt: d.createdAt || local.createdAt || 0
    })
    if ((i + 1) % MERGE_YIELD_EVERY === 0) await yieldToMain()
  }
  // 跨端用户的头像存的是 cloud:// fileID，解析成临时 https 地址后才能直接渲染
  return resolveUserAvatars(merged)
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

/* ---------------- 通用关键词 POI 云数据库（本地直读写 + 异步上传，不调用 poiSync 云函数） ---------------- */

const poiLocal = require('./poiLocal')

/** 读取指定关键词集合的 POI：优先本地缓存，检测到同步标识变化才增量拉取；opts.force 强制全量刷新 */
function listPois(collection, city, opts) {
  return poiLocal.listPois(collection, city || currentCityName(), opts)
}

/** 用本次位置 / 时间与本地 poi_meta 戳比对，决定是否需要联网检索（30km / 3 个月闸门） */
function checkPoiSync(collection, location, city) {
  return poiLocal.checkPoiSync(collection, location, city || currentCityName())
}

/** 本地整理 POI 并立即写缓存（界面即时可见），后台分批异步上传云数据库，失败保留队列可重试 */
async function upsertPois(collection, records, city, opts) {
  const res = await poiLocal.upsertPois(collection, records, city || currentCityName(), opts)
  if (res && res.ok && ((res.created || 0) + (res.updated || 0)) > 0) markDirty()
  return res
}

/** 删除指定 POI：本地缓存立即移除，云端通过待上传队列异步删除 */
async function removePois(collection, ids, city) {
  const res = await poiLocal.removePois(collection, ids, city || currentCityName())
  if (res && res.ok && (res.removed || 0) > 0) markDirty()
  return res
}

/**
 * 清空指定城市的本地缓存（超管一键清空数据表后调用）：
 * 记录 / 留言 / 场馆补充 / POI 缓存 / 待上传队列 / 该城市同步版本号。
 * 这样即使本机是超级管理员（默认保留远端缺失的本地行），也能立即反映云端清空结果。
 */
function clearLocalCityData(cities) {
  const list = (Array.isArray(cities) ? cities : (cities ? [cities] : []))
    .map((c) => String(c || '').trim())
    .filter(Boolean)
  if (!list.length) return
  const cityNameOf = (row) => String((row && row.city) || '北京').trim()
  const dropByCity = (key) => {
    const rows = readStorage(key, [])
    if (!Array.isArray(rows) || !rows.length) return
    const kept = rows.filter((row) => list.indexOf(cityNameOf(row)) < 0)
    if (kept.length !== rows.length) writeStorage(key, kept)
  }
  TABLE_KEYS.forEach(dropByCity)
  dropByCity(MSG_KEY)
  dropByCity(venueInfo.SUPPLEMENT_KEY)
  dropByCity(venueInfo.DETAIL_KEY)
  list.forEach((city) => {
    const code = cityCode(city)
    ;(poiLocal.POI_BASES || []).forEach((base) => {
      const keys = [
        'poi_rows_' + city + '_' + base,
        'poi_meta_' + city + '_' + base,
        'poi_pending_' + code + '_' + base
      ]
      keys.forEach((k) => {
        try { wx.removeStorageSync(k) } catch (e) { /* 忽略 */ }
      })
    })
    try { wx.removeStorageSync(lastRevKey(city)) } catch (e) { /* 忽略 */ }
    // 该城本地数据已被清空：清掉基线就绪标记，下次进该城会重新只拉该城一次
    clearCityBaseline(city)
  })
  _pendingChangeHints = null
  _forceBaseline = false
  try { tableMod.invalidateCache() } catch (e) { /* 忽略 */ }
}

/**
 * 切换城市时清空本地缓存：本地场馆表 / 留言 / 场馆补充信息 / 待处理队列 / 同步标志
 * 都是「当前城市」的数据，不清掉会把旧城市数据（如北京）显示在新城市列表里。
 * 清空后 cloud_first_sync 恢复为 1、所有城市的基线就绪标记复位：
 * 下一次 syncAll 只建立「当前城市」基线，切回旧城时再重新只拉那一个城市。
 */
function resetCityCache() {
  const keys = [
    'table_free',
    'table_training',
    'table_buddy',
    MSG_KEY,
    venueInfo.SUPPLEMENT_KEY,
    venueInfo.DETAIL_KEY,
    PENDING_INVALIDS,
    PENDING_MSG_INVALIDS,
    DIRTY_KEY,
    LAST_CITY_KEY,
    FIRST_SYNC_KEY
  ]
  keys.forEach((k) => {
    try {
      wx.removeStorageSync(k)
    } catch (e) {
      /* 忽略 */
    }
  })
  // 清除所有城市的同步版本号（含旧版单 key），切换城市后按新城市标志索引同步
  try {
    const info = wx.getStorageInfoSync()
    const allKeys = (info && info.keys) || []
    allKeys.forEach((k) => {
      if (k === 'cloud_last_rev' || k.indexOf(LAST_REV_KEY_PREFIX) === 0 ||
          k.indexOf(CITY_BASELINE_KEY_PREFIX) === 0) {
        try {
          wx.removeStorageSync(k)
        } catch (e) {
          /* 忽略 */
        }
      }
    })
  } catch (e) {
    /* 忽略 */
  }
  writeStorage(FIRST_SYNC_KEY, 1)
  clearDirty()
  _pendingChangeHints = null
  _forceBaseline = false
  try {
    tableMod.invalidateCache()
  } catch (e) {
    /* 忽略 */
  }
}

/**
 * 客户端明确选择 / 提取某个城市的数据（顶部城市选择、超管切换城市、重新定位到异地等）。
 * 这就是「明确的提取要求」：切到该城、清掉旧城缓存、只建立该城一次基线并拉回该城数据，
 * 绝不被「非本城标志忽略」「本地有缓存只推进 rev」等逻辑挡住，也绝不读取其它城市集合。
 * 拉取失败 / 读配额熔断时不忽略：该城基线标记不写，60 秒监测在退避或熔断结束后自动补拉。
 * 返回 syncAll 的结果（附带 ok / city），供页面决定是否刷新列表。
 */
async function requestCityData(city) {
  const name = resolveCityName(city)
  if (!name) return { ok: false, reason: 'unknown_city' }
  // 切换参照用「数据层上次成功同步的城市」（LAST_CITY_KEY），而非 start_city：
  // 页面在调用前已通过 _saveCity 提前写入 start_city（onCityPick / 定位切城等），
  // 直接读 currentCityName() 会误判为「未切城」，导致 resetCityCache 不执行、
  // 旧城本地表数据残留并串台显示到新城市列表。
  const prev = String(readStorage(LAST_CITY_KEY, '') || '').trim()
  // 先写 start_city：currentCityName() / 所有按城分表 / sync_flags 都依赖它
  try { wx.setStorageSync('start_city', name) } catch (e) { /* 忽略 */ }
  if (name !== prev) resetCityCache()
  // 显式提取立即生效：清掉此前失败累积的退避，避免被延迟忽略
  _failStreak = 0
  _retryNotBefore = 0
  const out = (name !== prev || cityPullNeeded(name))
    ? await syncAll({ forceFull: true })
    : await syncAll()
  const readyCity = !!(out && (out.fullyPulled || cityBaselineDone(name) || hasCityCache(name)))
  return Object.assign({ ok: readyCity, city: name }, out || {})
}

module.exports = {
  init,
  ready,
  syncAll,
  requestCityData,
  clearLocalCityData,
  resetCityCache,
  refreshBuddies,
  checkRecordValid,
  userLogin,
  userLogout,
  checkKicked,
  clearLoginSession,
  markDirty,
  clearDirty,
  onSynced,
  pushRecord,
  getLastPushError,
  writeTableStorage,
  getStorageDiagnostics,
  getMissingCollections,
  isClientRateLimitError,
  clientRateLimited,
  noteCloudError,
  friendlyCloudError,
  CLIENT_LIMIT_TIP,
  getArchivePending,
  callSuperAdminArchive,
  runSuperAdminArchive: callSuperAdminArchive,
  forceFullReload,
  deleteSupplement,
  fetchUserDetail,
  checkUserExists,
  checkAdminName,
  pushAdminNames,
  fetchAdminNames,
  updateVenueAddress,
  updateVenueRecord,
  invalidateRecord,
  invalidateMsg,
  invalidateMsgsByBuddy,
  pushMsg,
  isInvalidMedia,
  markInvalidMedia,
  clearMissingMediaRefs,
  reportMissingMedia,
  pushMsgReadCursor,
  pullMsgRead,
  resetMsgReadCursor,
  pullPeerPresence,
  pullPeerPresences,
  markRecordInvalid,
  markMsgInvalid,
  adminLogin,
  adminSetPassword,
  adminAddAccount,
  adminDeleteAccount,
  adminMarkVenueInvalid,
  adminMarkBuddyInvalid,
  adminDeleteUserByNick,
  markDeregister,
  pushUserAccount,
  refreshUsers,
  adminMarkExpired,
  adminHistoryStats,
  dailyStatsReport,
  adminDeleteHistory,
  exportDataBackup,
  pingAdmin,
  resetCityCollections,
  resetCityPoiData,
  setCollectionAcl,
  setStorageAcl,
  setBackupInfo,
  setWelcomeInfo,
  clearCityBackupInfo,
  setVideoOn,
  setDefaultLogos,
  listDefaultLogoKeys,
  saveBroadcastPlan,
  saveCityBroadcastPlan,
  saveGlobalBroadcastPlan,
  pullBroadcastPlan,
  listPois,
  checkPoiSync,
  upsertPois,
  removePois,
  CLOUD_ENV
}
