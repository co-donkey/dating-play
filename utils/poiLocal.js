/**
 * POI 数据：本地直读写云数据库（不调用 poiSync 云函数）
 *
 * 原流程：客户端 → poiSync 云函数（list / check / upsert）→ 云数据库 poi<code>。
 * 云函数在 3 秒限制下批量写 POI 容易超时。本模块改为：
 *   list     —— 客户端直读 poi<code>（分页并发 20 条），结果写本地 storage 缓存；
 *   check    —— 客户端直读 poi_meta 的更新时间地点戳，本地判断 30km / 3 个月闸门；
 *   upsert   —— 本地整理去重后立即写本地缓存（界面即时可见），待上传队列暂存，
 *               后台分批（每批 20）异步写云数据库 poi<code> + poi_meta + sync_flags。
 *
 * POI 集合映射与云函数 poiSync/cityTable.js 保持一致：所有 POI 基表合并到 poi<code>，
 * 行内 collection 字段区分运动类别。
 */
const { cityCode } = require('../data/venues')

/** 与 poiSync/cityTable.js 的 POI_BASES 完全一致 */
const POI_BASES = [
  'KTV', 'bar', 'swim', 'badminton', 'fit', 'health', 'park',
  'Tablse', 'freeTables',
  'tennis', 'golf', 'billiards', 'cafe', 'tea', 'puke', 'library', 'museum', 'mahjong',
  'training_records', 'custom'
]

const META_COLLECTION = 'poi_meta'
const MAX_DISTANCE_KM = 30
const THREE_MONTHS_MS = 90 * 24 * 60 * 60 * 1000
/** 本地 POI 缓存新鲜期：期内直接复用缓存，不重复读云端 poi_meta（防止反复 onLoad 刷读配额） */
const POI_META_FRESH_MS = 5 * 60 * 1000
/** 客户端单次 get 上限 20 条 */
const READ_PAGE = 20
const READ_CONCURRENCY = 8
/** 后台上传每批写入条数（分批异步 + 批间让出主线程，避免一次性大量写入阻塞） */
const WRITE_BATCH = 10
/** upsert 本地整理每批处理条数 */
const UPSERT_BATCH = 50

/** 让出主线程一次，避免大批量同步 / 合并循环长时间占用 JS 线程 */
function yieldToMain() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 本地缓存 key：poi_rows_<城市名>_<集合基础名> */
function rowsKey(city, base) {
  return 'poi_rows_' + city + '_' + base
}

/** 待上传队列 key：poi_pending_<城市序号>_<集合基础名> */
function pendingKey(code, base) {
  return 'poi_pending_' + code + '_' + base
}

/** 本地同步标识 key：poi_meta_<城市名>_<集合基础名>（保存云端 poi_meta 的 updatedAt 与最大 updatedAt） */
function metaKey(city, base) {
  return 'poi_meta_' + city + '_' + base
}

function isPoiBase(base) {
  return POI_BASES.indexOf(String(base || '')) >= 0
}

/** POI 基表统一落到 poi<code>（与云函数一致）；未知集合按原名 + 序号 */
function poiTable(base, city) {
  return (isPoiBase(base) ? 'poi' : String(base || '')) + cityCode(city)
}

function readStorage(key, fallback) {
  try {
    const v = wx.getStorageSync(key)
    return v === '' || v === undefined || v === null ? fallback : v
  } catch (e) {
    return fallback
  }
}

function writeStorage(key, value) {
  try { wx.setStorageSync(key, value); return true } catch (e) { return false }
}

/** 本地存储用量（KB）与 key 列表 */
function storageInfo() {
  try {
    const info = wx.getStorageInfoSync()
    return {
      currentSize: Number(info.currentSize) || 0,
      limitSize: Number(info.limitSize) || 0,
      keys: info.keys || []
    }
  } catch (e) {
    return { currentSize: 0, limitSize: 0, keys: [] }
  }
}

/** 实际定位城市存储 key（与 index.js 的 LOCATED_CITY_KEY 一致） */
const LOCATED_CITY_KEY = 'located_city'

/** 读取实际定位城市（GPS 反查得到，非手动切换的城市） */
function readLocatedCity() {
  try {
    return String(wx.getStorageSync(LOCATED_CITY_KEY) || '').trim()
  } catch (e) { return '' }
}

/** 计算需保留缓存的城市集合：实际定位城市 + 当前（最近切换）城市 */
function keepCitiesFor(currentCity) {
  const cur = String(currentCity || '').trim()
  const located = readLocatedCity()
  const keep = []
  if (located) keep.push(located)
  if (cur && cur !== located) keep.push(cur)
  return keep
}

/** 清理不在保留集合内的城市 poi_rows_* 缓存，返回清理 key 数 */
function evictPoiRowsExcept(keepCities) {
  const keep = (keepCities || []).map((c) => '_' + c + '_')
  let evicted = 0
  try {
    storageInfo().keys.forEach((k) => {
      if (k.indexOf('poi_rows_') !== 0) return
      if (keep.some((p) => k.indexOf(p) >= 0)) return
      try { wx.removeStorageSync(k); evicted++ } catch (e) { /* 忽略 */ }
    })
  } catch (e) { /* 忽略 */ }
  return evicted
}

/** 剔除缓存里每条 POI 的冗余字段（source/collection/isHistory 恒定或可由缓存 key 推导，fetchLat/Lng/fetchedAt 仅抓取期使用） */
function trimPoiForCache(poi) {
  if (!poi) return poi
  const out = Object.assign({}, poi)
  delete out.source
  delete out.collection
  delete out.isHistory
  delete out.fetchLat
  delete out.fetchLng
  delete out.fetchedAt
  return out
}

/**
 * 写 POI 本地缓存：维持「实际定位城市 + 当前（最近切换）城市」，先清掉不在保留集内的城市缓存再写；
 * 写入失败再清一轮并重试一次。返回 { ok, evicted }。
 */
function writePoiCache(key, value, keepCity) {
  const kept = keepCitiesFor(keepCity)
  let evicted = evictPoiRowsExcept(kept)
  if (writeStorage(key, value)) return { ok: true, evicted }
  evicted += evictPoiRowsExcept(kept)
  const ok = writeStorage(key, value)
  return { ok, evicted }
}

/** 写 POI 行缓存（剔除冗余字段后再写入） */
function writePoiRows(city, base, rows) {
  return writePoiCache(rowsKey(city, base), (rows || []).map(trimPoiForCache), city)
}

function errText(e) {
  return String((e && (e.message || e.errMsg || e.code || e.errCode)) || e || '').trim()
}

function isCollectionNotExist(msg) {
  return /not\s*exist|notexist|不存在|ResourceNotFound|COLLECTION_NOT_EXIST/i.test(String(msg || ''))
}

function db() {
  return wx.cloud.database()
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const a1 = Number(lat1), b1 = Number(lng1), a2 = Number(lat2), b2 = Number(lng2)
  if (![a1, b1, a2, b2].every((n) => isFinite(n))) return 0
  const rad = (d) => (d * Math.PI) / 180
  const R = 6371
  const dLat = rad(a2 - a1)
  const dLng = rad(b2 - b1)
  const s =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(a1)) * Math.cos(rad(a2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2)
  return 2 * R * Math.asin(Math.sqrt(s))
}

function normText(v) {
  return String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, '')
}

/** 两条 POI 是否视为同一个场地：同 id / 同名同址 / 同名且 200 米内 */
function isSamePoi(a, b) {
  if (!a || !b) return false
  const ida = String(a.id || '').trim()
  const idb = String(b.id || '').trim()
  if (ida && idb && ida === idb) return true
  const na = normText(a.name)
  const nb = normText(b.name)
  if (!na || na !== nb) return false
  const aa = normText(a.address)
  const ab = normText(b.address)
  if (aa && ab && aa === ab) return true
  const latA = Number(a.latitude), lngA = Number(a.longitude)
  const latB = Number(b.latitude), lngB = Number(b.longitude)
  if (![latA, lngA, latB, lngB].every((n) => isFinite(n))) return false
  return haversineKm(latA, lngA, latB, lngB) <= 0.2
}

/** 腾讯 POI 行 → 云端统一字段（与 poiSync normalizePoi 一致） */
function normalizePoi(row, now, base, city) {
  if (!row || !row.id) return null
  const name = String(row.name || '').trim()
  const lat = Number(row.latitude)
  const lng = Number(row.longitude)
  if (!name || !isFinite(lat) || !isFinite(lng)) return null
  const recordCategory =
    String(row.recordCategory || '').trim() ||
    (base === 'freeTables' ? 'free' : 'training')
  return {
    id: String(row.id),
    name,
    address: String(row.address || '').trim(),
    latitude: lat,
    longitude: lng,
    phone: String(row.phone || '').trim(),
    businessHours: String(row.businessHours || '').trim(),
    category: recordCategory,
    city: String(city || row.city || '').trim() || '北京',
    poiCategory: String(row.category || '').trim(),
    keyword: String(row.keyword || '').trim(),
    collection: String(base || '').trim(),
    fetchLat: Number(row.fetchLat) || 0,
    fetchLng: Number(row.fetchLng) || 0,
    fetchedAt: Number(row.fetchedAt) || now,
    source: 'tencent_poi',
    isHistory: false,
    updatedAt: now
  }
}

/** 本地缓存写入（按 id 合并，保留 createdAt） */
function mergeRowsToCache(city, base, rows) {
  const key = rowsKey(city, base)
  const old = readStorage(key, [])
  const map = {}
  ;(Array.isArray(old) ? old : []).forEach((r) => {
    if (r && r.id) map[String(r.id)] = r
  })
  ;(rows || []).forEach((r) => {
    if (!r || !r.id) return
    const id = String(r.id)
    map[id] = Object.assign({}, map[id] || {}, r, { createdAt: (map[id] && map[id].createdAt) || r.createdAt || Date.now() })
  })
  const list = Object.keys(map).map((id) => map[id])
  writePoiRows(city, base, list)
  return list
}

/** 客户端分页读取：先并发拉第一页判断总数，再并发补齐，避免串行 20 条×N 轮 */
async function fetchAllOfBase(collection, base) {
  const where = { isHistory: db().command.neq(true) }
  if (isPoiBase(base)) where.collection = base
  const first = await db().collection(collection).where(where).limit(READ_PAGE).get()
  const rows = (first && first.data) || []
  const out = rows.slice()
  if (rows.length < READ_PAGE) return out
  // 第一页已满：并发拉取后续页（skip 20/40/...），最多 40 页兜底
  const offsets = []
  for (let skip = READ_PAGE; skip < READ_PAGE * 40; skip += READ_PAGE) offsets.push(skip)
  const pages = []
  for (let i = 0; i < offsets.length; i += READ_CONCURRENCY) {
    const chunk = offsets.slice(i, i + READ_CONCURRENCY)
    const got = await Promise.all(chunk.map((skip) =>
      db().collection(collection).where(where).skip(skip).limit(READ_PAGE).get().catch(() => null)))
    let short = false
    got.forEach((res) => {
      const list = (res && res.data) || []
      for (let j = 0; j < list.length; j++) out.push(list[j])
      if (list.length < READ_PAGE) short = true
    })
    if (short) break
    // 分页多轮并发时让出主线程，避免连续大量请求 / 合并阻塞界面
    await yieldToMain()
  }
  // 按 id 去重（带前缀 / 不带前缀的历史文档都可能命中）
  const seen = {}
  return out.filter((r) => {
    if (!r || !r.id) return false
    const id = String(r.id)
    if (seen[id]) return false
    seen[id] = true
    return true
  })
}

/** 读取云端 POI 同步标识（poi_meta 文档）：直读失败返回 null（不调用云函数） */
async function readCloudMeta(base, city) {
  const code = cityCode(city)
  const metaDoc = String(base) + code
  try {
    const res = await db().collection(META_COLLECTION).doc(metaDoc).get()
    const data = (res && res.data) || null
    if (data) return data
  } catch (e) { /* 权限不足 / 文档不存在 */ }
  return null
}

/** 取行集合中最大的 updatedAt（用于增量拉取起点） */
function getMaxUpdatedAt(rows) {
  let max = 0
  ;(rows || []).forEach((r) => {
    const t = Number(r && r.updatedAt) || 0
    if (t > max) max = t
  })
  return max
}

/** 保存本地 POI 同步标识（云端 meta 的 updatedAt/fetchedAt + 本地最大 updatedAt + 行数） */
function saveLocalMeta(city, base, cloudMeta, rows) {
  const stamp = Number(cloudMeta && (cloudMeta.updatedAt || cloudMeta.fetchedAt)) || Date.now()
  writeStorage(metaKey(city, base), {
    stamp,
    maxUpdatedAt: getMaxUpdatedAt(rows),
    count: (rows || []).length,
    cloudCount: Number(cloudMeta && cloudMeta.count) || 0,
    at: Date.now()
  })
}

/** 增量读取：只拉 updatedAt 大于本地最大 updatedAt 的行（分页并发，与全量读取一致） */
async function fetchIncremental(collection, base, since) {
  const _ = db().command
  const where = { isHistory: _.neq(true), updatedAt: _.gt(Number(since) || 0) }
  if (isPoiBase(base)) where.collection = base
  const first = await db().collection(collection).where(where).limit(READ_PAGE).get()
  const rows = (first && first.data) || []
  const out = rows.slice()
  if (rows.length < READ_PAGE) return out
  const offsets = []
  for (let skip = READ_PAGE; skip < READ_PAGE * 40; skip += READ_PAGE) offsets.push(skip)
  for (let i = 0; i < offsets.length; i += READ_CONCURRENCY) {
    const chunk = offsets.slice(i, i + READ_CONCURRENCY)
    const got = await Promise.all(chunk.map((skip) =>
      db().collection(collection).where(where).skip(skip).limit(READ_PAGE).get().catch(() => null)))
    let short = false
    got.forEach((res) => {
      const list = (res && res.data) || []
      for (let j = 0; j < list.length; j++) out.push(list[j])
      if (list.length < READ_PAGE) short = true
    })
    if (short) break
    await yieldToMain()
  }
  const seen = {}
  return out.filter((r) => {
    if (!r || !r.id) return false
    const id = String(r.id)
    if (seen[id]) return false
    seen[id] = true
    return true
  })
}

/**
 * 读取 POI：
 *   1. 本地有缓存且未强制刷新时，先读云端 poi_meta 同步标识：
 *      - 标识未变 → 直接返回本地缓存，不请求 POI 列表；
 *      - 标识变化 → 按 updatedAt 增量拉取并合并进缓存；数量对不上时回退全量校准；
 *   2. 本地无缓存 / 强制刷新 / 标识不可用 → 全量直读 poi<code>；直读失败或为空时保留本地缓存。
 * 任何情况下本地有缓存都不返回空，避免启动后场馆列表空白；全程不调用云函数。
 */
async function listPois(base, city, opts) {
  const options = opts || {}
  const name = String(city || '').trim() || '北京'
  const collection = poiTable(base, name)
  const cached = readStorage(rowsKey(name, base), [])
  const cachedList = Array.isArray(cached) ? cached : []
  const localMeta = readStorage(metaKey(name, base), null)

  // 本地 reset 后云端尚未追平：这段时间直接用本地缓存，避免把旧云端数据重新合并回来
  if (!options.force && cachedList.length && localMeta && localMeta.pendingReset) {
    return { ok: true, list: cachedList, cached: true, pendingReset: true }
  }

  // 本地缓存刚校验过（5 分钟内）：直接复用，不再读云端 poi_meta 文档。
  // 页面 onLoad / 开发者工具热重载会反复调用 listPois，每次读 meta 甚至分页全表属于无效查找，
  // 是读配额被刷爆的来源之一；超过新鲜期后仍按云端 stamp 走增量。
  if (!options.force && cachedList.length && localMeta && !localMeta.pendingReset &&
      Number(localMeta.at) && Date.now() - Number(localMeta.at) < POI_META_FRESH_MS) {
    return { ok: true, list: cachedList, cached: true }
  }

  // ① 优先本地缓存：检测到同步标识变化才同步云端，且只做增量
  if (!options.force && cachedList.length) {
    const cloudMeta = await readCloudMeta(base, name)
    if (cloudMeta) {
      const cloudStamp = Number(cloudMeta.updatedAt || cloudMeta.fetchedAt || 0)
      const localStamp = Number(localMeta && localMeta.stamp) || 0
      if (cloudStamp && cloudStamp === localStamp) {
        return { ok: true, list: cachedList, cached: true }
      }
      const since = Number(localMeta && localMeta.maxUpdatedAt) || getMaxUpdatedAt(cachedList)
      if (since > 0) {
        let delta = []
        try {
          delta = await fetchIncremental(collection, base, since)
        } catch (e) {
          delta = []
        }
        const mergedMap = {}
        cachedList.forEach((r) => {
          if (r && r.id) mergedMap[String(r.id)] = r
        })
        delta.forEach((r) => {
          if (!r || !r.id) return
          const id = String(r.id)
          mergedMap[id] = Object.assign({}, mergedMap[id] || {}, r)
        })
        const merged = Object.keys(mergedMap).map((id) => mergedMap[id])
        const cloudCount = Number(cloudMeta.count) || 0
        const countOk = !cloudCount || merged.length === cloudCount
        if (delta.length > 0 && countOk) {
          writePoiRows(name, base, merged)
          saveLocalMeta(name, base, cloudMeta, merged)
          return { ok: true, list: merged, cached: false, incremental: true }
        }
        // 增量无结果或数量对不上（可能是删除 / 旧数据无 updatedAt）→ 继续全量校准
      }
    }
  }

  // ② 全量读取：客户端直读 poi<code>（不调用云函数兜底）
  let rows = null
  let directErr = ''
  try {
    rows = await fetchAllOfBase(collection, base)
  } catch (e) {
    directErr = errText(e)
    if (isCollectionNotExist(directErr)) rows = []
    else rows = null
  }
  if (!rows || !rows.length) {
    // 云端 meta 明确 count=0（如超管清空数据表）：清掉本地缓存，返回空列表
    if (cachedList.length) {
      const clearedMeta = await readCloudMeta(base, name)
      if (!directErr && clearedMeta && Number(clearedMeta.count) === 0) {
        writeStorage(rowsKey(name, base), [])
        writeStorage(metaKey(name, base), {
          stamp: Number(clearedMeta.updatedAt || clearedMeta.fetchedAt || 0),
          maxUpdatedAt: Number(clearedMeta.updatedAt || 0),
          count: 0,
          cloudCount: 0,
          at: Date.now()
        })
        return { ok: true, list: [], cached: false, cleared: true }
      }
      // 直读失败 / 未知原因空：本地有缓存先返回缓存，避免列表空白
      return { ok: true, list: cachedList, cached: true, msg: directErr }
    }
    if (directErr) return { ok: false, msg: '读取云端 POI 失败：' + directErr, list: [] }
    return { ok: true, list: [], cached: false }
  }
  const merged = mergeRowsToCache(name, base, rows)
  const cloudMeta = await readCloudMeta(base, name)
  saveLocalMeta(name, base, cloudMeta, merged)
  return { ok: true, list: rows, cached: false }
}

/** 检查是否需要联网检索：直接读 poi_meta + 本地缓存行数 */
async function checkPoiSync(base, location, city) {
  const name = String(city || '').trim() || '北京'
  const code = cityCode(name)
  const collection = poiTable(base, name)
  const metaDoc = String(base) + code
  const loc = location || {}
  const lat = Number(loc.latitude) || 0
  const lng = Number(loc.longitude) || 0
  let meta = null
  try {
    const res = await db().collection(META_COLLECTION).doc(metaDoc).get()
    meta = (res && res.data) || null
  } catch (e) {
    meta = null
  }
  const cached = readStorage(rowsKey(name, base), [])
  const total = Array.isArray(cached) ? cached.length : 0
  if (!meta || !meta.fetchedAt || !total) {
    return {
      ok: true,
      needSync: true,
      reason: !total ? '本地暂无 POI 数据' : '首次同步',
      meta
    }
  }
  const distance = haversineKm(meta.latitude, meta.longitude, lat, lng)
  const stale = Date.now() - (Number(meta.fetchedAt) || 0) > THREE_MONTHS_MS
  return {
    ok: true,
    needSync: distance > MAX_DISTANCE_KM || stale,
    reason: distance > MAX_DISTANCE_KM
      ? '位置变化超过 ' + MAX_DISTANCE_KM + ' 公里'
      : (stale ? '距上次更新超过 3 个月' : '数据仍有效'),
    meta
  }
}

/**
 * 抬 POI 同步版本：写到独立的 sync_flags/poi 文档（不触碰 sync_flags/db），
 * 避免记录同步 syncAll 把 POI 更新误判为 scope=full 而做全量拉取。
 * 带城市标记（city / code）：客户端判断 POI 是否变化以本城市的 poi_meta updatedAt 标识为准，
 * 此文档仅作辅助通知，非同城不触发同步。
 */
async function bumpSyncRev(code, city) {
  try {
    const _ = db().command
    const cityName = String(city || '').trim() || '北京'
    const cityNum = String(code || '').trim() || cityCode(cityName)
    const data = { city: cityName, code: cityNum, at: Date.now() }
    try {
      await db().collection('sync_flags').doc('poi').update({ data: Object.assign({ rev: _.inc(1) }, data) })
    } catch (e) {
      await db().collection('sync_flags').doc('poi').set({ data: Object.assign({ rev: 1 }, data) })
    }
  } catch (e) { /* 抬版本失败不影响业务结果 */ }
}

const uploading = {}

/** 异步清空云端 poi<code> 中指定集合的数据（直读直删，不调用云函数）
 * 分页读取改为每轮 4 路并发（原本逐页串行 await），删除仍按 WRITE_BATCH 分批 */
const CLEAR_READ_CONCURRENCY = 4
const CLEAR_READ_PAGE = 100
async function clearPoiCollection(collection, base) {
  const where = { collection: base }
  const ids = []
  let skip = 0
  for (;;) {
    const skips = []
    for (let i = 0; i < CLEAR_READ_CONCURRENCY; i++) skips.push(skip + i * CLEAR_READ_PAGE)
    let got = []
    try {
      got = await Promise.all(skips.map((s) =>
        db().collection(collection).where(where).skip(s).limit(CLEAR_READ_PAGE)
          .field({ _id: true }).get().catch(() => null)))
    } catch (e) {
      if (isCollectionNotExist(errText(e))) return 0
      break
    }
    let short = false
    let anyOk = false
    got.forEach((res) => {
      if (!res) return
      anyOk = true
      const rows = (res && res.data) || []
      rows.forEach((r) => { if (r && r._id) ids.push(String(r._id)) })
      if (rows.length < CLEAR_READ_PAGE) short = true
    })
    if (!anyOk || short) break
    skip += CLEAR_READ_CONCURRENCY * CLEAR_READ_PAGE
    await new Promise((r) => setTimeout(r, 0))
  }
  for (let i = 0; i < ids.length; i += WRITE_BATCH) {
    await Promise.all(ids.slice(i, i + WRITE_BATCH).map((id) =>
      db().collection(collection).doc(id).remove().catch(() => null)))
    await new Promise((r) => setTimeout(r, 0))
  }
  return ids.length
}

/** 后台分批上传一个待上传队列（reset 队列先清空云端旧数据，再写入新数据）。
 *  返回 { ok, uploaded, failed, msg }：写入失败会保留队列并在 pending.lastError 记录原因，供调用方与调试用。 */
async function flushPending(code, base) {
  const key = pendingKey(code, base)
  if (uploading[key]) return uploading[key]
  const task = (async () => {
    const pending = readStorage(key, null)
    if (!pending) return { ok: true, uploaded: 0, failed: 0, msg: '无待上传数据' }
    const records = Array.isArray(pending.records) ? pending.records : []
    const removeIds = Array.isArray(pending.removeIds) ? pending.removeIds : []
    if (!records.length && !pending.clear && !removeIds.length) return { ok: true, uploaded: 0, failed: 0, msg: '无待上传数据' }
    const collection = 'poi' + code
    if (pending.clear && !pending.clearDone) {
      await clearPoiCollection(collection, base)
      pending.clearDone = true
      writeStorage(key, pending)
    }
    if (removeIds.length && !pending.removeDone) {
      await Promise.all(removeIds.map((id) =>
        db().collection(collection).doc(String(base) + '_' + String(id)).remove().catch(() => null)))
      pending.removeDone = true
      writeStorage(key, pending)
      await new Promise((r) => setTimeout(r, 0))
    }
    let cursor = Math.min(Number(pending.uploaded) || 0, records.length)
    let failedWrites = 0
    let lastErr = ''
    while (cursor < records.length) {
      const batch = records.slice(cursor, cursor + WRITE_BATCH)
      const results = await Promise.all(batch.map(async (poi) => {
        const docId = String(base) + '_' + String(poi.id)
        try {
          await db().collection(collection).doc(docId).set({
            data: Object.assign({}, poi, { createdAt: (poi.createdAt && poi.createdAt[docId]) || poi.createdAt || Date.now() })
          })
          return true
        } catch (e) {
          if (!lastErr) lastErr = errText(e)
          return false
        }
      }))
      const okCount = results.filter((ok) => ok).length
      failedWrites += batch.length - okCount
      if (results.some((ok) => !ok)) break // 失败保留队列，下次重试
      cursor += batch.length
      pending.uploaded = cursor
      writeStorage(key, pending)
      await new Promise((r) => setTimeout(r, 0))
    }
    if (cursor >= records.length) {
      const first = records[0] || {}
      const cityName = pending.city || '北京'
      const now = Date.now()
      const metaData = pending.meta || {
        collection,
        base,
        city: cityName,
        latitude: Number(first.fetchLat) || 0,
        longitude: Number(first.fetchLng) || 0,
        fetchedAt: now,
        count: records.length,
        updatedAt: now
      }
      try {
        await db().collection(META_COLLECTION).doc(String(base) + code).set({ data: metaData })
      } catch (e) { /* meta 写入失败不影响 POI 数据 */ }
      // 同步更新本地同步标识：下次启动标识一致即直接用本地缓存，不再拉取
      try {
        const cachedRows = readStorage(rowsKey(cityName, base), [])
        saveLocalMeta(cityName, base, metaData, Array.isArray(cachedRows) ? cachedRows : [])
      } catch (e) { /* 忽略 */ }
      await bumpSyncRev(code, cityName)
      try { wx.removeStorageSync(key) } catch (e) { /* 忽略 */ }
      return { ok: true, uploaded: records.length, failed: 0, msg: '云端已写入' }
    }
    // 有失败：记录错误并保留队列，下次重试
    pending.lastError = lastErr
    pending.lastErrorAt = Date.now()
    writeStorage(key, pending)
    return { ok: false, uploaded: cursor, failed: failedWrites, msg: '云端写入失败：' + lastErr }
  })().catch((e) => {
    return { ok: false, uploaded: 0, failed: 0, msg: '上传异常：' + errText(e) }
  }).then((res) => { uploading[key] = null; return res })
  uploading[key] = task
  return task
}

/**
 * 本地整理 POI → 立即写本地缓存 → 暂存待上传 → 后台异步上传。
 * 返回时云端写入尚未完成，界面可立即刷新本地数据。
 */
async function upsertPois(base, records, city, opts) {
  const options = opts || {}
  const list = Array.isArray(records) ? records : []
  if (!list.length) return { ok: false, msg: '没有可同步的数据' }
  const name = String(city || '').trim() || '北京'
  const code = cityCode(name)
  const now = Date.now()
  const result = { ok: true, created: 0, updated: 0, skipped: 0, failed: 0, msg: '本地已更新，后台上传云端中' }
  const old = readStorage(rowsKey(name, base), [])
  const oldMap = {}
  ;(Array.isArray(old) ? old : []).forEach((r) => {
    if (r && r.id) oldMap[String(r.id)] = r
  })
  // 免费球场与乒乓球馆共用 poi<code> 表：freeTables 与 Tablse 重合的直接丢弃
  const otherKey = base === 'freeTables' ? 'Tablse' : (base === 'Tablse' ? 'freeTables' : '')
  const otherRows = otherKey ? readStorage(rowsKey(name, otherKey), []) : []
  // 预建跨表去重索引（id / 同名），避免数据量大时每条都全表遍历 O(n²)
  const otherById = {}
  const otherByName = {}
  ;(Array.isArray(otherRows) ? otherRows : []).forEach((r) => {
    if (!r) return
    if (r.id) otherById[String(r.id)] = r
    const n = normText(r.name)
    if (!n) return
    if (!otherByName[n]) otherByName[n] = []
    otherByName[n].push(r)
  })
  const isOtherPoi = (poi) => {
    if (!otherRows.length) return false
    if (otherById[String(poi.id)]) return true
    const sameName = otherByName[normText(poi.name)]
    return !!(sameName && sameName.some((r) => isSamePoi(poi, r)))
  }
  const pendingRows = []
  // 大批量 POI 分批整理，批间让出主线程，避免长时间占用 JS 线程
  for (let i = 0; i < list.length; i += UPSERT_BATCH) {
    const chunk = list.slice(i, i + UPSERT_BATCH)
    chunk.forEach((row) => {
      const poi = normalizePoi(row, now, base, name)
      if (!poi) { result.failed++; return }
      if (isOtherPoi(poi)) { result.skipped++; return }
      if (oldMap[poi.id]) result.updated++
      else result.created++
      oldMap[poi.id] = Object.assign({}, poi, { createdAt: (oldMap[poi.id] && oldMap[poi.id].createdAt) || now })
      pendingRows.push(oldMap[poi.id])
    })
    if (i + UPSERT_BATCH < list.length) await yieldToMain()
  }
  const rows = Object.keys(oldMap).map((id) => oldMap[id])
  const cacheRes = writePoiRows(name, base, rows)
  let pendingOk = true
  let pendingEvicted = 0
  if (pendingRows.length) {
    const key = pendingKey(code, base)
    const pending = readStorage(key, { code, base, city: name, records: [], uploaded: 0 })
    const merged = {}
    ;(pending.records || []).slice(pending.uploaded || 0).forEach((r) => { if (r && r.id) merged[r.id] = r })
    pendingRows.forEach((r) => { merged[r.id] = r })
    pending.code = code
    pending.base = base
    pending.city = name
    pending.records = Object.keys(merged).map((id) => merged[id])
    pending.uploaded = 0
    const pendingRes = writePoiCache(key, pending, name)
    pendingOk = pendingRes.ok
    pendingEvicted = pendingRes.evicted || 0
    if (pendingOk) setTimeout(() => { flushPending(code, base) }, 200)
  }
  // 本地缓存 / 待上传队列写入失败：本地空间不足（清理其它城市缓存后仍不够），云端也拿不到数据
  if (!cacheRes.ok || !pendingOk) {
    const info = storageInfo()
    const evicted = (cacheRes.evicted || 0) + pendingEvicted
    result.ok = false
    result.storageFull = true
    result.msg = '本地存储空间不足（已用 ' + info.currentSize + 'KB / 上限 ' + (info.limitSize || 10240) + 'KB' +
      (evicted ? '，已自动清理其它城市 POI 缓存 ' + evicted + ' 个仍不够' : '') +
      '），POI 数据未能保存，云端无法同步'
    return result
  }
  // 管理员更新 POI 时要求等待云端真正写入完成，拿到真实结果而不是「本地已更新」
  if (options.awaitCloud && pendingRows.length) {
    const up = await flushPending(code, base)
    if (up && !up.ok) {
      result.cloudFailed = true
      result.cloudError = up.msg || '云端写入失败'
    } else if (up) {
      result.cloudUploaded = up.uploaded || 0
      result.msg = '云端已写入 ' + result.cloudUploaded + ' 条'
    }
  }
  return result
}

/** venues.json 数据没有 id：按名称 / 地址 / 坐标生成稳定 id（与 utils/poi.js 规则一致） */
function seedPoiId(row) {
  const raw = [
    String((row && row.name) || '').trim(),
    String((row && row.address) || '').trim(),
    row && row.latitude,
    row && row.longitude
  ].join('|')
  let h = 0
  for (let i = 0; i < raw.length; i++) {
    h = ((h << 5) - h + raw.charCodeAt(i)) | 0
  }
  return 'poi-' + Math.abs(h).toString(36) + '-' + String(raw.length)
}

/**
 * 本地重置：用给定数据整表替换本地缓存（不是合并），并暂存待上传队列异步清空 + 写入云端。
 * 界面立即读本地缓存，后续由 flushPending 直读直写云数据库，不调用云函数。
 */
async function resetPoi(base, records, city) {
  const list = Array.isArray(records) ? records : []
  const name = String(city || '').trim() || '北京'
  const code = cityCode(name)
  const now = Date.now()
  const map = {}
  let failed = 0
  list.forEach((row) => {
    const withId = row && row.id ? row : Object.assign({}, row, { id: seedPoiId(row) })
    const poi = normalizePoi(withId, now, base, name)
    if (!poi) { failed++; return }
    map[String(poi.id)] = Object.assign({}, poi, { createdAt: now })
  })
  const rows = Object.keys(map).map((id) => map[id])
  // 整表替换：旧数据不合并进缓存
  writePoiRows(name, base, rows)
  const first = rows[0] || {}
  const meta = {
    collection: poiTable(base, name),
    base,
    city: name,
    latitude: Number(first.fetchLat) || 0,
    longitude: Number(first.fetchLng) || 0,
    fetchedAt: now,
    count: rows.length,
    updatedAt: now
  }
  // 标记 pendingReset：云端追平前 listPois 直接返回本地缓存
  writeStorage(metaKey(name, base), {
    stamp: now,
    maxUpdatedAt: now,
    count: rows.length,
    cloudCount: rows.length,
    at: Date.now(),
    pendingReset: true
  })
  writePoiCache(pendingKey(code, base), {
    code,
    base,
    city: name,
    records: rows,
    uploaded: 0,
    clear: true,
    clearDone: false,
    meta
  }, name)
  setTimeout(() => { flushPending(code, base) }, 200)
  return { ok: true, created: rows.length, failed, msg: '本地已更新，后台更新云端中' }
}

/**
 * 删除指定 POI：本地缓存立即移除，云端通过待上传队列异步删除（不调用云函数）。
 * 若同集合已有待上传写入任务，合并删除任务，避免丢失尚未上传的记录。
 */
async function removePois(base, ids, city) {
  const list = (Array.isArray(ids) ? ids : (ids ? [ids] : []))
    .map((id) => String(id || '').trim())
    .filter(Boolean)
  if (!list.length) return { ok: true, removed: 0 }
  const name = String(city || '').trim() || '北京'
  const code = cityCode(name)
  const key = pendingKey(code, base)
  const rows = readStorage(rowsKey(name, base), [])
  const kept = (Array.isArray(rows) ? rows : []).filter((row) => list.indexOf(String(row && row.id)) < 0)
  const removed = (Array.isArray(rows) ? rows.length : 0) - kept.length
  writePoiRows(name, base, kept)
  const first = kept[0] || {}
  const meta = {
    collection: poiTable(base, name),
    base,
    city: name,
    latitude: Number(first.fetchLat) || 0,
    longitude: Number(first.fetchLng) || 0,
    fetchedAt: Date.now(),
    count: kept.length,
    updatedAt: Date.now()
  }
  writeStorage(metaKey(name, base), {
    stamp: meta.updatedAt,
    maxUpdatedAt: meta.updatedAt,
    count: kept.length,
    cloudCount: kept.length,
    at: Date.now(),
    pendingReset: true
  })
  const old = readStorage(key, null)
  const existingIds = (old && Array.isArray(old.removeIds)) ? old.removeIds : []
  const removeIds = list.concat(existingIds.filter((id) => list.indexOf(id) < 0))
  writeStorage(key, {
    code,
    base,
    city: name,
    records: (old && Array.isArray(old.records)) ? old.records : [],
    uploaded: (old && Number(old.uploaded)) || 0,
    clear: false,
    clearDone: false,
    removeIds,
    removeDone: false,
    meta
  })
  setTimeout(() => { flushPending(code, base) }, 200)
  return { ok: true, removed, msg: '本地已移除，后台更新云端中' }
}

/** 待上传队列概览（调试 / 页面提示用） */
function pendingList() {
  const out = []
  try {
    const keys = wx.getStorageInfoSync().keys || []
    keys.forEach((key) => {
      if (key.indexOf('poi_pending_') !== 0) return
      const p = readStorage(key, null)
      if (!p) return
      out.push({ base: p.base, city: p.city, total: (p.records || []).length, uploaded: p.uploaded || 0 })
    })
  } catch (e) { /* 忽略 */ }
  return out
}

module.exports = {
  listPois,
  checkPoiSync,
  upsertPois,
  resetPoi,
  removePois,
  pendingList,
  flushPending,
  rowsKey,
  poiTable,
  isPoiBase,
  POI_BASES
}
