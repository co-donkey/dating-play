/**
 * 独立的同城健身馆搜索工具。
 * 与球场 / 场馆 / 搭子数据完全隔离：不读写本地表、不写入云端表，只做腾讯位置服务 POI 检索。
 */
// 与 pages/index/index.js 中的逆地理编码 Key 保持一致；该 Key 需在腾讯位置服务控制台开启 WebserviceAPI
const LBS_KEY = 'TJXBZ-ST6L4-KYMUE-FFHEL-KDIXS-KWFSD'
const SEARCH_URL = 'https://apis.map.qq.com/ws/place/v1/search'
const STATUS_MESSAGES = {
  120: '位置服务 Key 每秒请求量已达上限，请稍后再试',
  121: '每日调用量达上限：请在腾讯位置服务控制台「配额管理→账户额度」给该 Key 分配额度，或等待次日重置',
  190: '位置服务 Key 无效，请检查 utils/gym.js 的 LBS_KEY',
  199: '位置服务 Key 未开启 WebserviceAPI，请在腾讯位置服务控制台开启'
}
const KEYWORD = '健身'
const PAGE_SIZE = 20
const MAX_PAGE = 5
/** 同城搜索结果本地缓存：避免每次进入都消耗 WebserviceAPI 日调用量 */
const CACHE_PREFIX = 'gym_search_'
const CACHE_TTL = 6 * 60 * 60 * 1000

function _cacheKey(city) {
  return CACHE_PREFIX + city
}

function _readCache(city) {
  try {
    const c = wx.getStorageSync(_cacheKey(city))
    if (c && Array.isArray(c.list) && c.at && Date.now() - c.at < CACHE_TTL) return c.list
  } catch (e) {
    /* 忽略缓存读取失败 */
  }
  return null
}

function _writeCache(city, list) {
  try {
    wx.setStorageSync(_cacheKey(city), { at: Date.now(), list })
  } catch (e) {
    /* 忽略缓存写入失败 */
  }
}

/** 搜索同城健身馆，最多取 5 页（100 家），按名称 + 地址去重 */
function searchGyms(city, opts) {
  return new Promise((resolve, reject) => {
    if (!city) {
      reject(new Error('缺少城市信息'))
      return
    }
    const cached = !(opts && opts.forceRefresh) && _readCache(city)
    if (cached) {
      resolve(cached)
      return
    }
    const all = []
    const seen = {}
    let page = 1

    const next = () => {
      wx.request({
        url: SEARCH_URL,
        method: 'GET',
        data: {
          keyword: KEYWORD,
          // 腾讯新地点搜索接口只接受 region(城市名)，旧的 region(城市名,0) 会误报 121 额度超限
          boundary: 'region(' + city + ')',
          page_size: PAGE_SIZE,
          page_index: page,
          key: LBS_KEY
        },
        timeout: 8000,
        success(res) {
          const body = res && res.data
          if (!body || body.status !== 0) {
            const status = body && body.status
            reject(new Error(STATUS_MESSAGES[status] || (body && body.message) || '搜索服务暂时不可用'))
            return
          }
          const rows = body.data || []
          rows.forEach((p) => {
            const location = p.location || {}
            if (!location.lat || !location.lng) return
            const name = String(p.title || '').trim()
            const address = String(p.address || '').trim()
            const dedupeKey = name + '|' + address
            if (!name || seen[dedupeKey]) return
            seen[dedupeKey] = true
            all.push({
              id: 'gym-' + all.length,
              name,
              address,
              latitude: Number(location.lat),
              longitude: Number(location.lng)
            })
          })
          if (rows.length >= PAGE_SIZE && page < MAX_PAGE) {
            page++
            next()
          } else {
            _writeCache(city, all)
            resolve(all)
          }
        },
        fail(err) {
          reject(err || new Error('网络请求失败'))
        }
      })
    }

    next()
  })
}

/** 把搜索结果转换为地图标记（id 从 6000 开始，避免与原有标记冲突） */
function toMarkers(list) {
  const base = 6000
  return (list || []).map((g, i) => ({
    id: base + i,
    latitude: g.latitude,
    longitude: g.longitude,
    iconPath: '/assets/pin-training.png',
    width: 32,
    height: 40,
    callout: {
      content: g.name,
      display: 'ALWAYS',
      color: '#334155',
      fontSize: 11,
      bgColor: '#ffffff',
      borderRadius: 6,
      padding: 6,
      anchorY: -2
    }
  }))
}

module.exports = {
  searchGyms,
  toMarkers,
  MARKER_BASE: 6000
}
