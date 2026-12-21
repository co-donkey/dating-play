/** 新手引导浮层：四页滑动提示，自动播放，支持跳过与「下一次不再提示」 */
const NO_MORE_KEY = require('../../utils/guideConfig').NO_MORE_KEY

const AUTO_INTERVAL = 3400

Component({
  properties: {},

  data: {
    current: 0,
    total: 4,
    dots: [0, 1, 2, 3],
    noMore: false
  },

  lifetimes: {
    attached() {
      let noMore = false
      try {
        noMore = wx.getStorageSync(NO_MORE_KEY) === true
      } catch (e) {
        /* 忽略存储失败 */
      }
      this.setData({ noMore })
      this._startAuto()
    },
    detached() {
      this._stopAuto()
    }
  },

  methods: {
    /** 自动播放：每隔一段时间前进一页，最后一页停止 */
    _startAuto() {
      this._stopAuto()
      this._autoTimer = setInterval(() => {
        const next = this.data.current + 1
        if (next >= this.data.total) {
          this._stopAuto()
          return
        }
        this.setData({ current: next }, () => {
          // 到达最后一页立即停止自动播放，停留等待用户操作
          if (next >= this.data.total - 1) this._stopAuto()
        })
      }, AUTO_INTERVAL)
    },

    _stopAuto() {
      if (this._autoTimer) {
        clearInterval(this._autoTimer)
        this._autoTimer = null
      }
    },

    _goTo(index) {
      if (index < 0 || index >= this.data.total || index === this.data.current) return
      this.setData({ current: index }, () => {
        if (index >= this.data.total - 1) this._stopAuto()
        else this._startAuto()
      })
    },

    onSwiperChange(e) {
      const current = Number(e.detail.current) || 0
      const source = e.detail.source
      if (current !== this.data.current) this.setData({ current })
      if (current >= this.data.total - 1) {
        this._stopAuto()
        return
      }
      // 用户手动滑动后重新计时，定时器驱动的切换不重置
      if (source === 'touch') this._startAuto()
    },

    onDotTap(e) {
      const index = Number(e.currentTarget.dataset.index)
      this._goTo(index)
    },

    toggleNoMore() {
      const noMore = !this.data.noMore
      this.setData({ noMore })
      try {
        if (noMore) wx.setStorageSync(NO_MORE_KEY, true)
        else wx.removeStorageSync(NO_MORE_KEY)
      } catch (e) {
        /* 忽略存储失败 */
      }
    },

    onNext() {
      if (this.data.current < this.data.total - 1) {
        this._goTo(this.data.current + 1)
        return
      }
      this._finish()
    },

    onSkip() {
      this._finish()
    },

    _finish() {
      this._stopAuto()
      try {
        if (this.data.noMore) wx.setStorageSync(NO_MORE_KEY, true)
      } catch (e) {
        /* 忽略存储失败 */
      }
      this.triggerEvent('close', { noMore: this.data.noMore })
    },

    // 阻止点击穿透到欢迎页
    noop() {}
  }
})
