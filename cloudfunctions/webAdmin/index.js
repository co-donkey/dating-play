/**
 * 云托管管理面板后端：独立于小程序的管理入口。
 * 登录用 admin_config/password（与小程序管理员共用密码），登录后签发短期 token；
 * 后续 list / update / remove / review / backup 均按 token 鉴权。
 */
const cloud = require('wx-server-sdk')
const fs = require('fs')
const crypto = require('crypto')
const AdmZip = require('adm-zip')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const DEFAULT_PWD = '123'
const TOKEN_TTL = 2 * 60 * 60 * 1000
const DEFAULT_CITY = '北京'
const CITY_RADIUS_M = 80000
const { CITY_LIST, normalizeCity, normalizeCities, isKnownCity, cityCode, cityTable, allCityNames } = require('./cityTable')
const CITY_CENTERS = CITY_LIST.map((c) => ({
  name: String(c.name || '').trim(),
  latitude: Number(c.latitude),
  longitude: Number(c.longitude)
}))

function matchCityByPoint(lat, lng) {
  let best = ''
  let bestDistance = Infinity
  const rad = (d) => d * Math.PI / 180
  CITY_CENTERS.forEach((c) => {
    const dLat = rad(Number(c.latitude) - lat)
    const dLng = rad(Number(c.longitude) - lng)
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(rad(lat)) * Math.cos(rad(Number(c.latitude))) * Math.sin(dLng / 2) * Math.sin(dLng / 2)
    const meters = 2 * 6371000 * Math.asin(Math.sqrt(a))
    if (meters < bestDistance) {
      bestDistance = meters
      best = c.name
    }
  })
  return bestDistance <= CITY_RADIUS_M ? best : ''
}

/** 记录城市：优先 city 字段，未写时按坐标匹配（与小程序 / admin 云函数一致） */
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

function cityMatches(auth, row) {
  return !auth || auth.super || cityOf(row) === normalizeCity(auth.city)
}

function filterByCity(auth, rows) {
  return (Array.isArray(rows) ? rows : []).filter((row) => cityMatches(auth, row))
}

function cityDenied(auth) {
  return fail(auth && auth.city ? '无权限：只能管理 ' + auth.city + ' 的数据' : '无权限：请重新登录并绑定管理城市')
}

const COLLECTIONS = {
  buddy: 'buddy_records',
  free: 'freeTables',
  training: 'Tablse',
  users: 'user',
  messages: 'messages',
  reviews: 'venue_supplements',
  details: 'venue_details'
}
/** 城市相关集合（加城市序号后缀）；user 为全局账号表不加后缀 */
const GLOBAL_COLLECTIONS = { user: true }

/** 管理员可管理的城市列表：超管必须指定 city（不做全表遍历） */
function authCities(auth, requested) {
  if (!auth) return []
  if (auth.super) {
    const want = String(requested == null ? '' : requested).trim()
    return want && isKnownCity(want) ? [normalizeCity(want)] : []
  }
  const list = Array.isArray(auth.cities) && auth.cities.length ? auth.cities : [auth.city]
  const out = []
  list.forEach((c) => {
    const name = normalizeCity(c)
    if (isKnownCity(name) && out.indexOf(name) < 0) out.push(name)
  })
  return out.length ? out : [DEFAULT_CITY]
}

/** 超管未选择城市时的返回：给出城市列表供选择 */
function needCity() {
  return { ok: false, needCity: true, cities: allCityNames(), msg: '请选择要操作的城市' }
}

/** 需要按城市分表的全部基础集合名 */
const CITY_TABLE_BASES = [
  'freeTables',
  'Tablse',
  'buddy_records',
  'messages',
  'venue_supplements',
  'venue_details',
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

/** 服务端创建集合（客户端 SDK 无此能力）：已存在返回 exists，失败返回失败原因 */
async function ensureCollection(name) {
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

/** 集合名：base 为业务表名，城市相关表按城市序号分表 */
function colName(base, city) {
  return GLOBAL_COLLECTIONS[base] ? base : cityTable(base, city)
}

/** 按管理员授权城市读取集合（超管只读所选城市分表；user 全局表只读一次） */
async function fetchAllByAuth(auth, base, city) {
  if (GLOBAL_COLLECTIONS[base]) return fetchAll(base)
  const out = []
  const cities = authCities(auth, city)
  for (const c of cities) {
    const rows = await fetchAll(cityTable(base, c))
    rows.forEach((row) => out.push(row))
  }
  return out
}

/** 在管理员授权城市分表中查找单条记录：优先使用 hintCity */
async function findDocInAuth(auth, base, id, hintCity) {
  const cities = []
  const hint = String(hintCity || '').trim()
  if (hint && isKnownCity(hint) && (auth.super || authCities(auth).indexOf(normalizeCity(hint)) >= 0)) {
    cities.push(normalizeCity(hint))
  }
  authCities(auth, hint).forEach((c) => {
    if (cities.indexOf(c) < 0) cities.push(c)
  })
  for (const city of cities) {
    const col = colName(base, city)
    try {
      const res = await db.collection(col).doc(id).get()
      if (res && res.data) return { col, city, data: res.data }
    } catch (e) {
      /* 该城市分表无此文档或集合不存在，继续查下一个 */
    }
  }
  return null
}
const SYNC_CHANGE_LIMIT = 120
const SYNC_CHANGE_KEYS = [
  'records', 'messages', 'supplements', 'details',
  'removedRecords', 'removedMessages', 'removedSupplements', 'removedDetails'
]

/** 把管理面板的分类 / 文档 id 转成小程序可识别的增量变化 */
function syncChangesFor(category, id) {
  if (category === 'buddy' || category === 'free' || category === 'training') {
    return { records: [{ id, category }] }
  }
  if (category === 'messages') return { messages: [id] }
  if (category === 'reviews') return { supplements: [id] }
  if (category === 'details') return { details: [id] }
  return null
}

/**
 * 写入单个城市的同步标志（sync_flags/city_<三位序号>，带城市标记 city/code）；
 * 客户端只读取并认可当前城市（登录 / 设置城市）的标志，非同城不触发同步。
 */
async function writeCitySyncFlag(city, changes) {
  const cityName = normalizeCity(city)
  const cityNum = cityCode(cityName)
  const docId = 'city_' + cityNum
  const norm = {}
  if (changes && typeof changes === 'object') {
    SYNC_CHANGE_KEYS.forEach((key) => {
      if (Array.isArray(changes[key]) && changes[key].length) norm[key] = changes[key]
    })
  }
  const hasNorm = Object.keys(norm).length > 0
  const count = hasNorm
    ? SYNC_CHANGE_KEYS.reduce((n, key) => n + ((norm[key] && norm[key].length) || 0), 0)
    : 0
  const incremental = hasNorm && count <= SYNC_CHANGE_LIMIT
  const data = {
    city: cityName,
    code: cityNum,
    at: Date.now(),
    scope: incremental ? 'incremental' : 'full',
    changes: incremental ? norm : null
  }
  try {
    await db.collection('sync_flags').doc(docId).update({
      data: Object.assign({ rev: db.command.inc(1) }, data)
    })
  } catch (e) {
    const errCode = String((e && (e.code || e.errCode)) || '')
    const msg = String((e && (e.message || e.errMsg)) || '')
    if (errCode !== '-502004' && !/not exist|not found|不存在/i.test(msg)) return
    try {
      await db.collection('sync_flags').doc(docId).set({
        data: Object.assign({ rev: 1 }, data)
      })
    } catch (e2) {
      /* 标志写入失败不影响本次业务操作 */
    }
  }
}

/** 云函数直接写业务表后更新远端同步标志（按受影响城市分文档写入） */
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

function fail(msg) {
  return { ok: false, msg: msg || '操作失败' }
}

async function ensureTokenCollection() {
  try {
    await db.createCollection('admin_web_tokens')
  } catch (e) {
    // 已存在时忽略
  }
}

async function getConfig(id) {
  try {
    const res = await db.collection('admin_config').doc(id).get()
    return res.data || null
  } catch (e) {
    return null
  }
}

async function issueToken(cities, isSuper) {
  await ensureTokenCollection()
  const token = crypto.randomBytes(24).toString('hex')
  const list = isSuper ? [] : normalizeCities(cities)
  await db.collection('admin_web_tokens').doc(token).set({
    data: {
      createdAt: Date.now(),
      expireAt: Date.now() + TOKEN_TTL,
      city: isSuper ? '' : normalizeCity(list[0] || DEFAULT_CITY),
      cities: isSuper ? [] : list,
      super: !!isSuper
    }
  })
  return token
}

async function verifyToken(token) {
  if (!token) return null
  try {
    const res = await db.collection('admin_web_tokens').doc(String(token)).get()
    const d = res.data
    if (!d || !(d.expireAt > Date.now())) return null
    const cities = d.super ? [] : normalizeCities(d.cities && d.cities.length ? d.cities : d.city)
    return {
      super: !!d.super,
      city: d.super ? '' : normalizeCity(cities[0] || d.city),
      cities: d.super ? [] : cities
    }
  } catch (e) {
    return null
  }
}

async function fetchAll(collectionName) {
  const out = []
  const PAGE = 100
  try {
    for (let skip = 0; ; skip += PAGE) {
      const res = await db.collection(collectionName).skip(skip).limit(PAGE).get()
      const list = (res && res.data) || []
      out.push(...list)
      if (list.length < PAGE) break
    }
  } catch (e) {
    return out
  }
  return out
}

function collectFileIds(value, set) {
  if (!value) return
  if (typeof value === 'string') {
    if (value.indexOf('cloud://') === 0) set.add(value)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((v) => collectFileIds(v, set))
    return
  }
  if (typeof value === 'object') {
    Object.keys(value).forEach((k) => collectFileIds(value[k], set))
  }
}

function safeName(fileID, index) {
  const m = String(fileID).match(/\.([a-zA-Z0-9]{1,8})(?:\?|$)/)
  const ext = m ? m[1].toLowerCase() : 'bin'
  return ('0000' + index).slice(-4) + '_' + String(fileID).replace(/[^a-zA-Z0-9]/g, '_').slice(-60) + '.' + ext
}

async function buildBackup(auth, city) {
  const data = {}
  for (const key of Object.keys(COLLECTIONS)) {
    data[key] = filterByCity(auth, await fetchAllByAuth(auth, COLLECTIONS[key], city))
  }

  const fileIDs = new Set()
  Object.keys(data).forEach((key) => data[key].forEach((row) => collectFileIds(row, fileIDs)))

  const zip = new AdmZip()
  const media = []
  let index = 0
  for (const fileID of fileIDs) {
    index++
    try {
      const dl = await cloud.downloadFile({ fileID })
      const buf = fs.readFileSync(dl.tempFilePath)
      const fileName = safeName(fileID, index)
      zip.addFile('media/' + fileName, buf)
      media.push({ fileID, fileName, size: buf.length })
    } catch (e) {
      media.push({ fileID, error: (e && (e.message || e.errMsg)) || '下载失败' })
    }
  }

  Object.keys(data).forEach((key) => {
    zip.addFile('data/' + key + '.json', Buffer.from(JSON.stringify(data[key], null, 2)))
  })
  const stamp = Date.now()
  const manifest = {
    createdAt: new Date(stamp).toISOString(),
    source: 'cloud-hostadmin',
    counts: Object.keys(data).reduce((acc, key) => {
      acc[key] = data[key].length
      return acc
    }, {}),
    mediaCount: media.length,
    media
  }
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)))

  const citySeg = (auth && !auth.super) ? normalizeCity(auth.city) : normalizeCity(city)
  const cloudPath = 'backup/' + citySeg + '/web_' + stamp + '.zip'
  const uploaded = await cloud.uploadFile({ cloudPath, fileContent: zip.toBuffer() })
  return { fileID: uploaded.fileID, cloudPath, counts: manifest.counts, mediaCount: media.length }
}

exports.main = async (event) => {
  const action = String((event && event.action) || '')

  if (action === 'login') {
    const pwdDoc = await getConfig('password')
    const pwd = (pwdDoc && pwdDoc.value) || DEFAULT_PWD
    const name = String(event.name || 'admin').trim().toLowerCase()
    const isSuper = !name || name === 'admin'
    let pass = false
    let managedCities = []
    if (isSuper) {
      pass = String(event.password || '') === String(pwd)
    } else {
      const accDoc = await getConfig('accounts')
      const accounts = (accDoc && Array.isArray(accDoc.list)) ? accDoc.list : []
      const acc = accounts.find((a) =>
        a && !a.deleted && !a.isHistory &&
        String(a.name || '').trim().toLowerCase() === name)
      pass = !!acc && String(acc.password || '') === String(event.password || '')
      managedCities = normalizeCities((acc && (acc.cities || acc.city)) || DEFAULT_CITY)
      if (!managedCities.length) managedCities = [DEFAULT_CITY]
    }
    if (!pass) return fail('管理员密码错误')
    const token = await issueToken(managedCities, isSuper)
    return {
      ok: true,
      token,
      city: isSuper ? '' : managedCities[0],
      cities: isSuper ? allCityNames() : managedCities,
      super: isSuper,
      msg: '登录成功'
    }
  }

  const auth = await verifyToken(event && event.token)
  if (!auth) {
    return fail('登录已过期，请重新登录')
  }

  if (action === 'check') {
    return {
      ok: true,
      super: auth.super,
      city: auth.city,
      cities: auth.super ? allCityNames() : authCities(auth)
    }
  }

  if (action === 'cities') {
    return { ok: true, cities: auth.super ? allCityNames() : authCities(auth) }
  }

  // 城市相关操作：超管必须先在 city.json 城市列表中选定一个城市，不再遍历全部分表
  const CITY_ACTIONS = {
    initCityCollections: true,
    list: true,
    update: true,
    remove: true,
    reviewApprove: true,
    reviewReject: true,
    backup: true
  }
  if (CITY_ACTIONS[action] && auth.super && !isKnownCity(event.city)) {
    return needCity()
  }

  if (action === 'initCityCollections') {
    // 超管按所选城市初始化全部城市分表（集合已存在时跳过）
    if (!auth.super) return fail('仅超级管理员可初始化城市分表')
    const city = normalizeCity(event.city)
    if (!isKnownCity(city)) return needCity()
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
      created,
      exists,
      failed,
      msg:
        city + ' 分表初始化完成：新建 ' + created.length +
        ' 个、已存在 ' + exists.length + ' 个、失败 ' + failed.length + ' 个'
    }
  }

  if (action === 'list') {
    const category = String(event.category || '')
    const col = COLLECTIONS[category]
    if (!col) return fail('未知数据分类')
    const keyword = String(event.keyword || '').trim().toLowerCase()
    let items = filterByCity(auth, await fetchAllByAuth(auth, col, event.city))
    if (keyword) items = items.filter((row) => JSON.stringify(row).toLowerCase().indexOf(keyword) >= 0)
    const total = items.length
    const page = Math.max(1, Number(event.page) || 1)
    const pageSize = Math.min(200, Math.max(10, Number(event.pageSize) || 50))
    const start = (page - 1) * pageSize
    return { ok: true, total, page, pageSize, items: items.slice(start, start + pageSize) }
  }

  if (action === 'update' || action === 'remove') {
    const category = String(event.category || '')
    const base = COLLECTIONS[category]
    const id = String(event.id || '').trim()
    if (!base || !id) return fail('缺少分类或记录 id')
    try {
      const found = await findDocInAuth(auth, base, id, event.city)
      if (!found) return fail('记录不存在')
      if (!cityMatches(auth, found.data)) return cityDenied(auth)
      const col = found.col
      const changes = syncChangesFor(category, id)
      if (action === 'remove') {
        await db.collection(col).doc(id).remove()
        if (changes) await touchSyncFlags(changes, [found.city])
        return { ok: true, msg: '已删除' }
      }
      const patch = event.patch && typeof event.patch === 'object' ? Object.assign({}, event.patch) : {}
      delete patch._id
      delete patch._openid
      delete patch.city
      patch.updatedAt = Date.now()
      await db.collection(col).doc(id).update({ data: patch })
      if (changes) await touchSyncFlags(changes, [found.city])
      return { ok: true, msg: '已保存' }
    } catch (e) {
      return fail((e && (e.message || e.errMsg)) || '操作失败')
    }
  }

  if (action === 'reviewApprove' || action === 'reviewReject') {
    const id = String(event.id || '').trim()
    if (!id) return fail('缺少审核记录 id')
    try {
      const found = await findDocInAuth(auth, COLLECTIONS.reviews, id, event.city)
      if (!found) return fail('审核记录不存在')
      const item = found.data
      if (!cityMatches(auth, item)) return cityDenied(auth)
      const reviewCol = found.col
      const reviewCity = found.city
      if (action === 'reviewReject') {
        await db.collection(reviewCol).doc(id).update({
          data: { status: 'rejected', reviewedAt: Date.now() }
        })
        await touchSyncFlags({ supplements: [id] }, [reviewCity])
        return { ok: true, msg: '已驳回' }
      }
      await db.collection(reviewCol).doc(id).update({
        data: { status: 'approved', reviewedAt: Date.now() }
      })
      const changes = { supplements: [id] }
      const idText = String(item.venueId || '')
      const cat = item.category ||
        (idText.indexOf('u-training') === 0 || idText.indexOf('imp-training') === 0 ? 'training' : 'free')
      const patch = {}
      ;['address', 'desc', 'voice', 'voiceDuration', 'images', 'video', 'videoThumb', 'venueCode',
        'venueType', 'courtCount', 'hasFence', 'hasLight', 'hasCourt', 'hasNet',
        'openMode', 'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime'].forEach((k) => {
        if (Object.prototype.hasOwnProperty.call(item, k)) patch[k] = item[k]
      })
      if (Object.keys(patch).length && item.venueId) {
        const venueCity = normalizeCity(item.city || reviewCity)
        const venueCol = colName(COLLECTIONS[cat], venueCity)
        const venue = await db.collection(venueCol).doc(item.venueId).get().catch(() => null)
        if (venue && venue.data && !cityMatches(auth, venue.data)) return cityDenied(auth)
        await db.collection(venueCol).doc(item.venueId).update({
          data: Object.assign(patch, { updatedAt: Date.now() })
        })
        if (cat === 'free' || cat === 'training' || cat === 'buddy') {
          changes.records = [{ id: item.venueId, category: cat }]
        }
      }
      await touchSyncFlags(changes, [reviewCity, normalizeCity(item.city || reviewCity)])
      return { ok: true, msg: '已通过并更新正式记录' }
    } catch (e) {
      return fail((e && (e.message || e.errMsg)) || '审核失败')
    }
  }

  if (action === 'backup') {
    try {
      const result = await buildBackup(auth, event.city)
      return Object.assign({ ok: true, msg: '备份已生成' }, result)
    } catch (e) {
      return fail((e && (e.message || e.errMsg)) || '生成备份失败')
    }
  }

  return fail('未知操作：' + action)
}
