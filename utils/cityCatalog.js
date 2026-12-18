/**
 * 云端城市列表：读取云存储 backup/ 目录下的 city.json（按目录文件名检索，city 不区分大小写）。
 * 首次启动下载到本地缓存并解析；之后启动直接用缓存，不再下载。
 */
const CACHE_KEY = 'cloud_city_catalog_city_v6'

/** 获取云存储 backup/ 目录下的文件列表（Key） */
function listBackupFiles() {
  return new Promise((resolve) => {
    wx.cloud.callFunction({
      name: 'admin',
      data: { action: 'listBackupFiles' },
      success: (res) => {
        const r = (res && res.result) || {}
        resolve(Array.isArray(r.files) ? r.files : [])
      },
      fail: (err) => {
        console.error('[cityCatalog] 获取 backup 目录文件列表失败', err)
        resolve([])
      }
    })
  })
}

/** 取路径中的文件名 */
function baseName(p) {
  return String(p || '').replace(/\\/g, '/').split('/').pop()
}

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

/** 首次启动：检索 backup/ 目录下的 city.json（city 不区分大小写）并下载解析缓存；有缓存则不再下载 */
async function ensure() {
  const cached = readCache()
  if (cached) {
    applyCities(cached)
    return cached
  }
  const files = await listBackupFiles()
  const key = files.find((p) => /^city\.json$/i.test(baseName(p)))
  if (!key) {
    console.error('[cityCatalog] 未找到云端 backup/city.json')
    return null
  }
  const root = await getCloudRoot()
  if (!root) return null
  const text = await downloadText(root + '/' + String(key).replace(/^\/+/, ''))
  if (!text) {
    console.error('[cityCatalog] 下载云端 ' + key + ' 失败')
    return null
  }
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
