/**
 * 三张数据表格的读写：免费球场 / 训练场馆 / 附近搭子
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

/** 分类对应的默认 price（免费球场 free / 训练场馆 paid / 搭子 空） */
function priceOf(category, price) {
  if (price) return price
  if (category === 'free') return 'free'
  if (category === 'training') return 'paid'
  return ''
}

let cache = null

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
  const price = priceOf(row.category, row.price)
  const style = price === 'paid' ? STYLE.paid : STYLE[row.category] || STYLE.free
  const lat = Number(row.latitude)
  const lng = Number(row.longitude)
  const images = Array.isArray(row.images) ? row.images : []
  const media = []
 // if (row.avatar) media.push({ type: 'image', url: row.avatar, title: '头像', bg: style.bg })
  images.forEach((url, i) => {
    media.push({ type: 'image', url, title: '上传图片 ' + (i + 1), bg: style.bg })
  })
  //if (!media.length) media.push({ type: 'image', url: '', title: '地图选点位置', bg: style.bg })
  console.log('row',row.subtitle)
  return {
    id: row.id,
    category: row.category,
    price,
    gender: row.gender || '',
    name: row.name,
    subtitle: row.subtitle || '我添加的' + labelOf(row.category),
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
      return meta
    })(),
    avatar: row.avatar || '',
    voice: row.voice || '',
    voiceDuration: row.voiceDuration || 0,
    // 搭子：关联的球场 / 场馆 id（约定位置选了球场或场馆时记录）
    locId: row.locId || '',
    // 搭子：约定时间（显示文本 + 时间戳，用于排序）
    meetAt: row.meetAt || '',
    meetTs: Number(row.meetTs) || 0,
    // 有效期时间戳（搭子：约定时间 + 2 小时；0 表示长期有效）
    expireAt: Number(row.expireAt) || 0,
    video: row.video
      ? { title: '搭子视频', url: row.video, poster: row.videoThumb || '', bg: style.bg }
      : null,
    media,
    userAdded: true
  }
}

/** 全部新增记录（三张表合并），带缓存：
 * 「附近搭子」页签的闪烁定时器每 600ms 调 _syncMarkers → allVenues()，
 * 不缓存时每次都全量读 storage 重建 —— 循环反复执行大量重复读取。
 * 缓存由所有写函数（add / remove / update / purge）置空失效 */
function allVenues() {
  if (cache) return cache
  const out = []
  Object.keys(TABLES).forEach((category) => {
    rows(category).forEach((row) => {
      out.push(toVenue(Object.assign({ category }, row)))
      console.log('allrow',row.subtitle)
    })
  })
  cache = out
  return out
}

/** 外部（云端同步合并等）直接写表 storage 后调用：清空 allVenues 缓存 */
function invalidateCache() {
  cache = null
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
    price: priceOf(category, data.price),
    gender: data.gender || '',
    avatar: data.avatar || '',
    voice: data.voice || '',
    voiceDuration: Number(data.voiceDuration) || 0,
    video: data.video || '',
    videoThumb: data.videoThumb || '',
    name: data.name,
    subtitle: data.subtitle || '',
    desc: data.desc || '',
    address: data.address || '',
    latitude: Number(data.latitude),
    longitude: Number(data.longitude),
    city: data.city || '',
    images: Array.isArray(data.images) ? data.images.slice() : [],
    createdAt: Date.now(),
    // 搭子：关联的球场 / 场馆 id（约定位置选了球场或场馆时记录）
    locId: data.locId || '',
    // 搭子：约定时间（显示文本 + 时间戳）
    meetAt: data.meetAt || '',
    meetTs: Number(data.meetTs) || 0,
    // 有效期（搭子：发布 2 小时后自动清除），0 表示长期有效
    expireAt: Number(data.expireAt) || 0
  }
  list.push(row)
  wx.setStorageSync(t.storageKey, list)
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
  try {
    wx.setStorageSync(t.storageKey, kept)
  } catch (e) {
    return false
  }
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
  try {
    wx.setStorageSync(t.storageKey, kept)
  } catch (e) {
    return false
  }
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
  try {
    wx.setStorageSync(t.storageKey, kept)
  } catch (e) {
    return []
  }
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
  try {
    wx.setStorageSync(t.storageKey, stored)
  } catch (e) {
    return false
  }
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
  try {
    wx.setStorageSync(t.storageKey, stored)
  } catch (e) {
    return false
  }
  cache = null
  return true
}

/** 某张表的记录条数 */
function count(category) {
  return rows(category).length
}

module.exports = {
  TABLES,
  add,
  allVenues,
  count,
  findByName,
  formatTime,
  invalidateCache,
  labelOf,
  purgeExpired,
  removeById,
  removeByName,
  rows,
  updateByName,
  updatePosition
}
