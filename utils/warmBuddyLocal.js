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
/** 待上传队列 meta key，按城市保存（只存索引/游标，不存记录本身） */
const PENDING_KEY_PREFIX = 'warm_buddy_pending_'
/** 待上传记录分片 key：warm_buddy_chunk_<code>_<序号> */
const CHUNK_KEY_PREFIX = 'warm_buddy_chunk_'
/**
 * 本次生成的暖场记录 id 清单 key：warm_buddy_ids_<code>。
 * 只存 id 字符串数组（3396 条约 150KB，远低于单 key 1MB），上传成功后不清，
 * 供「删除搭子」直接使用，避免再分页查询云端把 170 轮 get 循环跑一遍。
 */
const IDS_KEY_PREFIX = 'warm_buddy_ids_'
/**
 * 单片记录条数。
 * 微信小程序 wx.setStorageSync 单个 key 上限 1MB，总上限 10MB；
 * 一次生成常有 3000+ 条记录（JSON 约 1.3~1.6MB），整包写一个 key 必然抛异常，
 * 导致「暂存写入失败、回读为空、云端上传队列为 0」。故按片拆分，每片约 60~90KB。
 */
const CHUNK_SIZE = 200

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
  try { wx.setStorageSync(key, value); return true } catch (e) {
    // 常见原因：单个 key 超过 1MB / 本地缓存总配额 10MB 已满
    console.error('[暖场搭子] storage 写入失败', key, (e && (e.errMsg || e.message)) || e)
    return false
  }
}

function removeStorage(key) {
  try { wx.removeStorageSync(key) } catch (e) { /* 忽略 */ }
}

/** 清理某城市所有暂存分片（重新生成前 / 上传成功后调用，避免残留占配额） */
function clearStagedChunks(code) {
  try {
    const prefix = CHUNK_KEY_PREFIX + String(code || '') + '_'
    const keys = wx.getStorageInfoSync().keys || []
    keys.forEach((k) => { if (k.indexOf(prefix) === 0) removeStorage(k) })
  } catch (e) { /* 忽略 */ }
}

/** 按 meta.chunks 顺序读回全部待上传记录 */
function readStagedRecords(meta) {
  const chunks = (meta && Array.isArray(meta.chunks)) ? meta.chunks : []
  let out = []
  for (let i = 0; i < chunks.length; i++) {
    const arr = readStorage(chunks[i], null)
    if (Array.isArray(arr)) out = out.concat(arr)
  }
  return out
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

/** 解析 "HH:mm" / "HH点mm" / "19点" / "19:00-21:00" 等文本中的开始时间，返回 "HH:mm" 或 '' */
function parseTimeStr(v) {
  const s = String(v == null ? '' : v).trim()
  if (!s) return ''
  const m = s.match(/(\d{1,2})\s*[:：点]\s*(\d{1,2})?|(\d{1,2})\s*时/)
  if (!m) return ''
  const h = parseInt(m[1] || m[3], 10)
  const mi = m[2] != null ? parseInt(m[2], 10) : 0
  if (!(h >= 0 && h < 24) || !(mi >= 0 && mi < 60)) return ''
  return pad2(h) + ':' + pad2(mi)
}

function meetTsOfDate(dateStr, timeStr) {
  const t = parseDateStr(dateStr)
  if (!isFinite(t)) return 0
  const time = parseTimeStr(timeStr) || '19:00'
  const m = time.match(/^(\d{2}):(\d{2})$/)
  const h = m ? parseInt(m[1], 10) : 19
  const mi = m ? parseInt(m[2], 10) : 0
  return t + ((h - 8) * 3600 + mi * 60) * 1000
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

/**
 * 从模板行提取第 d 天第 s 场的约会开始时间（"HH:mm"）。
 * 兼容字段：time11~time43 / 时间11~时间43 / 时段11~时段43，
 * 以及 day 字段内嵌时间（如 "2026-12-20 19:30"）；读不到返回 ''。
 */
function slotTimeOf(obj, d, s) {
  if (!obj || typeof obj !== 'object') return ''
  const keys = ['time' + d + s, 'Time' + d + s, '时间' + d + s, '时段' + d + s]
  for (let i = 0; i < keys.length; i++) {
    const t = parseTimeStr(obj[keys[i]])
    if (t) return t
  }
  return parseTimeStr(obj['day' + d + s])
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

/** 云端暖场模板候选路径：城市文件优先，其次通用 backup/hot.json */
function hotCloudPaths(city) {
  const name = String(city || '').trim()
  const out = []
  if (name) out.push('backup/hot-' + name + '.json')
  out.push('backup/hot.json')
  return out
}

/** 直连云存储下载文本（与 cityCatalog 相同方式，不经过云函数） */
function downloadCloudText(fileID) {
  return new Promise((resolve) => {
    try {
      wx.cloud.downloadFile({
        fileID,
        success: (res) => {
          const path = res && res.tempFilePath
          if (!path) { resolve(''); return }
          try { resolve(String(wx.getFileSystemManager().readFileSync(path, 'utf8') || '')) }
          catch (e) { resolve('') }
        },
        fail: () => resolve('')
      })
    } catch (e) { resolve('') }
  })
}

/** 校验本地某个候选缓存 key 是否有有效模板列表，返回 key 或 '' */
function validTemplateCacheKey() {
  for (let i = 0; i < HOT_TEMPLATE_KEYS.length; i++) {
    const raw = readStorage(HOT_TEMPLATE_KEYS[i], '')
    if (!raw) continue
    let parsed = raw
    if (typeof raw === 'string') {
      try { parsed = JSON.parse(raw) } catch (e) { continue }
    }
    const list = extractHotList(parsed)
    if (list && list.length) return HOT_TEMPLATE_KEYS[i]
  }
  return ''
}

/**
 * 确保本地有真实暖场模板：本地缓存缺失时，直连云存储下载
 * backup/hot-<城市>.json（其次 backup/hot.json），解析有效后写入 warm_hot_template 缓存。
 * 返回命中的缓存 key（成功）或 ''（失败，生成时会继续走内置模板）。
 */
async function ensureHotTemplate(city) {
  const cachedKey = validTemplateCacheKey()
  if (cachedKey) return cachedKey
  if (!cloudSync.ready() || typeof wx.cloud.downloadFile !== 'function') return ''
  let root = ''
  try {
    const backupInfo = require('./backupInfo')
    if (backupInfo && typeof backupInfo.getCloudRoot === 'function') {
      root = (await backupInfo.getCloudRoot().catch(() => '')) || ''
    }
  } catch (e) { root = '' }
  if (!root) return ''
  const rootDir = /\/$/.test(root) ? root : root + '/'
  const paths = hotCloudPaths(city)
  for (let i = 0; i < paths.length; i++) {
    const text = await downloadCloudText(rootDir + paths[i])
    if (!text) continue
    let parsed = null
    try { parsed = JSON.parse(text) } catch (e) { continue }
    const list = extractHotList(parsed)
    if (!list || !list.length) continue
    writeStorage(HOT_TEMPLATE_KEYS[0], parsed)
    return HOT_TEMPLATE_KEYS[0]
  }
  return ''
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

/** 所选运动 → 去重的 collection 基础名列表；乒乓球同时包含乒乓球馆(Tablse)和乒乓球场(freeTables) */
function sportBases(sports) {
  const out = []
  ;(sports || []).forEach((s) => {
    const key = String(s || '').trim()
    const lower = key.toLowerCase()
    const base = SPORT_COLLECTION_MAP[lower === 'k歌' ? 'K歌' : key] || SPORT_COLLECTION_MAP[key] || ''
    if (!base) return
    if (key === '乒乓球' || lower === 'free') {
      ;['Tablse', 'freeTables'].forEach((b) => {
        if (out.indexOf(b) < 0) out.push(b)
      })
      return
    }
    if (out.indexOf(base) < 0) out.push(base)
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

/** 指定城市是否有该运动的场馆数据（用于超级管理员暖场搭子子页置灰不可选项） */
function hasVenueData(sports, city) {
  try {
    const pool = readVenuePool(sports, city)
    return Object.keys(pool.venueMap).length > 0
  } catch (e) {
    return false
  }
}

/** 暖场记录本地缓存保留字段（空值/冗余媒体字段可安全丢弃，展示层均有兜底） */
const WARM_LOCAL_FIELDS = [
  'id', 'category', 'price', 'gender', 'avatar', 'name', 'subtitle', 'sport',
  'locId', 'venueKey', 'address', 'latitude', 'longitude', 'city',
  'createdAt', 'updatedAt', 'meetAt', 'meetTs', 'expireAt',
  'fromHot', 'hotSource', 'warmDay', 'warmSlot', 'cloudSynced', 'isHistory'
]

function slimWarmRow(row) {
  const out = {}
  WARM_LOCAL_FIELDS.forEach((k) => {
    const v = row[k]
    if (v !== '' && v !== null && v !== undefined) out[k] = v
  })
  return out
}

/**
 * 把生成的搭子记录合并写入本地 table_buddy storage，当前端立即能看到。
 * 注意：wx.setStorageSync 单 key 上限 1MB，3000+ 条暖场记录会写入失败（原来静默 return false）。
 * 这里分三级兜底：完整写入 → 精简字段写入 → 二分截断到能存下的最大条数，
 * 并明确打日志，完整数据始终以云端上传队列为准。
 */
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
    return { ok: true, kept: list.length, total: list.length, mode: 'full' }
  } catch (e) {
    console.error('[暖场搭子] table_buddy 完整写入失败（单 key 超 1MB 或配额满）',
      (e && (e.errMsg || e.message)) || e, '条数=', list.length)
  }
  // 精简字段后重试
  const others = list.filter((r) => !r || r.fromHot !== true)
  const warm = list.filter((r) => r && r.fromHot === true).map(slimWarmRow)
  try {
    wx.setStorageSync('table_buddy', others.concat(warm))
    table.invalidateCache()
    console.warn('[暖场搭子] table_buddy 精简字段后写入成功，条数=', others.length + warm.length)
    return { ok: true, kept: others.length + warm.length, total: list.length, mode: 'slim' }
  } catch (e) { /* 继续截断 */ }
  // 二分找最大可存条数；最后一次失败不会覆盖上一次成功写入的内容
  let lo = 0
  let hi = warm.length
  let kept = 0
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    try {
      wx.setStorageSync('table_buddy', others.concat(warm.slice(0, mid)))
      kept = mid
      lo = mid
    } catch (e) {
      hi = mid - 1
    }
  }
  if (kept > 0) {
    table.invalidateCache()
    console.warn('[暖场搭子] table_buddy 本地仅缓存 ' + kept + '/' + warm.length +
      ' 条暖场记录（storage 上限），完整数据以云端为准')
    return { ok: true, kept: others.length + kept, total: list.length, mode: 'truncated' }
  }
  console.error('[暖场搭子] table_buddy 写入彻底失败，本地缓存不可用；云端上传不受影响')
  return { ok: false, kept: 0, total: list.length, mode: 'failed' }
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
    const today = beijingTodayStr()
    const pool = readVenuePool(sports, city)
    const venueIds = Object.keys(pool.venueMap)
    if (!venueIds.length) {
      results.push({
        city, ok: false,
        msg: '本地缓存暂无「' + city + '」所选运动的场馆数据（缺少集合：' + pool.missingBases.join('、') + '）'
      })
      return
    }
    const startDate = today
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
    const list = tpl.list.map((row) => Object.assign({}, row))
    list.forEach((obj) => {
      for (let d = 1; d <= 4; d++) {
        for (let s = 1; s <= 3; s++) {
          // 模板的 day11~day43 存的是场次时间（如 "19:00"），先用独立字段保存，
          // 再把 day 字段写成日期（供窗口日期记录），避免时间被日期覆盖丢失。
          const t = parseTimeStr(obj['day' + d + s])
          if (t) obj['time' + d + s] = t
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
        for (let s = 1; s <= 3; s++) {
          const prefixed = String(obj['id' + d + s] || '')
          const venue = pool.venueMap[prefixed] || null
          if (!venue) continue
          // 约会时间取模板中该场次的时间字段，缺省回退 19:00
          const timeStr = slotTimeOf(obj, d, s) || '19:00'
          const meetTs = meetTsOfDate(dateStr, timeStr)
          records.push({
            // 去重主键：以「实际场次日期」而非「本次生成起始日」参与 id，
            // 使前后两次生成的四天窗口重叠时，同一天同一搭子同场次产生相同 id，
            // 本地 mergeToLocalBuddy 按 id 覆盖、云端 pushRecord 按 doc(id) 覆盖，从而自动去重。
            id: 'warm-' + code + '-' + dateStr.replace(/-/g, '') + '-' + (idx + 1) + '-' + d + s,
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
            meetAt: dateStr + ' ' + timeStr,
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
    // 暂存队列：记录按片写入独立 key，meta 只存索引与游标（小对象）。
    // 不能把 records 整包塞进一个 key——单 key 1MB 上限会直接写入失败。
    clearStagedChunks(code)
    // 重新生成后旧的「删除断点」作废：暖场 id 按同一规则生成，续删旧断点会误删新数据
    removeStorage(DEL_PENDING_KEY_PREFIX + code)
    const meta = {
      token: code + '_' + now.toString(36),
      city, code, sports, bases: pool.bases,
      dayDates, startDate,
      templateSource: tpl.source,
      pool: venueIds.length,
      createdAt: now,
      total: records.length,
      uploaded: 0,
      chunks: []
    }
    let writeOk = true
    for (let i = 0; i < records.length; i += CHUNK_SIZE) {
      const chunkKey = CHUNK_KEY_PREFIX + code + '_' + Math.floor(i / CHUNK_SIZE)
      if (!writeStorage(chunkKey, records.slice(i, i + CHUNK_SIZE))) {
        writeOk = false
        console.error('[暖场搭子] 分片写入失败，已写入片数=', meta.chunks.length, '目标片=', chunkKey)
        break
      }
      meta.chunks.push(chunkKey)
    }
    if (writeOk) writeOk = writeStorage(PENDING_KEY_PREFIX + code, meta)
    // 持久保存 id 清单：上传成功后分片会被清掉，删除时靠它直接定位云端文档
    const idsOk = writeStorage(IDS_KEY_PREFIX + code, records.map((r) => r.id))
    if (!idsOk) console.warn('[暖场搭子] id 清单写入失败，删除时将回退分页查询', code)
    // 写入后立即回读自证：meta 存在且分片数/总数对得上才算成功
    const verify = readStorage(PENDING_KEY_PREFIX + code, null)
    const verifyOk = !!(verify && Array.isArray(verify.chunks) && verify.chunks.length &&
      Number(verify.total) === records.length && readStagedRecords(verify).length === records.length)
    console.log('[暖场搭子] 暂存队列写入', code,
      'ok=', writeOk, '回读=', verifyOk,
      'records=', records.length, 'chunks=', meta.chunks.length)
    if (!writeOk || !verifyOk) {
      console.error('[暖场搭子] 暂存队列写入失败（分片或 meta 异常）', code)
      clearStagedChunks(code)
      removeStorage(PENDING_KEY_PREFIX + code)
    }
    const local = mergeToLocalBuddy(records) || {}
    results.push({
      city, ok: true,
      code,
      writeOk: !!writeOk,
      verifyOk: !!verifyOk,
      idsOk: !!idsOk,
      localOk: !!local.ok,
      localKept: Number(local.kept) || 0,
      localTotal: Number(local.total) || 0,
      localMode: local.mode || 'failed',
      chunks: meta.chunks.length,
      token: meta.token,
      updated: list.length,
      records: records.length,
      pool: venueIds.length,
      file: 'backup/hot-' + city + '.json',
      startDate,
      endDate: dayDates[3],
      days: dayDates,
      templateSource: tpl.source,
      msg: '本地已生成 ' + records.length + ' 条搭子记录，分片暂存待上传'
    })
  })
  return { ok: results.some((r) => r.ok), results }
}

/** 清除指定城市的暖场搭子本地数据：table_buddy 中 fromHot 记录 + 暂存队列 + 上次窗口，返回清除条数 */
function clearCityWarmLocal(city) {
  const name = String(city || '').trim()
  const code = String(cityCode(name) || '').trim()
  let removed = 0
  try {
    const stored = wx.getStorageSync('table_buddy')
    if (Array.isArray(stored)) {
      const kept = []
      stored.forEach((row) => {
        const isWarm = !!row && row.fromHot === true
        const matchCity = isWarm && String(row.city || '').trim() === name
        const matchId = isWarm && code && String(row.id || '').indexOf('warm-' + code + '-') === 0
        if (matchCity || matchId) removed++
        else kept.push(row)
      })
      if (removed) {
        wx.setStorageSync('table_buddy', kept)
        table.invalidateCache()
      }
    }
  } catch (e) {
    /* 忽略本地存储读取失败 */
  }
  if (code) {
    removeStorage(PENDING_KEY_PREFIX + code)
    clearStagedChunks(code)
    removeStorage(LAST_KEY_PREFIX + code)
    removeStorage(IDS_KEY_PREFIX + code)
  }
  return removed
}

/** 纯客户端删除参数（不调用云函数） */
const DELETE_PAGE = 20                  // 客户端 get 单次上限
const DELETE_FETCH_CONCURRENCY = 8      // 兜底时并发拉取页数
/**
 * 删除同样受云开发客户端请求计数保护（-405015），速率与上传保持一致（42 条/秒）。
 * 并发 16 + 动态批间隔 16/42≈381ms：轮次压到约 213 批，同时不会撞限流。
 */
const DELETE_RATE_PER_SEC = 42
const DELETE_CONC_START = 16            // 删除初始并发
const DELETE_CONC_MAX = 16              // 删除并发上限（速率才是硬约束，不再盲目升到 32）
const DELETE_CONC_MIN = 8               // 连续失败时降到的下限
const DELETE_BATCH_DELAY = 20           // 每批后让帧（毫秒）
/** 删除断点清单：失败/中断时保存剩余待删 id，下次删除优先续删（幂等，文档不存在算成功） */
const DEL_PENDING_KEY_PREFIX = 'warm_buddy_del_'
/** 每累计 100 条更新一次断点清单，减少 storage 写入 */
const DELETE_PROGRESS_STEP = 100

/** 读取本次生成的暖场 id 清单：删除断点 → 持久清单 → 待上传分片 → 本地表，四级兜底 */
function readWarmIds(code) {
  const resume = readStorage(DEL_PENDING_KEY_PREFIX + code, null)
  if (Array.isArray(resume) && resume.length) {
    console.warn('[暖场搭子] 检测到上次删除残留清单，自动续删', code, resume.length, '个 id')
    return { ids: resume, source: 'ids' }
  }
  const direct = readStorage(IDS_KEY_PREFIX + code, null)
  if (Array.isArray(direct) && direct.length) return { ids: direct, source: 'ids' }
  const meta = readStorage(PENDING_KEY_PREFIX + code, null)
  if (meta && Array.isArray(meta.chunks)) {
    const ids = readStagedRecords(meta).map((r) => r && r.id).filter(Boolean)
    if (ids.length) return { ids, source: 'chunks' }
  }
  const stored = readStorage('table_buddy', [])
  const ids = (Array.isArray(stored) ? stored : [])
    .filter((r) => r && r.fromHot === true && r.id &&
      String(r.id).indexOf('warm-' + code + '-') === 0)
    .map((r) => r.id)
  return { ids, source: ids.length ? 'table' : 'none' }
}

/** 兜底：本地清单缺失时才并发分页查云端取 id（只拉不删，skip 不错位） */
async function fetchWarmIdsFromCloud(db, col) {
  const ids = []
  const seen = {}
  let cloudOk = true
  let skip = 0
  let done = false
  let lastBatchAt = 0
  while (!done) {
    // 分页 get 同样计入云开发请求计数，按 DELETE_RATE_PER_SEC 限速
    if (lastBatchAt) {
      const wait = Math.ceil(DELETE_FETCH_CONCURRENCY / DELETE_RATE_PER_SEC * 1000) - (Date.now() - lastBatchAt)
      if (wait > 0) await sleep(wait)
    }
    lastBatchAt = Date.now()
    const skips = []
    for (let i = 0; i < DELETE_FETCH_CONCURRENCY; i++) skips.push(skip + i * DELETE_PAGE)
    const batches = await Promise.all(skips.map((s) =>
      db.collection(col).where({ fromHot: true }).skip(s).limit(DELETE_PAGE).get()
        .then((r) => (r && r.data) || []).catch(() => null)))
    let failed = false
    batches.forEach((data) => {
      if (data === null) { failed = true; return }
      data.forEach((d) => {
        if (d && d._id && !seen[d._id]) { seen[d._id] = true; ids.push(d._id) }
      })
      if (data.length < DELETE_PAGE) done = true
    })
    if (failed) { cloudOk = false; break }
    skip += DELETE_FETCH_CONCURRENCY * DELETE_PAGE
  }
  return { ids, cloudOk }
}

/** 云端文档已不存在视为删除成功（重复删除 / 部分已删时不误报失败） */
function isDocMissing(e) {
  const s = String((e && (e.errMsg || e.message || e.errCode)) || e)
  return /does not exist|not exist|not found|不存在|-502001/.test(s)
}

function removeErrText(e) {
  return String((e && (e.errMsg || e.message || e.errCode)) || e)
}

/** 返回 {ok, rateLimited, error}：限流错误需整批冷却，不能逐条盲重试 */
async function removeWarmDoc(db, col, id) {
  try {
    await db.collection(col).doc(id).remove()
    return { ok: true, rateLimited: false, error: '' }
  } catch (e) {
    const err = removeErrText(e)
    if (RATE_LIMIT_PATTERN.test(err)) return { ok: false, rateLimited: true, error: err }
    return { ok: isDocMissing(e), rateLimited: false, error: err }
  }
}

/**
 * 限速 + 限流冷却 + 断点清单的并发删除：
 * - 动态批间隔 = conc / DELETE_RATE_PER_SEC，累计速率不超过 42 条/秒，避开 -405015
 * - 命中限流：整批冷却 62s 后原地重发，不推进游标、不逐条盲重试
 * - 每 100 条把剩余 id 落盘，失败/中断后下次删除优先从断点续删（幂等）
 */
async function removeWarmIds(db, col, ids, code) {
  let removed = 0
  let failed = 0
  let cooldowns = 0
  let conc = DELETE_CONC_START
  let peak = conc
  let i = 0
  let lastBatchAt = 0
  let sinceProgress = 0
  const delKey = DEL_PENDING_KEY_PREFIX + code
  writeStorage(delKey, ids) // 开始即落全量清单，防止中途被杀丢断点
  while (i < ids.length) {
    const part = ids.slice(i, i + conc)
    const minGap = Math.ceil(conc / DELETE_RATE_PER_SEC * 1000)
    if (lastBatchAt) {
      const wait = minGap - (Date.now() - lastBatchAt)
      if (wait > 0) await sleep(wait)
    }
    lastBatchAt = Date.now()
    const results = await Promise.all(part.map((id) => removeWarmDoc(db, col, id)))
    if (results.some((r) => r.rateLimited) && cooldowns < RATE_LIMIT_MAX_COOLDOWNS) {
      cooldowns++
      console.warn('[暖场搭子] 删除触发云开发请求频率限制，冷却 ' + (RATE_LIMIT_COOLDOWN / 1000) +
        's 后重试本批（第 ' + cooldowns + ' 次）', i)
      await sleep(RATE_LIMIT_COOLDOWN)
      lastBatchAt = 0
      continue
    }
    const retry = []
    results.forEach((r, j) => { if (r.ok) removed++; else retry.push(part[j]) })
    if (retry.length) {
      const r2 = await Promise.all(retry.map((id) => removeWarmDoc(db, col, id)))
      const still = []
      r2.forEach((r, j) => { if (r.ok) removed++; else still.push(retry[j]) })
      failed += still.length
      conc = Math.max(DELETE_CONC_MIN, Math.floor(conc / 2))
      if (still.length) {
        // 剩余 = 本批未删掉的 + 后面还没处理的，写回断点清单后结束本次
        const rest = still.concat(ids.slice(i + part.length))
        writeStorage(delKey, rest)
        return { removed, failed, peak, cooldowns, remaining: rest.length }
      }
    }
    i += part.length
    if (conc < DELETE_CONC_MAX) conc = Math.min(DELETE_CONC_MAX, conc + 8)
    sinceProgress += part.length
    if (sinceProgress >= DELETE_PROGRESS_STEP || i >= ids.length) {
      writeStorage(delKey, ids.slice(i))
      sinceProgress = 0
    }
    if (i < ids.length) await sleep(DELETE_BATCH_DELAY)
  }
  if (!failed) removeStorage(delKey)
  return { removed, failed, peak, cooldowns, remaining: failed }
}

/** 删除指定城市的暖场搭子：纯客户端，用本地 id 清单直接并发删，不调用云函数 */
async function deleteCityWarm(city) {
  const name = String(city || '').trim()
  const code = String(cityCode(name) || '').trim()
  if (!code) return { ok: false, localRemoved: 0, removed: 0, msg: '城市序号无效' }
  // 先取清单：clearCityWarmLocal 会清掉 id 清单 key
  const known = readWarmIds(code)
  const localRemoved = clearCityWarmLocal(name)
  if (!cloudSync.ready()) {
    return { ok: false, localRemoved, removed: 0, mode: 'none',
      msg: '云端删除未完成（云开发未配置，本地已清除 ' + localRemoved + ' 条）' }
  }
  let ids = known.ids
  let source = known.source
  let cloudOk = true
  let removed = 0
  let failed = 0
  let peak = 0
  let deleteHits = 0
  let remaining = 0
  try {
    const db = wx.cloud.database()
    const col = 'buddy_records' + code
    // 清单缺失才走云端分页查询（正常路径完全跳过 get 循环）
    if (!ids.length) {
      const f = await fetchWarmIdsFromCloud(db, col)
      ids = f.ids
      cloudOk = f.cloudOk
      source = 'cloud'
    }
    if (ids.length) {
      const r = await removeWarmIds(db, col, ids, code)
      removed = r.removed
      failed = r.failed
      peak = r.peak
      deleteHits += r.cooldowns
      remaining = r.remaining
      if (failed) cloudOk = false
    }
    // 一次轻量校验：清单可能不含手动新增/历史残留，有残留才补删一轮
    if (cloudOk) {
      const left = await db.collection(col).where({ fromHot: true }).limit(DELETE_PAGE).get()
      if (((left && left.data) || []).length) {
        const f = await fetchWarmIdsFromCloud(db, col)
        const r2 = await removeWarmIds(db, col, f.ids, code)
        removed += r2.removed
        failed += r2.failed
        deleteHits += r2.cooldowns
        remaining = Math.max(remaining, r2.remaining)
        if (r2.failed || !f.cloudOk) cloudOk = false
      }
    }
  } catch (e) {
    cloudOk = false
    console.error('[暖场搭子] 删除异常', (e && (e.errMsg || e.message)) || e)
  }
  if (cloudOk) await bumpSyncFlags(name, code)
  console.log('[暖场搭子] 删除完成', '清单来源=' + source, 'id数=' + ids.length,
    '删除=' + removed, '失败=' + failed, '峰值并发=' + peak, '限流冷却=' + deleteHits,
    '剩余待删=' + remaining, '本地清除=' + localRemoved)
  return {
    ok: cloudOk,
    localRemoved,
    removed,
    mode: source,
    rateLimitHits: deleteHits,
    remaining,
    msg: cloudOk
      ? '云端删除 ' + removed + ' 条（' + source + ' 清单 ' + ids.length + ' 个 id），本地清除 ' + localRemoved + ' 条'
      : '云端删除未完成（已删 ' + removed + ' 条，失败 ' + failed + ' 条，本地已清除 ' + localRemoved + ' 条）' +
        (remaining ? ('\n剩余 ' + remaining + ' 个 id 已存断点，再点一次删除可续删（不会重复删）') : '') +
        (deleteHits ? ('\n[限流] 自动冷却 ' + deleteHits + ' 次（每次 62s）后继续删除') : '')
  }
}

/** 待上传队列概览（供页面展示 / 调试） */
function getStagedList() {
  const out = []
  try {
    const keys = wx.getStorageInfoSync().keys || []
    const hitKeys = keys.filter((key) => key.indexOf(PENDING_KEY_PREFIX) === 0)
    if (!hitKeys.length) {
      console.warn('[暖场搭子] getStagedList: storage 中没有任何 warm_buddy_pending_ 开头的 key')
    }
    hitKeys.forEach((key) => {
      const p = readStorage(key, null)
      // 新格式：meta + 分片；兼容旧格式（整包 records，正常写不进，仅防御）
      const isMeta = !!(p && Array.isArray(p.chunks))
      const isLegacy = !!(p && Array.isArray(p.records))
      if (!isMeta && !isLegacy) {
        console.warn('[暖场搭子] getStagedList: key 存在但读取/结构异常', key, typeof p)
        return
      }
      out.push({
        city: p.city,
        code: p.code,
        total: isMeta ? (Number(p.total) || 0) : p.records.length,
        uploaded: Number(p.uploaded) || 0,
        createdAt: p.createdAt
      })
    })
  } catch (e) {
    console.error('[暖场搭子] getStagedList 异常', e)
  }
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

/** 批内并发写入条数：与 cloud.pullAll 的 CONCURRENCY=8 一致，避免触发云开发并发限制 */
const UPLOAD_CONCURRENCY = 8
/**
 * 客户端云开发请求速率上限（条/秒）。
 * 微信云开发对单个客户端有请求计数保护，超出报 -405015
 * "exceed max client request count, avoid infinite loop in your code and retry after 60s"。
 * 实测 8 并发不限速时约在 2700 条左右撞墙，故限到 42/s（约 2500 次/分钟）留余量。
 */
const UPLOAD_RATE_PER_SEC = 42
/** 每批最小起始间隔（毫秒）：8 条 / 42 条每秒 ≈ 190ms */
const UPLOAD_MIN_BATCH_MS = Math.ceil(UPLOAD_CONCURRENCY / UPLOAD_RATE_PER_SEC * 1000)
/** 命中 -405015 后的整批冷却时间（平台要求 retry after 60s，留 2s 余量） */
const RATE_LIMIT_COOLDOWN = 62000
/** 最多整批冷却次数，避免极端情况下无限等待（4 × 62s ≈ 4 分钟） */
const RATE_LIMIT_MAX_COOLDOWNS = 4
const RATE_LIMIT_PATTERN = /405015|exceed max client request count|avoid infinite loop/i
/** 进度回调与游标落盘的粒度：每累计 100 条落一次盘（中断最多重传 100 条，doc(id).set 幂等） */
const UPLOAD_PROGRESS_STEP = 100
/** 单条失败重试次数（仅限非限流类错误） */
const UPLOAD_RETRY = 2
/** 每轮落盘后的让帧延迟（毫秒） */
const UPLOAD_BATCH_DELAY = 30

/**
 * 单条上传：普通错误短重试；命中云开发限流立即上报，交由批次层统一冷却后重试，
 * 避免 700+ 条各自盲目重试（既拖长时间又继续消耗请求配额）。
 * 返回 { ok, rateLimited, error }
 */
async function pushRecordWithRetry(rec, retries) {
  let lastErr = ''
  for (let i = 0; i <= retries; i++) {
    try {
      if (await cloudSync.pushRecord(rec)) return { ok: true, rateLimited: false, error: '' }
    } catch (e) {
      lastErr = String((e && (e.errMsg || e.message)) || e)
      console.warn('[暖场搭子] pushRecord 异常', rec && rec.id, lastErr)
    }
    if (!lastErr && typeof cloudSync.getLastPushError === 'function') {
      lastErr = cloudSync.getLastPushError() || ''
    }
    if (RATE_LIMIT_PATTERN.test(lastErr)) {
      return { ok: false, rateLimited: true, error: lastErr }
    }
    if (i < retries) await sleep(60 * (i + 1))
  }
  return { ok: false, rateLimited: false, error: lastErr || '未知错误' }
}

/**
 * 异步上传暂存队列：批内 8 条并发写库、每 100 条落一次游标，
 * 单条失败自动重试且不中断整批，每轮落盘后让出主线程，避免一次性写入量过大导致失败或卡顿。
 * onProgress({ city, written, total }) 用于更新加载提示。
 * 中断（如页面被杀）时游标已落盘，队列保留，下次调用从断点继续。
 */
async function _uploadStagedInner(onProgress, hintCodes) {
  const diag = {
    ready: cloudSync.ready(),
    hintCodes: (Array.isArray(hintCodes) ? hintCodes : []).map((c) => String(c || '')),
    pendingKeys: [],
    staged: []
  }
  try {
    const allKeys = wx.getStorageInfoSync().keys || []
    diag.pendingKeys = allKeys.filter((k) => k.indexOf(PENDING_KEY_PREFIX) === 0)
    diag.chunkKeys = allKeys.filter((k) => k.indexOf(CHUNK_KEY_PREFIX) === 0)
  } catch (e) { diag.pendingKeys = []; diag.chunkKeys = [] }
  console.log('[暖场搭子] uploadStaged 开始', JSON.stringify(diag))
  if (!diag.ready) {
    return { ok: false, uploaded: 0, failed: 0, firstError: '云开发未初始化（ready=false）', diag, msg: '云开发未配置' }
  }
  // 优先用本次生成已知的 code 直读队列，绕开 getStorageInfoSync 扫描可能的异常
  const staged = []
  const seen = {}
  const pushStage = (p) => {
    // 新格式 meta（chunks 索引）/ 兼容旧格式整包 records
    const isMeta = !!(p && Array.isArray(p.chunks))
    const isLegacy = !!(p && Array.isArray(p.records))
    if (!isMeta && !isLegacy) return
    const c = String(p.code || '').trim()
    if (!c || seen[c]) return
    seen[c] = true
    const total = isMeta ? (Number(p.total) || 0) : p.records.length
    staged.push({ city: p.city, code: c, total, uploaded: Number(p.uploaded) || 0, createdAt: p.createdAt })
  }
  diag.hintCodes.forEach((c) => pushStage(readStorage(PENDING_KEY_PREFIX + c, null)))
  getStagedList().forEach((it) => {
    if (!seen[it.code]) { seen[it.code] = true; staged.push(it) }
  })
  diag.staged = staged
  if (!staged.length) {
    return { ok: true, uploaded: 0, failed: 0, firstError: '待上传队列为空（本地 storage 无暂存数据）', diag, msg: '无待上传数据' }
  }
  let uploaded = 0
  let failed = 0
  let firstError = ''
  let rateLimitHits = 0
  const failedCities = []
  const touchedCities = []
  for (let i = 0; i < staged.length; i++) {
    const info = staged[i]
    const key = PENDING_KEY_PREFIX + info.code
    const pending = readStorage(key, null)
    if (!pending) continue
    // 新格式：按 meta.chunks 读回全部分片；旧格式：直接取 records
    const records = Array.isArray(pending.records) ? pending.records : readStagedRecords(pending)
    // meta 在但分片丢失/损坏时，原来会静默走到「成功 0 条、失败 0 条」且无原因。
    // 这里明确报错并清理坏队列，让重新生成可自愈，避免一直卡在空队列。
    const expectTotal = Array.isArray(pending.records) ? pending.records.length : (Number(pending.total) || 0)
    if (!records.length && expectTotal > 0) {
      const why = '暂存分片缺失或损坏（应有 ' + expectTotal + ' 条，实际读到 0 条）'
      console.error('[暖场搭子]', info.city, why, 'code=', info.code)
      failed++
      failedCities.push(info.city)
      if (!firstError) firstError = why + '；请重新生成该城市的暖场搭子'
      removeStorage(key)
      clearStagedChunks(info.code)
      continue
    }
    if (records.length < expectTotal) {
      console.warn('[暖场搭子] 分片不完整', info.city, '应有', expectTotal, '实读', records.length)
    }
    // 优先用 retryFrom（上次失败批起点）。旧版本把失败项的游标也推进了，会留下
    // "游标已到末尾但队列未清"的污染队列，无法定位失败范围，用幂等全量补传自愈
    //（doc(id).set 覆盖写，不产生重复脏数据）。
    let cursor = Math.min(Number(pending.retryFrom !== undefined ? pending.retryFrom : pending.uploaded) || 0, records.length)
    if (cursor >= records.length && Number(pending.uploaded) >= records.length && pending.retryFrom === undefined) {
      console.warn('[暖场搭子] 检测到上传未完成但游标已到末尾的残留队列，幂等全量补传', info.code)
      cursor = 0
      diag.repairFullRetry = true
    }
    const startCursor = cursor
    let cityFailed = false
    let sinceProgress = 0
    let lastBatchAt = 0
    let cooldowns = 0
    while (cursor < records.length) {
      const end = Math.min(cursor + UPLOAD_CONCURRENCY, records.length)
      const batch = records.slice(cursor, end)
      // 主动限速：保证相邻批次起始间隔，累计请求数不越过云开发客户端计数上限
      if (lastBatchAt) {
        const wait = UPLOAD_MIN_BATCH_MS - (Date.now() - lastBatchAt)
        if (wait > 0) await sleep(wait)
      }
      lastBatchAt = Date.now()
      const results = await Promise.all(batch.map((rec) => pushRecordWithRetry(rec, UPLOAD_RETRY)))
      // 命中 -405015：整批统一冷却 62s 后原地重发，游标不动、不逐条重试
      if (results.some((r) => r.rateLimited) && cooldowns < RATE_LIMIT_MAX_COOLDOWNS) {
        cooldowns++
        rateLimitHits++
        console.warn('[暖场搭子] 触发云开发请求频率限制，冷却 ' + (RATE_LIMIT_COOLDOWN / 1000) +
          's 后重试本批（第 ' + cooldowns + ' 次）', info.city, cursor)
        if (typeof onProgress === 'function') {
          onProgress({ city: info.city, written: cursor, total: records.length, cooldown: cooldowns })
        }
        await sleep(RATE_LIMIT_COOLDOWN)
        lastBatchAt = 0
        continue
      }
      let batchFailed = 0
      for (let j = 0; j < results.length; j++) {
        if (results[j].ok) {
          uploaded++
        } else {
          failed++
          batchFailed++
          cityFailed = true
          if (!firstError) {
            firstError = results[j].error || '未知错误'
            console.error('[暖场搭子] 上传失败:', info.city, firstError, batch[j] && batch[j].id)
          }
        }
      }
      if (batchFailed) {
        // 真失败：游标停在本批起点并落盘 retryFrom，保留队列；
        // 下次触发上传从断点重发，已成功的记录幂等覆盖，不会漏也不会重复。
        pending.uploaded = cursor
        pending.retryFrom = cursor
        writeStorage(key, pending)
        console.warn('[暖场搭子] 本批有失败，游标停在', cursor, '，队列保留待续传', info.city)
        break
      }
      cursor = end
      sinceProgress += batch.length
      // 每累计 UPLOAD_PROGRESS_STEP 条（或全批结束）才落盘 + 进度回调，减少 storage 写入
      if (sinceProgress >= UPLOAD_PROGRESS_STEP || cursor >= records.length) {
        pending.uploaded = cursor
        delete pending.retryFrom
        writeStorage(key, pending)
        if (typeof onProgress === 'function') {
          onProgress({ city: info.city, written: cursor, total: records.length })
        }
        sinceProgress = 0
        await sleep(UPLOAD_BATCH_DELAY)
        lastBatchAt = Date.now()
      }
    }
    if (cursor > startCursor) {
      touchedCities.push({ city: info.city || pending.city, code: info.code || pending.code })
    }
    if (cityFailed) {
      failedCities.push(info.city)
      // 有失败：保留队列（不清除），下次触发上传从 retryFrom 断点续传
    } else {
      removeStorage(key)
      clearStagedChunks(info.code)
    }
  }
  // 只抬实际有写入的城市的同步标志（带城市标记，非同城客户端不会触发同步）
  // 有限并发 4：城市多时避免逐城 await 串成 N 次往返，又不越过云开发请求计数上限
  const FLAG_CONCURRENCY = 4
  for (let i = 0; i < touchedCities.length; i += FLAG_CONCURRENCY) {
    await Promise.all(touchedCities.slice(i, i + FLAG_CONCURRENCY).map((item) =>
      bumpSyncFlags(item.city, item.code).catch(() => false)))
  }
  // 刷新诊断快照：弹窗展示上传结束后的真实剩余，而不是开始时的旧值
  try {
    const leftKeys = wx.getStorageInfoSync().keys || []
    diag.pendingKeys = leftKeys.filter((k) => k.indexOf(PENDING_KEY_PREFIX) === 0)
    diag.chunkKeys = leftKeys.filter((k) => k.indexOf(CHUNK_KEY_PREFIX) === 0)
  } catch (e) { /* 保留开始时快照 */ }
  diag.rateLimitHits = rateLimitHits
  diag.rateLimitCooldownSec = RATE_LIMIT_COOLDOWN / 1000
  return {
    ok: !failed,
    uploaded,
    failed,
    failedCities,
    firstError,
    diag,
    msg: failed
      ? '云端上传 ' + uploaded + ' 条，失败 ' + failed + ' 条（' + failedCities.join('、') + '）'
      : '本地已生成 ' + uploaded + ' 条并上传云端'
  }
}

/** 上传任务锁：生成后的后台上传与启动自动续传不能并发（避免读分片时分片被清） */
let _uploadLock = false
let _lastAutoResume = 0
function isUploading() { return _uploadLock }

async function uploadStaged(onProgress, hintCodes) {
  if (_uploadLock) {
    return {
      ok: false,
      uploaded: 0,
      failed: 0,
      firstError: '已有上传任务在进行中',
      diag: { ready: cloudSync.ready(), staged: [], pendingKeys: [], chunkKeys: [] },
      msg: '上传任务进行中'
    }
  }
  _uploadLock = true
  try {
    return await _uploadStagedInner(onProgress, hintCodes)
  } finally {
    _uploadLock = false
  }
}

/**
 * 启动/回到前台时静默续传上次未完成的队列（上次触发 -405015 时队列会被保留）。
 * 幂等：doc(id).set 覆盖写；5 分钟内最多自动尝试一次，不弹窗打扰用户。
 */
function autoResumeUpload() {
  if (_uploadLock) return Promise.resolve(null)
  // 云开发尚未就绪时不记账，避免白白占用 5 分钟自动续传节流窗口
  if (!cloudSync.ready()) return Promise.resolve(null)
  if (Date.now() - _lastAutoResume < 5 * 60 * 1000) return Promise.resolve(null)
  let list = []
  try { list = getStagedList() } catch (e) { return Promise.resolve(null) }
  if (!list.length) return Promise.resolve(null)
  _lastAutoResume = Date.now()
  console.log('[暖场搭子] 检测到未完成队列，自动续传', JSON.stringify(list))
  return uploadStaged((p) => {
    console.log('[暖场搭子] 自动续传', p.city, p.written + '/' + p.total,
      p.cooldown ? ('冷却' + p.cooldown) : '')
  }).then((r) => {
    console.log('[暖场搭子] 自动续传结果', r && r.ok, r && r.uploaded, r && r.failed, r && r.firstError)
    return r
  }).catch((e) => {
    console.warn('[暖场搭子] 自动续传异常', e)
    return null
  })
}

module.exports = {
  generateAndStage,
  ensureHotTemplate,
  uploadStaged,
  autoResumeUpload,
  isUploading,
  getStagedList,
  clearCityWarmLocal,
  deleteCityWarm,
  hasVenueData,
  readHotTemplate,
  HOT_TEMPLATE_KEYS,
  PENDING_KEY_PREFIX,
  CHUNK_KEY_PREFIX,
  CHUNK_SIZE,
  WARM_KEYS
}
