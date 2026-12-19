/**
 * 云函数 admin：后端管理入口（仅管理员可用）
 *
 * 数据表（集合）：
 *   城市相关表一律按城市索引表 city.json 的三位序号分表：集合名 = 基础表名 + 三位城市序号
 *   如 freeTables + 北京(001) → freeTables001、fit + 上海(002) → fit002。
 *   freeTables      —— 免费球场（free）记录（按城市分表，如 freeTables001）
 *   paidTables      —— 运动场馆（training）记录（按城市分表，如 paidTables001）
 *   buddy_records   —— 搭子（buddy）记录（按城市分表）
 *   messages        —— 搭子留言（按城市分表）
 *   venue_supplements / venue_details —— 场馆补充 / 正式覆盖（按城市分表）
 *   KTV / bar / swim / badminton / fit / health / park / training_records / custom
 *                   —— 各运动 POI：合并到每城市一张 poi<code> 表（行内 collection 字段区分，节省集合配额）
 *   全局表（不加城市序号）：user（账号与登录）、admin_config（密码 / 管理员账号 / openids）、
 *   admin_auth（管理员登录绑定的城市权限）、sync_flags（同步标志与备份信息）、poi_meta（POI 同步时间地点戳）
 *
 * 操作：
 *   login                 —— 管理员登录：校验密码，通过后把调用者 openid 记入管理员名单
 *   setPassword           —— 修改管理员密码
 *   markVenueInvalid      —— 把任意球场 / 场馆 / 搭子记录标记为历史数据（event.id + event.category，不删除）
 *   markMsgInvalid        —— 把任意留言标记为历史数据（event.id，不删除）
 *   markMsgsInvalidByBuddy —— 把某条搭子关联的全部留言标记为历史数据（event.buddyId，不删除）
 *   markUserInvalidByNick  —— 把某用户标记为历史数据（event.nick），并级联把该用户发布的
 *                             全部球场 / 场馆 / 搭子记录、该用户发送的全部留言标记为历史数据
 *   markExpired           —— 过期数据不删除：标记为历史数据保留（isHistory / historyAt）
 *   historyStats          —— 历史数据统计（free / training / buddy / message）
 *   deleteHistory         —— 按分类一键清除历史数据（event.cat = free|training|buddy|message|all）
 *   importVenueRecords    —— 批量导入 / 更新球场场馆（event.records：name / latitude / longitude / category）
 *   updateVenueRecord     —— 管理员直接更新正式场馆记录，场地条件压缩为 12 位 venueCode
 *   dailyStatsReport      —— 根据用户数据生成逐日统计报表，追加写入 dating.log 并同步云端（每日最多一次，缺失日期自动补齐）
 *
 * 除 login 外的所有操作：调用者 openid 必须已在管理员名单中，否则拒绝。
 */
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const DEFAULT_PWD = '123'
const {
  CITY_LIST,
  DEFAULT_CITY,
  padCode,
  cityCode,
  cityNameOfCode,
  POI_BASES,
  isPoiBase,
  cityTable,
  normalizeCity,
  normalizeCities,
  isKnownCity,
  allCityNames
} = require('./cityTable')
/** 三类运行期记录基础表名（实际集合名 = 基础表名 + 三位城市序号） */
const COL_FREE = 'freeTables'
const COL_TRAINING = 'Tablse'
const COL_BUDDY = 'buddy_records'
const RECORD_COLS = [COL_FREE, COL_TRAINING, COL_BUDDY]
const COL_MSGS = 'messages'
const COL_CONFIG = 'admin_config'
const COL_USERS = 'user'
const COL_SUPPLEMENTS = 'venue_supplements'
const COL_DETAILS = 'venue_details'
const COL_SYNC_FLAGS = 'sync_flags'
/** 需要按城市分表的全部基础集合名（供初始化城市分表使用） */
const CITY_TABLE_BASES = [
  COL_FREE,
  COL_TRAINING,
  COL_BUDDY,
  COL_MSGS,
  COL_SUPPLEMENTS,
  COL_DETAILS,
  'KTV',
  'bar',
  'swim',
  'badminton',
  'fit',
  'health',
  'park',
  'tennis',
  'golf',
  'billiards',
  'cafe',
  'tea',
  'puke',
  'library',
  'museum',
  'mahjong',
  'training_records',
  'custom'
]
/** 暖场搭子：运动类别（小程序 SPORT_CARDS）→ poi<code> 表内 collection 基础名 */
const SPORT_COLLECTION_MAP = {
  乒乓球: 'Tablse',
  free: 'freeTables',
  羽毛球: 'badminton',
  网球: 'tennis',
  高尔夫球: 'golf',
  桌球: 'billiards',
  游泳: 'swim',
  撸铁: 'fit',
  养生: 'health',
  K歌: 'KTV',
  酒吧: 'bar',
  咖啡馆: 'cafe',
  茶室: 'tea',
  棋牌室: 'puke',
  麻将馆: 'mahjong',
  图书馆: 'library',
  博物馆: 'museum',
  骑行: 'custom',
  郊游: 'custom',
  跳舞: 'park'
}
/** 暖场搭子：运动集合基础名 → 展示用运动名 */
const BASE_SPORT_LABEL = {
  Tablse: '乒乓球',
  freeTables: '乒乓球',
  badminton: '羽毛球',
  tennis: '网球',
  golf: '高尔夫球',
  billiards: '桌球',
  swim: '游泳',
  fit: '撸铁',
  health: '养生',
  KTV: 'K歌',
  bar: '酒吧',
  cafe: '咖啡馆',
  tea: '茶室',
  puke: '棋牌室',
  mahjong: '麻将馆',
  library: '图书馆',
  museum: '博物馆',
  custom: '定制',
  park: '跳舞',
  training_records: '训练'
}

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}

/** 北京时间当天日期 YYYY-MM-DD */
function beijingTodayStr(now) {
  const d = new Date((now || Date.now()) + 8 * 3600 * 1000)
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate())
}

/** YYYY-MM-DD → UTC 零点时间戳（仅用于日期运算） */
function parseDateStr(s) {
  const m = String(s == null ? '' : s).match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/)
  if (!m) return NaN
  return Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10))
}

function dateStrOf(ms) {
  const d = new Date(ms)
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate())
}

function addDaysStr(dateStr, n) {
  const t = parseDateStr(dateStr)
  if (!isFinite(t)) return ''
  return dateStrOf(t + n * 86400000)
}

function diffDaysStr(from, to) {
  const a = parseDateStr(from)
  const b = parseDateStr(to)
  if (!isFinite(a) || !isFinite(b)) return NaN
  return Math.round((b - a) / 86400000)
}

/** 北京时间当天 19:00 的时间戳（暖场搭子默认约会时间） */
function meetTsOfDate(dateStr) {
  const t = parseDateStr(dateStr)
  if (!isFinite(t)) return 0
  return t + (19 - 8) * 3600 * 1000
}

function normalizeGenderText(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase()
  if (!s) return ''
  if (s === '男' || s === 'male' || s === 'm' || s === '1') return 'male'
  if (s === '女' || s === 'female' || s === 'f' || s === '2') return 'female'
  return ''
}

function pickHotField(row, keys) {
  for (let i = 0; i < keys.length; i++) {
    const v = row && row[keys[i]]
    if (v != null && String(v).trim() !== '') return String(v).trim()
  }
  return ''
}

/** 解析 hot json：支持数组或 { list/data/records/items/hot: [...] } 包装 */
function extractHotList(parsed) {
  if (Array.isArray(parsed)) return parsed
  if (parsed && typeof parsed === 'object') {
    const wrapperKeys = ['list', 'data', 'records', 'items', 'hot']
    for (let i = 0; i < wrapperKeys.length; i++) {
      if (Array.isArray(parsed[wrapperKeys[i]])) return parsed[wrapperKeys[i]]
    }
  }
  return null
}
/** 每日统计日志：云端文件名 / admin_config 配置文档 id */
const DATING_LOG_NAME = 'dating.log'
const DATING_LOG_DOC = 'dating_log'
/** 城市数据表清空操作记录：admin_config 配置文档 id（记录上次处理时间，日志行写入 dating.log） */
const RESET_LOG_DOC = 'city_reset'
const SYNC_CHANGE_LIMIT = 120
const SYNC_CHANGE_KEYS = [
  'records', 'messages', 'supplements', 'details',
  'removedRecords', 'removedMessages', 'removedSupplements', 'removedDetails'
]
/** 管理员城市权限：openid → { city, super }（登录时写入，业务 action 强制校验） */
const COL_ADMIN_AUTH = 'admin_auth'
const CITY_RADIUS_M = 80000
/** 城市中心点：直接取 city.json 的 83 个城市（名称 / 三位序号 / 经纬度） */
const CITY_CENTERS = CITY_LIST.map((c) => ({
  name: String((c && c.name) || '').trim(),
  latitude: Number(c && c.latitude),
  longitude: Number(c && c.longitude)
})).filter((c) => c.name && isFinite(c.latitude) && isFinite(c.longitude))

/** 场馆数据重置：data/venues.json（云函数目录内保留一份同名副本）的 category → poi<code> 表内 collection 基础名 */
const VENUES_SEED = require('./venues.json')
const VENUE_SEED_BASES = ['freeTables', 'Tablse']
function venueSeedBase(category) {
  return String(category || '').trim() === 'free' ? 'freeTables' : 'Tablse'
}
/** 与 utils/poi.js 的稳定 id 规则一致：同名同址同坐标视为同一个 POI */
function venueSeedPoiId(name, address, latitude, longitude) {
  const raw = [name, String(address || '').trim(), latitude, longitude].join('|')
  let h = 0
  for (let i = 0; i < raw.length; i++) {
    h = ((h << 5) - h + raw.charCodeAt(i)) | 0
  }
  return 'poi-' + Math.abs(h).toString(36) + '-' + String(raw.length)
}
function buildVenueSeedDoc(row, base, city, now) {
  const name = String((row && row.name) || '').trim()
  const lat = Number(row && row.latitude)
  const lng = Number(row && row.longitude)
  if (!name || !isFinite(lat) || !isFinite(lng)) return null
  const address = String((row && row.address) || '').trim()
  return {
    id: venueSeedPoiId(name, address, lat, lng),
    name,
    address,
    latitude: lat,
    longitude: lng,
    phone: String((row && row.phone) || '').trim(),
    businessHours: String((row && row.businessHours) || '').trim(),
    category: base === 'freeTables' ? 'free' : 'training',
    city,
    poiCategory: String((row && row.poiCategory) || '').trim(),
    keyword: String((row && row.keyword) || '').trim(),
    collection: base,
    fetchLat: lat,
    fetchLng: lng,
    fetchedAt: now,
    source: 'venues_json',
    isHistory: false,
    updatedAt: now,
    createdAt: now
  }
}

/** 记录未写 city 时按坐标匹配最近收录城市，再回退默认城市（与小程序 _venueCity 一致） */
function cityOf(row) {
  if (!row) return DEFAULT_CITY
  const explicit = String(row.city || '').trim()
  if (explicit) return explicit
  const lat = Number(row.latitude)
  const lng = Number(row.longitude)
  if (isFinite(lat) && isFinite(lng)) {
    const hit = matchCityByPoint(lat, lng)
    if (hit) return hit
  }
  return DEFAULT_CITY
}

function matchCityByPoint(lat, lng) {
  let best = ''
  let bestDistance = Infinity
  const rad = (d) => d * Math.PI / 180
  CITY_CENTERS.forEach((c) => {
    const dLat = rad(Number(c.latitude) - lat)
    const dLng = rad(Number(c.longitude) - lng)
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(rad(lat)) * Math.cos(rad(Number(c.latitude))) *
      Math.sin(dLng / 2) * Math.sin(dLng / 2)
    const meters = 2 * 6371000 * Math.asin(Math.sqrt(a))
    if (meters < bestDistance) {
      bestDistance = meters
      best = c.name
    }
  })
  return bestDistance <= CITY_RADIUS_M ? best : ''
}

/** 城市条件：超管不过滤；城市管理员匹配其全部授权城市（兼容历史无 city 的北京记录） */
function cityQuery(auth) {
  if (!auth || auth.super) return null
  const cities = normalizeCities(auth.cities && auth.cities.length ? auth.cities : auth.city)
  if (!cities.length) return null
  const parts = cities.map((city) => (
    city === DEFAULT_CITY
      ? _.or([{ city: DEFAULT_CITY }, { city: _.exists(false) }, { city: '' }])
      : { city }
  ))
  return parts.length > 1 ? _.or(parts) : parts[0]
}

function scopedWhere(auth, where) {
  const cq = cityQuery(auth)
  if (!cq) return where || {}
  return _.and([where || {}, cq])
}

function cityMatches(auth, row) {
  if (!auth || auth.super) return true
  const cities = normalizeCities(auth.cities && auth.cities.length ? auth.cities : auth.city)
  return cities.indexOf(cityOf(row)) >= 0 || (cities.indexOf(DEFAULT_CITY) >= 0 && !String((row && row.city) || '').trim())
}

function filterByCity(auth, rows) {
  return (Array.isArray(rows) ? rows : []).filter((row) => cityMatches(auth, row))
}

function cityDenied(auth) {
  const cities = auth && normalizeCities(auth.cities && auth.cities.length ? auth.cities : auth.city)
  return {
    ok: false,
    msg: cities && cities.length
      ? '无权限：只能管理 ' + cities.join('、') + ' 的数据'
      : '无权限：请重新登录并绑定管理城市'
  }
}

function authHasCity(auth, city) {
  if (!auth || auth.super) return true
  const cities = normalizeCities(auth.cities && auth.cities.length ? auth.cities : auth.city)
  return cities.indexOf(normalizeCity(city)) >= 0
}

/** 普通管理员授权城市列表（超管不走这里，避免遍历全部城市分表） */
function authCities(auth) {
  if (!auth || auth.super) return []
  return normalizeCities(auth.cities && auth.cities.length ? auth.cities : auth.city)
    .filter((c) => isKnownCity(c))
}

/** 超管未选择城市时的返回：给出城市列表供选择，不做全表遍历 */
function needCityResult() {
  return {
    ok: false,
    needCity: true,
    cities: allCityNames(),
    msg: '请选择要操作的城市'
  }
}

/**
 * 本次操作的目标城市列表：
 * - 超管：必须指定 city，只操作该城市（未指定返回空数组，由调用方提示选择城市）；
 * - 普通管理员：只在其授权城市内，指定了 city 则进一步收窄。
 */
function targetCities(auth, requested) {
  const want = String(requested == null ? '' : requested).trim()
  if (auth && auth.super) {
    return want && isKnownCity(want) ? [normalizeCity(want)] : []
  }
  const list = authCities(auth)
  const hit = want ? normalizeCity(want) : ''
  return hit && list.indexOf(hit) >= 0 ? [hit] : list
}

/** 城市相关集合名：base + 三位城市序号（如 fit + 001 → fit001） */
function colOf(base, city) {
  return cityTable(base, city)
}

/** 分类 → 城市分表集合名 */
function recordCol(category, city) {
  const base = category === 'free' ? COL_FREE : category === 'training' ? COL_TRAINING : COL_BUDDY
  return cityTable(base, city)
}

/** 当前云开发环境 ID */
function currentEnvId() {
  return cloud.getWXContext().ENV || process.env.TENCENTCLOUD_TCB_ENVID || process.env.TCB_ENV || ''
}

/** 服务端创建集合（客户端 SDK 无此能力）：已存在返回 exists，失败返回失败原因 */
async function ensureCollection(name) {
  // 先探测是否已存在（1 次请求），不存在再创建
  try {
    await db.collection(name).limit(1).get()
    return 'exists'
  } catch (e) {
    const msg = String((e && (e.message || e.errMsg || e.errCode)) || e || '')
    if (!/not\s*exist|notexist|不存在|ResourceNotFound|COLLECTION_NOT_EXIST/i.test(msg)) {
      return 'failed:' + (msg || '读取失败')
    }
  }
  try {
    await db.createCollection(name)
    return 'created'
  } catch (e) {
    try {
      await db.collection(name).limit(1).get()
      return 'exists'
    } catch (err) {
      return 'failed:' + ((e && (e.message || e.errMsg || e.errCode)) || '创建失败')
    }
  }
}

/** 写入 admin_config 文档：集合不存在时自动建集合后重试（全库清空后首次登录 / 写配置用） */
async function setConfigDoc(id, data) {
  try {
    await db.collection(COL_CONFIG).doc(id).set({ data })
  } catch (e) {
    const state = await ensureCollection(COL_CONFIG)
    if (state === 'created' || state === 'exists') {
      await db.collection(COL_CONFIG).doc(id).set({ data })
    } else {
      throw e
    }
  }
}

/**
 * 删除集合：wx-server-sdk 的 db 没有 deleteCollection，改用 cloudAdmin（纯 Node 签名请求腾讯云 API）
 * 真正删除集合。集合不存在返回 missing，删除失败返回 failed 原因。
 */
async function dropCollection(name) {
  try {
    const cloudAdmin = require('./cloudAdmin')
    const res = await cloudAdmin.deleteCollection(currentEnvId(), name)
    return res && res.deleted ? 'deleted' : 'missing'
  } catch (e) {
    const msg = String((e && (e.message || e.errMsg || e.code)) || e || '删除失败')
    if (/NotFound|NotExist|not exist|不存在|ResourceNotFound/i.test(msg)) return 'missing'
    return 'failed:' + msg
  }
}

/** 列出当前环境全部集合（含文档数 Count，可能缺失）：首页拿 Total 后并行拉取其余分页，避免集合多时串行超时 */
async function listExistingCollectionDetails() {
  const cloudAdmin = require('./cloudAdmin')
  const envId = currentEnvId()
  const limit = 100
  const collect = (res) => {
    const cols = (res && Array.isArray(res.Collections)) ? res.Collections : []
    const out = []
    cols.forEach((c) => {
      const n = c && c.CollectionName
      if (!n) return
      const cnt = c && c.Count
      out.push({ name: String(n), count: (cnt === undefined || cnt === null) ? null : Number(cnt) })
    })
    return out
  }
  const first = await cloudAdmin.listCollections(envId, { MgoOffset: 0, MgoLimit: limit })
  const firstList = collect(first)
  const details = firstList.slice()
  if (!firstList.length) return details
  const total = (first && first.Pager && Number(first.Pager.Total)) || 0
  if (total > firstList.length) {
    const offsets = []
    for (let off = firstList.length; off < total; off += limit) offsets.push(off)
    const pages = await Promise.all(offsets.map((off) =>
      cloudAdmin.listCollections(envId, { MgoOffset: off, MgoLimit: limit }).catch(() => null)))
    pages.forEach((res) => { collect(res).forEach((d) => details.push(d)) })
    return details
  }
  if (firstList.length >= limit) {
    // 未返回 Total：顺序兜底拉取直到不足一页
    for (let guard = 0, off = firstList.length; guard < 100; guard++, off += limit) {
      const res = await cloudAdmin.listCollections(envId, { MgoOffset: off, MgoLimit: limit })
      const list = collect(res)
      list.forEach((d) => details.push(d))
      if (list.length < limit) break
    }
  }
  return details
}

/** 列出当前环境全部集合名 */
async function listExistingCollections() {
  const details = await listExistingCollectionDetails()
  return details.map((d) => d.name)
}

/** 并发受限的批量执行（保持结果顺序） */
async function mapLimit(list, limit, fn) {
  const arr = Array.isArray(list) ? list : []
  const out = new Array(arr.length)
  const max = Math.max(1, Math.min(50, Number(limit) || 1))
  let cursor = 0
  const workers = []
  for (let w = 0; w < Math.min(max, arr.length); w++) {
    workers.push((async () => {
      while (cursor < arr.length) {
        const i = cursor++
        out[i] = await fn(arr[i], i)
      }
    })())
  }
  await Promise.all(workers)
  return out
}

/** 按昵称查询全局 user 表中的文档（按管理员城市范围过滤，最多 100 条） */
async function fetchUserDocsByNick(nick, auth) {
  try {
    const res = await db
      .collection(COL_USERS)
      .where(scopedWhere(auth, { nickname: nick }))
      .limit(100)
      .get()
    return (res && res.data) || []
  } catch (e) {
    return []
  }
}

/** 删除 / 标记用户时涉及的城市分表：优先取该用户 user 文档上的 city，超管再并上当前操作城市 */
function userCitiesOf(auth, event, userDocs) {
  const out = []
  const add = (c) => {
    const name = normalizeCity(c)
    if (!isKnownCity(name) || out.indexOf(name) >= 0) return
    if (auth && !auth.super && !authHasCity(auth, name)) return
    out.push(name)
  }
  ;(userDocs || []).forEach((d) => { if (d && d.city) add(d.city) })
  if (auth && auth.super && event && event.city) add(event.city)
  if (!out.length) targetCities(auth, event && event.city).forEach(add)
  return out
}

/** 在管理员可操作城市的记录分表中按 id 查找文档（优先 hintCity） */
async function findDocInAuth(auth, base, id, hintCity) {
  const cities = []
  const hint = String(hintCity == null ? '' : hintCity).trim()
  if (hint && isKnownCity(hint) && (!auth || auth.super || authHasCity(auth, hint))) {
    cities.push(normalizeCity(hint))
  }
  const rest = auth && !auth.super ? authCities(auth) : targetCities(auth, hint)
  rest.forEach((c) => {
    if (cities.indexOf(c) < 0) cities.push(c)
  })
  for (const city of cities) {
    const col = cityTable(base, city)
    try {
      const res = await db.collection(col).doc(id).get()
      if (res && res.data) return { col, city, data: res.data }
    } catch (e) {
      /* 该城市分表无此文档或集合不存在，继续查下一个 */
    }
  }
  return null
}

/** 读取当前 openid 的管理权限；登录时写入 admin_auth，旧白名单需重新登录绑定城市 */
async function getAdminAuth(openid) {
  if (!openid) return null
  try {
    const res = await db.collection(COL_ADMIN_AUTH).doc(openid).get()
    const d = (res && res.data) || null
    if (d && (d.super || normalizeCity(d.city))) {
      const cities = d.super ? [] : normalizeCities(d.cities && d.cities.length ? d.cities : d.city)
      return {
        super: !!d.super,
        city: d.super ? '' : normalizeCity(cities[0] || d.city),
        cities,
        name: String(d.name || '')
      }
    }
  } catch (e) {
    /* 未绑定：需要重新登录 */
  }
  return null
}

/** 只把有业务意义的 id 写进 sync_flags；变化过多时回退 full，让客户端重新拉全量 */
function normalizeSyncChanges(changes) {
  const out = {}
  if (!changes || typeof changes !== 'object') return null
  SYNC_CHANGE_KEYS.forEach((key) => {
    if (!Array.isArray(changes[key])) return
    const seen = {}
    const list = []
    changes[key].forEach((item) => {
      let v = null
      if (key === 'records' || key === 'removedRecords') {
        if (typeof item === 'string' || typeof item === 'number') {
          v = { id: String(item), category: '' }
        } else if (item && item.id) {
          v = { id: String(item.id), category: String(item.category || '') }
        }
      } else if (item !== undefined && item !== null) {
        v = String(item)
      }
      if (!v) return
      const mark = typeof v === 'string' ? v : v.id + '|' + v.category
      if (seen[mark]) return
      seen[mark] = true
      list.push(v)
    })
    if (list.length) out[key] = list
  })
  return Object.keys(out).length ? out : null
}

/** 合并两组变化 id（按 key 去重），用于连续写入 sync_flags 时不丢失上一次的变化 */
function mergeSyncChanges(base, extra) {
  const out = {}
  SYNC_CHANGE_KEYS.forEach((key) => {
    const a = (base && Array.isArray(base[key]) && base[key]) || []
    const b = (extra && Array.isArray(extra[key]) && extra[key]) || []
    if (!a.length && !b.length) return
    const seen = {}
    const list = []
    a.concat(b).forEach((item) => {
      let v = null
      if (key === 'records' || key === 'removedRecords') {
        if (typeof item === 'string' || typeof item === 'number') {
          v = { id: String(item), category: '' }
        } else if (item && item.id) {
          v = { id: String(item.id), category: String(item.category || '') }
        }
      } else if (item !== undefined && item !== null) {
        v = String(item)
      }
      if (!v) return
      const mark = typeof v === 'string' ? v : v.id + '|' + v.category
      if (seen[mark]) return
      seen[mark] = true
      list.push(v)
    })
    if (list.length) out[key] = list
  })
  return Object.keys(out).length ? out : null
}

/**
 * 写入单个城市的同步标志：sync_flags/city_<三位序号>，
 * 带城市标记（city / code）与变化 id；客户端只读取当前城市（登录 / 设置城市）的标志。
 */
async function writeCitySyncFlag(city, changes) {
  const cityName = normalizeCity(city)
  const code = cityCode(cityName)
  const docId = 'city_' + code
  let norm = normalizeSyncChanges(changes)
  // 上一次写入的仍是同城增量变化时与之合并：连续两次调用（如先标记留言、再标记记录）
  // 否则后一次会覆盖前一次的 changes，同城其他端增量拉取时就漏掉了留言删除
  if (norm) {
    try {
      const old = await db.collection(COL_SYNC_FLAGS).doc(docId).get()
      const prev = (old && old.data) || {}
      if (prev.city === cityName && prev.scope === 'incremental' && prev.changes) {
        norm = mergeSyncChanges(prev.changes, norm)
      }
    } catch (e) {
      /* 文档不存在 / 读取失败：仅写入本次变化 */
    }
  }
  const count = norm
    ? SYNC_CHANGE_KEYS.reduce((n, key) => n + ((norm[key] && norm[key].length) || 0), 0)
    : 0
  const incremental = !!norm && count <= SYNC_CHANGE_LIMIT
  const data = {
    city: cityName,
    code,
    at: Date.now(),
    scope: incremental ? 'incremental' : 'full',
    changes: incremental ? norm : null
  }
  try {
    await db.collection(COL_SYNC_FLAGS).doc(docId).update({
      data: Object.assign({ rev: _.inc(1) }, data)
    })
  } catch (e) {
    const errCode = String((e && (e.code || e.errCode)) || '')
    const msg = String((e && (e.message || e.errMsg)) || '')
    if (errCode !== '-502004' && !/not exist|not found|不存在/i.test(msg)) return
    try {
      await db.collection(COL_SYNC_FLAGS).doc(docId).set({
        data: Object.assign({ rev: 1 }, data)
      })
    } catch (e2) {
      /* 标志写入失败不影响本次业务操作 */
    }
  }
}

/**
 * 云函数直接写业务表后更新远端同步标志（按城市分文档，带城市标记）。
 * changes 为 null 表示全量变化；cities 为受影响城市名（字符串或数组）。
 * 非同城客户端不会读取 / 认可该标志，因此不会触发同步。
 */
async function touchSyncFlags(changes, cities) {
  const raw = Array.isArray(cities) ? cities : (cities == null ? [] : [cities])
  const list = []
  raw.forEach((c) => {
    const name = normalizeCity(c)
    if (name && list.indexOf(name) < 0) list.push(name)
  })
  const targets = list.length ? list : [DEFAULT_CITY]
  for (const city of targets) {
    await writeCitySyncFlag(city, changes)
  }
}

/** 分页读取整个集合 */
async function fetchAll(collectionName) {
  const out = []
  // 云函数端单次查询上限 1000 条，减少分页次数避免超时
  const PAGE = 1000
  for (let skip = 0; ; skip += PAGE) {
    const res = await db.collection(collectionName).skip(skip).limit(PAGE).get()
    const list = (res && res.data) || []
    out.push(...list)
    if (list.length < PAGE) break
  }
  return out
}

/** 读取多个城市分表的全部文档（集合不存在时跳过该城市分表） */
async function fetchAllByCities(base, cities) {
  const out = []
  const seen = {}
  for (const city of (Array.isArray(cities) ? cities : [])) {
    const col = cityTable(base, city)
    if (!col || seen[col]) continue
    seen[col] = true
    const rows = await fetchAllSafe(col)
    for (const row of rows) {
      if (isPoiBase(base) && String((row && row.collection) || '') !== base) continue
      out.push(row)
    }
  }
  return out
}

/** 从记录 id（u-/imp-<category>-...）推断分类，兼容客户端未传 category 的老调用 */
function categoryOfId(id) {
  const m = String(id || '').match(/^(?:u|imp)-(free|training|buddy)-/)
  return m ? m[1] : 'buddy'
}

/** 经纬度统一到 6 位小数作为场地唯一键 */
function coordKey(lat, lng) {
  return Number(lat).toFixed(6) + ',' + Number(lng).toFixed(6)
}

/** 地址是否为空 / null / 未填写地址 */
function missingVenueAddress(address) {
  const raw = String(address == null ? '' : address).trim()
  return !raw || /^(null|未填写地址|暂无地址|批量导入)$/i.test(raw)
}

/** 由 venueCode 指针决定是否写入云端的可选字段 */
const VENUE_OPTIONAL_FIELDS = [
  'images', 'video', 'videoThumb', 'voice', 'voiceDuration', 'desc',
  'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime'
]

/** 统一提取图片 / 视频，兼容 images、media 与字符串视频 */
function venueMediaInfo(v) {
  const src = v || {}
  let images = Array.isArray(src.images) ? src.images.filter(Boolean).slice() : []
  if (!images.length) {
    images = (src.media || [])
      .filter((m) => {
        if (!m) return false
        if (typeof m === 'string') return !!m
        return !!m.url && m.type !== 'video'
      })
      .map((m) => (typeof m === 'string' ? m : m.url))
  }
  const rawVideo = src.video && typeof src.video === 'object' ? src.video.url : src.video
  const videoUrl = String(rawVideo || '').trim()
  return { images, videoUrl, hasVideo: !!videoUrl, hasMedia: images.length > 0 || !!videoUrl }
}

/**
 * 12 位场地特征字符串：室内/户外、灯光/围挡/地胶/球网、开放模式、球台数量、
 * 图片数、视频、语音留言、文字信息。云端正式记录只存该字符串，前端读取后还原。
 */
function encodeVenueCode(v) {
  const src = v || {}
  const bit = (key) => (src[key] === 'yes' ? '1' : '0')
  const type = src.venueType === 'indoor' ? '0' : '1'
  const openMode = src.openMode === 'allday' ? '0' : '1'
  const raw = Number(src.courtCount)
  const count = Math.min(99, Math.max(0, isFinite(raw) ? Math.round(raw) : 0))
  const media = venueMediaInfo(src)
  const imageCount = Math.min(9, Math.max(0, media.images.length))
  const videoUrl = media.videoUrl
  const desc = String(src.desc || '').trim()
  const hasText = !!desc && desc !== '暂未填写描述'
  return type + bit('hasLight') + bit('hasFence') + bit('hasCourt') + bit('hasNet') +
    openMode + ('0' + count).slice(-2) + String(imageCount) +
    (videoUrl ? '1' : '0') + (src.voice ? '1' : '0') + (hasText ? '1' : '0')
}

/** 特征值 → 需要写入 / 检索的可选字段指针 */
function venueCodeFields(code) {
  const s = String(code || '')
  if (!/^\d{12}$/.test(s)) return []
  const fields = []
  if (s[5] === '1') fields.push('openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime')
  if (Number(s[8]) > 0) fields.push('images')
  if (s[9] === '1') fields.push('video', 'videoThumb')
  if (s[10] === '1') fields.push('voice', 'voiceDuration')
  if (s[11] === '1') fields.push('desc')
  return fields
}

/** 批量导入记录的 doc id：按经纬度生成，同一坐标不会重复写入 */
function importDocId(category, lat, lng) {
  return 'imp-' + category + '-' + encodeURIComponent(coordKey(lat, lng))
}

/** 云端是否已有同一经纬度的有效场地（免费球场 + 运动场馆，按记录所属城市分表查询） */
async function coordExists(lat, lng, city) {
  const target = normalizeCity(city)
  const counts = await Promise.all(
    [COL_FREE, COL_TRAINING].map((base) =>
      db
        .collection(cityTable(base, target))
        .where({ latitude: Number(lat), longitude: Number(lng), isHistory: _.neq(true) })
        .count()
        .catch(() => ({ total: 0 }))
    )
  )
  return counts.some((res) => ((res && res.total) || 0) > 0)
}

/** 同坐标云端记录地址缺失时，用导入行补全地址（按记录所属城市分表）；返回更新条数 */
async function fillExistingAddresses(row) {
  if (!row || !row.address || missingVenueAddress(row.address)) return 0
  const city = cityOf(row)
  let updated = 0
  for (const base of [COL_FREE, COL_TRAINING]) {
    const col = cityTable(base, city)
    const res = await db
      .collection(col)
      .where({
        latitude: Number(row.latitude),
        longitude: Number(row.longitude),
        isHistory: _.neq(true)
      })
      .get()
      .catch(() => ({ data: [] }))
    const docs = (res && res.data) || []
    for (const doc of docs) {
      if (!missingVenueAddress(doc.address)) continue
      try {
        await db.collection(col).doc(doc._id).update({
          data: { address: row.address, updatedAt: Date.now() }
        })
        updated++
      } catch (e) {
        /* 单条更新失败不影响整批导入 */
      }
    }
  }
  return updated
}

/** 规范化导入字段；返回 null 表示跳过 */
function normalizeImportRow(row) {
  if (!row || typeof row !== 'object') return null
  const name = String(row.name || '').trim()
  const lat = Number(row.latitude)
  const lng = Number(row.longitude)
  const cat = String(row.category || '').trim()
  if (!name || !isFinite(lat) || !isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null
  if (cat !== 'free' && cat !== 'training') return null
  const flat = Number(lat.toFixed(6))
  const flng = Number(lng.toFixed(6))
  const now = Date.now()
  return {
    id: importDocId(cat, flat, flng),
    category: cat,
    price: cat === 'free' ? 'free' : 'paid',
    name,
    subtitle: '批量导入',
    desc: '',
    address: missingVenueAddress(row.address) ? '' : String(row.address).trim(),
    latitude: flat,
    longitude: flng,
    city: String(row.city || ''),
    images: [],
    avatar: '',
    voice: '',
    voiceDuration: 0,
    video: '',
    videoThumb: '',
    locId: '',
    meetAt: '',
    meetTs: 0,
    expireAt: 0,
    creator: 'admin',
    loginNick: 'admin',
    createdAt: now,
    updatedAt: now,
    isHistory: false,
    cloudSynced: true,
    importSource: String(row.importSource || '批量导入')
  }
}

/** 读取管理员配置文档（不存在时返回 null） */
async function getConfigDoc(id) {
  try {
    const res = await db.collection(COL_CONFIG).doc(id).get()
    return res.data || null
  } catch (e) {
    return null
  }
}

/** 北京时区日期键 YYYY-MM-DD */
function cnDateKey(ts) {
  const n = Number(ts)
  if (!n || !isFinite(n)) return ''
  const d = new Date(n + 8 * 3600 * 1000)
  const m = ('0' + (d.getUTCMonth() + 1)).slice(-2)
  const day = ('0' + d.getUTCDate()).slice(-2)
  return d.getUTCFullYear() + '-' + m + '-' + day
}

/** 北京时区日期时间文本 YYYY-MM-DD HH:mm:ss */
function cnDateTimeText(ts) {
  const n = Number(ts) || Date.now()
  const d = new Date(n + 8 * 3600 * 1000)
  const p = (v) => ('0' + v).slice(-2)
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' +
    p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds())
}

/**
 * 追加一条「城市数据表清空」操作日志：
 * - 追加写入现有日志 dating.log（与该城市的每日统计报表同一文件：backup/<城市>/dating.log；
 *   未指定城市时写入根目录 dating.log），保留历史内容，同时保留该日志文档的 lastDate/dates 等字段
 * - 同时把上次处理时间 / 最近一次结果写入 admin_config/city_reset，供选择弹窗展示
 */
async function appendCityResetLog(entry) {
  const at = Number(entry && entry.at) || Date.now()
  const timeText = cnDateTimeText(at)
  const city = normalizeCity(entry && entry.city)
  const hasCity = !!(entry && entry.city) && isKnownCity(city)
  const code = String((entry && entry.code) || '').trim()
  const ok = !(entry && entry.ok === false)
  const detail = String((entry && entry.detail) || '').trim()
  const operator = String((entry && entry.operator) || 'admin').trim()
  const line = '[' + timeText + '] ' + operator + ' 清空城市 ' + city +
    (code ? '(' + code + ')' : '') + '：' + (ok ? '成功' : '失败') + (detail ? '；' + detail : '')

  // 与每日统计报表一致的日志文件 / 配置文档：有城市 → backup/<城市>/dating.log + dating_log_<城市>
  const logDoc = hasCity ? DATING_LOG_DOC + '_' + city : DATING_LOG_DOC
  const logName = hasCity ? 'backup/' + city + '/' + DATING_LOG_NAME : DATING_LOG_NAME

  const old = await getConfigDoc(logDoc)
  let content = (old && typeof old.content === 'string' && old.content) || ''
  let fileID = (old && old.fileID) || ''
  if (!content && fileID) {
    try {
      const dl = await cloud.downloadFile({ fileID })
      if (dl && dl.fileContent) content = Buffer.from(dl.fileContent).toString('utf8')
    } catch (e) {
      /* 读取旧日志失败：按空日志继续 */
    }
  }
  if (!content) content = '# dating.log 每日用户数据统计报表\n'
  content = content + line + '\n'
  let upFileID = fileID
  try {
    const up = await cloud.uploadFile({
      cloudPath: logName,
      fileContent: Buffer.from(content, 'utf8')
    })
    upFileID = (up && up.fileID) || fileID
  } catch (e) {
    /* 日志文件上传失败：仍保存配置记录 */
  }
  // 合并旧文档字段（保留 lastDate / dates 等），避免覆盖每日统计报表状态
  const merged = {}
  if (old && typeof old === 'object') {
    Object.keys(old).forEach((k) => {
      if (k !== '_id' && k !== '_openid') merged[k] = old[k]
    })
  }
  merged.content = content
  merged.fileID = upFileID
  merged.cloudPath = logName
  merged.updatedAt = Date.now()
  try {
    await setConfigDoc(logDoc, merged)
  } catch (e) {
    /* 配置文档写入失败不影响主流程 */
  }
  const data = {
    content,
    lastAt: at,
    lastTimeText: timeText,
    lastCity: city,
    lastCode: code,
    lastOk: ok,
    lastDetail: detail,
    operator,
    fileID: upFileID,
    cloudPath: logName,
    updatedAt: Date.now()
  }
  try {
    await setConfigDoc(RESET_LOG_DOC, data)
  } catch (e) {
    /* 配置文档写入失败不影响主流程 */
  }
  return { ok: true, line, lastAt: at, lastTimeText: timeText }
}

/** 日期键加减天数 */
function shiftDateKey(key, delta) {
  const m = String(key || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return ''
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(delta || 0)))
  const mo = ('0' + (d.getUTCMonth() + 1)).slice(-2)
  const day = ('0' + d.getUTCDate()).slice(-2)
  return d.getUTCFullYear() + '-' + mo + '-' + day
}

/** 游客 / 管理员不计入用户统计 */
function isGuestOrAdminNick(nick) {
  const n = String(nick || '').trim()
  return !n || /^游客/.test(n) || n.toLowerCase() === 'admin'
}

/** 分页读取集合：集合不存在 / 读取失败时返回空数组，不阻断报表 */
async function fetchAllSafe(name) {
  try {
    return await fetchAll(name)
  } catch (e) {
    return []
  }
}

/**
 * 每日统计报表：根据云端用户数据逐日统计，追加写入 dating.log 并上传云端存储。
 * - 每日最多记录一次（admin_config/dating_log 的 lastDate 为今日则跳过）
 * - 多日未记录时，从上次记录日期次日补齐到今日（首次无记录时从最早用户数据日期补齐）
 * - 日志采用追加模式：保留原日志内容，仅追加缺失日期的统计行
 */
async function buildDailyStatsReport(auth, requestedCity) {
  const today = cnDateKey(Date.now())
  const reqCity = String(requestedCity == null ? '' : requestedCity).trim()
  const cities = targetCities(auth, reqCity)
  if (!cities.length) return needCityResult()
  const logCity = auth && !auth.super
    ? normalizeCity(auth.city)
    : (reqCity && isKnownCity(reqCity) ? normalizeCity(reqCity) : '')
  const logDoc = logCity ? DATING_LOG_DOC + '_' + logCity : DATING_LOG_DOC
  const logName = logCity ? 'backup/' + logCity + '/dating.log' : DATING_LOG_NAME
  const old = await getConfigDoc(logDoc)
  let content = (old && typeof old.content === 'string' && old.content) || ''
  let lastDate = (old && old.lastDate) || ''
  let dates = old && Array.isArray(old.dates) ? old.dates.slice() : []
  let fileID = (old && old.fileID) || ''

  // 配置缺失但云端已有日志文件：下载旧日志继续追加
  if (!content && fileID) {
    try {
      const dl = await cloud.downloadFile({ fileID })
      if (dl && dl.fileContent) content = Buffer.from(dl.fileContent).toString('utf8')
    } catch (e) {
      /* 读取旧日志失败：按空日志继续 */
    }
  }

  // 每日最多运行一次
  if (lastDate && lastDate >= today) {
    return {
      ok: true,
      skipped: true,
      msg: '今日统计已记录',
      lastDate,
      dates,
      fileID,
      appendedText: ''
    }
  }

  // 一次性拉取用户（全局表）/ 记录 / 留言（按城市分表），逐日聚合
  const [users, freeRows, paidRows, buddyRows, msgRows] = await Promise.all([
    fetchAllSafe(COL_USERS),
    fetchAllByCities(COL_FREE, cities),
    fetchAllByCities(COL_TRAINING, cities),
    fetchAllByCities(COL_BUDDY, cities),
    fetchAllByCities(COL_MSGS, cities)
  ]).then((lists) => lists.map((rows) => filterByCity(auth, rows)))

  const statMap = {}
  const touch = (key) => {
    if (!key) return null
    if (!statMap[key]) {
      statMap[key] = {
        newUsers: 0,
        activeSet: {},
        loginCount: 0,
        newBuddies: 0,
        newVenues: 0,
        newMessages: 0
      }
    }
    return statMap[key]
  }
  let earliest = ''
  const considerEarliest = (ts) => {
    const k = cnDateKey(ts)
    if (k && (!earliest || k < earliest)) earliest = k
  }

  // 用户：登录文档（type = 'login'）的首次登录 / 会话登录记录
  const firstLoginKeys = []
  users.forEach((u) => {
    if (!u || u.type !== 'login') return
    const guest = isGuestOrAdminNick(u.nickname)
    const firstKey = cnDateKey(u.firstLoginAt || u.createdAt)
    if (firstKey) {
      considerEarliest(firstKey)
      if (!guest) {
        firstLoginKeys.push(firstKey)
        touch(firstKey).newUsers += 1
      }
    }
    const sessions = Array.isArray(u.sessions) ? u.sessions : []
    let hasSessionToday = false
    sessions.forEach((s) => {
      const k = cnDateKey(s && s.loginAt)
      if (!k) return
      considerEarliest(s.loginAt)
      if (guest) return
      hasSessionToday = true
      const st = touch(k)
      st.loginCount += 1
      st.activeSet[u.nickname] = true
    })
    if (!hasSessionToday && u.lastLoginAt && !guest) {
      const k = cnDateKey(u.lastLoginAt)
      if (k) {
        considerEarliest(u.lastLoginAt)
        const st = touch(k)
        st.loginCount += 1
        st.activeSet[u.nickname] = true
      }
    }
  })

  // 账号文档：仅用于兜底确定首次统计起始日期
  users.forEach((u) => {
    if (u && u.type === 'account' && !isGuestOrAdminNick(u.nickname)) {
      considerEarliest(u.createdAt)
    }
  })

  // 新增场地（免费球场 + 运动场馆）、新增搭子、新增留言
  freeRows.concat(paidRows).forEach((r) => {
    const k = cnDateKey(r && r.createdAt)
    if (!k) return
    considerEarliest(r.createdAt)
    touch(k).newVenues += 1
  })
  buddyRows.forEach((r) => {
    const k = cnDateKey(r && r.createdAt)
    if (!k) return
    considerEarliest(r.createdAt)
    touch(k).newBuddies += 1
  })
  msgRows.forEach((r) => {
    const k = cnDateKey(r && r.createdAt)
    if (!k) return
    considerEarliest(r.createdAt)
    touch(k).newMessages += 1
  })

  // 起始日期：上次记录次日；首次无记录时从最早数据日期开始；最多回溯 366 天
  let start = lastDate ? shiftDateKey(lastDate, 1) : earliest || today
  if (!start) start = today
  const minStart = shiftDateKey(today, -365)
  if (start < minStart) start = minStart
  if (start > today) start = today

  firstLoginKeys.sort()
  const appended = []
  for (let key = start; key && key <= today; key = shiftDateKey(key, 1)) {
    const s = statMap[key] || {
      newUsers: 0,
      activeSet: {},
      loginCount: 0,
      newBuddies: 0,
      newVenues: 0,
      newMessages: 0
    }
    const activeUsers = Object.keys(s.activeSet || {}).length
    const totalUsers = firstLoginKeys.filter((k) => k <= key).length
    appended.push(
      '[' + key + '] 新增用户=' + s.newUsers +
      ' 活跃用户=' + activeUsers +
      ' 登录次数=' + s.loginCount +
      ' 新增搭子=' + s.newBuddies +
      ' 新增场地=' + s.newVenues +
      ' 新增留言=' + s.newMessages +
      ' 累计用户=' + totalUsers
    )
    if (dates.indexOf(key) < 0) dates.push(key)
    lastDate = key
  }

  const appendedText = appended.length ? appended.join('\n') + '\n' : ''
  if (!appendedText) {
    return { ok: true, skipped: true, msg: '无需补记', lastDate, dates, fileID, appendedText: '' }
  }

  // 追加模式：在已有日志内容后追加，不清空历史记录
  if (!content) content = '# dating.log 每日用户数据统计报表\n'
  content = content + appendedText
  const up = await cloud.uploadFile({
    cloudPath: logName,
    fileContent: Buffer.from(content, 'utf8')
  })
  fileID = (up && up.fileID) || fileID
  await setConfigDoc(logDoc, {
    content,
    lastDate,
    dates,
    fileID,
    cloudPath: logName,
    updatedAt: Date.now()
  })
  return {
    ok: true,
    skipped: false,
    msg: '已追加 ' + appended.length + ' 天统计',
    appended: appended.length,
    lastDate,
    dates,
    fileID,
    cloudPath: logName,
    appendedText
  }
}

/** cloud:// fileID → 存储根前缀（cloud://环境.桶/） */
function filePrefixOf(fileID) {
  const s = String(fileID || '')
  const start = s.indexOf('cloud://') === 0 ? 8 : 0
  const slash = s.indexOf('/', start)
  return slash > 0 ? s.slice(0, slash + 1) : ''
}

/**
 * 读取 / 探测云端备份信息（封面 / 欢迎视频 / 轮播 logo 的 fileID 与云存储根路径）：
 *   1. 优先取 sync_flags/backup 中记录的文件信息；
 *   2. 根路径缺失时上传探测文件获取存储根前缀，并写回 sync_flags/backup 供所有客户端直接读取。
 */
async function getBackupStorageInfo(city) {
  let info = {}
  try {
    const old = await db.collection(COL_SYNC_FLAGS).doc('backup').get()
    info = (old && old.data) || {}
  } catch (e) {
    info = {}
  }
  const out = {
    root: String(info.root || ''),
    welcomeFileID: String(info.welcomeFileID || ''),
    welcomeCloudPath: String(info.welcomeCloudPath || ''),
    coverFileID: String(info.coverFileID || ''),
    coverCloudPath: String(info.coverCloudPath || ''),
    coverType: String(info.coverType || ''),
    logoFileIDs: Array.isArray(info.logoFileIDs) ? info.logoFileIDs : [],
    logoCloudPaths: Array.isArray(info.logoCloudPaths) ? info.logoCloudPaths : []
  }
  // 按城市读取启动视频 / 封面 / 轮播 logo；
  // 城市配置存在时不回退全局媒体字段，避免不同城市的资源串台。
  const cityKey = String(city || '').trim()
  const cityCfg = cityKey && info.cities && info.cities[cityKey] ? info.cities[cityKey] : null
  if (cityKey && !cityCfg) {
    // 尚未写入该城市的配置：不回退全局媒体，避免读到其他城市资源
    out.welcomeFileID = ''
    out.coverFileID = ''
    out.logoFileIDs = []
  }
  if (cityCfg) {
    out.welcomeFileID = String(cityCfg.welcomeFileID || '')
    out.welcomeCloudPath = String(cityCfg.welcomeCloudPath || '')
    out.coverFileID = String(cityCfg.coverFileID || '')
    out.coverCloudPath = String(cityCfg.coverCloudPath || '')
    out.coverType = String(cityCfg.coverType || '')
    out.logoFileIDs = Array.isArray(cityCfg.logoFileIDs) ? cityCfg.logoFileIDs : []
    out.logoCloudPaths = Array.isArray(cityCfg.logoCloudPaths) ? cityCfg.logoCloudPaths : []
  }
  if (!out.root) {
    out.root =
      filePrefixOf(out.welcomeFileID) ||
      filePrefixOf(out.coverFileID) ||
      filePrefixOf((out.logoFileIDs && out.logoFileIDs[0]) || '')
  }
  let probeFileID = ''
  if (!out.root) {
    try {
      const up = await cloud.uploadFile({
        cloudPath: 'backup/.probe',
        fileContent: Buffer.from('probe')
      })
      probeFileID = (up && up.fileID) || ''
      out.root = filePrefixOf(probeFileID)
    } catch (e) {
      out.root = ''
    }
  }
  if (probeFileID) {
    try {
      await cloud.deleteFile({ fileList: [probeFileID] })
    } catch (e) {
      /* 忽略探测文件清理失败 */
    }
  }
  if (out.root && out.root !== String(info.root || '')) {
    try {
      const next = Object.assign({}, info, {
        root: out.root,
        updatedAt: Date.now()
      })
      delete next._id
      await db.collection(COL_SYNC_FLAGS).doc('backup').set({ data: next })
    } catch (e) {
      /* 写回失败不影响本次返回 */
    }
  }
  return Object.assign({ ok: true }, out)
}

/**
 * 列出云存储 backup/ 目录下的文件（Key 列表），供小程序检索 city.json
 * （只按文件名匹配，city 不区分大小写）。
 */
async function listBackupFiles() {
  try {
    const cloudAdmin = require('./cloudAdmin')
    const files = await cloudAdmin.listStorageFiles(currentEnvId(), 'backup/')
    return { ok: true, files }
  } catch (e) {
    return { ok: false, files: [], msg: String((e && e.message) || e) }
  }
}

/* ---------------- 数据备份（按所选分类导出 JSON 到云端存储） ---------------- */

const DATA_BACKUP_SPORT_LABELS = {
  Tablse: '乒乓球',
  freeTables: 'free',
  badminton: '羽毛球',
  swim: '游泳',
  fit: '撸铁',
  health: '养生',
  KTV: 'K歌',
  bar: '酒吧',
  park: '跳舞',
  tennis: '网球',
  golf: '高尔夫球',
  billiards: '桌球',
  cafe: '咖啡馆',
  tea: '茶室',
  puke: '棋牌室',
  library: '图书馆',
  museum: '博物馆',
  mahjong: '麻将馆',
  custom: '骑行/郊游'
}

/** 按北京时间（UTC+8）把时间戳格式化为 YYYY-MM-DD */
function formatDateCN(ts) {
  const d = new Date(Number(ts) + 8 * 3600 * 1000)
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return y + '-' + m + '-' + day
}

/** 统计登录日志：每日登录用户数、每次登录时间 / 退出时间 / 使用时长，包含游客资料 */
function buildLoginLogs(userDocs) {
  const dailyMap = {}
  const users = []
  let totalSessions = 0
  ;(userDocs || []).forEach((doc) => {
    const d = doc || {}
    const nick = String(d.nickname || '')
    const guest = d.guest === true || /^游客/.test(nick)
    const sessions = (Array.isArray(d.sessions) ? d.sessions : []).map((s) => ({
      loginAt: Number(s && s.loginAt) || 0,
      exitAt: Number(s && s.exitAt) || 0,
      ip: (s && s.ip) || '',
      latitude: Number(s && s.latitude) || 0,
      longitude: Number(s && s.longitude) || 0
    }))
    users.push({
      nickname: nick,
      avatar: d.avatar || '',
      gender: d.gender || '',
      intro: d.intro || '',
      contact: d.contact || '',
      guest,
      type: d.type || '',
      createdAt: Number(d.createdAt) || 0,
      lastLoginAt: Number(d.lastLoginAt) || 0,
      lastIp: d.lastIp || '',
      lastLoginLatitude: Number(d.lastLoginLatitude) || 0,
      lastLoginLongitude: Number(d.lastLoginLongitude) || 0,
      sessions
    })
    sessions.forEach((s) => {
      if (!s.loginAt) return
      totalSessions++
      const date = formatDateCN(s.loginAt)
      if (!dailyMap[date]) {
        dailyMap[date] = { date, loginCount: 0, users: {}, totalDurationMs: 0, sessions: [] }
      }
      const day = dailyMap[date]
      day.loginCount++
      const uid = nick || '匿名_' + s.loginAt
      if (!day.users[uid]) day.users[uid] = { nickname: nick, guest }
      const durationMs = s.exitAt > s.loginAt ? s.exitAt - s.loginAt : 0
      day.totalDurationMs += durationMs
      day.sessions.push({
        nickname: nick,
        guest,
        loginAt: s.loginAt,
        exitAt: s.exitAt,
        durationMs,
        ip: s.ip,
        latitude: s.latitude,
        longitude: s.longitude
      })
    })
  })
  const daily = Object.keys(dailyMap)
    .sort()
    .map((date) => {
      const d = dailyMap[date]
      const list = Object.keys(d.users).map((k) => d.users[k])
      return {
        date,
        loginUsers: list.length,
        loginCount: d.loginCount,
        totalDurationMs: d.totalDurationMs,
        users: list,
        sessions: d.sessions
      }
    })
  return { exportedAt: new Date().toISOString(), daily, users, totalSessions }
}

/** 按所选分类生成数据备份 JSON，上传到云端 backup/ 并返回 fileID 与统计 */
async function buildDataBackup(event, auth) {
  const keys = Array.isArray(event.keys) ? event.keys.map((k) => String(k || '')).filter(Boolean) : []
  if (!keys.length) return { ok: false, msg: '请选择要备份的数据' }
  const cities = targetCities(auth, event.city)
  if (!cities.length) return needCityResult()
  const now = Date.now()
  const payload = { exportedAt: new Date(now).toISOString(), keys, data: {} }
  const counts = {}
  const errors = []
  for (const key of keys) {
    try {
      if (key === 'free') {
        const rows = filterByCity(auth, await fetchAllByCities(COL_FREE, cities))
        payload.data.freeTables = rows
        counts['免费球场'] = rows.length
      } else if (key.indexOf('sport:') === 0) {
        const col = key.slice(6)
        const rows = filterByCity(auth, await fetchAllByCities(col, cities))
        payload.data[col] = rows
        counts[DATA_BACKUP_SPORT_LABELS[col] || col] = rows.length
      } else if (key === 'buddies') {
        const rows = filterByCity(auth, await fetchAllByCities(COL_BUDDY, cities))
        payload.data.buddyRecords = rows
        counts['搭子信息'] = rows.length
      } else if (key === 'customBuddies') {
        const rows = filterByCity(auth, await fetchAllByCities(COL_BUDDY, cities))
        const custom = rows.filter((row) => {
          if (!row) return false
          const sport = String(row.sport || '').trim()
          if (sport.indexOf('定制:') === 0) return true
          return !!String(row.keyword || '').trim()
        })
        payload.data.customBuddyRecords = custom
        counts['自定义搭子信息'] = custom.length
      } else if (key === 'users') {
        let list = Array.isArray(event.localUsers) ? event.localUsers : []
        if (auth && !auth.super) {
          const res = await db.collection(COL_USERS).where(scopedWhere(auth, { type: 'account' })).limit(1000).get()
          list = (res && res.data || []).map((d) => ({
            nickname: d.nickname,
            avatar: d.avatar || '',
            gender: d.gender || '',
            intro: d.intro || '',
            contact: d.contact || '',
            city: d.city || '',
            createdAt: d.createdAt || 0
          }))
        }
        payload.data.users = { localRegistered: list }
        counts['用户'] = list.length
      } else if (key === 'messages') {
        const rows = filterByCity(auth, await fetchAllByCities(COL_MSGS, cities))
        payload.data.messages = rows
        counts['message'] = rows.length
      } else if (key === 'venueDetails') {
        const details = filterByCity(auth, await fetchAllByCities(COL_DETAILS, cities))
        const supplements = filterByCity(auth, await fetchAllByCities(COL_SUPPLEMENTS, cities))
        payload.data.venueDetails = { details, supplements }
        counts['场馆详情'] = details.length + supplements.length
      } else if (key === 'logs') {
        const users = filterByCity(auth, await fetchAllSafe(COL_USERS))
        const logs = buildLoginLogs(users)
        payload.data.logs = logs
        counts['日志（用户数）'] = logs.users.length
        counts['日志（登录记录）'] = logs.totalSessions
      }
    } catch (e) {
      errors.push({ key, msg: (e && (e.message || e.errMsg)) || '读取失败' })
    }
  }
  const json = JSON.stringify(payload)
  const backupCity = auth && !auth.super ? normalizeCity(auth.city) : ''
  const cloudPath = backupCity
    ? 'backup/' + backupCity + '/data-backup-' + now + '.json'
    : 'backup/data-backup-' + now + '.json'
  const up = await cloud.uploadFile({ cloudPath, fileContent: Buffer.from(json) })
  return {
    ok: true,
    fileID: (up && up.fileID) || '',
    cloudPath,
    counts,
    errors,
    bytes: Buffer.byteLength(json),
    exportedAt: payload.exportedAt
  }
}

async function handle(event) {
  const { OPENID } = cloud.getWXContext()
  const action = event.action || ''

  // 备份信息（封面 / 欢迎视频 / 轮播 logo 的 fileID 与云存储根路径）：所有用户首次启动都需要读取
  if (action === 'getBackupInfo') {
    return await getBackupStorageInfo(event.city)
  }

  // backup/ 目录文件列表：供小程序检索 city.json（所有用户首次启动都需要读取）
  if (action === 'listBackupFiles') {
    return await listBackupFiles()
  }

  // 连通性 / 运行环境诊断（不依赖数据库）
  if (action === 'ping') {
    return {
      ok: true,
      node: process.version,
      envId: currentEnvId(),
      hasSecret: !!(process.env.TENCENTCLOUD_SECRETID && process.env.TENCENTCLOUD_SECRETKEY),
      hasToken: !!process.env.TENCENTCLOUD_SESSIONTOKEN
    }
  }

  // 管理员登录：密码校验通过后，把 openid 与「可管理城市 / 超管」绑定（服务端权限域）
  if (action === 'login') {
    // 全库清空后全局集合可能不存在：先确保集合存在，登录后自动重建相关数据
    await ensureCollection(COL_CONFIG)
    await ensureCollection(COL_ADMIN_AUTH)
    await ensureCollection(COL_USERS)
    await ensureCollection(COL_SYNC_FLAGS)
    const loginName = String(event.name || 'admin').trim().toLowerCase()
    const isSuper = !loginName || loginName === 'admin'
    let pass = false
    let managedCities = []
    if (isSuper) {
      const pwdDoc = await getConfigDoc('password')
      const pwd = (pwdDoc && pwdDoc.value) || DEFAULT_PWD
      pass = String(event.password || '') === String(pwd)
    } else {
      const accDoc = await getConfigDoc('accounts')
      const accounts = (accDoc && Array.isArray(accDoc.list)) ? accDoc.list : []
      const acc = accounts.find((a) => a && String(a.name || '').trim().toLowerCase() === loginName && !a.deleted && !a.isHistory)
      pass = !!acc && String(acc.password || '') === String(event.password || '')
      managedCities = normalizeCities((acc && (acc.cities || acc.city)) || DEFAULT_CITY)
        .filter((c) => isKnownCity(c))
      if (!managedCities.length) managedCities = [DEFAULT_CITY]
    }
    if (!pass) {
      return { ok: false, msg: '管理员密码错误' }
    }
    const openDoc = await getConfigDoc('openids')
    const list = (openDoc && openDoc.list) || []
    if (list.indexOf(OPENID) < 0) {
      list.push(OPENID)
      await setConfigDoc('openids', { list })
    }
    try {
      await db.collection(COL_ADMIN_AUTH).doc(OPENID).set({
        data: {
          openid: OPENID,
          name: isSuper ? 'admin' : loginName,
          city: isSuper ? '' : managedCities[0],
          cities: isSuper ? [] : managedCities,
          super: isSuper,
          updatedAt: Date.now()
        }
      })
    } catch (e) {
      await ensureCollection(COL_ADMIN_AUTH)
      await db.collection(COL_ADMIN_AUTH).doc(OPENID).set({
        data: {
          openid: OPENID,
          name: isSuper ? 'admin' : loginName,
          city: isSuper ? '' : managedCities[0],
          cities: isSuper ? [] : managedCities,
          super: isSuper,
          updatedAt: Date.now()
        }
      })
    }
    return {
      ok: true,
      msg: isSuper ? '超级管理员已登录后端' : '管理员已登录后端（' + managedCities.join('、') + '）',
      city: isSuper ? '' : managedCities[0],
      cities: isSuper ? allCityNames() : managedCities,
      super: isSuper
    }
  }

  // 场馆地址回填：普通用户也可在同步时补全缺失地址，且只允许写入原本为空的地址
  if (action === 'updateVenueAddress') {
    const id = String(event.id || '').trim()
    const category = String(event.category || '')
    const address = String(event.address || '').trim()
    if (!id || !address || missingVenueAddress(address)) {
      return { ok: false, msg: '缺少记录 id 或有效地址' }
    }
    if (category !== 'free' && category !== 'training') {
      return { ok: false, msg: '只支持球场 / 场馆地址回填' }
    }
    try {
      const city = normalizeCity(event.city)
      const col = recordCol(category, city)
      const res = await db.collection(col).doc(id).get()
      const doc = res && res.data
      if (!doc) return { ok: false, msg: '云端记录不存在' }
      if (cityOf(doc) !== city) return { ok: false, msg: '城市不匹配，无权补写该记录' }
      if (!missingVenueAddress(doc.address)) return { ok: true, updated: false }
      await db.collection(col).doc(id).update({
        data: { address, city, updatedAt: Date.now() }
      })
      await touchSyncFlags({ records: [{ id, category }] }, [city])
      return { ok: true, updated: true }
    } catch (e) {
      return { ok: false, msg: (e && (e.message || e.errMsg)) || '地址回填失败' }
    }
  }

  // 其余操作：以登录时绑定的 openid → 城市 / 超管为准，服务端强制隔离
  const auth = await getAdminAuth(OPENID)
  if (!auth) {
    return { ok: false, msg: '无权限：请重新登录以绑定管理城市' }
  }
  const requireCity = (target) => {
    if (auth.super) return null
    return authHasCity(auth, target) ? null : cityDenied(auth)
  }
  // 城市相关操作：超管必须先在 city.json 城市列表中选定一个城市，不再遍历全部分表
  const CITY_ACTIONS = {
    initCityCollections: true,
    updateVenueRecord: true,
    markVenueInvalid: true,
    markMsgInvalid: true,
    markMsgsInvalidByBuddy: true,
    deleteUserByNick: true,
    markUserInvalidByNick: true,
    markExpired: true,
    historyStats: true,
    deleteHistory: true,
    importVenueRecords: true,
    dailyStatsReport: true,
    exportDataBackup: true
  }
  if (CITY_ACTIONS[action] && auth.super && !isKnownCity(event.city)) {
    return needCityResult()
  }

  switch (action) {
    case 'setBackupInfo': {
      // 管理员上传静态资源（封面 / 欢迎视频 / 轮播 logo）到云端存储后，登记 fileID 供所有客户端读取
      const welcomeFileID = String(event.welcomeFileID || '').trim()
      const coverFileID = String(event.coverFileID || '').trim()
      const hasLogoField = Array.isArray(event.logoFileIDs)
      const logoFileIDs = hasLogoField
        ? event.logoFileIDs.map((v) => String(v || '').trim()).filter(Boolean)
        : []
      if (!welcomeFileID && !coverFileID && !logoFileIDs.length && !hasLogoField) {
        return { ok: false, msg: '缺少文件信息' }
      }
      // 城市管理员只能登记其授权城市之一；超管可传 city 指定城市，不传则写全局配置
      const requestedCity = String(event.city || '').trim()
      const denied = requireCity(requestedCity || (auth.super ? '' : (auth.cities || [])[0] || auth.city))
      if (denied) return denied
      const city = auth.super ? requestedCity : normalizeCity(requestedCity || (auth.cities || [])[0] || auth.city)
      let prev = {}
      try {
        const old = await db.collection(COL_SYNC_FLAGS).doc('backup').get()
        prev = (old && old.data) || {}
      } catch (e) {
        prev = {}
      }
      delete prev._id
      const next = Object.assign({}, prev, {
        root:
          filePrefixOf(welcomeFileID) ||
          filePrefixOf(coverFileID) ||
          filePrefixOf(logoFileIDs[0] || '') ||
          prev.root ||
          '',
        updatedAt: Date.now()
      })
      const now = Date.now()
      const citySeg = city || ''
      const apply = (target) => {
        if (welcomeFileID) {
          target.welcomeFileID = welcomeFileID
          target.welcomeCloudPath = String(event.welcomeCloudPath || (citySeg ? 'backup/' + citySeg + '/welcome.mp4' : 'backup/welcome.mp4'))
          target.welcomeUpdatedAt = now
        }
        if (coverFileID) {
          target.coverFileID = coverFileID
          target.coverCloudPath = String(event.coverCloudPath || (citySeg ? 'backup/' + citySeg + '/cover.jpg' : 'backup/cover.jpg'))
          target.coverType = String(event.coverType || 'image')
          target.coverUpdatedAt = now
        }
        if (hasLogoField) {
          // 允许写入空数组：同名 logo 删除后需把剩余列表（可能为空）同步到云端
          target.logoFileIDs = logoFileIDs
          target.logoCloudPaths = Array.isArray(event.logoCloudPaths)
            ? event.logoCloudPaths.map((v) => String(v || '')).filter(Boolean)
            : []
          target.logosUpdatedAt = now
        }
        target.updatedAt = now
      }
      if (city) {
        const cities = Object.assign({}, prev.cities || {})
        const entry = Object.assign({}, cities[city] || {})
        apply(entry)
        cities[city] = entry
        next.cities = cities
      } else {
        apply(next)
      }
      try {
        await db.collection(COL_SYNC_FLAGS).doc('backup').set({ data: next })
      } catch (e) {
        const code = String((e && (e.code || e.errCode)) || '')
        const msg = String((e && (e.message || e.errMsg)) || '')
        if (code !== '-502005' && !/not exist|not found|不存在/i.test(msg)) throw e
        // 集合不存在（Db or Table not exist）：自动创建后重试写入
        try {
          await db.createCollection(COL_SYNC_FLAGS)
        } catch (e2) {
          /* 已存在时忽略 */
        }
        await db.collection(COL_SYNC_FLAGS).doc('backup').set({ data: next })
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
    }
    case 'assignHotBuddy': {
      // 超级管理员「暖场搭子」：分阶段执行，避免单个云函数 3 秒超时。
      //   init    —— 读模板 / 旧文件、计算四天窗口，创建计划（sync_flags 中 warmplan_* 文档）
      //   confirm —— 用户确认重跑（不重复读云存储）
      //   pool    —— 每次只读取一个运动集合的一批场馆（默认 400 条），客户端循环到 done
      //   build   —— 由已读场馆池生成搭子记录草稿，存回计划文档
      //   write   —— 每次只写一批搭子记录（默认 60 条），客户端循环到 done
      //   finish  —— 写云存储结果文件、刷新同步标志、清理计划
      //   cancel  —— 清理计划
      if (!auth.super) return { ok: false, msg: '仅超级管理员可操作' }
      const city = normalizeCity(event.city)
      if (!isKnownCity(city)) return { ok: false, msg: '城市无效：' + String(event.city || '') }
      const stage = String(event.stage || 'init')
      const token = String(event.token || '').trim()
      const code = cityCode(city)
      const planId = 'warmplan_' + token
      const POOL_PAGE = 400
      const WRITE_PAGE = 60
      const cloudAdmin = require('./cloudAdmin')

      const loadPlan = async () => {
        if (!token) return null
        try {
          const res = await db.collection(COL_SYNC_FLAGS).doc(planId).get()
          const p = (res && res.data) || null
          if (!p || p.token !== token || p.city !== city) return null
          return p
        } catch (e) {
          return null
        }
      }
      const savePlan = async (patch) => {
        await db.collection(COL_SYNC_FLAGS).doc(planId).update({ data: patch })
      }
      const removePlan = async () => {
        try { await db.collection(COL_SYNC_FLAGS).doc(planId).remove() } catch (e) { /* 已删除 */ }
      }
      const planResult = (p, extra) => Object.assign({
        ok: true,
        stage,
        token,
        city,
        bases: (p.baseList || []).length,
        days: p.dayDates || [],
        startDate: p.startDate || '',
        endDate: (p.dayDates || [])[3] || '',
        file: p.fileName || ''
      }, extra || {})

      const cleanExpired = async () => {
        try {
          const res = await db.collection(COL_SYNC_FLAGS)
            .where({ planCity: city, createdAt: _.lt(Date.now() - 3600 * 1000) })
            .field({ _id: true })
            .limit(20)
            .get()
          const docs = (res && res.data) || []
          if (docs.length) {
            await mapLimit(docs, 5, async (d) => {
              try { await db.collection(COL_SYNC_FLAGS).doc(d._id).remove() } catch (e) { /* 忽略 */ }
            })
          }
        } catch (e) { /* 忽略清理失败 */ }
      }

      if (stage === 'init') {
        await cleanExpired()
        const sports = (Array.isArray(event.sports) ? event.sports : [])
          .map((s) => String(s || '').trim())
          .filter(Boolean)
        if (!sports.length) return { ok: false, msg: '请选择运动类别' }
        const baseList = []
        sports.forEach((s) => {
          const key = s.toLowerCase() === 'k歌' ? 'K歌' : s
          const base = SPORT_COLLECTION_MAP[key] || SPORT_COLLECTION_MAP[s] || ''
          if (base && baseList.indexOf(base) < 0) baseList.push(base)
        })
        if (!baseList.length) return { ok: false, msg: '所选运动类别无对应场馆集合' }
        const fileName = 'backup/hot-' + city + '.json'
        const envId = currentEnvId()
        const [tplRead, oldRead] = await Promise.all([
          cloudAdmin.getStorageText(envId, 'backup/hot.json').then((t) => ({ ok: true, text: t })).catch((e) => ({ ok: false, err: e })),
          cloudAdmin.getStorageText(envId, fileName).then((t) => ({ ok: true, text: t })).catch(() => ({ ok: false, text: '' }))
        ])
        if (!tplRead.ok) {
          return { ok: false, msg: '读取云存储 backup/hot.json 失败：' + String((tplRead.err && (tplRead.err.message || tplRead.err.errMsg)) || tplRead.err || '') }
        }
        let parsed = null
        try {
          parsed = JSON.parse(tplRead.text)
        } catch (e) {
          return { ok: false, msg: '云存储 backup/hot.json 不是有效的 JSON' }
        }
        const tplList = extractHotList(parsed)
        if (!tplList) return { ok: false, msg: 'backup/hot.json 格式不支持（应为数据对象数组）' }
        let oldParsed = null
        if (oldRead.ok && oldRead.text) {
          try { oldParsed = JSON.parse(oldRead.text) } catch (e) { oldParsed = null }
        }
        const oldList = oldParsed ? extractHotList(oldParsed) : null
        let oldWin = null
        if (oldList) {
          for (let i = 0; i < oldList.length; i++) {
            const o = oldList[i]
            if (!o || typeof o !== 'object' || Array.isArray(o)) continue
            if (!isFinite(parseDateStr(o.day11)) || !isFinite(parseDateStr(o.day41))) continue
            const d1 = dateStrOf(parseDateStr(o.day11))
            const d4 = dateStrOf(parseDateStr(o.day41))
            if (d4 >= d1) { oldWin = { start: d1, end: d4 }; break }
          }
        }
        const today = beijingTodayStr()
        let within = false
        let currentDay = 0
        if (oldWin && today >= oldWin.start && today <= oldWin.end) {
          within = true
          currentDay = diffDaysStr(oldWin.start, today) + 1
        }
        let startDate = today
        if (oldWin) {
          const after = addDaysStr(oldWin.end, 1)
          if (after && after > today) startDate = after
        }
        const dayDates = []
        for (let d = 1; d <= 4; d++) dayDates.push(addDaysStr(startDate, d - 1))
        const canRotate = !!(within && oldList && oldList.some((o) => o && typeof o === 'object' && (o.id11 || o.id21 || o.id31 || o.id41)))
        const rotateOffset = canRotate ? (currentDay - 1) : 0
        const t = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
        const newToken = code + '_' + t
        const planIdNew = 'warmplan_' + newToken
        const plan = {
          token: newToken,
          planCity: city,
          city,
          code,
          sports,
          baseList,
          fileName,
          envId,
          parsed,
          oldList: oldList || [],
          within,
          currentDay,
          startDate,
          dayDates,
          canRotate,
          rotateOffset,
          venueMap: {},
          poolBaseIdx: 0,
          poolSkip: 0,
          records: [],
          writeSkip: 0,
          outListCount: 0,
          createdAt: Date.now()
        }
        await db.collection(COL_SYNC_FLAGS).doc(planIdNew).set({ data: plan })
        return {
          ok: true,
          stage: 'init',
          token: newToken,
          city,
          needConfirm: !!(within && !event.confirm),
          existing: within,
          currentDay,
          sports,
          bases: baseList.length,
          file: fileName,
          startDate,
          endDate: dayDates[3],
          days: dayDates,
          msg: '计划已创建，共 ' + baseList.length + ' 个运动集合待分批读取'
        }
      }

      const plan = await loadPlan()
      if (!plan) return { ok: false, msg: '暖场搭子计划不存在或已过期，请重新初始化' }

      if (stage === 'confirm') {
        return planResult(plan, {
          needConfirm: false,
          msg: '已确认，今天是第' + (Number(plan.currentDay) || 1) + '天'
        })
      }

      if (stage === 'pool') {
        const baseList = plan.baseList || []
        const base = baseList[Number(plan.poolBaseIdx) || 0]
        if (!base) {
          return planResult(plan, {
            done: true,
            read: 0,
            pool: Object.keys(plan.venueMap || {}).length,
            msg: '场馆池读取完成'
          })
        }
        const venueMap = plan.venueMap || {}
        const collection = 'poi' + code
        let rows = []
        let errMsg = ''
        try {
          const res = await db.collection(collection)
            .where({ collection: base, isHistory: _.neq(true) })
            .field({ id: true, name: true, address: true, latitude: true, longitude: true })
            .skip(Number(plan.poolSkip) || 0)
            .limit(POOL_PAGE)
            .get()
          rows = (res && res.data) || []
        } catch (e) {
          errMsg = String((e && (e.message || e.errMsg)) || e || '')
        }
        rows.forEach((r) => {
          const id = String((r && r.id) || '').trim()
          if (!id) return
          const key = base + '_' + id
          if (!venueMap[key]) {
            venueMap[key] = {
              key,
              rawId: id,
              base,
              name: String((r && r.name) || '').trim(),
              address: String((r && r.address) || '').trim(),
              latitude: Number(r && r.latitude) || 0,
              longitude: Number(r && r.longitude) || 0
            }
          }
        })
        let nextIdx = Number(plan.poolBaseIdx) || 0
        let nextSkip = (Number(plan.poolSkip) || 0) + rows.length
        let baseDone = false
        if (errMsg) {
          if (!/not exist|notexist|不存在|collection/i.test(errMsg)) {
            return { ok: false, msg: '读取场馆池失败：' + errMsg }
          }
          baseDone = true
        } else if (rows.length < POOL_PAGE) {
          baseDone = true
        }
        if (baseDone) { nextIdx++; nextSkip = 0 }
        const done = nextIdx >= baseList.length
        await savePlan({ venueMap, poolBaseIdx: nextIdx, poolSkip: nextSkip })
        return planResult(plan, {
          done,
          base,
          read: rows.length,
          skipped: !!errMsg,
          pool: Object.keys(venueMap).length,
          basesDone: nextIdx,
          basesTotal: baseList.length,
          msg: done
            ? ('场馆池读取完成，共 ' + Object.keys(venueMap).length + ' 个场馆')
            : ('已读取 ' + base + ' ' + rows.length + ' 条，继续下一批')
        })
      }

      if (stage === 'build') {
        const venueMap = plan.venueMap || {}
        const venueIds = Object.keys(venueMap)
        if (!venueIds.length) {
          await removePlan()
          return { ok: false, msg: '所选运动类别在「' + city + '」暂无场馆 id，请先同步 POI 数据' }
        }
        const pool = venueIds.slice()
        const shuffle = () => {
          for (let i = pool.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1))
            const tmp = pool[i]
            pool[i] = pool[j]
            pool[j] = tmp
          }
        }
        const dayDates = plan.dayDates || []
        const canRotate = !!plan.canRotate
        const oldList = plan.oldList || []
        const rotateOffset = Number(plan.rotateOffset) || 0
        const tplList = extractHotList(plan.parsed) || []
        const outList = []
        let updated = 0
        tplList.forEach((tpl, idx) => {
          if (!tpl || typeof tpl !== 'object' || Array.isArray(tpl)) return
          const obj = tpl
          const oldObj = canRotate && oldList[idx] && typeof oldList[idx] === 'object' ? oldList[idx] : null
          for (let d = 1; d <= 4; d++) {
            const oldDay = canRotate ? (((rotateOffset + d - 1) % 4) + 1) : 0
            for (let s = 1; s <= 3; s++) {
              const key = 'id' + d + s
              if (canRotate && oldObj && oldObj['id' + oldDay + s]) obj[key] = oldObj['id' + oldDay + s]
              obj['day' + d + s] = dayDates[d - 1]
            }
          }
          let pos = 0
          let shuffled = false
          for (let d = 1; d <= 4; d++) {
            for (let s = 1; s <= 3; s++) {
              const key = 'id' + d + s
              if (obj[key]) continue
              if (!shuffled) { shuffle(); pos = 0; shuffled = true }
              if (pos >= pool.length) { shuffle(); pos = 0 }
              obj[key] = pool[pos++]
            }
          }
          outList.push(obj)
          updated++
        })
        const now = Date.now()
        const startDate = plan.startDate || dayDates[0] || beijingTodayStr()
        const records = []
        outList.forEach((obj, idx) => {
          const tplName = pickHotField(obj, ['昵称', 'nickname', 'nick', 'name']) || '搭子'
          const tplGender = normalizeGenderText(pickHotField(obj, ['性别', 'gender', 'sex']))
          const tplIntro = pickHotField(obj, ['简介', 'intro', 'subtitle', 'desc'])
          const tplAvatar = pickHotField(obj, ['头像', 'avatar'])
          for (let d = 1; d <= 4; d++) {
            const dateStr = dayDates[d - 1]
            const meetTs = meetTsOfDate(dateStr)
            for (let s = 1; s <= 3; s++) {
              const prefixed = String(obj['id' + d + s] || '')
              const venue = venueMap[prefixed] || null
              if (!venue) continue
              const docId = 'warm-' + code + '-' + startDate.replace(/-/g, '') + '-' + (idx + 1) + '-' + d + s
              records.push({
                id: docId,
                category: 'buddy',
                price: '',
                gender: tplGender,
                avatar: tplAvatar,
                voice: '',
                voiceDuration: 0,
                video: '',
                videoThumb: '',
                name: tplName,
                subtitle: tplIntro,
                desc: '',
                sport: BASE_SPORT_LABEL[venue.base] || '',
                locId: venue.rawId,
                venueKey: prefixed,
                address: venue.address || venue.name || '',
                latitude: venue.latitude,
                longitude: venue.longitude,
                city,
                images: [],
                createdAt: now,
                updatedAt: now,
                meetAt: dateStr + ' 19:00',
                meetTs,
                expireAt: meetTs + 2 * 3600 * 1000,
                fromHot: true,
                hotSource: 'warm',
                warmDay: d,
                warmSlot: s,
                isHistory: false
              })
            }
          }
        })
        await savePlan({ parsed: plan.parsed, records, writeSkip: 0, outListCount: updated })
        return planResult(plan, {
          records: records.length,
          msg: '已生成 ' + records.length + ' 条搭子草稿，待分批写入'
        })
      }

      if (stage === 'write') {
        const records = plan.records || []
        const skip = Number(plan.writeSkip) || 0
        if (skip >= records.length) {
          return planResult(plan, {
            done: true, written: skip, total: records.length, msg: '写入完成'
          })
        }
        const batch = records.slice(skip, skip + WRITE_PAGE)
        const buddyCol = 'buddy_records' + code
        if (skip === 0) {
          const colState = await ensureCollection(buddyCol)
          if (String(colState).indexOf('failed') === 0) {
            return { ok: false, msg: '创建搭子表 ' + buddyCol + ' 失败：' + colState }
          }
        }
        let failed = 0
        let firstErr = ''
        await mapLimit(batch, 20, async (rec) => {
          try {
            await db.collection(buddyCol).doc(rec.id).set({ data: rec })
          } catch (e) {
            failed++
            if (!firstErr) firstErr = String((e && (e.message || e.errMsg)) || e)
          }
        })
        if (failed > 0) {
          return { ok: false, msg: '写入搭子记录失败 ' + failed + ' 条：' + firstErr }
        }
        const written = skip + batch.length
        await savePlan({ writeSkip: written })
        return planResult(plan, {
          done: written >= records.length,
          written,
          total: records.length,
          msg: '已写入 ' + written + '/' + records.length
        })
      }

      if (stage === 'finish') {
        const fileName = plan.fileName || ('backup/hot-' + city + '.json')
        try {
          await cloudAdmin.putStorageText(plan.envId || currentEnvId(), fileName, JSON.stringify(plan.parsed))
        } catch (e) {
          return { ok: false, msg: '写入云存储 ' + fileName + ' 失败：' + String((e && (e.message || e.errMsg)) || e) }
        }
        try { await touchSyncFlags(null, [city]) } catch (e) { /* 忽略同步标志失败 */ }
        const result = {
          ok: true,
          stage: 'finish',
          token,
          updated: Number(plan.outListCount) || 0,
          pool: Object.keys(plan.venueMap || {}).length,
          records: (plan.records || []).length,
          keys: ['id11', 'id12', 'id13', 'id21', 'id22', 'id23', 'id31', 'id32', 'id33', 'id41', 'id42', 'id43'],
          city,
          sports: plan.sports || [],
          collections: plan.baseList || [],
          file: fileName,
          days: plan.dayDates || [],
          startDate: plan.startDate || '',
          endDate: (plan.dayDates || [])[3] || '',
          rotated: !!plan.canRotate,
          currentDay: plan.within ? (Number(plan.currentDay) || 0) : 0,
          msg: '已生成 ' + fileName + '（' + (plan.startDate || '') + ' ~ ' + ((plan.dayDates || [])[3] || '') + '），写入搭子记录 ' + (plan.records || []).length + ' 条'
        }
        await removePlan()
        return result
      }

      if (stage === 'cancel') {
        await removePlan()
        return { ok: true, stage: 'cancel', token, city, msg: '已取消暖场搭子生成' }
      }

      return { ok: false, msg: '未知阶段：' + stage }
    }
    case 'setCollectionAcl': {
      // 超级管理员：批量设置数据库集合权限（云函数环境自动注入临时密钥调用 ModifySafeRule）
      //   plan: true —— 列出所有集合并按用途分类（敏感集合自动排除）
      //   only: [{ name, acl }] —— 处理一批集合，客户端循环调用避免云函数 3 秒超时
      // 业务集合设为 READONLY（所有用户可读，仅创建者可读写）；
      // sync_flags / poi_meta / poi<code> 需客户端写入，设为所有用户可读写（CUSTOM）。
      if (!auth.super) return { ok: false, msg: '仅超级管理员可操作' }
      const cloudAdmin = require('./cloudAdmin')
      const envId = currentEnvId()
      const SENSITIVE = ['admin_config', 'admin_auth', 'admin_web_tokens', 'user']
      const isReadWrite = (name) => name === 'sync_flags' || name === 'poi_meta' || /^poi\d+$/.test(name)
      if (event.plan) {
        const details = await listExistingCollectionDetails()
        const names = details.map((d) => d.name).filter(Boolean)
        const items = names
          .filter((n) => SENSITIVE.indexOf(n) < 0)
          .map((n) => ({ name: n, acl: isReadWrite(n) ? 'READWRITE' : 'READONLY' }))
        return {
          ok: true,
          plan: true,
          items,
          total: items.length,
          excluded: names.filter((n) => SENSITIVE.indexOf(n) >= 0)
        }
      }
      const items = (Array.isArray(event.only) ? event.only : [])
        .map((it) => ({
          name: String((it && it.name) || it || '').trim(),
          acl: String((it && it.acl) || 'READONLY').trim().toUpperCase()
        }))
        .filter((it) => it.name)
      if (!items.length) return { ok: false, msg: '没有可处理的集合' }
      let processed = 0
      const failed = []
      await mapLimit(items, 5, async (it) => {
        try {
          const aclTag = it.acl === 'READWRITE' ? 'CUSTOM' : 'READONLY'
          const rule = it.acl === 'READWRITE' ? '{"read": true, "write": true}' : ''
          await cloudAdmin.modifySafeRule(envId, it.name, aclTag, rule)
          processed++
        } catch (e) {
          failed.push({ name: it.name, msg: String((e && (e.message || e.errMsg || e.code)) || e) })
        }
      })
      return { ok: true, processed, failed, total: items.length }
    }
    case 'resetCityPoiData': {
      // 超级管理员重置所选城市的场馆数据：
      //   1. 清空 poi<code> 中选中集合（freeTables / Tablse）的数据；
      //   2. 读取 venues.json（与项目 data/venues.json 保持一致），按城市 + 分类回填 POI；
      //   3. 更新 poi_meta 时间戳，通知客户端重新拉取该城市的 POI。
      if (!auth.super) return { ok: false, msg: '仅超级管理员可操作' }
      const cities = normalizeCities(event.cities)
      if (!cities.length) return { ok: false, msg: '请选择城市' }
      const rawBases = Array.isArray(event.bases) ? event.bases : (event.bases ? [event.bases] : [])
      const bases = []
      rawBases.forEach((b) => {
        const s = String(b || '').trim()
        const mapped = s === 'free' ? 'freeTables' : (s === 'training' ? 'Tablse' : s)
        if (VENUE_SEED_BASES.indexOf(mapped) >= 0 && bases.indexOf(mapped) < 0) bases.push(mapped)
      })
      if (!bases.length) return { ok: false, msg: '请选择场馆数据' }
      const now = Date.now()
      await ensureCollection('poi_meta')
      const results = []
      for (const city of cities) {
        const code = cityCode(city)
        const colName = 'poi' + code
        const state = await ensureCollection(colName)
        if (String(state).indexOf('failed') === 0) {
          return { ok: false, msg: '创建集合 ' + colName + ' 失败：' + String(state).replace(/^failed:/, '') }
        }
        const col = db.collection(colName)
        const cityResult = { city, code, collection: colName, bases: [] }
        for (const base of bases) {
          let cleared = 0
          try {
            const r = await col.where({ collection: base }).remove()
            cleared = Number((r && r.stats && r.stats.removed) || 0)
          } catch (e) {
            /* 集合为空 / 无匹配文档时忽略 */
          }
          const docs = []
          VENUES_SEED.forEach((row) => {
            if (!row || normalizeCity(row.city) !== city) return
            if (venueSeedBase(row.category) !== base) return
            const doc = buildVenueSeedDoc(row, base, city, now)
            if (doc) docs.push(doc)
          })
          let inserted = 0
          let failed = 0
          let firstErr = ''
          await mapLimit(docs, 20, async (doc) => {
            try {
              await col.doc(base + '_' + doc.id).set({ data: doc })
              inserted++
            } catch (e) {
              failed++
              if (!firstErr) firstErr = String((e && (e.message || e.errMsg)) || e)
            }
          })
          const center = CITY_CENTERS.find((c) => c.name === city) || {}
          const first = docs[0] || {}
          try {
            await db.collection('poi_meta').doc(base + code).set({
              data: {
                collection: colName,
                base,
                city,
                latitude: Number(first.latitude) || Number(center.latitude) || 0,
                longitude: Number(first.longitude) || Number(center.longitude) || 0,
                fetchedAt: now,
                count: inserted,
                updatedAt: now
              }
            })
          } catch (e) {
            /* poi_meta 写入失败不影响本次重置结果 */
          }
          cityResult.bases.push({ base, cleared, inserted, failed, error: firstErr })
        }
        // 通知客户端 POI 有变化（独立 sync_flags/poi 文档，不触碰记录同步标志）
        try {
          await db.collection(COL_SYNC_FLAGS).doc('poi').update({
            data: { rev: _.inc(1), at: now, city, code }
          })
        } catch (e) {
          try {
            await db.collection(COL_SYNC_FLAGS).doc('poi').set({
              data: { rev: 1, at: now, city, code }
            })
          } catch (e2) { /* 忽略 */ }
        }
        results.push(cityResult)
      }
      const totalCleared = results.reduce((n, r) => n + r.bases.reduce((m, b) => m + b.cleared, 0), 0)
      const totalInserted = results.reduce((n, r) => n + r.bases.reduce((m, b) => m + b.inserted, 0), 0)
      const totalFailed = results.reduce((n, r) => n + r.bases.reduce((m, b) => m + b.failed, 0), 0)
      return {
        ok: totalFailed === 0,
        msg: '已重置 ' + cities.join('、') + ' 场馆数据：清空 ' + totalCleared + ' 条，回填 ' + totalInserted + ' 条' +
          (totalFailed ? '，失败 ' + totalFailed + ' 条' : ''),
        results
      }
    }
    case 'resetCityCollections': {
      // 超管一键清空数据表：按城市逐表「删除 → 立即重建空表」（边删边写）。
      // 客户端先传 plan: true 取该城市全部分表清单，再逐表（only: [表名]）调用，
      // 每次只处理少量集合，避免单次执行超时 / 内存超限；删不掉就保留原表，不会整城丢失。
      if (!auth.super) return { ok: false, msg: '仅超级管理员可清空数据表' }
      // 全库清空（选择性清理）：
      //   - 保留：管理员相关表 admin_config / admin_auth / admin_web_tokens（含后加管理员）、
      //           user（用户数据）、sync_flags（同步标志与备份信息），
      //           以及各城市的 venue_details<code>（场馆详情）、buddy_records<code>（搭子）、messages<code>（搭子联系）
      //   - 其余场馆数据表 poi<code>、venue_supplements<code>：删除并重建为空表
      //   - 其他残留老表（park / swim / badminton / buddy_record / sync_flag / freeTables001 等）与 poi_meta：只删除不重建
      // 每次最多处理 limit 个集合（默认 10），由客户端循环调用直到 remaining 为空，避免单次执行超时。
      if (event.wipeAll === true) {
        const keepExact = [COL_USERS, COL_CONFIG, COL_ADMIN_AUTH, COL_SYNC_FLAGS, 'admin_web_tokens']
        const keepPattern = /^(venue_details|buddy_records|messages)\d+$/
        const rebuildPattern = /^(poi|venue_supplements)\d+$/
        const extraKeep = (Array.isArray(event.keep) ? event.keep : [])
          .map((n) => String(n || '').trim())
          .filter(Boolean)
        const isKeep = (name) => keepExact.indexOf(name) >= 0 || keepPattern.test(name) || extraKeep.indexOf(name) >= 0
        const isRebuild = (name) => rebuildPattern.test(name) && !isKeep(name)
        // 断点续跑：客户端可传 only（待处理清单），只处理清单内的集合，保证续跑队列稳定
        const onlyList = Array.isArray(event.only)
          ? event.only.map((n) => String(n || '').trim()).filter(Boolean)
          : null
        const max = Math.max(1, Math.min(20, Number(event.limit) || 6))
        const isEmpty = async (name) => {
          try {
            const res = await db.collection(name).count()
            return Number((res && res.total) || 0) === 0
          } catch (e) {
            return true
          }
        }
        let kept = []
        let todo = []
        if (onlyList) {
          // 续跑：直接按客户端待处理队列处理，不再全量列举集合（集合多时分页列举很慢）
          todo = onlyList.filter((n) => n && !isKeep(n))
        } else {
          // 首次：列举集合（含文档数），已重建为空的场馆表跳过，避免死循环
          const details = await listExistingCollectionDetails()
          kept = details.filter((d) => isKeep(d.name)).map((d) => d.name)
          const candidates = []
          const needCountCheck = []
          details.forEach((d) => {
            const n = d.name
            if (!n || isKeep(n)) return
            if (isRebuild(n)) {
              if (d.count === 0) return
              if (d.count === null) needCountCheck.push(n)
            }
            candidates.push(n)
          })
          const emptyFlags = {}
          if (needCountCheck.length) {
            const flags = await mapLimit(needCountCheck, 10, (n) => isEmpty(n))
            needCountCheck.forEach((n, i) => { emptyFlags[n] = !!flags[i] })
          }
          todo = candidates.filter((n) => !(isRebuild(n) && emptyFlags[n]))
        }
        const batch = todo.slice(0, max)
        const deleted = []
        const recreated = []
        const failed = []
        const doneSet = {}
        const dropWithRetry = async (name) => {
          let lastErr = ''
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              const r = await dropCollection(name)
              if (r === 'deleted') return { ok: true, deleted: true }
              if (r === 'missing') return { ok: true, deleted: false }
              lastErr = String(r).replace(/^failed:/, '')
            } catch (e) {
              lastErr = String((e && (e.message || e.errMsg)) || e || '删除失败')
            }
          }
          return { ok: false, msg: lastErr || '删除失败' }
        }
        // 并发处理（每张表内部仍严格先删后建），控制并发避免限流 / 单次调用超时
        await mapLimit(batch, 6, async (name) => {
          const idx = todo.indexOf(name)
          const d = await dropWithRetry(name)
          if (!d.ok) {
            failed.push({ name, msg: d.msg, index: idx })
            return
          }
          if (d.deleted) deleted.push(name)
          if (isRebuild(name)) {
            const r = await ensureCollection(name)
            if (r === 'created' || r === 'exists') {
              recreated.push(name)
              doneSet[name] = true
            } else {
              failed.push({ name, msg: String(r).replace(/^failed:/, '') || '重建空表失败', index: idx })
            }
          } else {
            doneSet[name] = true
          }
        })
        if (deleted.length || recreated.length) {
          // 只抬实际被删除 / 重建分表所属城市的同步标志（按集合名末尾三位序号反查城市）
          const touchedCities = []
          deleted.concat(recreated).forEach((name) => {
            const m = String(name || '').match(/(\d{3})$/)
            const c = m ? cityNameOfCode(m[1]) : ''
            if (c && touchedCities.indexOf(c) < 0) touchedCities.push(c)
          })
          if (touchedCities.length) {
            try {
              await touchSyncFlags(null, touchedCities)
            } catch (e) {
              /* 标志写入失败不影响结果 */
            }
          }
        }
        // 不再二次列举集合：remaining = 队列中未成功处理的项（失败项留在队列里下次重试）
        const left = todo.filter((n) => !doneSet[n])
        return {
          ok: failed.length === 0,
          deletedCount: deleted.length,
          recreatedCount: recreated.length,
          deleted,
          recreated,
          failed,
          kept,
          todo,
          remaining: left,
          msg: '全库清空：本轮删除 ' + deleted.length + ' 个、重建空表 ' + recreated.length + ' 个' +
            (failed.length ? '、失败 ' + failed.length + ' 个（' + failed[0].name + '：' + failed[0].msg + '）' : '') +
            '，保留 ' + kept.length + ' 个，待处理剩余 ' + left.length + ' 个' +
            (left.length ? '（' + left.join('、') + '）' : '')
        }
      }
      // 为所有城市批量创建当前分表（空表）：已存在的跳过、缺失的创建；
      // 每轮最多创建 limit 张（默认 20），由客户端循环调用直到 remaining 为空，避免单次执行超时。
      if (event.initAll === true) {
        const cols = []
        const seen = {}
        allCityNames().forEach((city) => {
          CITY_TABLE_BASES.forEach((base) => {
            const col = cityTable(base, city)
            if (col && !seen[col]) {
              seen[col] = true
              cols.push(col)
            }
          })
        })
        const colSet = {}
        cols.forEach((n) => { colSet[n] = true })
        // 断点续跑：客户端可传 only（待处理分表清单），只处理清单内的分表
        const onlyList = Array.isArray(event.only)
          ? event.only.map((n) => String(n || '').trim()).filter(Boolean)
          : null
        const max = Math.max(1, Math.min(50, Number(event.limit) || 20))
        let todo = []
        if (onlyList) {
          // 续跑：直接按客户端待处理清单创建，不再列举全部集合
          todo = onlyList.filter((n) => colSet[n])
        } else {
          const existing = await listExistingCollections()
          const existSet = {}
          existing.forEach((n) => { existSet[n] = true })
          todo = cols.filter((n) => !existSet[n])
        }
        const batch = todo.slice(0, max)
        const created = []
        const failed = []
        await mapLimit(batch, 10, async (name) => {
          const idx = todo.indexOf(name)
          const r = await ensureCollection(name)
          if (r === 'created' || r === 'exists') created.push(name)
          else failed.push({ name, msg: String(r).replace(/^failed:/, '') || '创建失败', index: idx })
        })
        const createdSet = {}
        created.forEach((n) => { createdSet[n] = true })
        const remaining = todo.filter((n) => !createdSet[n])
        return {
          ok: failed.length === 0,
          createdCount: created.length,
          created,
          failed,
          todo,
          remaining,
          total: cols.length,
          msg: '全城市建表：本轮新建 ' + created.length + ' 张' +
            (failed.length ? '、失败 ' + failed.length + ' 张（' + failed[0].name + '：' + failed[0].msg + '）' : '') +
            '，共 ' + cols.length + ' 张，待建 ' + remaining.length + ' 张'
        }
      }
      // 读取上次处理时间 / 最近一次结果（供城市选择弹窗展示说明）
      if (event.info === true) {
        const doc = await getConfigDoc(RESET_LOG_DOC)
        return {
          ok: true,
          lastAt: Number(doc && doc.lastAt) || 0,
          lastTimeText: String((doc && doc.lastTimeText) || ''),
          lastCity: String((doc && doc.lastCity) || ''),
          lastCode: String((doc && doc.lastCode) || ''),
          lastOk: doc ? doc.lastOk !== false : false,
          lastDetail: String((doc && doc.lastDetail) || ''),
          operator: String((doc && doc.operator) || '')
        }
      }
      // 追加一条城市清空操作日志（成功 / 失败都记录）
      if (event.log === true) {
        try {
          const r = await appendCityResetLog({
            city: event.city,
            code: event.code,
            ok: event.ok !== false,
            detail: event.detail,
            operator: (auth && auth.name) || 'admin'
          })
          return { ok: true, msg: r.line, lastAt: r.lastAt, lastTimeText: r.lastTimeText }
        } catch (e) {
          return { ok: false, msg: String((e && (e.message || e.errMsg)) || e) }
        }
      }
      const codes = (Array.isArray(event.codes) ? event.codes : [])
        .map((c) => padCode(c))
        .filter(Boolean)
      if (!codes.length) return { ok: false, msg: '缺少要重建的城市代码列表' }
      if (codes.length > 3) return { ok: false, msg: '单次最多处理 3 个城市，请分批调用' }
      const targets = []
      const legacyDrops = []
      const seenTarget = {}
      const seenLegacy = {}
      const addTarget = (name) => {
        if (!name || seenTarget[name]) return
        seenTarget[name] = true
        targets.push(name)
      }
      const addLegacy = (name) => {
        if (!name || seenLegacy[name] || seenTarget[name]) return
        seenLegacy[name] = true
        legacyDrops.push(name)
      }
      // 旧的无后缀数据表（freeTables / messages / KTV 等）：仅首批传 dropLegacy 时删除
      if (event.dropLegacy === true) {
        CITY_TABLE_BASES.forEach((base) => addLegacy(base))
      }
      codes.forEach((code) => {
        const city = cityNameOfCode(code)
        if (!city) return
        // POI 类多表已合并到 poi<code>，去重后每城市 7 张分表
        CITY_TABLE_BASES.forEach((base) => addTarget(cityTable(base, city)))
        // 只删不建：旧版每类运动单独分表的 POI 集合（如 fit001 / KTV001）
        POI_BASES.forEach((base) => addLegacy(base + padCode(code)))
        addLegacy('ktv' + padCode(code))
      })
      if (!targets.length) return { ok: false, msg: '城市代码无效' }

      // 仅返回清单，不做任何删除（供客户端分批调用）
      if (event.plan === true) {
        return {
          ok: true,
          codes,
          targets,
          legacyDrops,
          msg: '城市 ' + codes.join(',') + ' 共 ' + targets.length + ' 张分表待清空'
        }
      }
      // 逐表校验：确认目标分表存在且文档数为 0（不做任何删除）
      if (event.verify === true) {
        const checked = await Promise.all(targets.map(async (name) => {
          try {
            const res = await db.collection(name).count()
            const count = Number((res && res.total) || 0)
            return { name, exists: true, count, empty: count === 0 }
          } catch (e) {
            return { name, exists: false, count: -1, empty: false }
          }
        }))
        const bad = checked.filter((x) => !x.empty)
        return {
          ok: bad.length === 0,
          codes,
          tables: checked,
          msg: bad.length
            ? '仍有 ' + bad.length + ' 张分表未清空：' +
              bad.map((x) => x.name + (x.exists ? '(' + x.count + '条)' : '(不存在)')).join('、')
            : checked.length + ' 张分表均已清空'
        }
      }
      // 分批：only 指定本次要处理的表名（只能从本城市清单里挑，避免误删其他集合）
      const only = Array.isArray(event.only)
        ? event.only.map((n) => String(n || '').trim()).filter(Boolean)
        : null
      const pick = (list) => (only ? list.filter((n) => only.indexOf(n) >= 0) : list)
      const runTargets = pick(targets)
      const runLegacy = pick(legacyDrops)
      if (!runTargets.length && !runLegacy.length) return { ok: false, msg: '没有匹配的分表' }

      const deleted = []
      const recreated = []
      const failed = []
      // 单张分表：删除成功后立刻重建空表；删不掉就保留原表，绝不在未删除成功时继续
      const resetOne = async (name) => {
        let dropErr = ''
        let createErr = ''
        for (let round = 0; round < 3; round++) {
          // 1) 删除分表
          let dropRes = ''
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              const r = await dropCollection(name)
              if (r === 'deleted' || r === 'missing') {
                dropRes = r
                break
              }
              dropErr = String(r).replace(/^failed:/, '')
            } catch (e) {
              dropErr = String((e && (e.message || e.errMsg)) || e || '删除失败')
            }
          }
          if (!dropRes) {
            failed.push({ name, step: 'drop', msg: dropErr || '删除失败' })
            return
          }
          if (dropRes === 'deleted' && deleted.indexOf(name) < 0) deleted.push(name)
          // 2) 立即重建空表
          try {
            await db.createCollection(name)
            recreated.push(name)
            return
          } catch (e) {
            createErr = String((e && (e.message || e.errMsg || e.errCode)) || e || '创建失败')
          }
          // 建表报错：确认集合是否已是空表（可能是上一次建表其实成功，或删除未生效的旧表仍在）
          let exists = false
          let empty = false
          try {
            const r = await db.collection(name).limit(1).get()
            exists = true
            empty = !(r && r.data && r.data.length)
          } catch (e2) {
            exists = false
          }
          if (exists && empty) {
            recreated.push(name)
            return
          }
          // 集合不存在（建表失败）或旧表仍有数据（删除未生效）→ 下一轮重试
        }
        failed.push({ name, step: 'create', msg: createErr || '重建空表失败' })
      }
      // 每张表内部严格「先删后建」，表之间控制并发避免限流 / 超时
      const CONCURRENCY = 2
      let cursor = 0
      const workers = []
      for (let w = 0; w < Math.min(CONCURRENCY, runTargets.length); w++) {
        workers.push((async () => {
          while (cursor < runTargets.length) {
            const name = runTargets[cursor++]
            await resetOne(name)
          }
        })())
      }
      await Promise.all(workers)

      // 旧版分表只删不建
      await Promise.all(runLegacy.map(async (name) => {
        try {
          const r = await dropCollection(name)
          if (r === 'deleted') deleted.push(name)
          else if (r !== 'missing') failed.push({ name, step: 'drop', msg: String(r).replace(/^failed:/, '') })
        } catch (e) {
          failed.push({ name, step: 'drop', msg: String((e && (e.message || e.errMsg)) || e || '删除失败') })
        }
      }))

      if (deleted.length || recreated.length) {
        // 只抬本次清空重建涉及城市的同步标志（带城市标记）
        const resetCities = codes.map((c) => cityNameOfCode(c)).filter(Boolean)
        try {
          await touchSyncFlags(null, resetCities)
        } catch (e) {
          /* 标志写入失败不影响结果 */
        }
      }
      return {
        ok: failed.length === 0,
        codes,
        deletedCount: deleted.length,
        recreatedCount: recreated.length,
        failed,
        msg: '城市 ' + codes.join(',') + ' 清空：删除 ' + deleted.length + ' 个、重建 ' + recreated.length + ' 个' +
          (failed.length ? '、失败 ' + failed.length + ' 个（' + failed[0].name + '：' + failed[0].msg + '）' : '')
      }
    }
    case 'initCityCollections': {
      // 超管按所选城市初始化全部城市分表（集合已存在时跳过）
      if (!auth.super) return { ok: false, msg: '仅超级管理员可初始化城市分表' }
      const city = normalizeCity(event.city)
      if (!isKnownCity(city)) return needCityResult()
      const created = []
      const exists = []
      const failed = []
      // POI 类多表已合并到 poi<code>，去重后每城市 7 张分表
      const cols = []
      const seenCol = {}
      CITY_TABLE_BASES.forEach((base) => {
        const col = cityTable(base, city)
        if (col && !seenCol[col]) {
          seenCol[col] = true
          cols.push(col)
        }
      })
      // 每批 5 个并发创建，避免触发云数据库限流或云函数超时
      for (let i = 0; i < cols.length; i += 5) {
        const chunk = cols.slice(i, i + 5)
        const results = await Promise.all(chunk.map(async (col) => {
          return { col, result: await ensureCollection(col) }
        }))
        results.forEach((r) => {
          if (r.result === 'created') created.push(r.col)
          else if (r.result === 'exists') exists.push(r.col)
          else failed.push({ col: r.col, msg: r.result.replace(/^failed:/, '') })
        })
      }
      return {
        ok: failed.length === 0,
        city,
        code: cityCode(city),
        created,
        exists,
        failed,
        msg:
          city + '(' + cityCode(city) + ') 分表初始化完成：新建 ' + created.length +
          ' 个、已存在 ' + exists.length + ' 个、失败 ' + failed.length + ' 个'
      }
    }
    case 'updateVenueRecord': {
      // 管理员保存场馆资料：只写 8 位特征字符串，正式云端记录不再冗余存条件明细
      const id = String(event.id || '').trim()
      const category = String(event.category || '')
      const patch = event.patch && typeof event.patch === 'object' ? event.patch : {}
      if (!id || (category !== 'free' && category !== 'training')) {
        return { ok: false, msg: '缺少记录 id 或场馆分类' }
      }
      try {
        const found = await findDocInAuth(auth, category === 'free' ? COL_FREE : COL_TRAINING, id, event.city)
        const denied = requireCity(found ? found.city : normalizeCity(event.city))
        if (denied) return denied
        const city = found ? found.city : normalizeCity(event.city)
        const col = db.collection(recordCol(category, city))
        const exist = found ? { data: found.data } : null
        const old = (exist && exist.data) || {}
        const merged = Object.assign({}, old, patch)
        const conditionKeys = [
          'venueType', 'courtCount', 'hasFence', 'hasLight', 'hasCourt', 'hasNet',
          'openMode', 'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime'
        ]
        const hasConditionPatch = conditionKeys.some((k) =>
          Object.prototype.hasOwnProperty.call(patch, k)
        )
        // desc / images / video / voice 也决定 venueCode 的后四位指针；
        // 只改这些字段时同样要重算 code，否则云端会按旧指针把新字段丢掉。
        const hasOptionalPatch = ['desc', 'images', 'video', 'videoThumb', 'voice', 'voiceDuration']
          .some((k) => Object.prototype.hasOwnProperty.call(patch, k))
        const oldCodeValid = /^\d{12}$/.test(String(old.venueCode || ''))
        const venueCode = hasConditionPatch || hasOptionalPatch || !oldCodeValid
          ? encodeVenueCode(merged)
          : old.venueCode
        const data = {
          category,
          city,
          name: String(merged.name || '').trim(),
          address: String(merged.address || '').trim(),
          // 联系电话是基础字段，不依赖 venueCode 指针
          phone: String(merged.phone || '').trim(),
          desc: String(merged.desc || '').trim(),
          voice: merged.voice || '',
          voiceDuration: Number(merged.voiceDuration) || 0,
          images: Array.isArray(merged.images) ? merged.images : [],
          // 旧 media 字段会掩盖 images 的删除结果，正式记录统一清空
          media: [],
          video: merged.video || '',
          videoThumb: merged.videoThumb || '',
          venueCode,
          latitude: Number(merged.latitude),
          longitude: Number(merged.longitude),
          isHistory: false,
          cloudSynced: true,
          updatedAt: Date.now()
        }
        conditionKeys.forEach((key) => { delete data[key] })
        // 可选字段按 venueCode 指针写入，避免云端存储无意义空字段
        const pointer = venueCodeFields(venueCode)
        const optional = {}
        // media 不在 venueCode 指针里，但必须显式清空，否则旧的派生媒体会一直保留
        data.media = []
        VENUE_OPTIONAL_FIELDS.forEach((key) => {
          optional[key] = data[key]
          delete data[key]
        })
        pointer.forEach((key) => {
          if (optional[key] !== undefined) data[key] = optional[key]
        })
        // update() 不会删除未出现的字段：被删除的可选内容必须显式写空，
        // 否则旧 desc / images / video / voice 会继续留在云端并在下次拉取时复活。
        VENUE_OPTIONAL_FIELDS.forEach((key) => {
          if (pointer.indexOf(key) < 0 && data[key] === undefined) {
            if (key === 'images') {
              data[key] = []
            } else if (key === 'openStart' || key === 'openEnd' ||
              key === 'openStart2' || key === 'openEnd2' || key === 'openTime') {
              data[key] = ''
            } else if (key === 'voiceDuration') {
              data[key] = 0
            } else {
              data[key] = ''
            }
          }
        })
        if (!data.name || !isFinite(data.latitude) || !isFinite(data.longitude)) {
          return { ok: false, msg: '场馆名称或坐标无效' }
        }
        if (exist && exist.data) {
          await col.doc(id).update({ data })
        } else {
          await col.doc(id).set({
            data: Object.assign(
              { creator: 'admin', loginNick: 'admin', createdAt: Date.now() },
              data
            )
          })
        }
        await touchSyncFlags({ records: [{ id, category }] }, [city])
        return { ok: true, updated: true, venueCode }
      } catch (e) {
        return { ok: false, msg: (e && (e.message || e.errMsg)) || '正式记录写入失败' }
      }
    }
    case 'setPassword': {
      if (!auth.super) return cityDenied(auth)
      const pwd = String(event.password || '').trim()
      if (!pwd) return { ok: false, msg: '密码不能为空' }
      await setConfigDoc('password', { value: pwd })
      return { ok: true, msg: '云端管理员密码已更新' }
    }
    case 'addAdminAccount': {
      if (!auth.super) return cityDenied(auth)
      const name = String(event.name || '').trim()
      const password = String(event.password || '').trim()
      const cities = normalizeCities(event.cities && event.cities.length ? event.cities : event.city)
        .filter((c) => isKnownCity(c))
      if (!name || !password || !cities.length) {
        return { ok: false, msg: '管理员名称、初始密码和授权城市不能为空（城市须在 city.json 索引表内）' }
      }
      if (name.toLowerCase() === 'admin') return { ok: false, msg: '该管理员名称已存在' }
      const accDoc = await getConfigDoc('accounts')
      const list = (accDoc && Array.isArray(accDoc.list)) ? accDoc.list.slice() : []
      if (list.some((a) => a && !a.deleted && !a.isHistory && String(a.name || '').trim().toLowerCase() === name.toLowerCase())) {
        return { ok: false, msg: '该管理员已存在' }
      }
      list.push({ name, password, city: cities[0], cities, createdAt: Date.now() })
      await setConfigDoc('accounts', { list })
      return { ok: true, msg: '云端管理员账号已添加' }
    }
    case 'deleteAdminAccount': {
      if (!auth.super) return cityDenied(auth)
      const name = String(event.name || '').trim()
      if (!name) return { ok: false, msg: '缺少管理员名称' }
      if (name.toLowerCase() === 'admin') return { ok: false, msg: '不能删除超级管理员' }
      const accDoc = await getConfigDoc('accounts')
      const list = (accDoc && Array.isArray(accDoc.list)) ? accDoc.list.map((a) => Object.assign({}, a)) : []
      const target = list.find((a) => a && String(a.name || '').trim().toLowerCase() === name.toLowerCase() && !a.deleted && !a.isHistory)
      if (!target) return { ok: false, msg: '该管理员不存在或已删除' }
      target.deleted = true
      target.deletedAt = Date.now()
      await setConfigDoc('accounts', { list })
      return { ok: true, msg: '云端管理员账号已标记删除' }
    }
    case 'markVenueInvalid': {
      // 球场 / 场馆 / 搭子：按分类标记对应的云端记录表（保留不删除）
      if (!event.id) return { ok: false, msg: '缺少记录 id' }
      const cat = event.category || categoryOfId(event.id)
      const found = await findDocInAuth(auth, cat === 'free' ? COL_FREE : cat === 'training' ? COL_TRAINING : COL_BUDDY, event.id, event.city)
      if (!found) return { ok: false, msg: '云端记录不存在' }
      const denied = requireCity(found.city)
      if (denied) return denied
      await db
        .collection(found.col)
        .doc(event.id)
        .update({ data: { isHistory: true, invalidAt: Date.now() } })
      await touchSyncFlags({ records: [{ id: event.id, category: cat }] }, [found.city])
      return { ok: true, msg: '云端记录已标记为历史数据' }
    }
    case 'markMsgInvalid': {
      if (!event.id) return { ok: false, msg: '缺少留言 id' }
      const found = await findDocInAuth(auth, COL_MSGS, event.id, event.city)
      if (!found) return { ok: false, msg: '云端留言不存在' }
      const denied = requireCity(found.city)
      if (denied) return denied
      await db
        .collection(found.col)
        .doc(event.id)
        .update({ data: { isHistory: true, invalidAt: Date.now() } })
      await touchSyncFlags({ messages: [event.id] }, [found.city])
      return { ok: true, msg: '云端留言已标记为历史数据' }
    }
    case 'markMsgsInvalidByBuddy': {
      // 搭子关联的全部留言：标记为历史数据（保留不删除）
      if (!event.buddyId) return { ok: false, msg: '缺少搭子 id' }
      const buddy = await findDocInAuth(auth, COL_BUDDY, event.buddyId, event.city)
      if (!buddy) return { ok: false, msg: '云端搭子不存在' }
      const denied = requireCity(buddy.city)
      if (denied) return denied
      const msgCol = cityTable(COL_MSGS, buddy.city)
      // 先收集受影响留言 id，城市管理员只处理自己城市的留言
      const msgIds = []
      try {
        for (let skip = 0; ; skip += 100) {
          const res = await db
            .collection(msgCol)
            .where({ buddyId: event.buddyId })
            .field({ _id: true, city: true, latitude: true, longitude: true })
            .skip(skip)
            .limit(100)
            .get()
          const docs = (res && res.data) || []
          docs.forEach((d) => {
            if (d && d._id && cityMatches(auth, d)) msgIds.push(String(d._id))
          })
          if (docs.length < 100) break
        }
      } catch (e) {
        /* 收集失败时跳过标记，避免误改其他城市数据 */
      }
      for (const id of msgIds) {
        await db.collection(msgCol).doc(id).update({
          data: { isHistory: true, invalidAt: Date.now() }
        })
      }
      if (msgIds.length) await touchSyncFlags({ messages: msgIds }, [buddy.city])
      return { ok: true, msg: '云端关联留言已标记为历史数据' }
    }
    case 'deleteUserByNick': {
      // 彻底删除用户：从 user 集合删除该用户文档，并删除该用户发布的记录与留言
      const nick = String(event.nick || '').trim()
      if (!nick) return { ok: false, msg: '缺少用户昵称' }
      const removeAll = async (col, where) => {
        let total = 0
        try {
          for (;;) {
            const res = await db.collection(col).where(where).limit(100).get()
            const docs = (res && res.data) || []
            if (!docs.length) break
            for (const d of docs) {
              try {
                await db.collection(col).doc(d._id).remove()
                total++
              } catch (err) {
                /* 单条失败忽略，继续 */
              }
            }
            if (docs.length < 100) break
          }
        } catch (e) {
          /* 集合不存在等忽略 */
        }
        return total
      }
      const userDocs = await fetchUserDocsByNick(nick, auth)
      const cities = userCitiesOf(auth, event, userDocs)
      const users = await removeAll('user', scopedWhere(auth, { nickname: nick }))
      let records = 0
      for (const city of cities) {
        for (const base of RECORD_COLS) {
          records += await removeAll(cityTable(base, city), { loginNick: nick })
        }
      }
      let msgs = 0
      for (const city of cities) {
        msgs += await removeAll(cityTable(COL_MSGS, city), { fromNick: nick })
      }
      if (users || records || msgs) await touchSyncFlags(null, cities)
      return {
        ok: true,
        msg: '已删除用户 ' + users + ' 个、其记录 ' + records + ' 条、其留言 ' + msgs + ' 条'
      }
    }
    case 'markUserInvalidByNick': {
      // 删除用户（标记为历史数据）：user 集合该用户文档 + 该用户发布的全部
      // 球场 / 场馆 / 搭子记录（三张记录表 loginNick）
      // + 该用户发送的全部留言（messages.fromNick）一并标记 isHistory，保留不删除
      const nick = String(event.nick || '').trim()
      if (!nick) return { ok: false, msg: '缺少用户昵称' }
      const now2 = Date.now()
      const markAll = async (col, where) => {
        try {
          // where().update 一次最多更新 100 条：分批取 id 逐条标记，直到无剩余
          let total = 0
          for (;;) {
            const res = await db
              .collection(col)
              .where(where)
              .limit(100)
              .get()
            const docs = (res && res.data) || []
            if (!docs.length) break
            for (const d of docs) {
              try {
                await db
                  .collection(col)
                  .doc(d._id)
                  .update({ data: { isHistory: true, invalidAt: now2 } })
                total++
              } catch (err) {
                /* 单条失败忽略，继续 */
              }
            }
            if (docs.length < 100) break
          }
          return total
        } catch (e) {
          return 0
        }
      }
      const userDocs = await fetchUserDocsByNick(nick, auth)
      const cities = userCitiesOf(auth, event, userDocs)
      const users = await markAll(COL_USERS, scopedWhere(auth, { nickname: nick, type: 'account', isHistory: _.neq(true) }))
      let records = 0
      for (const city of cities) {
        for (const base of RECORD_COLS) {
          records += await markAll(cityTable(base, city), { loginNick: nick, isHistory: _.neq(true) })
        }
      }
      let msgs = 0
      for (const city of cities) {
        msgs += await markAll(cityTable(COL_MSGS, city), { fromNick: nick, isHistory: _.neq(true) })
      }
      if (users || records || msgs) await touchSyncFlags(null, cities)
      return {
        ok: true,
        msg: '已标记历史数据：用户 1、其记录 ' + records + ' 条、其留言 ' + msgs + ' 条'
      }
    }
    case 'markExpired': {
      // 过期数据不删除：标记为历史数据保留（isHistory + historyAt）
      const now = Date.now()
      const expiredCond = _.and(_.gt(0), _.lt(now))
      const cities = targetCities(auth, event.city)
      let recordUpdated = 0
      let msgUpdated = 0
      for (const city of cities) {
        for (const base of RECORD_COLS) {
          try {
            const r = await db
              .collection(cityTable(base, city))
              .where({ expireAt: expiredCond, isHistory: _.neq(true) })
              .update({ data: { isHistory: true, historyAt: now } })
            recordUpdated += (r && r.stats && r.stats.updated) || 0
          } catch (e) {
            /* 该城市分表不存在时跳过 */
          }
        }
        try {
          const r2 = await db
            .collection(cityTable(COL_MSGS, city))
            .where({ expireAt: expiredCond, isHistory: _.neq(true) })
            .update({ data: { isHistory: true, historyAt: now } })
          msgUpdated += (r2 && r2.stats && r2.stats.updated) || 0
        } catch (e) {
          /* 该城市分表不存在时跳过 */
        }
      }
      if (recordUpdated || msgUpdated) await touchSyncFlags(null, cities)
      return {
        ok: true,
        msg:
          '已标记历史数据：球场/场馆/搭子 ' +
          recordUpdated +
          ' 条、留言 ' +
          msgUpdated +
          ' 条'
      }
    }
    case 'historyStats': {
      // 历史数据统计：按分类（free 球场 / training 场馆 / buddy 搭子）与历史留言
      const cities = targetCities(auth, event.city)
      const countCity = async (base) => {
        let total = 0
        for (const city of cities) {
          try {
            const r = await db.collection(cityTable(base, city)).where({ isHistory: true }).count()
            total += (r && r.total) || 0
          } catch (e) {
            /* 该城市分表不存在时跳过 */
          }
        }
        return total
      }
      return {
        ok: true,
        stats: {
          free: await countCity(COL_FREE),
          training: await countCity(COL_TRAINING),
          buddy: await countCity(COL_BUDDY),
          message: await countCity(COL_MSGS)
        }
      }
    }
    case 'deleteHistory': {
      // 按分类一键删除历史数据：cat = free | training | buddy | message | all
      const cat = event.cat || 'all'
      const cities = targetCities(auth, event.city)
      let removed = 0
      const rm = async (col) => {
        try {
          const r = await db.collection(col).where({ isHistory: true }).remove()
          return (r && r.stats && r.stats.removed) || 0
        } catch (e) {
          return 0
        }
      }
      for (const city of cities) {
        if (cat === 'message' || cat === 'all') {
          removed += await rm(cityTable(COL_MSGS, city))
        }
        if (cat === 'all') {
          for (const base of RECORD_COLS) {
            removed += await rm(cityTable(base, city))
          }
        } else if (cat !== 'message') {
          removed += await rm(recordCol(cat, city))
        }
      }
      if (removed) await touchSyncFlags(null, cities)
      return { ok: true, msg: '已删除历史数据 ' + removed + ' 条' }
    }
    case 'importVenueRecords': {
      // 批量导入 / 更新：数据文件字段 name / latitude / longitude / category（categorie）
      const rows = Array.isArray(event.records) ? event.records : []
      if (!rows.length) return { ok: false, msg: '没有可导入的数据' }
      if (rows.length > 500) return { ok: false, msg: '单次最多导入 500 条，请分批上传' }
      const valid = []
      const skipped = []
      const rowCities = []
      rows.forEach((r, i) => {
        const row = normalizeImportRow(r)
        if (!row) {
          skipped.push(i + 1)
          return
        }
        // 记录归属城市：优先行内 city，其次按坐标匹配最近城市；未知城市跳过
        const rowCity = cityOf(row)
        if (!isKnownCity(rowCity)) {
          skipped.push(i + 1)
          return
        }
        if (!auth.super && !authHasCity(auth, rowCity)) {
          // 城市管理员只能导入自己城市的场地
          skipped.push(i + 1)
          return
        }
        row.city = rowCity
        if (rowCities.indexOf(rowCity) < 0) rowCities.push(rowCity)
        valid.push(row)
      })
      if (!valid.length) return { ok: false, msg: '文件中没有当前管理城市的有效记录' }
      let imported = 0
      let existing = 0
      let addressFilled = 0
      const importedChanges = []
      const failed = []
      const seen = {}
      // 经纬度相同视为同一场地：不重复写入；但云端已有记录地址缺失时，用最近 POI 地址补全。
      // 客户端已按 10 条一批调用，这里仍按 10 条并发兜底。
      for (let i = 0; i < valid.length; i += 10) {
        const chunk = valid.slice(i, i + 10)
        const results = await Promise.all(
          chunk.map(async (row) => {
            const key = coordKey(row.latitude, row.longitude)
            if (seen[key]) {
              existing++
              addressFilled += await fillExistingAddresses(row)
              return false
            }
            seen[key] = true
            try {
              if (await coordExists(row.latitude, row.longitude, row.city)) {
                existing++
                addressFilled += await fillExistingAddresses(row)
                return false
              }
              const data = Object.assign({}, row, { updatedAt: Date.now() })
              await db.collection(recordCol(row.category, row.city)).doc(row.id).set({ data })
              return { id: row.id, category: row.category }
            } catch (e) {
              failed.push(row.name)
              return false
            }
          })
        )
        const succeeded = results.filter(Boolean)
        importedChanges.push(...succeeded)
        imported += succeeded.length
      }
      if (importedChanges.length || addressFilled) {
        await touchSyncFlags(addressFilled ? null : { records: importedChanges }, rowCities)
      }
      return {
        ok: true,
        imported,
        skipped: skipped.length + existing,
        existing,
        failed: failed.length,
        addressFilled,
        msg:
          '云端导入完成：成功 ' + imported + ' 条，跳过 ' + (skipped.length + existing) +
          ' 条（经纬度重复 ' + existing + ' 条），失败 ' + failed.length +
          ' 条，补全地址 ' + addressFilled + ' 条'
      }
    }
    case 'dailyStatsReport': {
      return await buildDailyStatsReport(auth, event.city)
    }
    case 'exportDataBackup': {
      return await buildDataBackup(event, auth)
    }
    default:
      return { ok: false, msg: '未知操作：' + action }
  }
}

/** 统一入口：任何未捕获异常都转成结构化失败结果，避免客户端只看到“云函数调用失败” */
exports.main = async (event) => {
  try {
    return await handle(event)
  } catch (e) {
    return { ok: false, msg: '云函数执行异常：' + ((e && (e.message || e.errMsg)) || String(e)) }
  }
}
