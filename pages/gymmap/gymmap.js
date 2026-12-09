const gymSearch = require('../../utils/gym.js')

/** 独立功能页：同城健身馆地图搜索。与首页球场 / 场馆 / 搭子逻辑无耦合。 */
Page({
  data: {
    city: '',
    center: { latitude: 39.9042, longitude: 116.4074 },
    scale: 11,
    markers: [],
    list: [],
    selected: null,
    loading: true
  },

  onLoad(options) {
    let city = options && options.city ? options.city : '北京'
    try {
      city = decodeURIComponent(city)
    } catch (e) {
      /* 保留原始值 */
    }
    this.setData({ city })
    this._search(city)
  },

  onReady() {
    this.mapCtx = wx.createMapContext('gymMap', this)
  },

  /** 搜索并把全部同城健身馆一次性铺到地图上 */
  _search(city) {
    gymSearch.searchGyms(city)
      .then((list) => {
        const markers = gymSearch.toMarkers(list)
        const patch = { list, markers, loading: false }
        if (list.length) {
          patch.center = { latitude: list[0].latitude, longitude: list[0].longitude }
        }
        this.setData(patch)
        if (list.length) this._fitMarkers(list)
      })
      .catch((err) => {
        const msg = (err && err.message) || '健身馆搜索失败'
        this.setData({ list: [], markers: [], loading: false })
        console.error('[gymmap] 搜索失败：', msg, err)
        wx.showToast({ title: msg, icon: 'none' })
      })
  },

  /** 视野包含全部搜索结果 */
  _fitMarkers(list) {
    setTimeout(() => {
      if (!this.mapCtx || !list.length) return
      this.mapCtx.includePoints({
        points: list.map((g) => ({ latitude: g.latitude, longitude: g.longitude })),
        padding: [60, 60, 60, 60]
      })
    }, 120)
  },

  /** 点击地图标记：显示名称 / 地址，并把地图居中到该健身馆 */
  onMarkerTap(e) {
    const id = e && e.detail && e.detail.markerId != null ? e.detail.markerId : e.markerId
    const item = this.data.list[id - gymSearch.MARKER_BASE]
    if (!item) return
    this._focusGym(item)
  },

  /** 点击底部结果：同样居中并显示详情 */
  onGymItemTap(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const item = this.data.list[idx]
    if (!item) return
    this._focusGym(item)
  },

  _focusGym(item) {
    const center = { latitude: item.latitude, longitude: item.longitude }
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
