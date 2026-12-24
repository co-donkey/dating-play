/**
 * 三张数据表格的读写：免费球场 / 运动场馆 / 附近搭子
 *
 * 表格文件：data/table-free.js、data/table-training.js、data/table-buddy.js
 * 运行时新增记录写入 wx.storage（小程序不能写包内文件），读取时与表格文件 rows 合并。
 */
const freeTable = require('../data/table-free')
const trainingTable = require('../data/table-training')
const buddyTable = require('../data/table-buddy')

const TABLES = {
  free: freeTable,
  training: trainingTable,
  buddy: buddyTable
}

/** 新增记录的展示样式（price：free 免费绿 / paid 收费红） */
const STYLE = {
  free: {
    badge: '免费',
    badgeColor: '#16a34a',
    bg: 'linear-gradient(135deg, #34d399 0%, #059669 100%)'
  },
  paid: {
    badge: '收费',
    badgeColor: '#dc2626',
    bg: 'linear-gradient(135deg, #f87171 0%, #b91c1c 100%)'
  },
  training: {
    badge: '训练',
    badgeColor: '#2563eb',
    bg: 'linear-gradient(135deg, #60a5fa 0%, #1d4ed8 100%)'
  },
  buddy: {
    badge: '搭子',
    badgeColor: '#db2777',
    bg: 'linear-gradient(135deg, #f472b6 0%, #9d174d 100%)'
  }
}

/** 分类对应的默认 price（免费球场 free / 运动场馆 paid / 搭子 空） */
function priceOf(category, price) {
  if (price) return price
  if (category === 'free') return 'free'
  if (category === 'training') return 'paid'
  return ''
}

let cache = null
/** 当前运动卡片入口对应的云端 POI 场馆（只合并到 allVenues，不写本地表） */
let sportVenues = []
/** 免费球场 / 运动场馆 tab 的云端 POI 场馆（按当前城市加载，只合并到 allVenues，不写本地表） */
let poiVenues = []

/** 设置入口运动对应的云端 POI 场馆；传空数组即退出该运动模式 */
function setSportVenues(list) {
  sportVenues = Array.isArray(list) ? list : []
  cache = null
}

/** 设置免费球场 / 运动场馆 tab 的云端 POI 场馆；传空数组即清空 */
function setPoiVenues(list) {
  poiVenues = Array.isArray(list) ? list : []
  cache = null
}

function tableOf(category) {
  return TABLES[category] || TABLES.free
}

function labelOf(category) {
  return tableOf(category).name
}

function pad(n) {
  return n < 10 ? '0' + n : '' + n
}

function formatTime(ts) {
  const d = new Date(ts || Date.now())
  return (
    d.getFullYear() +
    '-' +
    pad(d.getMonth() + 1) +
    '-' +
    pad(d.getDate()) +
    ' ' +
    pad(d.getHours()) +
    ':' +
    pad(d.getMinutes())
  )
}

/** 读取一张表的全部行：表格文件 rows + storage 新增 */
function rows(category) {
  const t = tableOf(category)
  let stored = []
  try {
    stored = wx.getStorageSync(t.storageKey)
  } catch (e) {
    stored = []
  }
  return t.rows.concat(Array.isArray(stored) ? stored : [])
}

/** 行数据 → 列表/详情可直接使用的场地结构 */
function toVenue(row) {
  const codeFields = row && row.category !== 'buddy' ? decodeVenueCode(row.venueCode, row) : null
  if (codeFields) row = Object.assign({}, row, codeFields)
  const price = priceOf(row.category, row.price)
  const style = price === 'paid' ? STYLE.paid : STYLE[row.category] || STYLE.free
  const lat = Number(row.latitude)
  const lng = Number(row.longitude)
  const mediaInfo = venueMediaInfo(row)
  const media = mediaInfo.images.map((url, i) => {
    const original = (row.media || []).find((m) => m && m.url === url) || {}
    return Object.assign(
      { type: 'image', url, title: '上传图片 ' + (i + 1), bg: style.bg },
      original
    )
  })
  return {
    id: row.id,
    category: row.category,
    price,
    gender: row.gender || '',
    name: row.name,
    // 运动场馆列表不显示「我添加的运动场馆」默认副标题
    subtitle: row.subtitle || (row.category === 'training' ? '' : '我添加的' + labelOf(row.category)),
    desc: row.desc || '暂未填写描述',
    address: row.address || '未填写地址',
    latitude: lat,
    longitude: lng,
    city: row.city || '',
    // 场馆标注者昵称（游客统一记「游客」，旧记录为空）
    creator: row.creator || '',
    // 保存该条记录时的登录昵称（旧记录为空）
    loginNick: row.loginNick || '',
    // 标注时间（保存时刻）
    createdAtText: formatTime(row.createdAt),
    // 球场 / 场馆列表：角标显示添加者昵称 + 标注（如「张三标注 · 免费」「游客标注 · 收费」）
    badge: (function () {
      const who = row.category !== 'buddy' && row.creator ? String(row.creator).trim() : ''
      return who ? style.badge.replace('我', who) : style.badge
    })(),
    badgeColor: style.badgeColor,
    bg: style.bg,
    tags: ['我添加'],
    meta: (function () {
      const meta = [{ label: '添加时间', value: formatTime(row.createdAt) }]
      const expireAt = Number(row.expireAt) || 0
      if (expireAt) meta.push({ label: '有效期至', value: formatTime(expireAt) })
      const yn = (v) => (v === 'no' ? '无' : v === 'yes' ? '有' : '')
      if (row.venueType === 'outdoor') {
        if (row.hasNet) meta.unshift({ label: '球网', value: yn(row.hasNet) })
        if (row.hasCourt) meta.unshift({ label: '地胶', value: yn(row.hasCourt) })
        if (row.hasFence) meta.unshift({ label: '围挡', value: yn(row.hasFence) })
        if (row.hasLight) meta.unshift({ label: '灯光', value: yn(row.hasLight) })
      }
      if (row.openTime) meta.unshift({ label: '开放时间', value: row.openTime })
      if (row.courtCount !== undefined && row.courtCount !== null && row.courtCount !== '') {
        meta.unshift({ label: '球台数量', value: Number(row.courtCount) + ' 张' })
      }
      if (row.venueType) {
        meta.unshift({ label: '场地类型', value: row.venueType === 'indoor' ? '室内' : '户外' })
      }
      return meta
    })(),
    venueType: row.venueType || '',
    venueCode: row.venueCode || encodeVenueCode(row),
    courtCount: Number(row.courtCount) || 0,
    hasFence: row.hasFence || '',
    hasLight: row.hasLight || '',
    hasCourt: row.hasCourt || '',
    hasNet: row.hasNet || '',
    openMode: row.openMode || '',
    openStart: row.openStart || '',
    openEnd: row.openEnd || '',
    openStart2: row.openStart2 || '',
    openEnd2: row.openEnd2 || '',
    openTime: row.openTime || '',
    avatar: row.avatar || '',
    voice: row.voice || '',
    voiceDuration: row.voiceDuration || 0,
    // 搭子：入口运动类别（乒乓球 / 羽毛球 / 定制关键词等）
    sport: row.sport || '',
    // 搭子：关联的球场 / 场馆 id（约定位置选了球场或场馆时记录）
    locId: row.locId || '',
    // 搭子：发布地点（发布找搭子信息时的实际位置，含逆地理编码回填的地址文本），与约定地点区分
    publishLocation: row.publishLocation || null,
    // 定制关键词搭子：选择的约定位置（坐标 + 文本 + 关联场馆 id）
    selectedLocation: row.selectedLocation || null,
    // 搭子：约定时间（显示文本 + 时间戳，用于排序）
    meetAt: row.meetAt || '',
    meetTs: Number(row.meetTs) || 0,
    // 有效期时间戳（搭子：约定时间 + 2 小时；0 表示长期有效）
    expireAt: Number(row.expireAt) || 0,
    video: mediaInfo.videoUrl
      ? (row.video && typeof row.video === 'object'
          ? Object.assign({}, row.video, { url: mediaInfo.videoUrl })
          : { url: mediaInfo.videoUrl, poster: row.videoThumb || '', bg: style.bg })
      : null
      ? { title: '搭子视频', url: row.video, poster: row.videoThumb || '', bg: style.bg }
      : null,
    phone: row.phone || '',
    media,
    // 非用户发布的静态搭子：与邀请搭子表单发布的记录区分，不写入云端、不可按云端记录删除
    fromHot: !!row.fromHot,
    userAdded: !row.fromHot,
    // 本地新增 / 修改尚未推送到云端的记录（false），用于跳过云端有效性检查
    cloudSynced: row.cloudSynced !== false
  }
}

/** 全部新增记录（三张表合并），带缓存：
 * 「附近搭子」页签的闪烁定时器每 600ms 调 _syncMarkers → allVenues()，
 * 不缓存时每次都全量读 storage 重建 —— 循环反复执行大量重复读取。
 * 缓存由所有写函数（add / remove / update / purge）置空失效 */
function allVenues() {
  if (cache) return cache
  const out = []
  const seen = {}
  Object.keys(TABLES).forEach((category) => {
    rows(category).forEach((row) => {
      const venue = toVenue(Object.assign({ category }, row))
      if (venue && venue.id) seen[venue.id] = true
      out.push(venue)
    })
  })
  if (poiVenues.length) {
    poiVenues.forEach((v) => {
      if (!v || !v.id || seen[v.id]) return
      seen[v.id] = true
      out.push(v)
    })
  }
  if (sportVenues.length) out.push.apply(out, sportVenues)
  cache = out
  return out
}

/** 外部（云端同步合并等）直接写表 storage 后调用：清空 allVenues 缓存 */
function invalidateCache() {
  cache = null
}

/**
 * 表记录分级写入（与 utils/cloud.js 的 writeTableStorage 同策略）：
 * 写入前按体积预估，超限就主动精简 / 截断，避免「先写满 1MB 失败」再兜底重试的开销。
 * 云端拉回的搭子可达数千条，整包超过 wx.setStorageSync 单 key 1MB 上限；
 * 直接 setStorageSync 会抛异常中断保存流程（邀请搭子点确定无反应的根因）。
 * 普通用户记录优先级最高，只有 fromHot 暖场记录会被精简 / 先截断。
 */
const SLIM_HOT_FIELDS = [
  'id', 'category', 'price', 'gender', 'avatar', 'name', 'subtitle', 'sport',
  'locId', 'venueKey', 'address', 'latitude', 'longitude', 'city',
  'createdAt', 'updatedAt', 'meetAt', 'meetTs', 'expireAt',
  'fromHot', 'hotSource', 'warmDay', 'warmSlot', 'cloudSynced', 'isHistory'
]

/** 序列化体积安全阈值（微信 storage 单 key 1MB，预留序列化 / UTF-8 放大余量） */
const STORAGE_SAFE = 900 * 1024

function slimHotRow(row) {
  const out = {}
  SLIM_HOT_FIELDS.forEach((k) => {
    const v = row[k]
    if (v !== '' && v !== null && v !== undefined) out[k] = v
  })
  return out
}

/** 估算序列化体积（UTF-16 码元数，近似 storage 单 key 1MB 上限；序列化失败视为超限） */
function estimateStorageSize(rows) {
  try {
    return JSON.stringify(rows).length
  } catch (e) {
    return Number.MAX_SAFE_INTEGER
  }
}

/**
 * 表记录分级写入（详细结果版）：返回 { ok, kept, total, mode }。
 * 前置按体积预估，超限主动精简 / 截断，避免「先写满 1MB 失败」再兜底重试的开销。
 * 供外部（如 warmBuddyLocal.mergeToLocalBuddy）复用，统一写入策略。
 */
function writeTableRowsDetailed(storageKey, list) {
  const write = (rows) => {
    try {
      wx.setStorageSync(storageKey, rows)
      return true
    } catch (e) {
      return false
    }
  }
  // 前置预估：体积安全直接完整写入，省掉「先写满 1MB 失败」这一次探测开销
  if (estimateStorageSize(list) <= STORAGE_SAFE && write(list)) {
    return { ok: true, kept: list.length, total: list.length, mode: 'full' }
  }

  // 超限：普通用户记录完整保留 + 暖场记录精简字段
  const others = list.filter((r) => !r || r.fromHot !== true)
  const hot = list.filter((r) => r && r.fromHot === true).map(slimHotRow)
  if (write(others.concat(hot))) {
    console.warn('[table] ' + storageKey + ' 精简暖场字段后写入成功，条数=', others.length + hot.length)
    return { ok: true, kept: others.length + hot.length, total: list.length, mode: 'slim' }
  }

  // 精简后仍超限：按体积估算直接算出暖场最多保留条数（最近优先），替代二分试错
  const othersSize = estimateStorageSize(others)
  const hotSize = estimateStorageSize(hot)
  const perHot = hot.length ? hotSize / hot.length : 0
  const keep = perHot > 0 ? Math.max(0, Math.floor((STORAGE_SAFE - othersSize) / perHot)) : 0
  const keptHot = hot.slice(Math.max(0, hot.length - keep))
  if (write(others.concat(keptHot))) {
    console.warn('[table] ' + storageKey + ' 超限，本地仅缓存 ' + (others.length + keptHot.length) + '/' + list.length + ' 条（完整数据以云端为准）')
    return { ok: true, kept: others.length + keptHot.length, total: list.length, mode: 'truncated' }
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
    console.warn('[table] ' + storageKey + ' 仅缓存 ' + (others.length + kept) + '/' + list.length + ' 条（storage 上限），完整数据以云端为准')
    return { ok: true, kept: others.length + kept, total: list.length, mode: 'truncated' }
  }
  // 普通记录本身超限（媒体字段很多）：二分截断普通记录（最近优先）
  const keptOthers = maxFit([], others.slice().reverse())
  if (keptOthers > 0) {
    console.warn('[table] ' + storageKey + ' 普通记录超限，仅缓存最近 ' + keptOthers + '/' + others.length + ' 条')
    return { ok: true, kept: keptOthers, total: list.length, mode: 'truncated-user' }
  }
  console.error('[table] ' + storageKey + ' 写入彻底失败，本地缓存不可用；云端数据不受影响')
  return { ok: false, kept: 0, total: list.length, mode: 'failed' }
}

/** 表记录分级写入（布尔版）：内部调用 writeTableRowsDetailed */
function writeTableRows(storageKey, list) {
  return writeTableRowsDetailed(storageKey, list).ok
}

/** 追加一条记录到指定表格 */
function add(category, data) {
  const t = tableOf(category)
  let stored = []
  try {
    stored = wx.getStorageSync(t.storageKey)
  } catch (e) {
    stored = []
  }
  const list = Array.isArray(stored) ? stored.slice() : []
  const row = {
    id: 'u-' + category + '-' + Date.now(),
    category,
    // 邀请搭子表单等客户端保存的记录：明确标记为未同步，由云端同步推送到其他客户端
    cloudSynced: false,
    fromHot: false,
    price: priceOf(category, data.price),
    gender: data.gender || '',
    avatar: data.avatar || '',
    voice: data.voice || '',
    voiceDuration: Number(data.voiceDuration) || 0,
    video: data.video || '',
    videoThumb: data.videoThumb || '',
    name: data.name,
    // 发布者归属：creator = 搭子昵称（或场馆标注者昵称），loginNick = 保存时的登录昵称。
    // 管理端「发布历史」据此把记录归属到具体用户（_buildReviewUserDetail 的 isMine 依赖这两个字段）
    creator: data.creator || '',
    loginNick: data.loginNick || '',
    subtitle: data.subtitle || '',
    desc: data.desc || '',
    address: data.address || '',
    phone: data.phone || '',
    latitude: Number(data.latitude),
    longitude: Number(data.longitude),
    city: data.city || '',
    images: Array.isArray(data.images) ? data.images.slice() : [],
    // 场地表单：室内/户外、数量、围挡、灯光、开放时间
    venueType: data.venueType || '',
    venueCode: data.venueCode || (category !== 'buddy' ? encodeVenueCode(data) : ''),
    courtCount: Number(data.courtCount) || 0,
    hasFence: data.hasFence || '',
    hasLight: data.hasLight || '',
    hasCourt: data.hasCourt || '',
    hasNet: data.hasNet || '',
    openMode: data.openMode || '',
    openStart: data.openStart || '',
    openEnd: data.openEnd || '',
    openStart2: data.openStart2 || '',
    openEnd2: data.openEnd2 || '',
    openTime: data.openTime || '',
    createdAt: Date.now(),
    // 搭子：运动类别（来自欢迎页卡片入口，如 乒乓球 / 羽毛球 / 游泳）
    sport: String(data.sport || ''),
    // 搭子：关联的球场 / 场馆 id（约定位置选了球场或场馆时记录）
    locId: data.locId || '',
    // 搭子：约定时间（显示文本 + 时间戳）
    meetAt: data.meetAt || '',
    meetTs: Number(data.meetTs) || 0,
    // 定制关键词搭子：发布的关键词、发布信息时的位置、选择的约定位置
    keyword: String(data.keyword || ''),
    publishLocation: data.publishLocation || null,
    selectedLocation: data.selectedLocation || null,
    // 有效期（搭子：发布 2 小时后自动清除），0 表示长期有效
    expireAt: Number(data.expireAt) || 0
  }
  list.push(row)
  writeTableRows(t.storageKey, list)
  cache = null
  return row
}

/** 按昵称删除一条运行时新增记录，返回是否删到 */
function removeByName(category, name) {
  const t = tableOf(category)
  let stored = []
  try {
    stored = wx.getStorageSync(t.storageKey)
  } catch (e) {
    return false
  }
  if (!Array.isArray(stored)) return false
  const key = String(name || '').trim()
  const kept = stored.filter((r) => !r || String(r.name || '').trim() !== key)
  if (kept.length === stored.length) return false
  if (!writeTableRows(t.storageKey, kept)) return false
  cache = null
  return true
}

/** 按记录 id 删除一条运行时新增记录（同名多条时只删指定的一条），返回是否删到 */
function removeById(category, id) {
  const t = tableOf(category)
  let stored = []
  try {
    stored = wx.getStorageSync(t.storageKey)
  } catch (e) {
    return false
  }
  if (!Array.isArray(stored)) return false
  const key = String(id || '')
  if (!key) return false
  const kept = stored.filter((r) => !r || String(r.id || '') !== key)
  if (kept.length === stored.length) return false
  if (!writeTableRows(t.storageKey, kept)) return false
  cache = null
  return true
}

/**
 * 清除超过有效期的运行时记录（如搭子发布超过 2 小时）
 * maxAge：毫秒；返回被清除的记录数组（含 id，供云端标记无效 / 历史数据）
 */
function purgeExpired(category, maxAge) {
  const t = tableOf(category)
  let stored = []
  try {
    stored = wx.getStorageSync(t.storageKey)
  } catch (e) {
    return []
  }
  if (!Array.isArray(stored) || !stored.length) return []
  const now = Date.now()
  const removedRows = []
  const kept = stored.filter((r) => {
    if (!r) return false
    const expireAt = Number(r.expireAt) || 0
    let valid = true
    if (expireAt) valid = now < expireAt
    else {
      const createdAt = Number(r.createdAt) || 0
      if (createdAt) valid = now - createdAt < maxAge
    }
    if (!valid) removedRows.push(r)
    return valid
  })
  if (!removedRows.length) return []
  if (!writeTableRows(t.storageKey, kept)) return []
  cache = null
  return removedRows
}

/** 按昵称查找一条记录（内置表格行 + 运行时新增），找不到返回 null */
function findByName(category, name) {
  const key = String(name || '').trim()
  if (!key) return null
  const list = rows(category).filter((r) => r && String(r.name || '').trim() === key)
  return list.length ? list[list.length - 1] : null
}

/** 按昵称更新一条运行时新增记录（找不到返回 false） */
function updateByName(category, name, data) {
  const t = tableOf(category)
  let stored = []
  try {
    stored = wx.getStorageSync(t.storageKey)
  } catch (e) {
    stored = []
  }
  if (!Array.isArray(stored)) return false
  const key = String(name || '').trim()
  const idx = stored.findIndex((r) => r && String(r.name || '').trim() === key)
  if (idx < 0) return false
  // 更新后打上未同步标记：下次云端同步时把新内容推送到远端
  stored[idx] = Object.assign({}, stored[idx], data || {}, { updatedAt: Date.now(), cloudSynced: false })
  if (!writeTableRows(t.storageKey, stored)) return false
  cache = null
  return true
}

/** 更新某条运行时新增记录的位置（地图上拖动图标后保存） */
function updatePosition(category, id, latitude, longitude) {
  const t = tableOf(category)
  let stored = []
  try {
    stored = wx.getStorageSync(t.storageKey)
  } catch (e) {
    stored = []
  }
  if (!Array.isArray(stored)) return false
  const idx = stored.findIndex((r) => r && r.id === id)
  if (idx < 0) return false
  stored[idx].latitude = Number(latitude)
  stored[idx].longitude = Number(longitude)
  // 位置更新后重新推送云端
  stored[idx].cloudSynced = false
  if (!writeTableRows(t.storageKey, stored)) return false
  cache = null
  return true
}

/** 按记录 id 更新一条运行时新增记录（管理员审核场馆信息后写回正式表） */
function updateById(category, id, data) {
  const t = tableOf(category)
  let stored = []
  try {
    stored = wx.getStorageSync(t.storageKey)
  } catch (e) {
    stored = []
  }
  if (!Array.isArray(stored)) return false
  const idx = stored.findIndex((r) => r && r.id === id)
  if (idx < 0) return false
  stored[idx] = Object.assign({}, stored[idx], data || {}, { updatedAt: Date.now(), cloudSynced: false })
  if (!writeTableRows(t.storageKey, stored)) return false
  cache = null
  return true
}

/** 标记某条记录已与云端一致（管理员详情直存成功后调用，避免下一轮同步重复推送） */
function markSynced(category, id) {
  const t = tableOf(category)
  let stored = []
  try {
    stored = wx.getStorageSync(t.storageKey)
  } catch (e) {
    return false
  }
  if (!Array.isArray(stored)) return false
  const idx = stored.findIndex((r) => r && r.id === id)
  if (idx < 0) return false
  stored[idx].cloudSynced = true
  if (!writeTableRows(t.storageKey, stored)) return false
  cache = null
  return true
}

/** 某张表的记录条数 */
function count(category) {
  return rows(category).length
}

/** 统一提取场地图片 / 视频：兼容 images URL 数组、media 对象数组、字符串或对象视频 */
function venueMediaInfo(v) {
  const src = v || {}
  let images = Array.isArray(src.images) ? src.images.filter(Boolean).slice() : []
  // 有 venueCode 的正式记录以 images 为准；images 为空就是已删除，不能再回退到旧 media
  if (!images.length && !(src.venueCode && Array.isArray(src.images))) {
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
  return {
    images,
    videoUrl,
    hasVideo: !!videoUrl,
    hasMedia: images.length > 0 || !!videoUrl
  }
}

/**
 * 12 位场地特征字符串：
 *   [0] 场地类型 0=室内 1=户外
 *   [1..4] 灯光 / 围挡 / 地胶 / 球网 0=无 1=有
 *   [5] 开放模式 0=全天 1=分段
 *   [6..7] 球台数量（00-99）
 *   [8] 图片数量（0-9，0=无）
 *   [9] 视频 0=无 1=有
 *   [10] 语音留言 0=无 1=有
 *   [11] 文字信息 0=无 1=有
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

/** 特征字符串 → 表单字段；开放时段时间不在编码内，沿用 base 中的时间 */
function decodeVenueCode(code, base) {
  let s = String((code && code.venueCode) || code || '')
  const b = base || {}
  // 兼容旧的 8 位 code：用 base 中已有的媒体 / 描述补出后四位
  if (/^\d{8}$/.test(s)) {
    s = encodeVenueCode(Object.assign({}, b, {
      venueType: s[0] === '0' ? 'indoor' : 'outdoor',
      hasLight: s[1] === '1' ? 'yes' : 'no',
      hasFence: s[2] === '1' ? 'yes' : 'no',
      hasCourt: s[3] === '1' ? 'yes' : 'no',
      hasNet: s[4] === '1' ? 'yes' : 'no',
      openMode: s[5] === '0' ? 'allday' : 'daily',
      courtCount: parseInt(s.slice(6, 8), 10) || 0
    }))
  }
  if (!/^\d{12}$/.test(s)) return null
  const out = {
    venueType: s[0] === '0' ? 'indoor' : 'outdoor',
    hasLight: s[1] === '1' ? 'yes' : 'no',
    hasFence: s[2] === '1' ? 'yes' : 'no',
    hasCourt: s[3] === '1' ? 'yes' : 'no',
    hasNet: s[4] === '1' ? 'yes' : 'no',
    openMode: s[5] === '0' ? 'allday' : 'daily',
    courtCount: parseInt(s.slice(6, 8), 10) || 0,
    imageCount: parseInt(s[8], 10) || 0,
    hasVideo: s[9] === '1',
    hasVoice: s[10] === '1',
    hasText: s[11] === '1',
    needSupplement: s[8] === '0' && s[9] === '0'
  }
  out.openStart = b.openStart || '08:00'
  out.openEnd = b.openEnd || '21:00'
  out.openStart2 = b.openStart2 || ''
  out.openEnd2 = b.openEnd2 || ''
  if (out.openMode === 'allday') {
    out.openTime = '全天'
  } else {
    out.openTime = b.openTime || '每天 ' + out.openStart + '-' + out.openEnd +
      (out.openStart2 && out.openEnd2 ? '，' + out.openStart2 + '-' + out.openEnd2 : '')
  }
  return out
}

/**
 * 特征值 → 需要额外检索的云数据库字段指针。
 * 条件 / 数量 / 媒体标志都由 code 表达，只取 code 指示存在的字段，不枚举对象内容。
 */
function venueCodeFields(code) {
  const d = decodeVenueCode(code)
  if (!d) return []
  const fields = []
  if (d.openMode === 'daily') {
    fields.push('openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime')
  }
  if (d.imageCount > 0) fields.push('images')
  if (d.hasVideo) fields.push('video', 'videoThumb')
  if (d.hasVoice) fields.push('voice', 'voiceDuration')
  if (d.hasText) fields.push('desc')
  return fields
}

module.exports = {
  TABLES,
  add,
  allVenues,
  count,
  decodeVenueCode,
  encodeVenueCode,
  venueCodeFields,
  venueMediaInfo,
  findByName,
  formatTime,
  invalidateCache,
  labelOf,
  purgeExpired,
  removeById,
  removeByName,
  rows,
  setSportVenues,
  setPoiVenues,
  updateById,
  markSynced,
  updateByName,
  updatePosition,
  estimateStorageSize,
  STORAGE_SAFE,
  writeTableRows,
  writeTableRowsDetailed
}
