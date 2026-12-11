/**
 * 通用同城 POI 搜索工具（复用原「撸铁 → 健身馆」逻辑）。
 * 只负责腾讯位置服务检索与字段整理；云数据库读写由 cloudSync / poiSync 云函数完成。
 */
const LBS_KEY = 'TJXBZ-ST6L4-KYMUE-FFHEL-KDIXS-KWFSD'
const SEARCH_URL = 'https://apis.map.qq.com/ws/place/v1/search'
const STATUS_MESSAGES = {
  120: '位置服务 Key 每秒请求量已达上限，请稍后再试',
  121: '每日调用量达上限：请在腾讯位置服务控制台「配额管理→账户额度」给 Key 分配额度',
  190: '位置服务 Key 无效，请检查 utils/poi.js 的 LBS_KEY',
  199: '位置服务 Key 未开启 WebserviceAPI，请在腾讯位置服务控制台开启'
}
const PAGE_SIZE = 20
const MAX_PAGE = 10
const CACHE_PREFIX = 'poi_search_'
const CACHE_TTL = 6 * 60 * 60 * 1000
const MARKER_BASE = 6000

/**
 * POI 写入云数据库时必须带小程序记录分类，否则会被 _buildList 的 category 过滤掉。
 * 腾讯 POI 自身的「运动健身：健身房」等类别另存到 poiCategory。
 */
function recordCategoryOfCollection(collection) {
  if (collection === 'free_records') return 'free'
  if (collection === 'training_records') return 'training'
  return 'training'
}

function _cacheKey(keyword, city) {
  return CACHE_PREFIX + encodeURIComponent(keyword) + '_' + encodeURIComponent(city)
}

function _readCache(keyword, city) {
  try {
    const c = wx.getStorageSync(_cacheKey(keyword, city))
    if (c && Array.isArray(c.list) && c.at && Date.now() - c.at < CACHE_TTL) return c.list
  } catch (e) {
    /* 忽略缓存读取失败 */
  }
  return null
}

function _writeCache(keyword, city, list) {
  try {
    wx.setStorageSync(_cacheKey(keyword, city), { at: Date.now(), list })
  } catch (e) {
    /* 忽略缓存写入失败 */
  }
}

/** 稳定 id：同名同址同坐标视为同一个 POI */
function _poiId(name, address, latitude, longitude) {
  const raw = [name, address, latitude, longitude].join('|')
  let h = 0
  for (let i = 0; i < raw.length; i++) {
    h = ((h << 5) - h + raw.charCodeAt(i)) | 0
  }
  return 'poi-' + Math.abs(h).toString(36) + '-' + String(raw.length)
}

function _field(p, keys) {
  for (let i = 0; i < keys.length; i++) {
    const v = p && p[keys[i]]
    if (v != null && String(v).trim()) return String(v).trim()
  }
  return ''
}

/**
 * 按关键词搜索同城 POI。
 * 返回七项业务字段 + 稳定 id + 获取时的经纬度/时间（供云端按 30km / 3 个月规则更新）。
 */
function searchPois(keyword, city, opts) {
  return new Promise((resolve, reject) => {
    const kw = String(keyword || '').trim()
    if (!kw) {
      reject(new Error('缺少搜索关键词'))
      return
    }
    if (!city) {
      reject(new Error('缺少城市信息'))
      return
    }
    const recordCategory = recordCategoryOfCollection(opts && (opts.collection || opts.recordCategory))
    const cached = !(opts && opts.forceRefresh) && _readCache(kw, city)
    if (cached) {
      resolve(cached.map((r) => Object.assign({ recordCategory }, r)))
      return
    }
    const fetchLat = opts && isFinite(Number(opts.latitude)) ? Number(opts.latitude) : 0
    const fetchLng = opts && isFinite(Number(opts.longitude)) ? Number(opts.longitude) : 0
    const fetchedAt = Date.now()
    const all = []
    const seen = {}
    let page = 1

    const next = () => {
      wx.request({
        url: SEARCH_URL,
        method: 'GET',
        data: {
          keyword: kw,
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
            const name = _field(p, ['title', 'name'])
            const address = _field(p, ['address'])
            const dedupeKey = name + '|' + address
            if (!name || seen[dedupeKey]) return
            seen[dedupeKey] = true
            all.push({
              id: _poiId(name, address, location.lat, location.lng),
              keyword: kw,
              name,
              address,
              latitude: Number(location.lat),
              longitude: Number(location.lng),
              phone: _field(p, ['phone', 'tel']),
              businessHours: _field(p, ['open_time', 'business_time', 'openTime']),
              category: _field(p, ['category', 'type']),
              recordCategory,
              fetchLat,
              fetchLng,
              fetchedAt
            })
          })
          if (rows.length >= PAGE_SIZE && page < MAX_PAGE) {
            page++
            next()
          } else {
            _writeCache(kw, city, all)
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

/** 搜索结果 → 地图标记 */
function toMarkers(list) {
  return (list || []).map((g, i) => ({
    id: MARKER_BASE + i,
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
  searchPois,
  toMarkers,
  recordCategoryOfCollection,
  MARKER_BASE
}
