const poi = require('../../utils/poi.js')
const cloudSync = require('../../utils/cloud.js')

/**
 * 通用关键词 POI 地图页（由原「撸铁 → 健身馆地图」推广而来）。
 * 流程：先读云数据库并地图显示 → 比对云端更新时间地点戳 → 仅超过 30km / 3 个月才联网搜索并回写 → 重新读取显示。
 */
Page({
  data: {
    city: '',
    keyword: '健身',
    collection: 'fit',
    label: '健身馆',
    sport: '撸铁',
    center: { latitude: 39.9042, longitude: 116.4074 },
    scale: 11,
    markers: [],
    list: [],
    selected: null,
    loading: true,
    syncing: false,
    syncTip: ''
  },

  onLoad(options) {
    const q = options || {}
    const city = q.city ? decodeURIComponent(q.city) : '北京'
    const keyword = q.keyword ? decodeURIComponent(q.keyword) : '健身'
    const collection = q.collection ? decodeURIComponent(q.collection) : 'fit'
    const label = q.label ? decodeURIComponent(q.label) : '健身馆'
    const sport = q.sport ? decodeURIComponent(q.sport) : '撸铁'
    this._fetchLoc = {
      latitude: q.lat ? Number(decodeURIComponent(q.lat)) : 0,
      longitude: q.lng ? Number(decodeURIComponent(q.lng)) : 0
    }
    this.setData({ city, keyword, collection, label, sport })
    wx.setNavigationBarTitle({ title: label })

    // 第一步：先加载该关键词对应的云数据库内容并地图显示
    this._loadCloud().then(() => {
      // 第二步：定位后只做一次云端时间地点戳比对，满足条件才联网搜索
      this._locateThenCheck()
    })
  },

  onReady() {
    this.mapCtx = wx.createMapContext('gymMap', this)
  },

  /** 从云数据库读取该关键词集合的有效 POI */
  _loadCloud() {
    return cloudSync.listPois(this.data.collection)
      .then((res) => {
        const list = (res && res.ok && Array.isArray(res.list)) ? res.list : []
        const patch = { list, markers: poi.toMarkers(list), loading: false }
        if (list.length) {
          patch.center = { latitude: Number(list[0].latitude), longitude: Number(list[0].longitude) }
        }
        this.setData(patch)
        if (list.length) this._fitMarkers(list)
        return list
      })
      .catch(() => {
        this.setData({ list: [], markers: [], loading: false, syncTip: '云端数据读取失败' })
        return []
      })
  },

  /** 是否管理员：只有管理员维持云端 POI，普通用户只读 */
  _isAdmin() {
    try {
      return !!wx.getStorageSync('admin_session')
    } catch (e) {
      return false
    }
  },

  /** 定位用户当前位置，作为云端时间地点戳比对基准 */
  _locateThenCheck() {
    const finish = (loc) => {
      this._fetchLoc = loc || { latitude: 0, longitude: 0 }
      this._checkThenSync()
    }
    if (this._fetchLoc.latitude && this._fetchLoc.longitude) {
      finish(this._fetchLoc)
      return
    }
    wx.getLocation({
      type: 'gcj02',
      success: (res) => finish({ latitude: res.latitude, longitude: res.longitude }),
      fail: () => finish(null)
    })
  },

  /** 云端时间地点戳比对：管理员才可能触发搜索；普通用户只读取云端数据 */
  _checkThenSync() {
    if (!this._isAdmin()) {
      this.setData({ syncTip: '当前为只读模式：仅显示云端已同步的 POI 数据' })
      return
    }
    cloudSync.checkPoiSync(this.data.collection, this._fetchLoc)
      .then((res) => {
        if (!res || !res.ok) {
          this.setData({ syncTip: '云端校验失败，跳过本次联网同步' })
          return
        }
        if (!res.needSync) {
          this.setData({ syncTip: '云端数据仍有效，无需联网同步（' + (res.reason || '') + '）' })
          return
        }
        this.setData({ syncTip: '需要更新：' + (res.reason || '') })
        this._searchAndSync()
      })
      .catch(() => {
        this.setData({ syncTip: '云端校验异常，跳过本次联网同步' })
      })
  },

  /** 腾讯位置服务搜索 + 云端按 30km / 3 个月规则更新 + 重新读取 */
  _searchAndSync() {
    const { keyword, city, collection, label } = this.data
    this.setData({ syncing: true, syncTip: '正在搜索' + label + '并同步云端…' })
    poi.searchPois(keyword, city, {
      collection,
      latitude: this._fetchLoc.latitude,
      longitude: this._fetchLoc.longitude
    })
      .then((list) => {
        if (!list.length) {
          this.setData({ syncing: false, syncTip: '暂未搜索到相关 POI' })
          return null
        }
        return cloudSync.upsertPois(collection, list).then((res) => {
          const tip = res && res.ok
            ? '云端更新：新增 ' + (res.created || 0) + '、更新 ' + (res.updated || 0) + '、跳过 ' + (res.skipped || 0)
            : '云端同步失败：' + ((res && res.msg) || '未知错误')
          this.setData({ syncTip: tip })
          return true
        })
      })
      .then((done) => {
        this.setData({ syncing: false })
        if (done) this._loadCloud()
      })
      .catch((err) => {
        const msg = (err && err.message) || '搜索失败'
        this.setData({ syncing: false, syncTip: msg })
        wx.showToast({ title: msg, icon: 'none' })
      })
  },

  onRefresh() {
    if (!this._isAdmin()) {
      this._loadCloud()
      return
    }
    this._checkThenSync()
  },

  /** 视野包含全部搜索结果 */
  _fitMarkers(list) {
    setTimeout(() => {
      if (!this.mapCtx || !list.length) return
      this.mapCtx.includePoints({
        points: list.map((g) => ({ latitude: Number(g.latitude), longitude: Number(g.longitude) })),
        padding: [60, 60, 60, 60]
      })
    }, 120)
  },

  onMarkerTap(e) {
    const id = e && e.detail && e.detail.markerId != null ? e.detail.markerId : e.markerId
    const item = this.data.list[id - poi.MARKER_BASE]
    if (!item) return
    this._focusPoi(item)
  },

  onPoiItemTap(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const item = this.data.list[idx]
    if (!item) return
    this._focusPoi(item)
  },

  _focusPoi(item) {
    const center = { latitude: Number(item.latitude), longitude: Number(item.longitude) }
    this.setData({ selected: item, center })
    if (this.mapCtx) {
      this.mapCtx.moveToLocation({ latitude: center.latitude, longitude: center.longitude })
    }
  },

  closeDetail() {
    this.setData({ selected: null })
  },

  onBack() {
    wx.navigateBack()
  }
})
