/**
 * 场馆描述 / 音视频补充数据
 *
 * - venue_details：管理员审核通过后（或管理员直接编辑）的正式覆盖数据，按场馆 id 保存。
 *   内置示例数据不可写包内文件，运行时新增记录也可统一用这份覆盖，避免改动原始表单数据。
 * - venue_supplements：其他用户在详情页提交的待审核数据，与添加场地的 form / 三张正式表完全隔离。
 */
const DETAIL_KEY = 'venue_details'
const SUPPLEMENT_KEY = 'venue_supplements'

function read(key, fallback) {
  try {
    const value = wx.getStorageSync(key)
    return value == null || value === '' ? fallback : value
  } catch (e) {
    return fallback
  }
}

function write(key, value) {
  try {
    wx.setStorageSync(key, value)
    return true
  } catch (e) {
    return false
  }
}

function details() {
  const value = read(DETAIL_KEY, {})
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

/** 批量导入场馆（imp- 前缀）以正式记录为准，不使用详情覆盖 */
function isImportedId(id) {
  return String(id || '').indexOf('imp-') === 0
}

/** 清除历史遗留的导入场馆详情覆盖，避免旧数据继续遮挡正式记录 */
function purgeImportedDetails() {
  const all = details()
  let changed = false
  Object.keys(all).forEach((id) => {
    if (isImportedId(id)) {
      delete all[id]
      changed = true
    }
  })
  return changed ? write(DETAIL_KEY, all) : false
}

function detailOf(id) {
  if (!id) return null
  return details()[id] || null
}

/** 已审核详情覆盖中的地址映射，供列表与详情统一口径 */
function detailAddressMap() {
  const all = details()
  const map = {}
  Object.keys(all).forEach((id) => {
    if (isImportedId(id)) return
    if (Object.prototype.hasOwnProperty.call(all[id], 'address')) {
      map[id] = all[id].address || ''
    }
  })
  return map
}

function removeDetail(id) {
  if (!id) return false
  const all = details()
  if (!Object.prototype.hasOwnProperty.call(all, id)) return false
  delete all[id]
  return write(DETAIL_KEY, all)
}

function saveDetail(id, data) {
  if (!id) return false
  const all = details()
  all[id] = Object.assign({}, all[id], data || {}, { updatedAt: Date.now() })
  return write(DETAIL_KEY, all)
}

function supplements() {
  const value = read(SUPPLEMENT_KEY, [])
  return Array.isArray(value) ? value : []
}

function pendingSupplements() {
  return supplements().filter((s) => s && (!s.status || s.status === 'pending'))
}

function addSupplement(item) {
  if (!item || !item.id) return null
  const all = supplements()
  const idx = all.findIndex((s) => s && s.id === item.id)
  if (idx >= 0) all[idx] = Object.assign({}, all[idx], item)
  else all.push(Object.assign({}, item, { status: item.status || 'pending' }))
  write(SUPPLEMENT_KEY, all)
  return all.find((s) => s.id === item.id) || item
}

function updateSupplement(id, patch) {
  const all = supplements()
  const idx = all.findIndex((s) => s && s.id === id)
  if (idx < 0) return false
  all[idx] = Object.assign({}, all[idx], patch || {}, { updatedAt: Date.now() })
  return write(SUPPLEMENT_KEY, all)
}

function removeSupplement(id) {
  const all = supplements().filter((s) => !s || s.id !== id)
  return write(SUPPLEMENT_KEY, all)
}

/** 只改同步标记，不改 updatedAt（避免与云端内容比对时反复判定为变化） */
function markSupplementSynced(id, value) {
  const all = supplements()
  const idx = all.findIndex((s) => s && s.id === id)
  if (idx < 0) return false
  all[idx] = Object.assign({}, all[idx], { cloudSynced: !!value })
  return write(SUPPLEMENT_KEY, all)
}

function markDetailSynced(id, value) {
  const all = details()
  if (!all[id]) return false
  all[id] = Object.assign({}, all[id], { cloudSynced: !!value })
  return write(DETAIL_KEY, all)
}

function videoUrl(v) {
  if (!v) return ''
  if (typeof v === 'string') return v
  return v.url || ''
}

function videoThumb(v) {
  if (!v) return ''
  if (typeof v === 'string') return ''
  return v.poster || v.videoThumb || ''
}

/** 场地图片：优先 images 字段；内置示例数据从 media 中提取 */
function imageUrls(v) {
  if (Array.isArray(v.images)) return v.images.slice()
  return (v.media || [])
    .filter((m) => m && m.url && m.type !== 'video')
    .map((m) => m.url)
}

/** 详情编辑表单初值：只取描述 / 语音 / 图片 / 视频，不触碰添加场地的 form */
function formOf(venue) {
  const v = venue || {}
  return {
    desc: v.desc && v.desc !== '暂未填写描述' ? v.desc : '',
    voice: v.voice || '',
    voiceDuration: Number(v.voiceDuration) || 0,
    images: imageUrls(v),
    video: videoUrl(v.video),
    videoThumb: videoThumb(v.video)
  }
}

/** 把正式覆盖数据应用到场地对象；未覆盖的字段保留原值 */
function applyTo(venue) {
  if (!venue || !venue.id) return venue
  if (isImportedId(venue.id)) return venue
  const d = detailOf(venue.id)
  if (!d) return venue
  const out = Object.assign({}, venue)
  if (Object.prototype.hasOwnProperty.call(d, 'desc')) out.desc = d.desc || ''
  if (Object.prototype.hasOwnProperty.call(d, 'address')) out.address = d.address || ''
  if (Object.prototype.hasOwnProperty.call(d, 'phone')) out.phone = d.phone || ''
  // 详情页展示的场馆数据：正式覆盖后同步到详情对象
  const venueFields = [
    'venueCode', 'venueType', 'courtCount', 'hasFence', 'hasLight', 'hasCourt', 'hasNet',
    'openMode', 'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime'
  ]
  venueFields.forEach((key) => {
    if (Object.prototype.hasOwnProperty.call(d, key)) out[key] = d[key]
  })
  if (Object.prototype.hasOwnProperty.call(d, 'voice')) {
    out.voice = d.voice || ''
    out.voiceDuration = Number(d.voiceDuration) || 0
  }
  if (Object.prototype.hasOwnProperty.call(d, 'video')) {
    out.video = d.video
      ? {
          title: (venue.video && venue.video.title) || '场馆视频',
          url: d.video,
          poster: d.videoThumb || '',
          bg: (venue.video && venue.video.bg) || venue.bg || ''
        }
      : null
  }
  if (Object.prototype.hasOwnProperty.call(d, 'images')) {
    out.images = Array.isArray(d.images) ? d.images.slice() : []
    out.media = out.images.map((url, i) => ({
      type: 'image',
      url,
      title: '上传图片 ' + (i + 1),
      bg: venue.bg || ''
    }))
  } else {
    // 媒体轮播只保留原图片；视频走独立播放区，避免同一视频重复出现
    out.media = (venue.media || []).filter((m) => m && m.type !== 'video' && m.url)
  }
  return out
}

module.exports = {
  DETAIL_KEY,
  SUPPLEMENT_KEY,
  details,
  detailOf,
  isImportedId,
  purgeImportedDetails,
  removeDetail,
  saveDetail,
  supplements,
  pendingSupplements,
  addSupplement,
  updateSupplement,
  removeSupplement,
  markSupplementSynced,
  markDetailSynced,
  formOf,
  applyTo,
  detailAddressMap
}
