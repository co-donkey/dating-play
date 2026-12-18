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
 *   createBackup          —— 导出各数据表有效数据为 god.zip 并保存到云端存储（createGodBackup 为同义动作）
 *   dailyStatsReport      —— 根据用户数据生成逐日统计报表，追加写入 dating.log 并同步云端（每日最多一次，缺失日期自动补齐）
 *
 * 除 login 外的所有操作：调用者 openid 必须已在管理员名单中，否则拒绝。
 */
const cloud = require('wx-server-sdk')
/** adm-zip 延迟加载：缺少依赖时只影响 createBackup 动作，不影响其他管理功能 */
function loadAdmZip() {
  try {
    return require('adm-zip')
  } catch (e) {
    throw new Error('云函数缺少 adm-zip 依赖：请在本地生成 god.zip 后手动上传')
  }
}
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
const COL_TRAINING = 'paidTables'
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
  'training_records',
  'custom'
]
/** 每日统计日志：云端文件名 / admin_config 配置文档 id */
const DATING_LOG_NAME = 'dating.log'
const DATING_LOG_DOC = 'dating_log'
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

/** 懒加载管理端 SDK（@cloudbase/manager-node 2.x）：用于删除集合 / 列出云存储目录 */
function getManagerApp() {
  const mod = require('@cloudbase/manager-node')
  const CloudBase = mod && mod.default ? mod.default : mod
  const envId = cloud.getWXContext().ENV || process.env.TENCENTCLOUD_TCB_ENVID || process.env.TCB_ENV || ''
  const options = { envId }
  if (process.env.TENCENTCLOUD_SECRETID && process.env.TENCENTCLOUD_SECRETKEY) {
    options.secretId = process.env.TENCENTCLOUD_SECRETID
    options.secretKey = process.env.TENCENTCLOUD_SECRETKEY
    if (process.env.TENCENTCLOUD_SESSIONTOKEN) options.token = process.env.TENCENTCLOUD_SESSIONTOKEN
  }
  return new CloudBase(options)
}

/** 服务端创建集合（客户端 SDK 无此能力）：已存在返回 exists，失败返回失败原因 */
async function ensureCollection(name) {
  try {
    await db.createCollection(name)
    return 'created'
  } catch (e) {
    // createCollection 对已存在集合会报错：再用一次读探测确认是否真的已存在
    try {
      await db.collection(name).limit(1).get()
      return 'exists'
    } catch (err) {
      return 'failed:' + ((e && (e.message || e.errMsg || e.errCode)) || '创建失败')
    }
  }
}

/**
 * 删除集合：wx-server-sdk 的 db 没有 deleteCollection，改用管理端 SDK 真正删除集合
 * （否则只清空文档、集合仍占用配额）。复用调用方传入的 app，避免重复初始化。
 * 集合不存在返回 missing，删除失败返回 failed 原因。
 */
async function dropCollection(app, name) {
  try {
    const res = await app.database.deleteCollection(name)
    if (res && res.Exists === false) return 'missing'
    return 'deleted'
  } catch (e) {
    // 删除接口报错：探测集合是否还存在，不存在则视为 missing
    try {
      await db.collection(name).limit(1).get()
      return 'failed:' + String((e && (e.message || e.errMsg)) || e || '删除失败')
    } catch (err) {
      return 'missing'
    }
  }
}

/** 列出当前环境全部集合名（分页拉取） */
async function listExistingCollections(app) {
  const names = []
  const limit = 100
  let offset = 0
  for (let guard = 0; guard < 100; guard++) {
    const res = await app.database.listCollections({ MgoOffset: offset, MgoLimit: limit })
    const cols = (res && Array.isArray(res.Collections)) ? res.Collections : []
    cols.forEach((c) => {
      const n = c && c.CollectionName
      if (n) names.push(String(n))
    })
    const total = (res && res.Pager && Number(res.Pager.Total)) || 0
    offset += cols.length
    if (!cols.length || (total && offset >= total)) break
  }
  return names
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

/** 云函数直接写业务表后更新远端同步标志；其他客户端 30 秒内据此增量拉取 */
async function touchSyncFlags(changes) {
  let norm = normalizeSyncChanges(changes)
  // 上一次写入的仍是增量变化时与之合并：连续两次调用（如先标记留言、再标记记录）
  // 否则后一次会覆盖前一次的 changes，其他端增量拉取时就漏掉了留言删除
  if (norm) {
    try {
      const old = await db.collection(COL_SYNC_FLAGS).doc('db').get()
      const prev = (old && old.data) || {}
      if (prev.scope === 'incremental' && prev.changes) {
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
    at: Date.now(),
    scope: incremental ? 'incremental' : 'full',
    changes: incremental ? norm : null
  }
  try {
    await db.collection(COL_SYNC_FLAGS).doc('db').update({
      data: Object.assign({ rev: _.inc(1) }, data)
    })
  } catch (e) {
    const code = String((e && (e.code || e.errCode)) || '')
    const msg = String((e && (e.message || e.errMsg)) || '')
    if (code !== '-502004' && !/not exist|not found|不存在/i.test(msg)) return
    try {
      await db.collection(COL_SYNC_FLAGS).doc('db').set({
        data: Object.assign({ rev: 1 }, data)
      })
    } catch (e2) {
      /* 标志写入失败不影响本次业务操作 */
    }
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

/**
 * god.zip 导出清单：逻辑名称 → 云端基础集合名（实际读取时按城市序号拼后缀，如 fit → fit001）。
 */
const GOD_BACKUP_COLLECTIONS = [
  { name: 'freeTables', base: 'freeTables' },
  { name: 'paidTables', base: 'paidTables' },
  { name: 'ktv', base: 'KTV' },
  { name: 'bar', base: 'bar' },
  { name: 'swim', base: 'swim' },
  { name: 'badminton', base: 'badminton' },
  { name: 'fit', base: 'fit' },
  { name: 'health', base: 'health' },
  { name: 'park', base: 'park' },
  { name: 'buddy_records', base: 'buddy_records' }
]

/** 有效数据判定：与小程序端一致（未标记历史、未过期） */
function isGodBackupValid(row, now) {
  if (!row) return false
  if (row.isHistory === true) return false
  if (row.expireAt && Number(row.expireAt) <= now) return false
  return true
}

/** 生成 god.zip：导出目标城市各分表有效数据并上传到云端 backup/<城市>/god.zip（同名覆盖） */
async function buildGodBackup(auth, requestedCity) {
  const now = Date.now()
  const cities = targetCities(auth, requestedCity)
  if (!cities.length) return needCityResult()
  const reqCity = String(requestedCity == null ? '' : requestedCity).trim()
  const targetCity = auth && !auth.super
    ? normalizeCity(auth.city)
    : (reqCity && isKnownCity(reqCity) ? normalizeCity(reqCity) : '')
  const data = {}
  const counts = {}
  const actualCollections = {}
  const missing = []
  const errors = []

  // 并发读取各城市分表，避免串行分页累计超过云函数 3 秒默认超时
  const fetched = await Promise.all(GOD_BACKUP_COLLECTIONS.map(async (item) => {
    const rows = []
    const used = []
    let readAny = false
    let lastErr = null
    for (const city of cities) {
      const col = cityTable(item.base, city)
      try {
        const got = await fetchAll(col)
        used.push(col)
        readAny = true
        for (const row of got) {
          if (isPoiBase(item.base) && String((row && row.collection) || '') !== item.base) continue
          rows.push(row)
        }
      } catch (e) {
        lastErr = e
      }
    }
    if (!readAny) {
      return {
        item,
        missing: true,
        error: (lastErr && (lastErr.message || lastErr.errMsg)) || '读取失败'
      }
    }
    const valid = filterByCity(auth, rows.filter((row) => isGodBackupValid(row, now)))
    return { item, valid, used: used.length === 1 ? used[0] : used.join(',') }
  }))
  fetched.forEach((r) => {
    if (r.missing) {
      missing.push(r.item.name)
      errors.push({ collection: r.item.name, msg: r.error })
      return
    }
    data[r.item.name] = r.valid
    counts[r.item.name] = r.valid.length
    actualCollections[r.item.name] = r.used
  })

  const zip = new (loadAdmZip())()
  Object.keys(data).forEach((key) => {
    // 导出为标准 JSON 数组（对象之间带英文逗号），紧凑格式减小 zip 体积与上传耗时
    zip.addFile(key + '.json', Buffer.from(JSON.stringify(data[key])))
  })
  const manifest = {
    createdAt: new Date(now).toISOString(),
    source: 'cloud',
    file: 'god.zip',
    filter: 'isHistory !== true && (!expireAt || expireAt > now)',
    collections: GOD_BACKUP_COLLECTIONS.map((item) => item.name),
    actualCollections,
    counts,
    total: Object.keys(counts).reduce((n, key) => n + counts[key], 0),
    missing,
    errors
  }
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest)))

  const buf = zip.toBuffer()
  const cloudPath = targetCity
    ? 'backup/' + targetCity + '/god.zip'
    : 'backup/god.zip'
  const uploaded = await cloud.uploadFile({ cloudPath, fileContent: buf })
  const fileID = uploaded.fileID
  // 记录云端文件信息到 sync_flags/backup（所有用户可读），供小程序首次启动下载 god.zip / hot.zip
  try {
    const s = String(fileID || '')
    const start = s.indexOf('cloud://') === 0 ? 8 : 0
    const slash = s.indexOf('/', start)
    const root = slash > 0 ? s.slice(0, slash + 1) : ''
    let prev = {}
    try {
      const old = await db.collection('sync_flags').doc('backup').get()
      prev = (old && old.data) || {}
    } catch (e) {
      prev = {}
    }
    delete prev._id
    const info = Object.assign({}, prev, {
      root: root || prev.root || '',
      updatedAt: Date.now()
    })
    if (targetCity) {
      const cities = Object.assign({}, prev.cities || {})
      const entry = Object.assign({}, cities[targetCity] || {}, {
        godFileID: fileID,
        godCloudPath: cloudPath,
        godUpdatedAt: Date.now()
      })
      cities[targetCity] = entry
      info.cities = cities
    } else {
      info.godFileID = fileID
      info.godCloudPath = cloudPath
      info.godUpdatedAt = Date.now()
    }
    await db.collection('sync_flags').doc('backup').set({ data: info })
  } catch (e) {
    /* 记录失败不影响 god.zip 已上传的结果 */
  }
  return {
    ok: true,
    fileID,
    cloudPath,
    size: buf.length,
    counts,
    actualCollections,
    total: manifest.total,
    missing,
    errors
  }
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
  await db.collection(COL_CONFIG).doc(logDoc).set({
    data: {
      content,
      lastDate,
      dates,
      fileID,
      cloudPath: logName,
      updatedAt: Date.now()
    }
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
 * 读取 / 探测云端备份 zip（god.zip / hot.zip）的 fileID：
 *   1. 优先取 sync_flags/backup 中记录的文件信息；
 *   2. 记录缺失（如手动上传 zip 到云端存储）时，探测 backup/ 与根目录下的固定文件名，
 *      探测结果写回 sync_flags/backup 供所有客户端直接读取。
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
    godFileID: String(info.godFileID || ''),
    hotFileID: String(info.hotFileID || ''),
    root: String(info.root || ''),
    welcomeFileID: String(info.welcomeFileID || ''),
    welcomeCloudPath: String(info.welcomeCloudPath || ''),
    coverFileID: String(info.coverFileID || ''),
    coverCloudPath: String(info.coverCloudPath || ''),
    coverType: String(info.coverType || ''),
    logoFileIDs: Array.isArray(info.logoFileIDs) ? info.logoFileIDs : [],
    logoCloudPaths: Array.isArray(info.logoCloudPaths) ? info.logoCloudPaths : []
  }
  // 按城市读取启动视频 / 封面 / 轮播 logo / hot.zip / god.zip；
  // 城市配置存在时不回退全局媒体字段，避免不同城市的资源串台。
  const cityKey = String(city || '').trim()
  const cityCfg = cityKey && info.cities && info.cities[cityKey] ? info.cities[cityKey] : null
  if (cityKey && !cityCfg) {
    // 尚未写入该城市的配置：不回退全局媒体，避免读到其他城市资源
    out.godFileID = ''
    out.hotFileID = ''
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
    out.hotFileID = String(cityCfg.hotFileID || '')
    out.hotCloudPath = String(cityCfg.hotCloudPath || '')
    out.godFileID = String(cityCfg.godFileID || '')
    out.godCloudPath = String(cityCfg.godCloudPath || '')
  }
  if (!out.root) out.root = filePrefixOf(out.godFileID) || filePrefixOf(out.hotFileID) || filePrefixOf(out.welcomeFileID) || filePrefixOf(out.coverFileID)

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
  if (out.root && (!out.godFileID || !out.hotFileID)) {
    const candidates = []
    const citySeg = cityKey || ''
    const godPaths = citySeg
      ? ['backup/' + citySeg + '/god.zip']
      : ['backup/god.zip', 'god.zip', 'data/god.zip', 'static/god.zip']
    const hotPaths = citySeg
      ? ['backup/' + citySeg + '/hot.zip']
      : ['backup/hot.zip', 'hot.zip', 'data/hot.zip', 'static/hot.zip']
    if (!out.godFileID) godPaths.forEach((p) => candidates.push(out.root + p))
    if (!out.hotFileID) hotPaths.forEach((p) => candidates.push(out.root + p))
    if (candidates.length) {
      try {
        const res = await cloud.getTempFileURL({ fileList: candidates })
        const list = (res && res.fileList) || []
        list.forEach((item) => {
          if (!item || item.status !== 0 || !item.tempFileURL) return
          const fid = String(item.fileID || '')
          if (!fid) return
          const lower = fid.toLowerCase()
          if (!out.godFileID && /(^|\/)god\.zip$/.test(lower)) out.godFileID = fid
          else if (!out.hotFileID && /(^|\/)hot\.zip$/.test(lower)) out.hotFileID = fid
        })
      } catch (e) {
        /* 探测失败：保持原值 */
      }
    }
  }
  if (probeFileID) {
    try {
      await cloud.deleteFile({ fileList: [probeFileID] })
    } catch (e) {
      /* 忽略探测文件清理失败 */
    }
  }
  // god.zip 不再在云函数中自动生成：由管理员在小程序本地生成后手动上传到云端 backup/<城市>/god.zip，
  // 这里只读取 / 探测已有文件信息，避免每次启动触发云函数打包失败或超时。
  if (!out.root) {
    out.root = filePrefixOf(out.godFileID) || filePrefixOf(out.hotFileID) ||
      filePrefixOf(out.welcomeFileID) || filePrefixOf(out.coverFileID)
  }
  const changed =
    (cityKey && (!cityCfg || (
      out.godFileID !== String(cityCfg.godFileID || '') ||
      out.hotFileID !== String(cityCfg.hotFileID || '')
    ))) ||
    (!cityKey && (
      out.godFileID !== String(info.godFileID || '') ||
      out.hotFileID !== String(info.hotFileID || '')
    )) ||
    (out.root && out.root !== String(info.root || ''))
  if (changed) {
    try {
      const next = Object.assign({}, info, {
        root: out.root || info.root || '',
        updatedAt: Date.now()
      })
      if (cityKey) {
        const cities = Object.assign({}, info.cities || {})
        const entry = Object.assign({}, cities[cityKey] || {}, {
          godFileID: out.godFileID || '',
          godCloudPath: out.godCloudPath || '',
          hotFileID: out.hotFileID || '',
          hotCloudPath: out.hotCloudPath || ''
        })
        cities[cityKey] = entry
        next.cities = cities
      } else {
        next.godFileID = out.godFileID || info.godFileID || ''
        next.hotFileID = out.hotFileID || info.hotFileID || ''
      }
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
    const app = getManagerApp()
    const list = await app.storage.listDirectoryFiles('backup')
    const files = (Array.isArray(list) ? list : [])
      .map((item) => String((item && item.Key) || ''))
      .filter(Boolean)
    return { ok: true, files }
  } catch (e) {
    return { ok: false, files: [], msg: String((e && e.message) || e) }
  }
}

/* ---------------- 数据备份（按所选分类导出 JSON 到云端存储） ---------------- */

const DATA_BACKUP_SPORT_LABELS = {
  paidTables: '乒乓球',
  freeTables: 'free',
  badminton: '羽毛球',
  swim: '游泳',
  fit: '撸铁',
  health: '养生',
  KTV: 'K歌',
  bar: '酒吧',
  park: '跳舞',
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

  // 备份 zip 信息（god.zip / hot.zip 的 fileID）：所有用户首次启动都需要读取
  if (action === 'getBackupInfo') {
    return await getBackupStorageInfo(event.city)
  }

  // backup/ 目录文件列表：供小程序检索 city.json（所有用户首次启动都需要读取）
  if (action === 'listBackupFiles') {
    return await listBackupFiles()
  }

  // 管理员登录：密码校验通过后，把 openid 与「可管理城市 / 超管」绑定（服务端权限域）
  if (action === 'login') {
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
      await db.collection(COL_CONFIG).doc('openids').set({ data: { list } })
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
      try { await db.createCollection(COL_ADMIN_AUTH) } catch (e2) { /* 已存在 */ }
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
      await touchSyncFlags({ records: [{ id, category }] })
      return { ok: true, updated: true }
    } catch (e) {
      return { ok: false, msg: (e && (e.message || e.errMsg)) || '地址回填失败' }
    }
  }

  // 客户端从 god.zip 生成的 hotbuddy 同步到云端搭子分表（任意已初始化云开发的客户端可调用）
  if (action === 'syncHotBuddies') {
    const city = normalizeCity(event.city)
    if (!isKnownCity(city)) return { ok: false, msg: '城市无效' }
    const rows = Array.isArray(event.rows) ? event.rows.slice(0, 100) : []
    if (!rows.length) return { ok: true, synced: 0, failed: 0 }
    const allowed = [
      'id', 'name', 'gender', 'avatar', 'subtitle', 'desc', 'sport', 'locId', 'address',
      'latitude', 'longitude', 'meetAt', 'meetTs', 'expireAt', 'fromHot', 'hotSource',
      'createdAt', 'price', 'images', 'voice', 'voiceDuration', 'video', 'videoThumb', 'loginNick'
    ]
    const col = cityTable(COL_BUDDY, city)
    let synced = 0
    let failed = 0
    for (let i = 0; i < rows.length; i += 10) {
      const chunk = rows.slice(i, i + 10)
      await Promise.all(chunk.map(async (raw) => {
        const id = String((raw && raw.id) || '').trim()
        const lat = Number(raw && raw.latitude)
        const lng = Number(raw && raw.longitude)
        if (!id || !isFinite(lat) || !isFinite(lng)) {
          failed++
          return
        }
        const data = { category: 'buddy', city, cloudSynced: true, updatedAt: Date.now() }
        allowed.forEach((key) => {
          if (raw[key] !== undefined) data[key] = raw[key]
        })
        data.id = id
        data.latitude = lat
        data.longitude = lng
        data.fromHot = true
        try {
          await db.collection(col).doc(id).set({ data })
          synced++
        } catch (e) {
          failed++
        }
      }))
    }
    return { ok: true, city, synced, failed }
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
    createBackup: true,
    createGodBackup: true,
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
      // 管理员上传备份 / 静态资源到云端存储后，登记 fileID 供所有客户端读取
      const godFileID = String(event.godFileID || '').trim()
      const hotFileID = String(event.hotFileID || '').trim()
      const welcomeFileID = String(event.welcomeFileID || '').trim()
      const coverFileID = String(event.coverFileID || '').trim()
      const hasLogoField = Array.isArray(event.logoFileIDs)
      const logoFileIDs = hasLogoField
        ? event.logoFileIDs.map((v) => String(v || '').trim()).filter(Boolean)
        : []
      if (!godFileID && !hotFileID && !welcomeFileID && !coverFileID && !logoFileIDs.length && !hasLogoField) {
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
          filePrefixOf(godFileID) ||
          filePrefixOf(hotFileID) ||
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
        if (godFileID) {
          target.godFileID = godFileID
          target.godCloudPath = String(event.godCloudPath || (citySeg ? 'backup/' + citySeg + '/god.zip' : 'backup/god.zip'))
          target.godUpdatedAt = now
        }
        if (hotFileID) {
          target.hotFileID = hotFileID
          target.hotCloudPath = String(event.hotCloudPath || (citySeg ? 'backup/' + citySeg + '/hot.zip' : 'backup/hot.zip'))
          target.hotUpdatedAt = now
        }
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
        godFileID: resultEntry.godFileID || '',
        hotFileID: resultEntry.hotFileID || '',
        welcomeFileID: resultEntry.welcomeFileID || '',
        coverFileID: resultEntry.coverFileID || '',
        logoFileIDs: resultEntry.logoFileIDs || []
      }
    }
    case 'resetCityCollections': {
      // 超管一键清空数据表：严格两阶段，客户端按城市分批调用
      //   step = 'delete'：只删除旧分表并校验删干净（有残留继续删），绝不建表
      //   step = 'create'：只创建新空表（客户端确保 delete 阶段全部完成后才调用）
      if (!auth.super) return { ok: false, msg: '仅超级管理员可清空数据表' }
      const step = String(event.step || 'delete')
      // 测试模式：只删除一个指定集合，校验是否真的删除成功
      if (step === 'deleteOne') {
        const name = String(event.name || '').trim()
        if (!name) return { ok: false, msg: '缺少要删除的集合名' }
        try {
          const app = getManagerApp()
          const result = await dropCollection(app, name)
          let stillExists = false
          try {
            const existing = await listExistingCollections(app)
            stillExists = existing.indexOf(name) >= 0
          } catch (e2) {
            return {
              ok: false,
              name,
              msg: '删除 ' + name + ' 返回 ' + result + '，但校验失败：' +
                String((e2 && (e2.message || e2.errMsg)) || e2)
            }
          }
          return {
            ok: !stillExists,
            name,
            deletedCount: result === 'deleted' ? 1 : 0,
            result,
            msg: stillExists
              ? '删除 ' + name + ' 失败：' + result
              : (result === 'missing' ? name + ' 本来就不存在' : '删除 ' + name + ' 成功')
          }
        } catch (e) {
          return { ok: false, name, msg: '删除 ' + name + ' 异常：' + String((e && (e.message || e.errMsg)) || e) }
        }
      }
      const codes = (Array.isArray(event.codes) ? event.codes : [])
        .map((c) => padCode(c))
        .filter(Boolean)
      if (!codes.length) return { ok: false, msg: '缺少要重建的城市代码列表' }
      if (codes.length > 3) return { ok: false, msg: '单次最多处理 3 个城市，请分批调用' }
      const targets = []
      const dropTargets = []
      const seenTarget = {}
      const seenDrop = {}
      const addTarget = (name) => {
        if (!name || seenTarget[name]) return
        seenTarget[name] = true
        targets.push(name)
      }
      const addDrop = (name) => {
        if (!name || seenDrop[name]) return
        seenDrop[name] = true
        dropTargets.push(name)
      }
      // 旧的无后缀数据表（freeTables / messages / KTV 等）：仅首批传 dropLegacy 时删除
      if (event.dropLegacy === true) {
        CITY_TABLE_BASES.forEach((base) => addDrop(base))
      }
      codes.forEach((code) => {
        const city = cityNameOfCode(code)
        if (!city) return
        // POI 类多表已合并到 poi<code>，去重后每城市 7 张分表
        CITY_TABLE_BASES.forEach((base) => {
          const col = cityTable(base, city)
          addTarget(col)
          addDrop(col)
        })
        // 只删不建：旧版每类运动单独分表的 POI 集合（如 fit001 / KTV001）
        POI_BASES.forEach((base) => addDrop(base + padCode(code)))
        addDrop('ktv' + padCode(code))
      })
      if (!targets.length) return { ok: false, msg: '城市代码无效' }

      if (step === 'create') {
        // 阶段二：严格顺序逐个创建空表（不并发）
        const created = []
        const exists = []
        const failed = []
        for (let i = 0; i < targets.length; i++) {
          const col = targets[i]
          const result = await ensureCollection(col)
          if (result === 'created') created.push(col)
          else if (result === 'exists') exists.push(col)
          else failed.push({ name: col, msg: String(result).replace(/^failed:/, '') })
        }
        if (created.length) await touchSyncFlags()
        return {
          ok: failed.length === 0,
          codes,
          step,
          createdCount: created.length,
          existsCount: exists.length,
          failed,
          msg: '城市 ' + codes.join(',') + ' 建表：新建 ' + created.length + ' 个、已存在 ' + exists.length +
            ' 个、失败 ' + failed.length + ' 个' +
            (failed.length ? '（' + failed[0].name + '：' + failed[0].msg + '）' : '')
        }
      }

      // 阶段一：删除旧表并校验删干净；仍有残留则继续删。
      // 同一阶段内复用同一个管理端实例并发删除（云函数默认 3 秒超时，逐张串行会超时）
      const app = getManagerApp()
      const deleted = []
      let pending = dropTargets.slice()
      let lastErr = ''
      for (let attempt = 0; attempt < 4 && pending.length; attempt++) {
        const size = 20
        for (let i = 0; i < pending.length; i += size) {
          const chunk = pending.slice(i, i + size)
          const results = await Promise.all(chunk.map(async (name) => ({
            name,
            result: await dropCollection(app, name)
          })))
          results.forEach((r) => {
            if (r.result === 'deleted') {
              if (deleted.indexOf(r.name) < 0) deleted.push(r.name)
            } else if (r.result === 'missing') {
              /* 本来就不存在 */
            } else {
              lastErr = r.name + '：' + String(r.result).replace(/^failed:/, '')
            }
          })
        }
        let existing = null
        try {
          existing = await listExistingCollections(app)
          if (!existing.length) {
            existing = null
            lastErr = lastErr || '获取集合列表为空，无法确认删除结果'
          }
        } catch (e) {
          lastErr = lastErr || ('获取集合列表失败：' + String((e && (e.message || e.errMsg)) || e))
        }
        if (existing) {
          const existSet = {}
          existing.forEach((n) => { existSet[n] = true })
          pending = dropTargets.filter((n) => existSet[n])
        }
      }
      const remaining = pending.slice()
      return {
        ok: remaining.length === 0,
        codes,
        step: 'delete',
        deletedCount: deleted.length,
        remaining,
        msg: '城市 ' + codes.join(',') + ' 删表：删除 ' + deleted.length + ' 个' +
          (remaining.length
            ? '、仍有残留 ' + remaining.length + ' 个（' + remaining.slice(0, 5).join(',') + '）'
            : '、已删干净') +
          (remaining.length && lastErr ? '；' + lastErr : '')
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
    case 'createBackup':
    case 'createGodBackup': {
      try {
        return await buildGodBackup(auth, event.city)
      } catch (e) {
        return { ok: false, msg: (e && (e.message || e.errMsg)) || '生成 god.zip 失败' }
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
        await touchSyncFlags({ records: [{ id, category }] })
        return { ok: true, updated: true, venueCode }
      } catch (e) {
        return { ok: false, msg: (e && (e.message || e.errMsg)) || '正式记录写入失败' }
      }
    }
    case 'setPassword': {
      if (!auth.super) return cityDenied(auth)
      const pwd = String(event.password || '').trim()
      if (!pwd) return { ok: false, msg: '密码不能为空' }
      await db.collection(COL_CONFIG).doc('password').set({ data: { value: pwd } })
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
      await db.collection(COL_CONFIG).doc('accounts').set({ data: { list } })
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
      await db.collection(COL_CONFIG).doc('accounts').set({ data: { list } })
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
      await touchSyncFlags({ records: [{ id: event.id, category: cat }] })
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
      await touchSyncFlags({ messages: [event.id] })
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
      if (msgIds.length) await touchSyncFlags({ messages: msgIds })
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
      if (users || records || msgs) await touchSyncFlags()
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
      if (users || records || msgs) await touchSyncFlags()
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
      if (recordUpdated || msgUpdated) await touchSyncFlags()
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
      if (removed) await touchSyncFlags()
      return { ok: true, msg: '已删除历史数据 ' + removed + ' 条' }
    }
    case 'importVenueRecords': {
      // 批量导入 / 更新：数据文件字段 name / latitude / longitude / category（categorie）
      const rows = Array.isArray(event.records) ? event.records : []
      if (!rows.length) return { ok: false, msg: '没有可导入的数据' }
      if (rows.length > 500) return { ok: false, msg: '单次最多导入 500 条，请分批上传' }
      const valid = []
      const skipped = []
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
        await touchSyncFlags(addressFilled ? null : { records: importedChanges })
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
