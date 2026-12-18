/**
 * 首次启动本地缓存：
 *   1. 从云端存储下载 god.zip（场馆表）与 hot.zip（热搭子表）到本地临时目录
 *   2. 使用 FileSystemManager.unzip 解压
 *   3. 读取 JSON 内容并缓存到 wx.storage
 *   4. 按 hot 文件与场馆表 id 关联生成搭子数据，并为场馆记录关联搭子信息
 *
 * 文件名对应关系（场馆表 ↔ hot 文件）：
 *   freeTables  ↔ hotfree      paidTables ↔ hotpaid
 *   ktv         ↔ hotktv       bar        ↔ hotbar
 *   badminton   ↔ hotbad       fit        ↔ hotfit
 *   park        ↔ hotpark      swim       ↔ hotswim
 *   health      ↔ hothealth（可选）
 *
 * storage key：
 *   场馆表：freeTables / paidTables / ktv / bar / badminton / fit / park / swim / health / buddy_records
 *   热数据：hotfree / hotpaid / hotktv / hotbar / hotbad / hotfit / hotpark / hotswim / hothealth
 *   生成结果：hot_buddies（搭子行）、hot_venue_assoc（场馆关联搭子信息）、god_hot_zip_meta（缓存元信息）
 */
const { matchCity, cityCode } = require('../data/venues')

const META_KEY = 'god_hot_zip_meta'
const BUDDIES_KEY = 'hot_buddies'
const ASSOC_KEY = 'hot_venue_assoc'
const BACKUP_INFO_KEY = 'god_hot_backup_info'
/** 已关闭的热场搭子种类（storage：string[]） */
const HOT_DISABLED_KEY = 'hot_buddy_disabled'
const BUDDY_TTL = 2 * 60 * 60 * 1000

/** 场馆表配置：key=god.zip 中的表名 / hot=hot.zip 中对应的文件名 / sport=生成的搭子所属运动 */
const TABLES = [
  { key: 'freeTables', hot: 'hotfree', category: 'free', sport: '乒乓球', collection: '', keyword: '', isPoi: false },
  { key: 'paidTables', hot: 'hotpaid', category: 'training', sport: '乒乓球', collection: '', keyword: '', isPoi: false },
  { key: 'ktv', hot: 'hotktv', category: 'training', sport: 'K歌', collection: 'KTV', keyword: 'KTV', isPoi: true },
  { key: 'bar', hot: 'hotbar', category: 'training', sport: '酒吧', collection: 'bar', keyword: '酒吧', isPoi: true },
  { key: 'badminton', hot: 'hotbad', category: 'training', sport: '羽毛球', collection: 'badminton', keyword: '羽毛球', isPoi: true },
  { key: 'fit', hot: 'hotfit', category: 'training', sport: '撸铁', collection: 'fit', keyword: '健身', isPoi: true },
  { key: 'park', hot: 'hotpark', category: 'training', sport: '跳舞', collection: 'park', keyword: '公园', isPoi: true },
  { key: 'swim', hot: 'hotswim', category: 'training', sport: '游泳', collection: 'swim', keyword: '游泳', isPoi: true },
  { key: 'health', hot: 'hothealth', category: 'training', sport: '养生', collection: 'health', keyword: '养生', isPoi: true }
]

const GOD_KEYS = [
  'freeTables', 'paidTables', 'ktv', 'bar', 'badminton', 'fit', 'park', 'swim', 'health', 'buddy_records'
]

const HOT_KEYS = (function () {
  const list = []
  TABLES.forEach((t) => {
    if (list.indexOf(t.hot) < 0) list.push(t.hot)
  })
  return list
})()

/** 文件名（去目录、去扩展名、去分隔符、小写）→ 表 key */
const GOD_FILE_MAP = {
  freetables: 'freeTables',
  paidtables: 'paidTables',
  ktv: 'ktv',
  bar: 'bar',
  swim: 'swim',
  badminton: 'badminton',
  fit: 'fit',
  park: 'park',
  health: 'health',
  buddyrecords: 'buddy_records'
}

const HOT_FILE_MAP = {
  hotfree: 'hotfree',
  hotfreetables: 'hotfree',
  hotpaid: 'hotpaid',
  hotpaidtables: 'hotpaid',
  hotktv: 'hotktv',
  hotbar: 'hotbar',
  hotbad: 'hotbad',
  hotbadminton: 'hotbad',
  hotfit: 'hotfit',
  hotfitness: 'hotfit',
  hotgym: 'hotfit',
  hotpark: 'hotpark',
  hotdance: 'hotpark',
  hotswim: 'hotswim',
  hotswimming: 'hotswim',
  hothealth: 'hothealth',
  hotyangsheng: 'hothealth'
}

const EMPTY_ASSOC = { hotBuddyCount: 0, hotBuddyIds: [], hotBuddies: [] }

let _memo = null
let _ensurePromise = null
// 静态搭子与场馆关联数据量可达数千条，超过 storage 单 key 1MB 限制，只保存在内存中，按需由 hot 原始数据重建
let _buddies = null
let _assoc = null
let _rebuildPromise = null
let _rebuildGen = 0
const _updatedListeners = []

/** 热场搭子种类列表（按 TABLES 中的运动种类去重） */
function getHotBuddyTypes() {
  const out = []
  TABLES.forEach((t) => {
    const name = String(t.sport || '').trim()
    if (name && out.indexOf(name) < 0) out.push(name)
  })
  return out
}

/** 读取已关闭的热场搭子种类 */
function getHotDisabled() {
  const v = readStorage(HOT_DISABLED_KEY, [])
  if (!Array.isArray(v)) return []
  return v.map((s) => String(s || '').trim()).filter(Boolean)
}

/** 指定运动种类是否已关闭热场数据 */
function isHotTypeDisabled(sport) {
  const key = String(sport || '').trim().toLowerCase()
  if (!key) return false
  return getHotDisabled().some((s) => String(s || '').trim().toLowerCase() === key)
}

/**
 * 设置关闭的热场搭子种类：写入 storage 并重建静态搭子缓存。
 * 关闭的种类对应的 hotbuddy 不参与列表显示与数量统计。
 */
function setHotDisabled(list) {
  const next = []
  ;(Array.isArray(list) ? list : []).forEach((s) => {
    const name = String(s || '').trim()
    if (name && next.indexOf(name) < 0) next.push(name)
  })
  const prev = getHotDisabled()
  if (prev.length === next.length && prev.every((s, i) => s === next[i])) return
  writeStorage(HOT_DISABLED_KEY, next)
  _buddies = null
  _assoc = null
  _memo = null
  _rebuildPromise = null
  rebuildBuddiesAsync(Date.now()).catch(() => {})
}

/** 让出主线程：把热搭子生成拆成多个小任务，避免启动 / 点击卡片进入时同步阻塞卡顿 */
function yieldToMain() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 订阅热搭子异步生成完成事件（页面据此刷新列表 / 标记） */
function onUpdated(cb) {
  if (typeof cb === 'function' && _updatedListeners.indexOf(cb) < 0) _updatedListeners.push(cb)
}

function notifyUpdated() {
  _updatedListeners.slice().forEach((cb) => {
    try {
      cb()
    } catch (e) {
      /* 忽略回调异常 */
    }
  })
}

function readStorage(key, fallback) {
  try {
    const v = wx.getStorageSync(key)
    if (v === '' || v === undefined || v === null) return fallback
    return v
  } catch (e) {
    return fallback
  }
}

function writeStorage(key, value) {
  try {
    wx.setStorageSync(key, value)
  } catch (e) {
    /* 忽略存储失败 */
  }
}

function readArray(key) {
  const v = readStorage(key, [])
  return Array.isArray(v) ? v : []
}

function invalidate() {
  _memo = null
}

function formatTime(ts) {
  const d = new Date(ts || Date.now())
  const p = (n) => (n < 10 ? '0' + n : '' + n)
  return (
    d.getFullYear() +
    '-' +
    p(d.getMonth() + 1) +
    '-' +
    p(d.getDate()) +
    ' ' +
    p(d.getHours()) +
    ':' +
    p(d.getMinutes())
  )
}

function todayKey(now) {
  const d = new Date(now || Date.now())
  const p = (n) => (n < 10 ? '0' + n : '' + n)
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
}

/* ---------------- 字段解析 ---------------- */

function pickField(row, keys) {
  if (!row || typeof row !== 'object') return ''
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]
    if (Object.prototype.hasOwnProperty.call(row, k)) {
      const v = row[k]
      if (v !== undefined && v !== null && String(v).trim() !== '') return v
    }
  }
  const lower = {}
  Object.keys(row).forEach((k) => {
    lower[String(k).toLowerCase()] = k
  })
  for (let i = 0; i < keys.length; i++) {
    const lk = String(keys[i]).toLowerCase()
    if (Object.prototype.hasOwnProperty.call(lower, lk)) {
      const v = row[lower[lk]]
      if (v !== undefined && v !== null && String(v).trim() !== '') return v
    }
  }
  return ''
}

function normalizeGender(value) {
  const s = String(value == null ? '' : value).trim().toLowerCase()
  if (!s) return ''
  if (s === '男' || s === 'male' || s === 'm' || s === '1') return 'male'
  if (s === '女' || s === 'female' || s === 'f' || s === '2') return 'female'
  return ''
}

function parseChineseNumber(input) {
  const s = String(input == null ? '' : input).trim()
  if (!s) return 0
  if (/^\d+$/.test(s)) return parseInt(s, 10)
  const digits = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  let total = 0
  let num = 0
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (Object.prototype.hasOwnProperty.call(digits, ch)) {
      num = digits[ch]
    } else if (ch === '十') {
      total += (num || 1) * 10
      num = 0
    } else if (ch === '百') {
      total += (num || 1) * 100
      num = 0
    }
  }
  return total + num
}

/**
 * 解析约定时间：
 *   来源包含「第一天 / 第二天 / ...」→ 以今天为基准顺延对应天数；
 *   时间字段解析 HH:mm 作为约定时刻（也兼容完整日期时间 / 时间戳）。
 * 返回 { ts, end }：end 为当天 23:59:59.999（hot 搭子当天有效）
 */
function parseMeetTime(timeValue, source, base) {
  const sourceStr = String(source == null ? '' : source)
  const m = sourceStr.match(/第\s*([0-9一二三四五六七八九十百零〇两]+)\s*天/)
  const hasSourceDay = !!m
  const offset = hasSourceDay ? Math.max(0, parseChineseNumber(m[1]) - 1) : 0
  const day = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset)
  let hour = 19
  let minute = 0
  let parsed = false

  if (timeValue !== undefined && timeValue !== null && String(timeValue).trim() !== '') {
    const rawText = String(timeValue).trim()
    if (typeof timeValue === 'number' || /^\d{11,}$/.test(rawText)) {
      const tsNum = Number(timeValue)
      if (isFinite(tsNum) && tsNum > 100000000000) {
        const d = new Date(tsNum)
        if (!isNaN(d.getTime())) {
          if (!hasSourceDay) day.setFullYear(d.getFullYear(), d.getMonth(), d.getDate())
          hour = d.getHours()
          minute = d.getMinutes()
          parsed = true
        }
      }
    }
    if (!parsed) {
      const dm = rawText.match(/(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/)
      if (dm && !hasSourceDay) {
        const y = parseInt(dm[1], 10)
        const mo = parseInt(dm[2], 10) - 1
        const da = parseInt(dm[3], 10)
        const dd = new Date(y, mo, da)
        if (!isNaN(dd.getTime())) day.setFullYear(y, mo, da)
      }
      const tm = rawText.match(/(\d{1,2})\s*[:：时点]\s*(\d{1,2})?/)
      if (tm) {
        hour = parseInt(tm[1], 10)
        minute = tm[2] ? parseInt(tm[2], 10) : 0
        if (/(下午|晚上|傍晚|夜间)/.test(rawText) && hour < 12) hour += 12
        parsed = true
      } else if (/^\d{1,2}$/.test(rawText)) {
        hour = parseInt(rawText, 10)
        minute = 0
        parsed = true
      }
    }
  }
  if (!(hour >= 0 && hour <= 23)) hour = 19
  if (!(minute >= 0 && minute <= 59)) minute = 0
  const ts = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, 0, 0).getTime()
  const end = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23, 59, 59, 999).getTime()
  return { ts, end }
}

/* ---------------- 场馆行规范化 ---------------- */

function numOf(v) {
  const n = Number(v)
  return isFinite(n) ? n : NaN
}

function normalizeVenueRow(cfg, row) {
  if (!row || typeof row !== 'object' || !cfg) return null
  const id = String(row.id != null ? row.id : (row._id != null ? row._id : '')).trim()
  const name = String(row.name != null ? row.name : (row.title != null ? row.title : '')).trim()
  const loc = row.location && typeof row.location === 'object' ? row.location : {}
  const lat = numOf(row.latitude != null ? row.latitude : (row.lat != null ? row.lat : loc.lat))
  const lng = numOf(row.longitude != null ? row.longitude : (row.lng != null ? row.lng : (row.lon != null ? row.lon : loc.lng)))
  if (!id || !name || !isFinite(lat) || !isFinite(lng)) return null
  let city = String(row.city == null ? '' : row.city).trim()
  if (!city) {
    const matched = matchCity({ latitude: lat, longitude: lng })
    city = matched ? matched.name : ''
  }
  const out = Object.assign({}, row, {
    id,
    name,
    latitude: lat,
    longitude: lng,
    address: String(row.address != null ? row.address : (row.addr != null ? row.addr : '')).trim(),
    city
  })
  if (cfg.isPoi) {
    out.category = 'training'
    out.price = row.price || 'paid'
    out.poiCategory = String(row.poiCategory || '').trim()
    out.keyword = String(row.keyword || row.sportKeyword || cfg.keyword || '').trim()
    out.collection = String(row.collection || cfg.collection || '').trim()
    out.poiCollection = cfg.collection
    out.source = row.source || 'tencent_poi'
  } else {
    out.category = cfg.category
    out.price = row.price || (cfg.category === 'free' ? 'free' : 'paid')
  }
  return out
}

/* ---------------- zip 解析 ---------------- */

/** 常见 JSON 包装字段（数组或嵌套对象） */
const ROW_ARRAY_KEYS = ['data', 'rows', 'list', 'items', 'records', 'result', 'buddies', 'venues', 'hot', 'content']

/** 搭子行特征字段（用于判断单个对象是否为一条搭子） */
const BUDDY_HINT_KEYS = ['昵称', 'nickname', 'nick', '性别', 'gender', 'sex', '简介', 'intro', '时间', 'meetAt', 'meetTime', '来源', 'source', '头像', 'avatar']

function looksLikeBuddyRow(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false
  const keys = {}
  Object.keys(o).forEach((k) => {
    keys[String(k).toLowerCase()] = true
  })
  return BUDDY_HINT_KEYS.some((k) => keys[String(k).toLowerCase()])
}

/**
 * 兼容多种 hot JSON 结构：
 *   1. 数组：[{ 昵称, 场馆id, ... }, ...]
 *   2. 包装对象：{ data / rows / list / items / records / result / buddies: [...] }
 *   3. 按场馆 id 分组：{ 场馆id: [搭子...] } 或 { 场馆id: { buddies: [...] } } 或 { 场馆id: "昵称" }
 * 分组形式会给搭子行注入 __venueKey 作为场馆 id 兜底。
 */
function rowsFromAny(obj, venueKey, depth) {
  if (depth > 4 || obj == null) return []
  if (Array.isArray(obj)) {
    const out = []
    obj.forEach((item) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        out.push(venueKey ? Object.assign({ __venueKey: venueKey }, item) : item)
      } else if (typeof item === 'string' && item.trim()) {
        const r = { name: item.trim() }
        if (venueKey) r.__venueKey = venueKey
        out.push(r)
      }
    })
    return out
  }
  if (typeof obj !== 'object') return []
  // 包装字段（数组或嵌套对象）
  for (let i = 0; i < ROW_ARRAY_KEYS.length; i++) {
    const v = obj[ROW_ARRAY_KEYS[i]]
    if (Array.isArray(v)) {
      const rows = rowsFromAny(v, venueKey, depth + 1)
      if (rows.length) return rows
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      const rows = rowsFromAny(v, venueKey, depth + 1)
      if (rows.length) return rows
    }
  }
  if (looksLikeBuddyRow(obj)) {
    return [venueKey ? Object.assign({ __venueKey: venueKey }, obj) : obj]
  }
  const keys = Object.keys(obj).filter((k) => k !== '_id' && k !== 'manifest')
  if (!keys.length) return []
  const out = []
  keys.forEach((k) => {
    const v = obj[k]
    const isWrapper = ROW_ARRAY_KEYS.indexOf(k) >= 0
    if (Array.isArray(v)) {
      // { 场馆id: [搭子行...] }
      rowsFromAny(v, isWrapper ? venueKey : k, depth + 1).forEach((r) => out.push(r))
    } else if (v && typeof v === 'object') {
      // { 场馆id: { buddies: [...] } } / { data: { ... } }
      rowsFromAny(v, isWrapper ? venueKey : k, depth + 1).forEach((r) => out.push(r))
    } else if (typeof v === 'string' && v.trim() && !isWrapper) {
      // { 场馆id: "昵称" }
      out.push({ __venueKey: k, name: v.trim() })
    }
  })
  return out
}

function extractRows(raw) {
  if (raw == null) return []
  let obj = raw
  if (typeof raw === 'string') {
    const text = raw.replace(/^\uFEFF/, '').trim()
    if (!text) return []
    try {
      obj = JSON.parse(text)
    } catch (e) {
      return []
    }
  }
  return rowsFromAny(obj, '', 0)
}

/** 返回 JSON 内容结构摘要（用于日志排查） */
function contentShape(raw) {
  if (raw == null) return '空'
  let obj = raw
  if (typeof raw === 'string') {
    const text = raw.replace(/^\uFEFF/, '').trim()
    if (!text) return '空文本'
    try {
      obj = JSON.parse(text)
    } catch (e) {
      return '非 JSON：' + text.slice(0, 60)
    }
  }
  if (Array.isArray(obj)) return '数组(' + obj.length + ')'
  if (obj && typeof obj === 'object') {
    const keys = Object.keys(obj).slice(0, 8)
    return '对象{' + keys.join(',') + '}'
  }
  return typeof obj
}

function normalizeFileName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/^.*\//, '')
    .replace(/\.[^.]+$/, '')
    .replace(/[\s_\-]+/g, '')
}

function parseZipEntries(files, kind) {
  const god = {}
  const hot = {}
  ;(files || []).forEach((f) => {
    const names = []
    const baseKey = normalizeFileName(f && f.name)
    if (baseKey) names.push(baseKey)
    // 支持按文件夹分组：hotfree/1.json 这类结构用所在目录名匹配
    if (f && f.path) {
      const parts = String(f.path).replace(/\\/g, '/').split('/')
      for (let i = parts.length - 2; i >= 0; i--) {
        const pk = normalizeFileName(parts[i])
        if (pk && names.indexOf(pk) < 0) names.push(pk)
      }
    }
    const rows = extractRows(f.content)
    for (let i = 0; i < names.length; i++) {
      const key = names[i]
      const hotKey = HOT_FILE_MAP[key]
      const godKey = GOD_FILE_MAP[key]
      if (hotKey) {
        hot[hotKey] = (hot[hotKey] || []).concat(rows)
        return
      }
      if (godKey) {
        if (kind === 'hot') {
          const cfg = TABLES.find((t) => t.key === godKey)
          if (cfg) {
            hot[cfg.hot] = (hot[cfg.hot] || []).concat(rows)
            return
          }
        } else {
          god[godKey] = (god[godKey] || []).concat(rows)
          return
        }
      }
    }
  })
  return { god, hot }
}

/** 正则转义：把字符串中的正则特殊字符转义 */
function escapeReg(v) {
  return String(v == null ? '' : v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 解压出的文件是否属于当前城市：文件名 / 所在目录名包含城市名或三位城市代码（不区分大小写）
 * （如 北京.json、001.json、hot_北京.json、北京/hotfree.json、freeTables001.json、paidTables001.json）
 */
function fileMatchesCity(file, city) {
  const cityName = String(city || currentCityName()).trim()
  if (!cityName) return false
  const code = cityCode(cityName)
  // 字母大小写兼容：统一用 i 标志的正则判断文件名 / 目录名是否包含城市名或城市代码
  const cityRe = new RegExp('(' + escapeReg(cityName) + '|' + escapeReg(code) + ')', 'i')
  const parts = []
  if (file && file.name) parts.push(String(file.name))
  if (file && file.path) {
    String(file.path).replace(/\\/g, '/').split('/').forEach((seg) => {
      if (seg) parts.push(seg)
    })
  }
  return parts.some((p) => cityRe.test(p))
}

/** 按文件名 / 目录名推断场馆表配置（表名、hot 名、集合名、运动关键词，不区分大小写） */
function tableCfgFromText(text) {
  const raw = String(text || '')
  const key = normalizeFileName(raw)
  if (key) {
    // 兼容带城市序号的文件名：freeTables001 → freeTables
    const baseKey = key.replace(/\d{3}$/, '')
    const godKey = GOD_FILE_MAP[key] || GOD_FILE_MAP[baseKey]
    if (godKey) return TABLES.find((t) => t.key === godKey) || null
    const hotKey = HOT_FILE_MAP[key] || HOT_FILE_MAP[baseKey]
    if (hotKey) return TABLES.find((t) => t.hot === hotKey) || null
  }
  if (!raw) return null
  return TABLES.find((t) => {
    const names = [t.key, t.hot, t.collection, t.keyword, t.sport].filter(Boolean)
    return names.some((n) => new RegExp(escapeReg(n), 'i').test(raw))
  }) || null
}

/** 按行内运动 / 关键词字段推断场馆表配置 */
function tableCfgFromRow(row) {
  if (!row || typeof row !== 'object') return null
  const sport = String(pickField(row, ['运动', 'sport', 'keyword', '项目']) || '').trim().toLowerCase()
  if (!sport) return null
  return TABLES.find((t) => {
    const names = [t.key, t.collection, t.keyword, t.sport].filter(Boolean)
    return names.some((n) => {
      const s = String(n).toLowerCase()
      return sport === s || sport.indexOf(s) >= 0
    })
  }) || null
}

/**
 * 解析 god.zip 中名称匹配当前城市的文件：
 * - 搭子类行（文件名含 hot / 搭子 / buddy，或行内为搭子特征字段）→ 写入 hot 表，由静态搭子生成器生成 hotbuddy
 * - 场馆类行 → 按文件名或行内 category 写入对应场馆表
 */
function parseCityFiles(files, city) {
  const god = {}
  const hot = {}
  const matched = []
  let hotRows = 0
  let venueRows = 0
  ;(files || []).forEach((f) => {
    if (!fileMatchesCity(f, city)) return
    const rows = extractRows(f.content)
    if (!Array.isArray(rows) || !rows.length) return
    const fileName = String((f && f.path) || (f && f.name) || '')
    const lowerName = fileName.toLowerCase()
    const cfgFromFile = tableCfgFromText(fileName)
    const looksHot = /hot|搭子|buddy/.test(lowerName) || looksLikeBuddyRow(rows[0])
    if (looksHot) {
      const cfg = cfgFromFile || tableCfgFromRow(rows[0]) || TABLES[0]
      hot[cfg.hot] = (hot[cfg.hot] || []).concat(rows)
      hotRows += rows.length
    } else {
      let cfg = cfgFromFile || tableCfgFromRow(rows[0])
      if (!cfg) {
        const cat = String((rows[0] && rows[0].category) || '').trim()
        cfg = cat === 'training' ? TABLES[1] : TABLES[0]
      }
      god[cfg.key] = (god[cfg.key] || []).concat(rows)
      venueRows += rows.length
    }
    matched.push(fileName)
  })
  return { god, hot, matched, hotRows, venueRows }
}

/* ---------------- 下载与解压 ---------------- */

function cloudReady() {
  return !!(wx.cloud && typeof wx.cloud.downloadFile === 'function' && typeof wx.cloud.database === 'function')
}

/** 当前城市（用于按城市读取启动视频 / 封面 / 轮播 logo） */
function currentCityName() {
  try {
    return String(wx.getStorageSync('start_city') || '').trim() || '北京'
  } catch (e) {
    return '北京'
  }
}

/** 备份信息云函数结果缓存：同一城市在 TTL 内不重复请求 admin/getBackupInfo */
const CLOUD_INFO_TTL = 60 * 1000
let _cloudInfoCache = null // { city, at, info }
let _cloudInfoPromise = null // { city, promise }

/** 云函数读取备份信息：绕开 sync_flags 读权限 / 文档缺失，并探测手动上传的 god.zip / hot.zip */
function fetchBackupInfoFromCloud(city) {
  const cityName = city || currentCityName()
  if (
    _cloudInfoCache &&
    _cloudInfoCache.city === cityName &&
    Date.now() - _cloudInfoCache.at < CLOUD_INFO_TTL
  ) {
    return Promise.resolve(_cloudInfoCache.info)
  }
  if (_cloudInfoPromise && _cloudInfoPromise.city === cityName) {
    return _cloudInfoPromise.promise
  }
  const promise = new Promise((resolve) => {
    if (!wx.cloud || typeof wx.cloud.callFunction !== 'function') {
      resolve(null)
      return
    }
    wx.cloud.callFunction({
      name: 'admin',
      data: { action: 'getBackupInfo', city: cityName },
      success: (res) => {
        const r = res && res.result
        console.log('[zipData] getBackupInfo 返回', r)
        if (r && r.ok && (r.godFileID || r.hotFileID || r.root)) {
          const info = {
            _city: cityName,
            godFileID: r.godFileID || '',
            hotFileID: r.hotFileID || '',
            root: r.root || '',
            welcomeFileID: r.welcomeFileID || '',
            welcomeCloudPath: r.welcomeCloudPath || '',
            coverFileID: r.coverFileID || '',
            coverCloudPath: r.coverCloudPath || '',
            coverType: r.coverType || '',
            logoFileIDs: Array.isArray(r.logoFileIDs) ? r.logoFileIDs : [],
            logoCloudPaths: Array.isArray(r.logoCloudPaths) ? r.logoCloudPaths : []
          }
          writeStorage(BACKUP_INFO_KEY, info)
          resolve(info)
        } else {
          resolve(null)
        }
      },
      fail: (err) => {
        console.log('[zipData] getBackupInfo 调用失败', (err && (err.errMsg || err.message)) || err)
        resolve(null)
      }
    })
  }).then((info) => {
    _cloudInfoCache = { city: cityName, at: Date.now(), info }
    if (_cloudInfoPromise && _cloudInfoPromise.promise === promise) _cloudInfoPromise = null
    return info
  })
  _cloudInfoPromise = { city: cityName, promise }
  return promise
}

/** 从备份信息中提取云存储根路径（root 优先，其次从 fileID 前缀推导） */
function rootOfInfo(info) {
  if (!info) return ''
  const direct = String(info.root || '').trim()
  if (direct) return direct.replace(/\/+$/, '')
  return String(
    filePrefixFromFileID(info.godFileID || info.hotFileID || info.welcomeFileID || info.coverFileID) || ''
  ).replace(/\/+$/, '')
}

/** 读取云存储根路径：优先本地缓存，其次共享 readBackupInfo / getBackupInfo 的请求去重 */
async function getCloudRoot() {
  const cachedRoot = rootOfInfo(readStorage(BACKUP_INFO_KEY, null))
  if (cachedRoot) return cachedRoot
  const info = await readBackupInfo().catch(() => null)
  const root = rootOfInfo(info)
  if (root) return root
  const remote = await fetchBackupInfoFromCloud(currentCityName()).catch(() => null)
  return rootOfInfo(remote) || rootOfInfo(readStorage(BACKUP_INFO_KEY, null))
}

/** 读取管理员备份后写入 sync_flags/backup 的文件信息（含 godFileID / root / hotFileID） */
let _backupInfoPromise = null
async function readBackupInfo() {
  if (_backupInfoPromise) return _backupInfoPromise
  const run = _readBackupInfo()
  _backupInfoPromise = run
  try {
    return await run
  } finally {
    if (_backupInfoPromise === run) _backupInfoPromise = null
  }
}

async function _readBackupInfo() {
  const city = currentCityName()
  let info = null
  if (cloudReady()) {
    try {
      const res = await wx.cloud.database().collection('sync_flags').doc('backup').get()
      const d = res && res.data
      if (d) {
        info = Object.assign({}, d)
        delete info._id
      }
    } catch (e) {
      /* 文档不存在或权限不足：走云函数 / 本地缓存 */
    }
  }
  // 按城市覆盖启动视频 / 封面 / 轮播 logo
  if (info && info.cities && info.cities[city]) {
    const c = info.cities[city]
    if (c.godFileID) {
      info.godFileID = c.godFileID
      info.godCloudPath = c.godCloudPath || ''
    }
    if (c.hotFileID) {
      info.hotFileID = c.hotFileID
      info.hotCloudPath = c.hotCloudPath || ''
    }
    if (c.welcomeFileID) {
      info.welcomeFileID = c.welcomeFileID
      info.welcomeCloudPath = c.welcomeCloudPath || ''
    }
    if (c.coverFileID) {
      info.coverFileID = c.coverFileID
      info.coverCloudPath = c.coverCloudPath || ''
      info.coverType = c.coverType || ''
    }
    if (Array.isArray(c.logoFileIDs)) {
      info.logoFileIDs = c.logoFileIDs
      info.logoCloudPaths = Array.isArray(c.logoCloudPaths) ? c.logoCloudPaths : []
    }
  }
  // 云端文档缺失，或还没有 god / hot 的 fileID（例如 zip 是手动上传到云端存储的）→ 云函数探测
  if (!info || !info.godFileID || !info.hotFileID) {
    const remote = await fetchBackupInfoFromCloud(city)
    if (remote) info = Object.assign({}, info || {}, remote)
  }
  if (info && (info.godFileID || info.hotFileID || info.root)) {
    info._city = city
    writeStorage(BACKUP_INFO_KEY, info)
    return info
  }
  const cached = readStorage(BACKUP_INFO_KEY, null)
  if (cached && (!cached._city || cached._city === city)) return cached
  return cached
}

function filePrefixFromFileID(fileID) {
  const s = String(fileID || '')
  const start = s.indexOf('cloud://') === 0 ? 8 : 0
  const slash = s.indexOf('/', start)
  return slash > 0 ? s.slice(0, slash + 1) : ''
}

/** 合并本地缓存的备份信息（上传 cover / welcome / logo 后立即生效） */
function mergeBackupInfo(patch) {
  if (!patch || typeof patch !== 'object') return
  _cloudInfoCache = null
  const cur = readStorage(BACKUP_INFO_KEY, {}) || {}
  writeStorage(BACKUP_INFO_KEY, Object.assign({}, cur, patch))
}

function buildFileCandidates(info, kind) {
  const out = []
  const add = (id) => {
    const s = String(id || '').trim()
    if (s && out.indexOf(s) < 0) out.push(s)
  }
  if (info) {
    if (kind === 'god') add(info.godFileID)
    else add(info.hotFileID)
  }
  const root =
    (info && info.root) ||
    filePrefixFromFileID(info && info.godFileID) ||
    filePrefixFromFileID(info && info.hotFileID)
  if (root) {
    const cloudPath = info && (kind === 'god' ? info.godCloudPath : info.hotCloudPath)
    if (cloudPath) add(root + String(cloudPath).replace(/^\/+/, ''))
    const name = kind === 'god' ? 'god.zip' : 'hot.zip'
    const city = currentCityName()
    const citySeg = city
    add(root + 'backup/' + citySeg + '/' + name)
    const paths = kind === 'god' ? ['backup/god.zip', 'god.zip'] : ['backup/hot.zip', 'hot.zip']
    paths.forEach((p) => add(root + p))
  }
  return out
}

function downloadFile(fileID) {
  return new Promise((resolve, reject) => {
    wx.cloud.downloadFile({
      fileID,
      success: (res) => {
        const p = res && (res.tempFilePath || res.tempFileURL)
        if (p) resolve(p)
        else reject(new Error('下载结果缺少临时文件路径'))
      },
      fail: (err) => reject(err || new Error('下载失败'))
    })
  })
}

async function downloadFirst(candidates) {
  for (let i = 0; i < candidates.length; i++) {
    try {
      return await downloadFile(candidates[i])
    } catch (e) {
      /* 尝试下一个候选路径 */
    }
  }
  return null
}

function safeRemoveDir(dir) {
  try {
    const fs = wx.getFileSystemManager()
    if (fs && typeof fs.rmdirSync === 'function') fs.rmdirSync(dir, true)
  } catch (e) {
    /* 目录不存在或清理失败忽略 */
  }
}

function unzipTo(zipPath, targetDir) {
  return new Promise((resolve, reject) => {
    const fs = wx.getFileSystemManager()
    if (!fs || typeof fs.unzip !== 'function') {
      reject(new Error('当前基础库不支持解压 zip'))
      return
    }
    safeRemoveDir(targetDir)
    try {
      if (typeof fs.mkdirSync === 'function') fs.mkdirSync(targetDir, true)
    } catch (e) {
      /* 已存在忽略 */
    }
    fs.unzip({
      zipFilePath: zipPath,
      targetPath: targetDir,
      success: () => resolve(targetDir),
      fail: (err) => reject(err || new Error('解压失败'))
    })
  })
}

function readDirFiles(dir, out, depth, prefix) {
  const fs = wx.getFileSystemManager()
  let names = []
  try {
    names = fs.readdirSync(dir) || []
  } catch (e) {
    return out
  }
  names.forEach((name) => {
    const full = dir + '/' + name
    const rel = prefix ? prefix + '/' + name : name
    let content = null
    try {
      content = fs.readFileSync(full, 'utf8')
    } catch (e) {
      content = null
    }
    if (content != null) {
      out.push({ name, path: rel, content })
    } else if ((depth || 0) < 6) {
      readDirFiles(full, out, (depth || 0) + 1, rel)
    }
  })
  return out
}

/* ---------------- 生成搭子 / 场馆关联 ---------------- */

const VENUE_ID_KEYS = [
  '场馆id', '场馆ID', '场馆Id', 'venueId', 'venue_id', 'venueid', 'venue', 'vid',
  'tableId', 'table_id', 'placeId', 'place_id', 'poiId', 'poi_id', 'shopId', 'storeId',
  '场馆编号', '场地id', '场地ID', '场地编号', '__venueKey', 'id'
]
const VENUE_NAME_KEYS = [
  '场馆名称', '场馆名', '场地名称', '店名', '门店名称', 'venueName', 'venue_name',
  'venue', 'place', 'locationName', 'location', 'shopName', 'storeName', '场馆'
]

/** 场馆名称归一化：去空白与标点、转小写 */
function normName(s) {
  return String(s == null ? '' : s)
    .replace(/[\s·•,，。.\-_()（）【】\[\]]+/g, '')
    .toLowerCase()
}

function rowKeysPreview(row) {
  if (!row || typeof row !== 'object') return typeof row
  return Object.keys(row).slice(0, 16).join(',')
}

/** hot 行序号（优先显式序号字段，其次按数组顺序 1-based） */
function hotOrderOf(row, idx) {
  const raw = row && typeof row === 'object'
    ? pickField(row, ['序号', '序号 ', 'index', 'Index', 'no', 'No', 'num', 'seq', 'order'])
    : ''
  const n = Number(raw)
  if (isFinite(n) && n > 0) return Math.floor(n)
  return idx + 1
}

function makeBuddyRow(cfg, row, idx, venueMap, base, now, venueByName, forcedVenue) {
  if (!row || typeof row !== 'object') return null
  // 场馆匹配：优先使用按 hot 序号指定的场馆；未指定时沿用 id / 名称匹配
  let venue = forcedVenue || null
  let venueId = venue ? String(venue.id || '').trim() : ''
  if (!venue) {
    // 场馆 id 优先取明确的场馆字段（hot 行自身可能也带 id 字段，不能先取 id）
    venueId = String(pickField(row, VENUE_ID_KEYS)).trim()
    venue = venueId ? venueMap[venueId] || venueMap[venueId.toLowerCase()] : null
    // 场馆 id 未命中时按场馆名称匹配（精确 → 归一化）
    const venueNameRaw = String(pickField(row, VENUE_NAME_KEYS) || '').trim()
    if (!venue && venueByName && venueNameRaw) {
      venue = venueByName[venueNameRaw] || venueByName['~' + normName(venueNameRaw)] || null
      if (venue) venueId = venue.id
    }
  }
  if (!venue) {
    const venueNameRaw = String(pickField(row, VENUE_NAME_KEYS) || '').trim()
    // 行内自带经纬度时允许脱离场馆表单独生成搭子
    const loc = row.location && typeof row.location === 'object' ? row.location : {}
    const rLat = numOf(row.latitude != null ? row.latitude : (row.lat != null ? row.lat : loc.lat))
    const rLng = numOf(row.longitude != null ? row.longitude : (row.lng != null ? row.lng : (row.lon != null ? row.lon : loc.lng)))
    if (isFinite(rLat) && isFinite(rLng)) {
      let city = String(pickField(row, ['城市', 'city']) || '').trim()
      if (!city) {
        const matched = matchCity({ latitude: rLat, longitude: rLng })
        city = matched ? matched.name : ''
      }
      venue = {
        id: venueId || '',
        name: venueNameRaw || '搭子',
        address: String(pickField(row, ['地址', 'address', 'addr']) || venueNameRaw || '').trim(),
        latitude: rLat,
        longitude: rLng,
        city
      }
    } else {
      return null
    }
  }
  const name = String(pickField(row, ['昵称', 'nickname', 'nick', 'name']) || '').trim() || '搭子'
  const intro = String(pickField(row, ['简介', 'intro', 'subtitle', 'desc']) || '').trim()
  const gender = normalizeGender(pickField(row, ['性别', 'gender', 'sex']))
  const source = String(pickField(row, ['来源', 'source', 'from', 'origin']) || '').trim()
  const timeRaw = pickField(row, ['时间', '约定时间', 'meetAt', 'meetTime', 'time', 'date'])
  const meet = parseMeetTime(timeRaw, source, base)
  if (!meet || !isFinite(meet.ts)) return null
  const lat = Number(venue.latitude)
  const lng = Number(venue.longitude)
  if (!isFinite(lat) || !isFinite(lng)) return null
  const safeVenueId = venueId.replace(/[^a-zA-Z0-9_-]/g, '').slice(-24) || 'v'
  const id = 'hot-' + cfg.key + '-' + safeVenueId + '-' + idx
  const sport = String(pickField(row, ['运动', 'sport', 'keyword']) || '').trim() || cfg.sport
  return {
    id,
    category: 'buddy',
    price: '',
    gender,
    avatar: String(pickField(row, ['头像', 'avatar']) || '').trim(),
    voice: '',
    voiceDuration: 0,
    video: '',
    videoThumb: '',
    name,
    // hot 文件中的「简介」对应搭子简介（subtitle）
    subtitle: intro,
    desc: '',
    sport,
    locId: venueId,
    address: String(venue.address || venue.name || '').trim(),
    latitude: lat,
    longitude: lng,
    city: String(venue.city || '').trim(),
    images: [],
    createdAt: now,
    meetAt: formatTime(meet.ts),
    meetTs: meet.ts,
    // 搭子过期时间：约定时间 + 2 小时
    expireAt: meet.ts + BUDDY_TTL,
    fromHot: true,
    hotSource: source,
    loginNick: ''
  }
}

/**
 * 异步分批生成 hot 静态搭子：每处理一小批原始行让出主线程一帧，
 * 避免欢迎页启动 / 点击运动卡片进入时同步生成数千条搭子造成卡顿
 */
function rebuildBuddiesAsync(now) {
  if (_rebuildPromise) return _rebuildPromise
  const gen = ++_rebuildGen
  const HOT_CHUNK = 120
  const run = (async () => {
    const base = new Date(now || Date.now())
    base.setHours(0, 0, 0, 0)
    const buddies = []
    const assoc = {}
    for (let ti = 0; ti < TABLES.length; ti++) {
      const cfg = TABLES[ti]
      const venueRows = readArray(cfg.key)
        .map((r) => normalizeVenueRow(cfg, r))
        .filter(Boolean)
      const venueMap = {}
      const venueByName = {}
      const addVenue = (v) => {
        if (!v) return
        venueMap[v.id] = v
        venueMap[String(v.id).toLowerCase()] = v
        if (v._id) {
          venueMap[String(v._id)] = v
          venueMap[String(v._id).toLowerCase()] = v
        }
        if (v.name) {
          const n = String(v.name).trim()
          if (!venueByName[n]) venueByName[n] = v
          const nn = '~' + normName(n)
          if (nn !== '~' && !venueByName[nn]) venueByName[nn] = v
        }
      }
      venueRows.forEach(addVenue)
      // 乒乓球场馆也可能来自云端同步记录（table_free / table_training）：一起作为 hot 搭子的场馆索引
      const cloudKey = cfg.key === 'freeTables' ? 'table_free' : cfg.key === 'paidTables' ? 'table_training' : ''
      let cloudVenues = []
      if (cloudKey) {
        cloudVenues = readArray(cloudKey)
          .map((r) => normalizeVenueRow(cfg, r))
          .filter(Boolean)
        cloudVenues.forEach(addVenue)
      }
      // 按 hot 数据序号顺序匹配场馆：序号 1 → 第 1 个场馆，超出场馆数量则从头循环；
      // 场馆数量多于 hot 数据时，多出的场馆不参与匹配。
      const orderedVenues = venueRows.length ? venueRows : cloudVenues
      const hotRows = readArray(cfg.hot)
      let made = 0
      const dropSamples = []
      for (let idx = 0; idx < hotRows.length; idx++) {
        const row = hotRows[idx]
        let forcedVenue = null
        if (orderedVenues.length) {
          const order = hotOrderOf(row, idx)
          forcedVenue = orderedVenues[(order - 1) % orderedVenues.length]
        }
        const buddy = makeBuddyRow(cfg, row, idx, venueMap, base, now, venueByName, forcedVenue)
        if (!buddy) {
          if (dropSamples.length < 2) dropSamples.push(rowKeysPreview(row))
        } else if (isHotTypeDisabled(buddy.sport || cfg.sport)) {
          // 管理员关闭的热场搭子种类：不生成，不参与显示与计数
        } else {
          made++
          buddies.push(buddy)
          const aid = buddy.locId
          let a = assoc[aid]
          if (!a) {
            a = assoc[aid] = { hotBuddyCount: 0, hotBuddyIds: [], hotBuddies: [] }
          }
          a.hotBuddyCount++
          a.hotBuddyIds.push(buddy.id)
          a.hotBuddies.push({
            id: buddy.id,
            name: buddy.name,
            gender: buddy.gender,
            intro: buddy.subtitle,
            meetAt: buddy.meetAt,
            meetTs: buddy.meetTs
          })
        }
        if ((idx + 1) % HOT_CHUNK === 0) await yieldToMain()
      }
      if (hotRows.length) {
        console.log(
          '[zipData] 静态搭子', cfg.key,
          '原始', hotRows.length, '生成', made, '场馆索引', venueRows.length,
          dropSamples.length ? '未生成样例字段：' + dropSamples.join(' | ') : ''
        )
      }
      // 每张表处理完也让出一帧，保证界面交互不被连续占用
      await yieldToMain()
    }
    // 生成期间已被新的设置变更触发重建：丢弃本次结果
    if (gen !== _rebuildGen) return
    _buddies = buddies
    _assoc = assoc
    _memo = null
    // 生成结果只放内存：数千条搭子写入 storage 会超出单 key 1MB 限制而失败；
    // 同时清理旧版本可能残留的 storage key 释放空间
    try {
      wx.removeStorageSync(BUDDIES_KEY)
      wx.removeStorageSync(ASSOC_KEY)
    } catch (e) {
      /* 忽略清理失败 */
    }
    notifyUpdated()
  })()
  _rebuildPromise = run
  run.then(
    () => {
      if (_rebuildPromise === run) _rebuildPromise = null
    },
    () => {
      if (_rebuildPromise === run) _rebuildPromise = null
    }
  )
  return run
}

/* ---------------- 对外读取 ---------------- */

function loadCache() {
  if (_memo) return _memo
  // 内存中的静态搭子尚未生成（如页面早于 ensure 读取）：改为异步分批生成，
  // 本次先返回当前可用数据（可能为空），生成完成后通过 onUpdated 通知页面刷新
  if (_buddies === null || _assoc === null) {
    rebuildBuddiesAsync(Date.now()).catch(() => {})
  }
  const venues = {}
  const poiByCollection = {}
  TABLES.forEach((cfg) => {
    const rows = readArray(cfg.key)
      .map((r) => normalizeVenueRow(cfg, r))
      .filter(Boolean)
    venues[cfg.key] = rows
    if (cfg.isPoi && cfg.collection) poiByCollection[cfg.collection] = rows
  })
  const buddies = _buddies || []
  const assoc = _assoc || {}
  _memo = { venues, poiByCollection, buddies, assoc }
  return _memo
}

/** god.zip 缓存的免费球场 / 运动场馆行（供 table.allVenues 合并） */
function godVenueRows() {
  const cache = loadCache()
  const out = []
  TABLES.forEach((cfg) => {
    if (cfg.isPoi) return
    ;(cache.venues[cfg.key] || []).forEach((row) => out.push(row))
  })
  return out
}

/** 指定 POI 集合对应的 god.zip 场馆行（供运动卡片模式与云端 POI 合并） */
function poiRowsForCollection(collection) {
  const name = String(collection || '').trim()
  if (!name || name === 'custom') return []
  return loadCache().poiByCollection[name] || []
}

/** hot.zip 生成的搭子行 */
function generatedBuddies() {
  return loadCache().buddies
}

/**
 * 当前城市从 god.zip 城市匹配文件生成的 hotbuddy 行（供同步到云端搭子分表）。
 * 只有本次 god.zip 中确实匹配到当前城市文件时才返回数据。
 */
function cityGodBuddies(city) {
  const target = String(city || currentCityName()).trim()
  const meta = readStorage(META_KEY, {})
  if (!meta || !Array.isArray(meta.godCityFiles) || !meta.godCityFiles.length) return []
  if (meta.godCity && meta.godCity !== target) return []
  return loadCache().buddies.filter((row) => {
    if (!row || !row.fromHot) return false
    const c = String(row.city || '').trim()
    return !c || c === target
  })
}

/** 场馆关联的搭子信息（由 hot 文件按场馆 id 匹配生成） */
function assocForVenue(id) {
  const a = loadCache().assoc[String(id || '')]
  return a || EMPTY_ASSOC
}

function getGodRows(key) {
  return readArray(key)
}

function getHotRows(key) {
  return readArray(key)
}

function getMeta() {
  return Object.assign({}, readStorage(META_KEY, {}))
}

/**
 * 首次启动缓存入口（幂等，同一会话只执行一次）：
 *   无缓存 → 下载并解压 god.zip / hot.zip；
 *   hot 缓存不是当天 → 尝试刷新 hot.zip（失败则继续用旧缓存）；
 *   每次都会按当天日期重建搭子（「第一天 / 第二天」相对当天计算）。
 */
function ensure() {
  if (_ensurePromise) return _ensurePromise
  _ensurePromise = (async () => {
    const result = {
      ok: false,
      downloadedGod: false,
      downloadedHot: false,
      venueCount: 0,
      buddyCount: 0
    }
    const meta = Object.assign({}, readStorage(META_KEY, {}))
    const today = todayKey(Date.now())
    const info = await readBackupInfo()
    // 上次缓存为空（旧版本 / zip 内容异常）或云端 god.zip 文件已更换时重新下载，避免一直停留在空数据 / 旧数据
    const remoteGodId = String((info && info.godFileID) || '')
    const needGod =
      !meta.godAt ||
      !(Number(meta.godCount) > 0) ||
      (!!remoteGodId && meta.godFileID !== remoteGodId) ||
      (!!meta.godCity && meta.godCity !== currentCityName())
    const needHot = !meta.hotAt || meta.hotDay !== today || !(Number(meta.hotCount) > 0)
    const baseDir = (wx.env && wx.env.USER_DATA_PATH ? wx.env.USER_DATA_PATH : '') + '/zipcache'

    if (needGod) {
      const godCandidates = buildFileCandidates(info, 'god')
      if (!godCandidates.length) {
        console.log('[zipData] 未找到 god.zip 的云端文件信息（sync_flags/backup 缺失）')
      }
      const zipPath = await downloadFirst(godCandidates)
      if (zipPath) {
        try {
          const dir = await unzipTo(zipPath, baseDir + '/god')
          const files = readDirFiles(dir, [])
          const parsed = parseZipEntries(files, 'god')
          // 按城市命名的文件：只处理名称匹配当前城市的文件
          const cityParsed = parseCityFiles(files, currentCityName())
          Object.keys(cityParsed.god).forEach((key) => {
            parsed.god[key] = (parsed.god[key] || []).concat(cityParsed.god[key])
          })
          Object.keys(cityParsed.hot).forEach((key) => {
            parsed.hot[key] = (parsed.hot[key] || []).concat(cityParsed.hot[key])
          })
          let godRows = 0
          GOD_KEYS.forEach((key) => {
            const cfg = TABLES.find((t) => t.key === key)
            let rows = parsed.god[key] || []
            rows = cfg
              ? rows.map((r) => normalizeVenueRow(cfg, r)).filter(Boolean)
              : (Array.isArray(rows) ? rows : [])
            if (rows.length) godRows += rows.length
            // 空表不覆盖已有缓存：避免 zip 文件命名 / 内容异常时清空本机场馆数据
            if (rows.length) writeStorage(key, rows)
          })
          Object.keys(parsed.hot).forEach((hk) => {
            if (HOT_KEYS.indexOf(hk) >= 0) {
              const rows = parsed.hot[hk]
              if (Array.isArray(rows) && rows.length) writeStorage(hk, rows)
            }
          })
          // 记录本次匹配到当前城市的 zip 文件（供 hotbuddy 生成后同步云端数据库）
          meta.godFileID = remoteGodId || meta.godFileID || ''
          meta.godCity = cityParsed.matched.length ? currentCityName() : ''
          meta.godCityFiles = cityParsed.matched
          meta.godCityHotRows = cityParsed.hotRows
          result.cityMatched = cityParsed.matched
          result.cityHotRows = cityParsed.hotRows
          // 解析到数据才记录缓存时间：zip 内容异常 / 为空时下次启动重试
          if (godRows > 0 || cityParsed.hotRows > 0) {
            meta.godAt = Date.now()
            meta.godCount = godRows + cityParsed.hotRows
          } else {
            meta.godCount = 0
          }
          result.downloadedGod = true
          console.log(
            '[zipData] god.zip 解压完成：文件', files.map((f) => f.name).join(','),
            '有效记录', godRows,
            cityParsed.matched.length ? ('城市匹配文件 ' + cityParsed.matched.join(',') + ' hot 行 ' + cityParsed.hotRows) : ''
          )
        } catch (e) {
          console.log('[zipData] god.zip 解压失败', e)
        }
      }
    }

    if (needHot) {
      const hotCandidates = buildFileCandidates(info, 'hot')
      if (!hotCandidates.length) {
        console.log('[zipData] 未找到 hot.zip 的云端文件信息（sync_flags/backup 缺失）')
      }
      const zipPath = await downloadFirst(hotCandidates)
      if (zipPath) {
        try {
          const dir = await unzipTo(zipPath, baseDir + '/hot')
          const files = readDirFiles(dir, [])
          const parsed = parseZipEntries(files, 'hot')
          let hotRows = 0
          HOT_KEYS.forEach((key) => {
            const rows = parsed.hot[key] || []
            if (Array.isArray(rows)) hotRows += rows.length
            // 空表不覆盖已有缓存
            if (Array.isArray(rows) && rows.length) writeStorage(key, rows)
          })
          // 解析到数据才记录当天已刷新：zip 内容异常 / 为空时下次启动重试
          if (hotRows > 0) {
            meta.hotAt = Date.now()
            meta.hotDay = today
            meta.hotCount = hotRows
          } else {
            meta.hotCount = 0
          }
          result.downloadedHot = true
          const hotTableLog = Object.keys(parsed.hot)
            .map((k) => k + ':' + ((parsed.hot[k] && parsed.hot[k].length) || 0))
            .join(',')
          console.log(
            '[zipData] hot.zip 解压完成：文件', files.map((f) => f.name).join(','),
            '解析表', hotTableLog || '无', '记录', hotRows
          )
          if (!Object.keys(parsed.hot).length && files.length) {
            files.slice(0, 4).forEach((f) => {
              console.log('[zipData] hot.zip 未识别文件', f.name, '结构', contentShape(f.content))
            })
          }
        } catch (e) {
          console.log('[zipData] hot.zip 解压失败', e)
        }
      }
    }

    writeStorage(META_KEY, meta)
    await rebuildBuddiesAsync(Date.now())
    _memo = null
    const cache = loadCache()
    result.ok = true
    result.venueCount = TABLES.reduce((n, t) => n + (cache.venues[t.key] || []).length, 0)
    result.buddyCount = cache.buddies.length
    console.log('[zipData] 本地缓存就绪：场馆', result.venueCount, '静态搭子', result.buddyCount)
    return result
  })().catch((e) => {
    _ensurePromise = null
    console.log('[zipData] 初始化异常', e)
    return { ok: false, downloadedGod: false, downloadedHot: false, venueCount: 0, buddyCount: 0 }
  })
  return _ensurePromise
}

/** 管理员上传 / 更新 zip 后清空元信息与缓存，下一次 ensure 重新下载 */
function refresh() {
  _ensurePromise = null
  _rebuildPromise = null
  _memo = null
  _buddies = null
  _assoc = null
  _cloudInfoCache = null
  try {
    wx.removeStorageSync(META_KEY)
  } catch (e) {
    /* 忽略 */
  }
}

module.exports = {
  ensure,
  invalidate,
  refresh,
  onUpdated,
  getBackupInfo: readBackupInfo,
  getCloudRoot,
  mergeBackupInfo,
  isReady: function () {
    const m = readStorage(META_KEY, {})
    return !!(m && (m.godAt || m.hotAt))
  },
  godVenueRows,
  poiRowsForCollection,
  generatedBuddies,
  cityGodBuddies,
  assocForVenue,
  getGodRows,
  getHotRows,
  getMeta,
  getHotBuddyTypes,
  getHotDisabled,
  setHotDisabled,
  TABLES,
  STORAGE_KEYS: {
    META_KEY,
    BUDDIES_KEY,
    ASSOC_KEY,
    GOD_KEYS,
    HOT_KEYS
  }
}
