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
  'paidTables',
  'freeTables',
  'badminton',
  'swim',
  'fit',
  'health',
  'KTV',
  'bar',
  'park',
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
  const PAGE = 100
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

/** 抬 sync_flags 版本号（scope = full），通知所有客户端全量同步拉取新 POI 到本地表 */
async function bumpSyncRev() {
  const base = { at: Date.now(), scope: 'full', changes: null }
  try {
    await db.collection('sync_flags').doc('db').update({
      data: Object.assign({ rev: _.inc(1) }, base)
    })
  } catch (e) {
    try {
      await db.collection('sync_flags').doc('db').set({
        data: Object.assign({ rev: 1 }, base)
      })
    } catch (e2) {
      /* 抬版本失败不影响 POI 更新结果 */
    }
  }
}

/** 批量写入 POI，并更新该集合的「更新时间地点戳」 */
async function upsertPois(collection, base, metaDoc, records, city) {
  const now = Date.now()
  const result = { created: 0, updated: 0, skipped: 0, failed: 0 }
  const col = db.collection(collection)
  const first = records[0] || {}
  for (let i = 0; i < records.length; i += 10) {
    const chunk = records.slice(i, i + 10)
    await Promise.all(
      chunk.map(async (raw) => {
        const poi = normalizePoi(raw, now, base, city)
        if (!poi) {
          result.failed++
          return
        }
        try {
          let exist = null
          try {
            const res = await col.doc(poi.id).get()
            exist = (res && res.data) || null
          } catch (e) {
            exist = null
          }
          if (!exist) {
            await col.doc(poi.id).set({ data: Object.assign({ createdAt: now }, poi) })
            result.created++
          } else {
            await col.doc(poi.id).update({
              data: Object.assign({}, poi, { createdAt: exist.createdAt || now })
            })
            result.updated++
          }
        } catch (e) {
          result.failed++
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
    result.failed++
  }
  if (result.created + result.updated > 0) await bumpSyncRev()
  return result
}

exports.main = async (event) => {
  const action = String((event && event.action) || '')
  console.log('event', event,' ss',action)
  const base = safeCollection(event && event.collection)
  if (!base) return { ok: false, msg: '不支持的集合：' + String((event && event.collection) || '') }
  const city = normalizeCity(event && event.city)
  // 城市相关集合名 = 原集合名 + 三位城市序号；POI 类统一并到 poi + 三位城市序号（如 fit002 → poi002）
  const collection = cityTable(base, city)
  // poi_meta 文档 id 仍用「基础表名 + 城市序号」（如 fit002），各类 POI 的更新地点戳互不干扰
  const metaDoc = base + cityCode(city)
  try {
    if (action === 'list') {
      return { ok: true, list: await listPois(collection, base) }
    }
    if (action === 'check') {
      const check = await checkNeedSync(
        collection,
        base,
        metaDoc,
        Number(event.latitude) || 0,
        Number(event.longitude) || 0
      )
      return Object.assign({ ok: true }, check)
    }
    if (action === 'upsert') {
      const records = Array.isArray(event.records) ? event.records : []
      if (!records.length) return { ok: false, msg: '没有可更新的 POI 数据' }
      if (records.length > MAX_UPSERT) {
        return { ok: false, msg: '单次最多更新 ' + MAX_UPSERT + ' 条，请分批同步' }
      }
      return Object.assign({ ok: true }, await upsertPois(collection, base, metaDoc, records, city))
    }
    return { ok: false, msg: '未知操作：' + action }
  } catch (e) {
    return { ok: false, msg: 'poiSync 执行异常：' + ((e && (e.message || e.errMsg)) || String(e)) }
  }
}
