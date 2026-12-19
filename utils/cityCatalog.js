/**
 * 云端城市列表：直连云存储读取 backup/city.json（city 不区分大小写）。
 * 首次启动下载到本地缓存并解析；之后启动直接用缓存，不再下载。
 * 不调用云函数：通过本地探测的云存储根路径拼出 fileID 直接下载。
 */
const CACHE_KEY = 'cloud_city_catalog_city_v6'
/** 云端 city.json 候选路径（按优先级尝试，覆盖大小写差异） */
const CITY_FILE_CANDIDATES = ['backup/city.json', 'backup/City.json', 'backup/CITY.JSON']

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
  // 复用 backupInfo 的备份信息缓存 / 并发去重（直读 sync_flags/backup + 本地探测云存储，不调用云函数）
  let backupInfo = null
  try {
    backupInfo = require('./backupInfo')
  } catch (e) {
    backupInfo = null
  }
  if (backupInfo && typeof backupInfo.getCloudRoot === 'function') {
    return backupInfo.getCloudRoot().catch((err) => {
      console.error('[cityCatalog] 获取云存储根路径失败', err)
      return ''
    })
  }
  return Promise.resolve('')
}

function downloadText(fileID) {
  return new Promise((resolve) => {
    wx.cloud.downloadFile({
      fileID,
      success: (res) => {
        const path = res && res.tempFilePath
        if (!path) {
          resolve('')
          return
        }
        try {
          const text = String(wx.getFileSystemManager().readFileSync(path, 'utf8') || '')
          console.log('[cityCatalog] 城市列表已读取到本地', fileID, '长度', text.length)
          resolve(text)
        } catch (e) {
          console.error('[cityCatalog] 读取本地城市列表失败', e)
          resolve('')
        }
      },
      fail: () => resolve('')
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

/** 解析单条城市数据：{ code, name, latitude, longitude } */
function parseCityItem(item) {
  if (!item || typeof item !== 'object') return null
  const name = String(item.name == null ? '' : item.name).trim()
  const lat = num(item.latitude)
  const lng = num(item.longitude)
  if (!name || !validCoord(lat, lng)) return null
  return { code: padCode(item.code), name, latitude: lat, longitude: lng }
}

/** 解析城市索引 JSON 文本 */
function parseCityJson(text) {
  let list = null
  try {
    list = JSON.parse(String(text || '').replace(/^\uFEFF/, ''))
  } catch (e) {
    console.error('[cityCatalog] city.json 不是合法 JSON', e)
    return []
  }
  if (!Array.isArray(list)) {
    console.error('[cityCatalog] city.json 不是城市数组', list)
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

/** 首次启动：直连云存储下载 backup/city.json（按候选路径尝试）并解析缓存；有缓存则不再下载 */
async function ensure() {
  const cached = readCache()
  if (cached) {
    applyCities(cached)
    return cached
  }
  const root = await getCloudRoot()
  if (!root) {
    console.error('[cityCatalog] 未获取到云存储根路径，暂用内置城市列表')
    return null
  }
  let text = ''
  let hit = ''
  for (const name of CITY_FILE_CANDIDATES) {
    const fileID = root + '/' + name.replace(/^\/+/, '')
    const got = await downloadText(fileID)
    if (got) {
      text = got
      hit = name
      break
    }
  }
  if (!text) {
    console.error('[cityCatalog] 未找到或下载云端 backup/city.json 失败')
    return null
  }
  const cities = parseCityJson(text)
  if (!cities.length) return null
  writeCache(cities)
  applyCities(cities)
  console.log('[cityCatalog] 已从云端更新城市列表', hit, '数量', cities.length)
  return cities
}

module.exports = {
  CACHE_KEY,
  readCache,
  applyCached,
  applyCities,
  ensure
}
