/**
 * 云端城市列表：固定读取云存储 backup/83city.json。
 * 首次启动下载到本地缓存并解析；之后启动直接用缓存，不再下载。
 */
const CACHE_KEY = 'cloud_city_catalog_city_v6'
/** 云端城市索引表（含 code 三位序号 / 城市名 / 经纬度）；兼容旧文件名 83city.json */
const CLOUD_PATH = 'backup/city.json'
const CLOUD_PATH_LEGACY = 'backup/83city.json'

function readCache() {
  try {
    const v = wx.getStorageSync(CACHE_KEY)
    return Array.isArray(v) && v.length ? v : null
  } catch (e) {
    return null
  }
}

function writeCache(cities) {
  try {
    wx.setStorageSync(CACHE_KEY, cities)
  } catch (e) { /* 忽略 */ }
}

function applyCities(cities) {
  if (!Array.isArray(cities) || !cities.length) return false
  try {
    const venues = require('../data/venues')
    if (venues && typeof venues.setCities === 'function') {
      venues.setCities(cities)
      return true
    }
  } catch (e) { /* 忽略 */ }
  return false
}

/** 启动时先用本地缓存更新城市列表 */
function applyCached() {
  const cached = readCache()
  if (cached) applyCities(cached)
  return cached
}

function getCloudRoot() {
  // 复用 zipData 的备份信息缓存 / 并发去重，避免与启动流程重复请求 admin/getBackupInfo
  let zipData = null
  try {
    zipData = require('./zipData')
  } catch (e) {
    zipData = null
  }
  if (zipData && typeof zipData.getCloudRoot === 'function') {
    return zipData.getCloudRoot().catch((err) => {
      console.error('[cityCatalog] 获取云存储根路径失败', err)
      return ''
    })
  }
  return new Promise((resolve) => {
    wx.cloud.callFunction({
      name: 'admin',
      data: { action: 'getBackupInfo' },
      success: (res) => {
        const root = String((res && res.result && res.result.root) || '').replace(/\/+$/, '')
        resolve(root)
      },
      fail: (err) => {
        console.error('[cityCatalog] 获取云存储根路径失败', err)
        resolve('')
      }
    })
  })
}

function downloadText(fileID) {
  return new Promise((resolve) => {
    wx.cloud.downloadFile({
      fileID,
      success: (res) => {
        const path = res && res.tempFilePath
        if (!path) {
          console.error('[cityCatalog] 下载成功但无本地路径', res)
          resolve('')
          return
        }
        try {
          const text = String(wx.getFileSystemManager().readFileSync(path, 'utf8') || '')
          console.log('[cityCatalog] 83city.json 已读取到本地', path, '长度', text.length)
          resolve(text)
        } catch (e) {
          console.error('[cityCatalog] 读取本地 83city.json 失败', e)
          resolve('')
        }
      },
      fail: (err) => {
        console.error('[cityCatalog] 下载 backup/83city.json 失败', err)
        resolve('')
      }
    })
  })
}

function num(v) {
  if (v === undefined || v === null || String(v).trim() === '') return NaN
  const n = Number(v)
  return isFinite(n) ? n : NaN
}

function validCoord(lat, lng) {
  return isFinite(lat) && isFinite(lng) && lat >= 3 && lat <= 60 && lng >= 70 && lng <= 140
}

function padCode(v) {
  const s = String(v == null ? '' : v).trim()
  if (/^\d{1,3}$/.test(s)) return ('000' + s).slice(-3)
  return ''
}

/** 解析单条城市数据：支持对象 / 数组 / location / center 等常见写法，含三位序号 code */
function parseCityItem(item) {
  if (!item) return null
  if (Array.isArray(item) && item.length >= 3) {
    const name = String(item[0] || '').trim()
    const a = num(item[1])
    const b = num(item[2])
    const code = item.length >= 4 ? padCode(item[3]) : ''
    if (name && validCoord(a, b)) return { code, name, latitude: a, longitude: b }
    if (name && validCoord(b, a)) return { code, name, latitude: b, longitude: a }
    return null
  }
  if (typeof item !== 'object') return null
  const name = String(
    item.name || item.city || item.cityName || item.city_name ||
    item.title || item.areaName || item.NAME ||
    item['城市'] || item['城市名称'] || item['名称'] || item['城市名'] || ''
  ).trim()
  if (!name) return null
  const code = padCode(
    item.code !== undefined ? item.code :
    (item.index !== undefined ? item.index :
    (item.no !== undefined ? item.no : item.id))
  )
  let lat = num(item.lat !== undefined ? item.lat : item.latitude)
  let lng = num(item.lng !== undefined ? item.lng : (item.lon !== undefined ? item.lon : item.longitude))
  if (!validCoord(lat, lng)) {
    const loc = item.location || item.position || item.point || item.center
    if (Array.isArray(loc) && loc.length >= 2) {
      lat = num(loc[0])
      lng = num(loc[1])
    } else if (loc && typeof loc === 'object') {
      lat = num(loc.lat !== undefined ? loc.lat : loc.latitude)
      lng = num(loc.lng !== undefined ? loc.lng : (loc.lon !== undefined ? loc.lon : loc.longitude))
    }
  }
  if (validCoord(lng, lat) && !validCoord(lat, lng)) {
    const t = lat
    lat = lng
    lng = t
  }
  if (!validCoord(lat, lng)) return null
  return { code, name, latitude: lat, longitude: lng }
}

/** 解析城市索引 JSON 文本 */
function parseCityJson(text) {
  let raw = null
  try {
    raw = JSON.parse(String(text || '').replace(/^\uFEFF/, ''))
  } catch (e) {
    console.error('[cityCatalog] city.json 不是合法 JSON', e)
    return []
  }
  let list = raw
  if (!Array.isArray(list) && raw && typeof raw === 'object') {
    list = raw.cities || raw.cityList || raw.citys || raw.list || raw.items || raw.data || raw.rows || []
  }
  if (!Array.isArray(list)) {
    console.error('[cityCatalog] city.json 未找到城市数组', raw)
    return []
  }
  const out = []
  const seen = {}
  const usedCodes = {}
  list.forEach((item) => {
    const city = parseCityItem(item)
    if (!city || seen[city.name]) return
    let code = city.code
    if (!code || usedCodes[code]) code = padCode(out.length + 1)
    usedCodes[code] = true
    city.code = code
    seen[city.name] = true
    out.push(city)
  })
  console.log('[cityCatalog] city.json 解析成功，城市数量', out.length)
  return out
}

/** 首次启动：读取 backup/city.json（兼容 backup/83city.json）到本地并解析缓存；有缓存则不再下载 */
async function ensure() {
  const cached = readCache()
  if (cached) {
    applyCities(cached)
    return cached
  }
  const root = await getCloudRoot()
  if (!root) return null
  let text = await downloadText(root + '/' + CLOUD_PATH)
  if (!text) text = await downloadText(root + '/' + CLOUD_PATH_LEGACY)
  if (!text) return null
  const cities = parseCityJson(text)
  if (!cities.length) return null
  writeCache(cities)
  applyCities(cities)
  return cities
}

module.exports = {
  CACHE_KEY,
  readCache,
  applyCached,
  applyCities,
  ensure
}
