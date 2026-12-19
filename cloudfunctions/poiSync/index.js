/**
 * 云函数 poiSync：通用关键词 POI 云数据库读写。
 * action = list   —— 读取指定集合的有效 POI（按关键词入口地图优先展示）
 * action = check  —— 用本次登录经纬度/时间与云端上次更新时间地点戳比对，决定是否需要联网搜索
 * action = upsert —— 批量更新腾讯位置服务 POI，并写入本次更新时间地点戳
 */
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const COLLECTIONS = [
  'training_records',
  'Tablse',
  'freeTables',
  'badminton',
  'swim',
  'fit',
  'health',
  'KTV',
  'bar',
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
  'custom'
]
const META_COLLECTION = 'poi_meta'
const MAX_UPSERT = 100
const MAX_DISTANCE_KM = 30
const THREE_MONTHS_MS = 90 * 24 * 60 * 60 * 1000
const { normalizeCity, cityCode, isPoiBase, cityTable } = require('./cityTable')

function safeCollection(name) {
  return COLLECTIONS.indexOf(String(name || '')) >= 0 ? String(name) : ''
}

function errText(e) {
  return String((e && (e.message || e.errMsg || e.errCode || e.code)) || e || '').trim()
}

/** 判断错误是否为「集合不存在」 */
function isCollectionNotExist(msg) {
  return /not\s*exist|notexist|不存在|ResourceNotFound|COLLECTION_NOT_EXIST/i.test(String(msg || ''))
}

/** 服务端创建集合（客户端 SDK 无此能力）：先探测已存在（1 次请求），不存在才创建 */
async function ensureCollection(name) {
  if (!name) return 'skipped'
  try {
    await db.collection(name).limit(1).get()
    return 'exists'
  } catch (e) {
    if (!isCollectionNotExist(errText(e))) return 'failed:' + (errText(e) || '读取失败')
  }
  try {
    await db.createCollection(name)
    return 'created'
  } catch (e) {
    // 并发创建时可能已被其他请求创建：再探测一次
    try {
      await db.collection(name).limit(1).get()
      return 'exists'
    } catch (err) {
      return 'failed:' + (errText(e) || '创建失败')
    }
  }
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

function normalizePoi(row, now, baseCollection, city) {
  if (!row || !row.id) return null
  const name = String(row.name || '').trim()
  const lat = Number(row.latitude)
  const lng = Number(row.longitude)
  if (!name || !isFinite(lat) || !isFinite(lng)) return null
  // category 必须是小程序记录分类，否则 _buildList 会按 category 过滤掉；
  // 腾讯自己的类别另存 poiCategory，供地图详情展示。
  // baseCollection 是不带城市序号的基础集合名（如 freeTables / paidTables），
  // 城市序号只体现在实际分表名上（freeTables001 / paidTables001）。
  const recordCategory =
    String(row.recordCategory || '').trim() ||
    (baseCollection === 'freeTables' ? 'free' : 'training')
  return {
    id: String(row.id),
    name,
    address: String(row.address || '').trim(),
    latitude: lat,
    longitude: lng,
    phone: String(row.phone || '').trim(),
    businessHours: String(row.businessHours || '').trim(),
    category: recordCategory,
    city: normalizeCity(city || row.city),
    poiCategory: String(row.category || '').trim(),
    keyword: String(row.keyword || '').trim(),
    collection: String(baseCollection || '').trim(),
    fetchLat: Number(row.fetchLat) || 0,
    fetchLng: Number(row.fetchLng) || 0,
    fetchedAt: Number(row.fetchedAt) || now,
    source: 'tencent_poi',
    isHistory: false,
    updatedAt: now
  }
}

async function listPois(collection, base) {
  const out = []
  const PAGE = 1000
  const where = { isHistory: _.neq(true) }
  // POI 类合并到 poi<code> 一张表：按行内 collection 字段区分运动类别
  if (isPoiBase(base)) where.collection = base
  for (let skip = 0; ; skip += PAGE) {
    const res = await db
      .collection(collection)
      .where(where)
      .skip(skip)
      .limit(PAGE)
      .get()
    const rows = (res && res.data) || []
    out.push(...rows)
    if (rows.length < PAGE) break
  }
  return out
}

/**
 * 全局更新闸门：只有「距上次更新地点超过 30km」或「距上次更新时间超过 3 个月」
 * 才需要重新调用腾讯位置服务。避免每次进入地图都发网络请求。
 */
async function checkNeedSync(collection, base, metaDoc, lat, lng) {
  const now = Date.now()
  let meta = null
  try {
    const res = await db.collection(META_COLLECTION).doc(metaDoc).get()
    meta = (res && res.data) || null
  } catch (e) {
    meta = null
  }
  // 即便时间地点戳有效，集合为空也必须重新拉取，避免 meta 存在但 POI 数据缺失
  let total = 0
  try {
    const where = { isHistory: _.neq(true) }
    if (isPoiBase(base)) where.collection = base
    const counted = await db.collection(collection).where(where).count()
    total = (counted && counted.total) || 0
  } catch (e) {
    total = 0
  }
  if (!meta || !meta.fetchedAt || !total) {
    return {
      needSync: true,
      reason: !total ? '云端暂无 POI 数据' : '首次同步',
      meta
    }
  }
  const distance = haversineKm(meta.latitude, meta.longitude, lat, lng)
  const stale = now - (Number(meta.fetchedAt) || 0) > THREE_MONTHS_MS
  return {
    needSync: distance > MAX_DISTANCE_KM || stale,
    reason: distance > MAX_DISTANCE_KM
      ? '位置变化超过 ' + MAX_DISTANCE_KM + ' 公里'
      : (stale ? '距上次更新超过 3 个月' : '数据仍有效'),
    meta
  }
}

/** 抬 POI 同步版本号：写独立 sync_flags/poi 文档（带城市标记），不触碰 sync_flags/db，避免记录同步被误判为全量 */
async function bumpSyncRev(code, city) {
  const base = { at: Date.now(), city: normalizeCity(city), code: String(code || '') }
  try {
    await db.collection('sync_flags').doc('poi').update({
      data: Object.assign({ rev: _.inc(1) }, base)
    })
  } catch (e) {
    try {
      await db.collection('sync_flags').doc('poi').set({
        data: Object.assign({ rev: 1 }, base)
      })
    } catch (e2) {
      /* 抬版本失败不影响 POI 更新结果 */
    }
  }
}

function normText(v) {
  return String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, '')
}

/**
 * 两条 POI 是否视为同一个场地：同 id、同名同址、或同名且相距 200 米内。
 * 用于「免费乒乓球场（freeTables）」与「乒乓球馆（Tablse）」去重。
 */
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

/** 读取 poi<code> 表内指定集合（collection 字段）的全部有效行 */
async function loadRowsOfBase(col, base) {
  const out = []
  const PAGE = 1000
  try {
    for (let skip = 0; ; skip += PAGE) {
      const res = await col
        .where({ collection: base, isHistory: _.neq(true) })
        .skip(skip)
        .limit(PAGE)
        .get()
      const rows = (res && res.data) || []
      out.push(...rows)
      if (rows.length < PAGE) break
    }
  } catch (e) {
    /* 读取失败按无重合处理 */
  }
  return out
}

/** 删除 poi<code> 表中与给定 POI 重合的指定集合文档（兼容新旧两种 _id，不动其他集合） */
async function removeOverlappingDocs(col, base, poi, targetRows) {
  const ids = {}
  const prefixed = base + '_' + poi.id
  ids[prefixed] = true
  ;(targetRows || []).forEach((row) => {
    if (row && row._id && isSamePoi(poi, row)) ids[String(row._id)] = true
  })
  let removed = 0
  for (const id of Object.keys(ids)) {
    try {
      await col.doc(id).remove()
      removed++
    } catch (e) {
      /* 不存在或删除失败忽略 */
    }
  }
  // 旧 id 方案（_id = poi.id）可能被其他集合占用：确认属于本集合才删
  if (poi.id && !ids[String(poi.id)]) {
    try {
      const res = await col.doc(String(poi.id)).get()
      const doc = (res && res.data) || null
      if (doc && String(doc.collection || '') === base) {
        await col.doc(String(poi.id)).remove()
        removed++
      }
    } catch (e) {
      /* 不存在忽略 */
    }
  }
  return removed
}

/** 批量写入 POI，并更新该集合的「更新时间地点戳」 */
async function upsertPois(collection, base, metaDoc, records, city) {
  const now = Date.now()
  const result = { created: 0, updated: 0, skipped: 0, failed: 0, error: '' }
  const col = db.collection(collection)
  const first = records[0] || {}
  const markError = (e) => {
    if (!result.error) result.error = errText(e)
  }
  // 乒乓球馆（Tablse）与免费乒乓球场（freeTables）共用 poi<code> 表：
  // freeTables 检索结果若与乒乓球馆数据重合，直接丢弃（并清掉已写入的重合旧记录）；
  // Tablse 写入后同样清掉 freeTables 里的重合旧记录，保证两边不重复。
  let tablseRows = []
  let freeRows = []
  if (base === 'freeTables') tablseRows = await loadRowsOfBase(col, 'Tablse')
  else if (base === 'Tablse') freeRows = await loadRowsOfBase(col, 'freeTables')

  const pending = []
  for (let i = 0; i < records.length; i++) {
    const poi = normalizePoi(records[i], now, base, city)
    if (!poi) {
      result.failed++
      markError('POI 字段不完整（缺少 id / 名称 / 经纬度）')
      continue
    }
    if (base === 'freeTables' && tablseRows.some((row) => isSamePoi(poi, row))) {
      // 与乒乓球馆数据重合：直接丢弃这条记录，并清理之前误写入 freeTables 的同名记录
      result.skipped++
      await removeOverlappingDocs(col, 'freeTables', poi, freeRows)
      continue
    }
    if (base === 'Tablse' && freeRows.length) {
      const overlap = freeRows.filter((row) => isSamePoi(poi, row))
      if (overlap.length) await removeOverlappingDocs(col, 'freeTables', poi, overlap)
    }
    pending.push(poi)
  }

  // 一次性批量查询本批记录在云端的已有文档（兼容带前缀 _id 与历史不带前缀 _id），
  // 写入时直接 doc().set()，避免逐条 get + set/update 造成请求过多、超过云函数执行时限
  const existById = {}
  if (pending.length) {
    try {
      const ids = pending.map((p) => p.id)
      for (let i = 0; i < ids.length; i += 100) {
        const idChunk = ids.slice(i, i + 100)
        const found = await col
          .where({ id: _.in(idChunk), collection: base })
          .field({ _id: true, id: true, createdAt: true })
          .limit(1000)
          .get()
        const rows = (found && found.data) || []
        rows.forEach((row) => {
          if (!row || !row._id) return
          const key = String(row.id || '')
          if (!key) return
          // 同 id 存在多条时优先取带集合前缀的文档
          const preferred = base + '_' + key
          if (!existById[key] || String(row._id) === preferred) existById[key] = row
        })
      }
    } catch (e) {
      /* 查询已有文档失败时按新增处理（set 可覆盖同 id 文档，不会报错） */
    }
  }

  for (let i = 0; i < pending.length; i += 10) {
    const chunk = pending.slice(i, i + 10)
    await Promise.all(
      chunk.map(async (poi) => {
        try {
          // 文档 id 必须带集合前缀：同一 POI 会同时出现在多个运动集合（如「乒乓球」Tablse 与
          // 「乒乓球场」freeTables），共用 poi<code> 表时只用 poi.id 会互相覆盖、丢数据
          const exist = existById[poi.id] || null
          const docId = exist && exist._id ? String(exist._id) : (base + '_' + poi.id)
          const createdAt = (exist && exist.createdAt) || now
          await col.doc(docId).set({ data: Object.assign({}, poi, { createdAt }) })
          if (exist) result.updated++
          else result.created++
        } catch (e) {
          result.failed++
          markError(e)
        }
      })
    )
  }
  // 写入全局更新时间地点戳：下一次进入只需比对这一条，不再逐条判断
  try {
    await db.collection(META_COLLECTION).doc(metaDoc).set({
      data: {
        collection,
        base,
        city: normalizeCity(city),
        latitude: Number(first.fetchLat) || 0,
        longitude: Number(first.fetchLng) || 0,
        fetchedAt: now,
        count: records.length,
        updatedAt: now
      }
    })
  } catch (e) {
    result.metaError = errText(e)
  }
  if (result.created + result.updated > 0) await bumpSyncRev(code, city)
  return result
}

exports.main = async (event) => {
  const action = String((event && event.action) || '')
  const base = safeCollection(event && event.collection)
  if (!base) return { ok: false, msg: '不支持的集合：' + String((event && event.collection) || '') }
  const city = normalizeCity(event && event.city)
  // 城市相关集合名 = 原集合名 + 三位城市序号；POI 类统一并到 poi + 三位城市序号（如 fit002 → poi002）
  const collection = cityTable(base, city)
  // poi_meta 文档 id 仍用「基础表名 + 城市序号」（如 fit002），各类 POI 的更新地点戳互不干扰
  const metaDoc = base + cityCode(city)
  try {
    if (action === 'list') {
      // 不主动建表：集合不存在直接返回空列表
      try {
        const list = await listPois(collection, base)
        return { ok: true, list }
      } catch (e) {
        const msg = errText(e)
        if (isCollectionNotExist(msg)) return { ok: true, list: [] }
        return { ok: false, msg: '读取云端 POI 失败：' + msg }
      }
    }
    if (action === 'check') {
      try {
        const check = await checkNeedSync(
          collection,
          base,
          metaDoc,
          Number(event.latitude) || 0,
          Number(event.longitude) || 0
        )
        return Object.assign({ ok: true }, check)
      } catch (e) {
        return { ok: true, needSync: true, reason: '云端暂无数据或读取失败：' + errText(e) }
      }
    }
    if (action === 'upsert') {
      const records = Array.isArray(event.records) ? event.records : []
      if (!records.length) return { ok: false, msg: '没有可更新的 POI 数据' }
      if (records.length > MAX_UPSERT) {
        return { ok: false, msg: '单次最多更新 ' + MAX_UPSERT + ' 条，请分批同步' }
      }
      const colState = await ensureCollection(collection)
      const res = await upsertPois(collection, base, metaDoc, records, city)
      const wrote = res.created + res.updated
      if (res.failed > 0 && wrote === 0) {
        return Object.assign({ ok: false, msg: 'POI 写入云端失败：' + (res.error || colState || '未知错误') }, res)
      }
      return Object.assign({ ok: true }, res)
    }
    return { ok: false, msg: '未知操作：' + action }
  } catch (e) {
    return { ok: false, msg: 'poiSync 执行异常：' + errText(e) }
  }
}
