/**
 * 暖场搭子：纯本地生成 + 暂存缓存 + 异步上传云端数据库
 *
 * 背景：原 assignHotBuddy 走 admin 云函数，读云存储模板 + 分页读场馆池 + 批量写库，
 *       线上 3 秒超时（FUNCTIONS_TIME_LIMIT_EXCEEDED）。本模块改为：
 *   1. 场馆池取 table.allVenues()（已含本地 POI 缓存，启动即加载），不再走云函数；
 *   2. hot.json 模板优先取本机 storage 缓存，其次取本地搭子表，最后用内置模板；
 *   3. 本地同步生成四天搭子，立刻写入 table_buddy storage 供当前端查看；
 *   4. 生成结果暂存 warm_buddy_pending_<code>，由 uploadStaged() 分批异步写云数据库，
 *      上传过程不阻塞界面，失败保留队列可重试；
 *   5. 上传完成后直接更新 sync_flags/city_<code>（带城市标记）通知同城其他端刷新。
 */
const table = require('./table')
const cloudSync = require('./cloud')
const { cityCode } = require('../data/venues')

/** 本地模板缓存候选 key（命中第一个有效值即使用） */
const HOT_TEMPLATE_KEYS = ['warm_hot_template', 'hot.json', 'hot_json', 'backup/hot.json', 'hotTemplate']
/** 上次生成的模板（含四天窗口日期），按城市保存 */
const LAST_KEY_PREFIX = 'warm_buddy_last_'
/** 待上传队列 key，按城市保存 */
const PENDING_KEY_PREFIX = 'warm_buddy_pending_'

/** 运动名 → poi<code> 行内 collection 基础名（与 pages/index 的 SPORT_POI_CONFIG 保持一致） */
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

/** 集合基础名 → 展示用运动名 */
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

const WARM_KEYS = [
  'id11', 'id12', 'id13', 'id21', 'id22', 'id23', 'id31', 'id32', 'id33', 'id41', 'id42', 'id43'
]

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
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

function removeStorage(key) {
  try { wx.removeStorageSync(key) } catch (e) { /* 忽略 */ }
}

/** 北京时间当天日期 YYYY-MM-DD */
function beijingTodayStr(now) {
  const d = new Date((now || Date.now()) + 8 * 3600 * 1000)
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate())
}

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

/** 内置兜底模板：本地无 hot.json 缓存且搭子表为空时使用 */
function defaultTemplate() {
  const names = ['小雪', '阿杰', '安然', '子墨', '安然', '乐天', '小雨', '嘉宁', '晨曦', '一诺', '沐阳', '星河']
  const intros = ['周末一起打球吧', '找个搭子一起运动', '下班后约一场', '运动交友，欢迎加入', '期待遇见同好']
  return names.map((name, i) => ({
    nickname: name,
    gender: i % 2 === 0 ? 'female' : 'male',
    intro: intros[i % intros.length],
    avatar: ''
  }))
}

/**
 * 读取 hot.json 模板：本地缓存 → 本地搭子表 → 内置模板
 * 返回 { parsed, list, source }
 */
function readHotTemplate() {
  for (let i = 0; i < HOT_TEMPLATE_KEYS.length; i++) {
    const raw = readStorage(HOT_TEMPLATE_KEYS[i], '')
    if (!raw) continue
    let parsed = raw
    if (typeof raw === 'string') {
      try { parsed = JSON.parse(raw) } catch (e) { continue }
    }
    const list = extractHotList(parsed)
    if (list && list.length) return { parsed, list, source: HOT_TEMPLATE_KEYS[i] }
  }
  // 本地搭子表（云端同步下来的 fromHot 记录 / 用户搭子）作为模板
  const stored = readStorage('table_buddy', [])
  if (Array.isArray(stored) && stored.length) {
    const list = stored.slice(0, 40).map((row) => ({
      nickname: pickHotField(row, ['name', 'nickname', '昵称']),
      gender: normalizeGenderText(pickHotField(row, ['gender', '性别', 'sex'])),
      intro: pickHotField(row, ['subtitle', 'intro', '简介', 'desc']),
      avatar: pickHotField(row, ['avatar', '头像'])
    })).filter((row) => row.nickname)
    if (list.length) return { parsed: { list }, list, source: 'table_buddy' }
  }
  const list = defaultTemplate()
  return { parsed: { list }, list, source: 'builtin' }
}

/** 读取某城市上次生成的四天窗口（从上次模板里带 day11/day41 的记录取） */
function readLastWindow(code) {
  const last = readStorage(LAST_KEY_PREFIX + code, null)
  if (!last) return null
  const list = extractHotList(last.parsed || last)
  if (!list) return null
  for (let i = 0; i < list.length; i++) {
    const o = list[i]
    if (!o || typeof o !== 'object') continue
    if (!isFinite(parseDateStr(o.day11)) || !isFinite(parseDateStr(o.day41))) continue
    const start = dateStrOf(parseDateStr(o.day11))
    const end = dateStrOf(parseDateStr(o.day41))
    if (end >= start) return { start, end }
  }
  return null
}

/** 所选运动 → 去重的 collection 基础名列表 */
function sportBases(sports) {
  const out = []
  ;(sports || []).forEach((s) => {
    const key = String(s || '').trim()
    const lower = key.toLowerCase()
    const base = SPORT_COLLECTION_MAP[lower === 'k歌' ? 'K歌' : key] || SPORT_COLLECTION_MAP[key] || ''
    if (base && out.indexOf(base) < 0) out.push(base)
  })
  return out
}

/**
 * 从本地缓存读场馆池：table.allVenues() 已合并本地表 + 启动加载的 POI 缓存。
 * 返回 { venueMap: { key: venue }, missingBases: [] }
 */
function readVenuePool(sports, city) {
  const bases = sportBases(sports)
  const venueMap = {}
  const seenBases = {}
  const put = (id, base, name, address, latitude, longitude) => {
    const key = base + '_' + id
    if (!id || venueMap[key]) return
    venueMap[key] = {
      key,
      rawId: id,
      base,
      name: String(name || '').trim(),
      address: String(address || '').trim(),
      latitude: Number(latitude) || 0,
      longitude: Number(longitude) || 0
    }
    seenBases[base] = true
  }
  // ① 本地持久缓存：_loadTabPoiVenues / 运动入口加载时写入的 poi_rows_<城市>_<集合>
  bases.forEach((base) => {
    const rows = readStorage('poi_rows_' + city + '_' + base, [])
    if (!Array.isArray(rows)) return
    rows.forEach((row) => {
      if (!row) return
      const loc = row.location || {}
      const id = String(row.id || row._id || '').trim()
      const lat = row.latitude != null ? row.latitude : (row.lat != null ? row.lat : loc.lat)
      const lng = row.longitude != null ? row.longitude : (row.lng != null ? row.lng : loc.lng)
      put(id, base, row.name || row.title, row.address || row.addr, lat, lng)
    })
  })
  // ② 内存中的 POI 场馆（table.setPoiVenues / setSportVenues）兜底
  const all = table.allVenues() || []
  all.forEach((v) => {
    if (!v || !v.id) return
    if (city && v.city && String(v.city).trim() !== city) return
    const base = String(v.poiCollection || v.collection || '').trim()
    if (!base || bases.indexOf(base) < 0) return
    put(String(v.id), base, v.name, v.address, v.latitude, v.longitude)
  })
  return {
    venueMap,
    bases,
    missingBases: bases.filter((b) => !seenBases[b])
  }
}

/** 把生成的搭子记录合并写入本地 table_buddy storage，当前端立即能看到 */
function mergeToLocalBuddy(records) {
  let stored = []
  try { stored = wx.getStorageSync('table_buddy') } catch (e) { stored = [] }
  const list = Array.isArray(stored) ? stored.slice() : []
  const index = {}
  list.forEach((r, i) => { if (r && r.id) index[r.id] = i })
  records.forEach((rec) => {
    const row = Object.assign({}, rec, { category: 'buddy', cloudSynced: false, fromHot: true })
    if (index[row.id] >= 0) list[index[row.id]] = row
    else { index[row.id] = list.length; list.push(row) }
  })
  try {
    wx.setStorageSync('table_buddy', list)
    table.invalidateCache()
    return true
  } catch (e) {
    return false
  }
}

/**
 * 本地生成并暂存（同步完成，不请求云端）
 * 返回 needConfirm 时调用方弹窗确认后带 confirm:true 重跑
 */
function generateAndStage(payload) {
  const sports = (Array.isArray(payload && payload.sports) ? payload.sports : [])
    .map((s) => String(s || '').trim()).filter(Boolean)
  if (!sports.length) return { ok: false, msg: '请选择运动类别' }
  const cities = (Array.isArray(payload && payload.cities) ? payload.cities : [])
    .map((c) => String(c || '').trim()).filter(Boolean)
  if (!cities.length) return { ok: false, msg: '请选择城市' }
  const tpl = readHotTemplate()
  const results = []
  cities.forEach((city) => {
    const code = String(cityCode(city) || '').trim()
    if (!code) {
      results.push({ city, ok: false, msg: '城市序号无效' })
      return
    }
    const lastWin = readLastWindow(code)
    const today = beijingTodayStr()
    let within = false
    let currentDay = 0
    if (lastWin && today >= lastWin.start && today <= lastWin.end) {
      within = true
      currentDay = diffDaysStr(lastWin.start, today) + 1
      if (!payload.confirm) {
        results.push({
          city, ok: true, needConfirm: true, currentDay,
          msg: '已有暖场搭子，今天是第' + currentDay + '天，你确定需要暖场搭子么？'
        })
        return
      }
    }
    const pool = readVenuePool(sports, city)
    const venueIds = Object.keys(pool.venueMap)
    if (!venueIds.length) {
      results.push({
        city, ok: false,
        msg: '本地缓存暂无「' + city + '」所选运动的场馆数据（缺少集合：' + pool.missingBases.join('、') + '）'
      })
      return
    }
    let startDate = today
    if (lastWin) {
      const after = addDaysStr(lastWin.end, 1)
      if (after && after > today) startDate = after
    }
    const dayDates = []
    for (let d = 1; d <= 4; d++) dayDates.push(addDaysStr(startDate, d - 1))
    const poolKeys = venueIds.slice()
    const shuffle = () => {
      for (let i = poolKeys.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        const tmp = poolKeys[i]
        poolKeys[i] = poolKeys[j]
        poolKeys[j] = tmp
      }
    }
    const oldList = extractHotList(readStorage(LAST_KEY_PREFIX + code, null) || {}) || []
    const canRotate = !!(within && oldList.some((o) => o && typeof o === 'object' && (o.id11 || o.id21 || o.id31 || o.id41)))
    const rotateOffset = canRotate ? (currentDay - 1) : 0
    const list = tpl.list.map((row) => Object.assign({}, row))
    list.forEach((obj, idx) => {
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
          if (pos >= poolKeys.length) { shuffle(); pos = 0 }
          obj[key] = poolKeys[pos++]
        }
      }
    })
    const now = Date.now()
    const records = []
    list.forEach((obj, idx) => {
      const name = pickHotField(obj, ['nickname', '昵称', 'nick', 'name']) || '搭子'
      const gender = normalizeGenderText(pickHotField(obj, ['gender', '性别', 'sex']))
      const intro = pickHotField(obj, ['intro', '简介', 'subtitle', 'desc'])
      const avatar = pickHotField(obj, ['avatar', '头像'])
      for (let d = 1; d <= 4; d++) {
        const dateStr = dayDates[d - 1]
        const meetTs = meetTsOfDate(dateStr)
        for (let s = 1; s <= 3; s++) {
          const prefixed = String(obj['id' + d + s] || '')
          const venue = pool.venueMap[prefixed] || null
          if (!venue) continue
          records.push({
            id: 'warm-' + code + '-' + startDate.replace(/-/g, '') + '-' + (idx + 1) + '-' + d + s,
            category: 'buddy',
            price: '',
            gender,
            avatar,
            voice: '',
            voiceDuration: 0,
            video: '',
            videoThumb: '',
            name,
            subtitle: intro,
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
            cloudSynced: false,
            isHistory: false
          })
        }
      }
    })
    const parsed = { list }
    const pending = {
      token: code + '_' + now.toString(36),
      city, code, sports, bases: pool.bases,
      records, parsed, dayDates, startDate,
      templateSource: tpl.source,
      pool: venueIds.length,
      createdAt: now,
      uploaded: 0
    }
    writeStorage(PENDING_KEY_PREFIX + code, pending)
    writeStorage(LAST_KEY_PREFIX + code, parsed)
    mergeToLocalBuddy(records)
    results.push({
      city, ok: true, needConfirm: false,
      token: pending.token,
      updated: list.length,
      records: records.length,
      pool: venueIds.length,
      file: 'backup/hot-' + city + '.json',
      startDate,
      endDate: dayDates[3],
      days: dayDates,
      rotated: canRotate,
      currentDay: within ? currentDay : 0,
      templateSource: tpl.source,
      msg: '本地已生成 ' + records.length + ' 条搭子记录，暂存待上传'
    })
  })
  return { ok: results.some((r) => r.ok), results }
}

/** 待上传队列概览（供页面展示 / 调试） */
function getStagedList() {
  const out = []
  try {
    const keys = wx.getStorageInfoSync().keys || []
    keys.forEach((key) => {
      if (key.indexOf(PENDING_KEY_PREFIX) !== 0) return
      const p = readStorage(key, null)
      if (!p || !Array.isArray(p.records)) return
      out.push({
        city: p.city,
        code: p.code,
        total: p.records.length,
        uploaded: Number(p.uploaded) || 0,
        createdAt: p.createdAt
      })
    })
  } catch (e) { /* 忽略 */ }
  return out
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 更新指定城市的云端同步标志（不经过云函数）：带城市标记，只通知同城其他端刷新 */
async function bumpSyncFlags(city, code) {
  try {
    if (!cloudSync.ready()) return false
    const cityName = String(city || '').trim() || '北京'
    const cityNum = String(code || '').trim() || cityCode(cityName)
    const db = wx.cloud.database()
    const _ = db.command
    const docId = 'city_' + cityNum
    const data = { city: cityName, code: cityNum, at: Date.now(), scope: 'full', changes: null }
    try {
      await db.collection('sync_flags').doc(docId).update({ data: Object.assign({ rev: _.inc(1) }, data) })
    } catch (e) {
      await db.collection('sync_flags').doc(docId).set({ data: Object.assign({ rev: 1 }, data) })
    }
    return true
  } catch (e) {
    return false
  }
}

/**
 * 异步上传暂存队列：每批 10 条，批间让出主线程，不阻塞 UI。
 * onProgress({ city, written, total }) 用于更新加载提示。
 * 上传成功的城市清除 pending；失败保留队列，下次可重试。
 */
async function uploadStaged(onProgress) {
  if (!cloudSync.ready()) return { ok: false, msg: '云开发未配置' }
  const staged = getStagedList()
  if (!staged.length) return { ok: true, uploaded: 0, msg: '无待上传数据' }
  let uploaded = 0
  let failed = 0
  const failedCities = []
  const touchedCities = []
  for (let i = 0; i < staged.length; i++) {
    const info = staged[i]
    const key = PENDING_KEY_PREFIX + info.code
    const pending = readStorage(key, null)
    if (!pending) continue
    const records = pending.records || []
    let cursor = Math.min(Number(pending.uploaded) || 0, records.length)
    const startCursor = cursor
    let cityFailed = false
    while (cursor < records.length) {
      const batch = records.slice(cursor, cursor + 10)
      const results = await Promise.all(batch.map((rec) => cloudSync.pushRecord(rec)))
      const okCount = results.filter(Boolean).length
      if (okCount !== batch.length) {
        cityFailed = true
        failed += batch.length - okCount
        break
      }
      cursor += batch.length
      pending.uploaded = cursor
      writeStorage(key, pending)
      uploaded += okCount
      if (typeof onProgress === 'function') {
        onProgress({ city: info.city, written: cursor, total: records.length })
      }
      await sleep(0)
    }
    if (cursor > startCursor) {
      touchedCities.push({ city: info.city || pending.city, code: info.code || pending.code })
    }
    if (!cityFailed) {
      removeStorage(key)
    } else {
      failedCities.push(info.city)
    }
  }
  // 只抬实际有写入的城市的同步标志（带城市标记，非同城客户端不会触发同步）
  for (const item of touchedCities) {
    await bumpSyncFlags(item.city, item.code)
  }
  return {
    ok: !failed,
    uploaded,
    failed,
    failedCities,
    msg: failed
      ? '本地已生成，云端上传部分失败（' + failedCities.join('、') + '），保留队列下次重试'
      : '本地已生成 ' + uploaded + ' 条并上传云端'
  }
}

module.exports = {
  generateAndStage,
  uploadStaged,
  getStagedList,
  readHotTemplate,
  HOT_TEMPLATE_KEYS,
  PENDING_KEY_PREFIX,
  WARM_KEYS
}
