const { CITY, CITIES, VENUES, TABS, matchCity } = require('../../data/venues')
const { metersBetween, formatDistance, estimateTexts, directionText } = require('../../utils/geo')
const table = require('../../utils/table')
/** 云开发数据层：搭子信息 / 留言 / 媒体远端存储与同步（仅 admin 可管理后端） */
const cloudSync = require('../../utils/cloud')

/** marker 图标（tools/gen-icons.js 生成） */
const ICON = {
  free: '/assets/pin-free.png',
  training: '/assets/pin-training.png',
  buddy: '/assets/pin-buddy.png',
  buddyMale: '/assets/pin-buddy-male.png',
  buddyFemale: '/assets/pin-buddy-female.png',
  paid: '/assets/pin-paid.png',
  point: '/assets/pin-point.png',
  start: '/assets/pin-start.png',
  me: '/assets/pin-me.png'
}

const DEST_MARKER_ID = 9999
const START_MARKER_ID = 9998
const ME_MARKER_ID = 9997
/** 双击/长按地图选点的定位图标 */
const PICK_MARKER_ID = 9996
/** 添加表单打开期间，选点位置显示的对应分类 logo */
const FORM_MARKER_ID = 9995
/** 定位成功后以当前位置为中心显示的缩放级别 */
const LOCATED_SCALE = 16
/** 列表为空时地图自动缩放参考的距离（仅用于比例尺，不再限制显示范围） */
const FREE_RADIUS = 10000
/** 三个菜单首次进入时统一的地图缩放级别：先给一个较远视野，之后再按实际数据计算 */
const FIRST_TAB_SCALE = 11
/** 选中场地 / 搭子后地图放大的目标比例 */
const DETAIL_SCALE = 18
/** 首屏与地图同时加载的中心附近场馆 / 搭子数量 */
const INITIAL_LOAD = 50
/** 后续每批渐进补齐的数量 */
const LOAD_STEP = 50
/** 每批之间的间隔（ms）：给地图渲染留时间，避免一次性 setData 大量 marker 卡顿 */
const LOAD_INTERVAL = 120
/** 单击/双击判定间隔（ms） */
const TAP_INTERVAL = 300
/** 三个菜单对应的添加入口文案 */
const ADD_LABEL = {
  free: '添加球场',
  training: '添加场馆',
  buddy: '添加搭子'
}
/** 长按判定时间（ms） */
const LONG_PRESS_MS = 600
/** 欢迎封面淡出时间（ms），与 wxss 中 .splash 的 transition 保持一致 */
const SPLASH_FADE = 700
/** 启动默认城市（上次定位到的城市）缓存 key */
const START_CITY_KEY = 'start_city'
/** 注册资料（昵称 / 头像 / 性别 / 个人简介）缓存 key */
const PROFILE_KEY = 'user_profile'
/** 本机注册过的全部用户列表（欢迎页「切换用户」用）缓存 key */
const USER_LIST_KEY = 'user_profiles'
/** 注册成功标记（register 页写入）：读到后直接进入地图 */
const REGISTER_ENTER_MAP_KEY = 'register_enter_map'
/** 搭子留言（本机多用户模拟收发）：收件人 = 搭子昵称 */
const MSG_KEY = 'buddy_messages'
/** 内置示例数据被拖动后的位置覆盖缓存 key */
const VENUE_MOVES_KEY = 'venue_moves'
/** 昵称最少字符数（输入框最多 6 个字符） */
const NICK_MIN = 2
/** 搭子有效期：约定时间 + 2 小时自动清除 */
const BUDDY_TTL = 2 * 60 * 60 * 1000
/** 被「取消搭子」隐藏的内置示例数据 id（包内文件不可写，存 storage） */
const VENUE_HIDDEN_KEY = 'venue_hidden'
/** 腾讯位置服务 Key（逆地理编码用；需把 apis.map.qq.com 加入小程序 request 合法域名） */
const LBS_KEY = '5XJBZ-EHUCU-LLJVT-G3R5Q-VKVRF-U3FA2'
/** 管理员登录会话标记（storage） */
const ADMIN_KEY = 'admin_session'
/** 管理员密码（密码管理中可修改），缺省 123 */
const ADMIN_PWD_KEY = 'admin_password'
/** 管理员账号 */
const ADMIN_NAME = 'admin'
const ADMIN_PWD = '123'
/** 以当前位置为默认城市时的初始缩放级别（城市视野） */
const CITY_SCALE = 13
/** 描述页面（标注免费 / 标注收费 / 添加搭子）的字段文案 */
const FORM_LABEL = {
  free: {
    title: '添加免费球场',
    name: '球场名称',
    subtitle: '备注',
    desc: '球场描述',
    address: '地址',
    namePh: '如：XX 社区球场',
    descPh: '场地情况、开放时间等（选填）'
  },
  paid: {
    title: '添加训练场馆',
    name: '场馆名称',
    subtitle: '备注',
    desc: '场馆描述',
    address: '地址',
    namePh: '如：XX 乒乓球馆',
    descPh: '价格、开放时段、场地情况等（选填）'
  },
  buddy: {
    title: '邀请搭子',
    name: '昵称',
    subtitle: '简介',
    desc: '搭子期望',
    address: '常去位置',
    namePh: '如：小雨 · 小前锋',
    descPh: '想找什么样的搭子，如：年龄、性别、水平等（选填）'
  }
}

/** 欢迎页下方主题轮播卡片：logo 用单字简化，hints 对应四张提示卡（when/where/who/what） */
const THEME_CARDS = [
  { name: '撸铁', logo: '铁', color: '#dc2626', hints: ['哪天几点练', '哪个铁馆', '哪个搭子', '练哪个部位'] },
  { name: '骑行', logo: '骑', color: '#0284c7', hints: ['哪天几点骑', '哪条路线', '哪个骑友', '骑多少公里'] },
  { name: '登山', logo: '山', color: '#059669', hints: ['哪天几点爬', '哪座山头', '哪个山友', '爬多高'] },
  { name: 'K歌', logo: '歌', color: '#7c3aed', hints: ['哪天几点唱', '哪家 KTV', '哪个麦友', '唱什么歌'] },
  { name: '掼蛋', logo: '蛋', color: '#ea580c', hints: ['哪天几点打', '哪个牌局', '哪个牌友', '打几局'] },
  { name: '聚餐', logo: '餐', color: '#db2777', hints: ['哪天几点吃', '哪家餐馆', '哪个饭友', '吃什么'] },
  { name: '定制', logo: '定', color: '#475569', hints: ['哪天什么时候', '在什么地方', '和谁一起', '做什么'] }
]
/** 默认（约球）四张提示卡文案 */
const DEFAULT_HINTS = ['哪一天几点几分', '哪个球场', '哪个球友', '哪种水平的搭子']

/** 分类 → 标记类型（免费 free / 收费 paid） */
function priceOfCategory(category) {
  if (category === 'free') return 'free'
  if (category === 'training') return 'paid'
  return ''
}

function labelOfForm(category, price) {
  return FORM_LABEL[price === 'paid' ? 'paid' : category] || FORM_LABEL.free
}

Page({
  data: {
    // 底部菜单：附近搭子 / 免费球场 / 训练场馆 / 我（me 非数据分类，单独处理）
    tabs: TABS.concat([{ key: 'me', label: '我', color: '#0f172a' }]),
    activeTab: 'free',
    activeLabel: '免费球场',
    cityName: CITY.name,
    addLabel: '添加球场',
    // 欢迎封面（中上部 logo 与简介，头像点击进入地图）
    showSplash: true,
    splashHide: false,
    splashTip: '正在定位所在城市…',
    // 欢迎页主题轮播：未选中时显示默认「约球么」，选中后四张提示卡随主题变化
    themeCards: THEME_CARDS,
    selectedTheme: { name: '', logo: '', color: '' },
    featureHints: DEFAULT_HINTS,
    carouselPlaying: true,
    centerThemeIndex: 1,
    hasProfile: false,
    profileName: '',
    profileAvatar: '',
    // 切换用户下拉
    switching: false,
    userList: [],
    // 欢迎页右上角导航菜单
    showNavMenu: false,
    // 点击底部菜单项后展示的分类列表（由近到远）
    showList: false,
    // 「我」详情页：昵称 / 头像 / 简介 / 退出
    showProfile: false,
    myProfile: { nickname: '', avatar: '', intro: '' },
    // 游客点「附近搭子 +」时的注册提示页
    showGuestTip: false,
    // 搭子详情「发送信息」面板：收件人 / 内容 / 语音 / 媒体附件
    showMsgPanel: false,
    // 二级内联页面（发送信息 / 规划路线）打开时：上一级详情面板置灰、按钮禁用
    detailDimmed: false,
    msgTarget: '',
    msgText: '',
    msgVoice: '',
    msgVoiceDuration: 0,
    msgImages: [],
    msgVideo: '',
    msgVideoThumb: '',
    // 收到的信息展示面板
    showInbox: false,
    inboxMsgs: [],
    // 「我」详情页：我发布的搭子（勾选删除）与我发出的留言
    myBuddyList: [],
    myBuddySel: {},
    // 两个二级表单：我找搭子 / 联系搭子
    showMyBuddy: false,
    showContact: false,
    mySentMsgs: [],
    // 管理员：历史数据管理（云端过期数据标记 / 按分类一键删除）
    showHistory: false,
    historyStats: null,
    // 管理员页「用户管理」：用户列表展开态、数据与勾选集合
    showUserMgr: false,
    mgrUsers: [],
    mgrSel: {},
    // 欢迎页「注销用户」弹层：展开态与待注销昵称
    showDeregister: false,
    deregNick: '',
    // 附近搭子表格：三个月内的搭子记录，按日期分组（日期由近到远）+ 管理员勾选集合
    buddySections: [],
    btSel: {},
    // 语音录制中
    recording: false,
    // 单击「语音留言」按钮后的半透明提示框（长按录音）
    voiceTip: false,
    // 照片 / 视频缩略图预览层（可删除）
    mediaReview: false,
    // 搭子「约定位置」下拉可选项（免费球场 / 训练场馆，按距离由近到远）
    locOptions: [],
    locIndex: -1,
    // 长按地图空白处选点后的下拉菜单（失去焦点自动关闭）
    showMenu: false,
    menuPoint: null,
    // 管理员：登录态（storage 持久）+ 登录框 + 勾选集合
    isAdmin: false,
    showAdminLogin: false,
    adminName: '',
    adminPwd: '',
    adminSel: {},
    // 手指按住图标拖动调整位置
    dragMode: false,
    dragName: '',
    // 地图选点添加
    pickMode: false,
    pickTip: '',
    // 选点模式下单击地图选中的位置（显示定位图标，长按才打开表单）
    pickPoint: null,
    showForm: false,
    // 约定位置二级列表表单（免费球场=绿 / 训练场馆=红；无添加入口，仅选择）
    showLocSheet: false,
    locSheetTitle: '',
    locSheetTone: 'court',
    locOptions: [],
    locIndex: -1,
    form: {
      category: 'free',
      categoryLabel: TABS[0].label,
      price: 'free',
      title: FORM_LABEL.free.title,
      labels: FORM_LABEL.free,
      name: '',
      subtitle: '',
      desc: '',
      address: '',
      images: [],
      locked: false,
      latitude: CITY.latitude,
      longitude: CITY.longitude
    },
    // 地图上方说明：进入时无活动菜单，故为空；点菜单后显示该菜单内容说明
    hint: '',
    list: [],
    // 渐进加载：已显示数量 / 目标总数 / 是否仍在补齐
    loadedCount: 0,
    loadTarget: 0,
    loadingMore: false,
    markers: [],
    polyline: [],
    mapCenter: { latitude: CITY.latitude, longitude: CITY.longitude },
    mapScale: 13,
    locating: false,
    locationState: 'none', // none | ok | fail
    // 详情面板
    selected: null,
    mediaIndex: 0,
    showVideo: false,
    // 路线面板
    route: null
  },

  onLoad() {
    this.mapCtx = wx.createMapContext('mainMap', this)
    this.userLocation = null
    this.meOverride = null // 长按/单击选点后「当前位置」图标的覆盖位置（选点即更新）
    this.viewCenter = null // 地图当前中心（拖动后更新，用于筛选）
    this.routeStart = null // 自定义出发点（wx.chooseLocation 选择）
    this.routeDest = null // 当前路线终点
    this.selectedVenue = null // 当前详情面板的场地
    this._splashHidden = false
    // 渐进加载运行时状态（首屏 50 条，随后分批补齐）
    this._fullList = [] // 当前分类 / 城市 / 中心点下的全量有序数据
    this._buddyOverviewVenues = [] // 搭子页地图概览要显示的同城场馆
    this._loadCursor = 0 // 全量列表中已写入 data.list 的位置
    this._shownCount = 0 // 已显示数量（列表 + 地图标记共用）
    this._loadTimer = null
    // 三个菜单是否已被点击过：首次统一用 FIRST_TAB_SCALE，之后按数据计算
    this._tabVisited = {}
    // 从详情页打开下一级页面时保存父详情，取消后返回
    this._parentDetail = null
    // 初次进入小程序：先把管理员状态置空（管理员需每次重新登录）；
    // 上次以管理员身份退出时残留的 admin 登录资料一并清除
    try {
      wx.removeStorageSync(ADMIN_KEY)
    } catch (e) {
      /* 忽略 */
    }
    const bootProfile = this._readProfile()
    if (bootProfile && this._isAdminNick(bootProfile.nickname)) {
      try {
        wx.removeStorageSync(PROFILE_KEY)
      } catch (e) {
        /* 忽略 */
      }
    }
    // 管理员态已置空：第四项标签恢复「我」，欢迎页按未登录/普通用户展示
    const isAdmin = !!wx.getStorageSync(ADMIN_KEY)
    this.setData({ isAdmin, tabs: this._tabsData(isAdmin) })
    // 启动默认城市：上次定位到的城市 → 内置默认城市
    this.startCity = this._savedCity() || CITY
    this.setData({
      mapCenter: { latitude: this.startCity.latitude, longitude: this.startCity.longitude },
      cityName: this.startCity.name,
      // 欢迎页城市显示框：先显示上次/默认城市，定位成功后更新为当前位置所在城市
      splashCity: this.startCity.name,
      splashCityLocated: false
    })
    this.applyTab('free', { fit: false })
    // 清除超过 2 小时的搭子，之后每分钟检查一次
    this._purgeBuddies()
    this._expireTimer = setInterval(() => this._purgeBuddies(), 60000)
    // 多客户端数据一致性：云端有拉取 / 删除变化时自动刷新列表与地图（含 30 秒监测触发）
    if (cloudSync.onSynced) {
      cloudSync.onSynced((res) => {
        if (res && (res.pulled || res.msgsPulled || res.removed)) {
          // _refreshList 内部已重建列表与标记，不再重复 setData 全量 marker
          this._refreshList()
        }
      })
    }
    // 启动即同步一次：推送本地新增 → 拉取远端搭子 / 留言合并到本地
    // 同步完成后主动刷新一次，避免 onSynced 回调尚未注册时拉取结果不渲染
    cloudSync.syncAll().then(() => {
      this._refreshList()
    }).catch(() => {})
    // 欢迎封面停留 2 秒，期间后台定位所在城市
   // this._startSplash()
  },

  /** 底部菜单数据：第四项标签随管理员态变化（我 / 管理员） */
  _tabsData(isAdmin) {
    const admin = typeof isAdmin === 'boolean' ? isAdmin : !!(this.data && this.data.isAdmin)
    return TABS.concat([
      { key: 'me', label: admin ? '管理员' : '我', color: '#0f172a' }
    ])
  },

  /** 管理员密码：优先取「密码管理」中修改的密码，缺省 123 */
  _adminPwd() {
    try {
      return wx.getStorageSync(ADMIN_PWD_KEY) || ADMIN_PWD
    } catch (e) {
      return ADMIN_PWD
    }
  },

  onUnload() {
    // 页面卸载（退出小程序）：补记本次登录会话的退出时间到云端 user 表
    cloudSync.userLogout().catch(() => {})
    this._clearLoadTimer()
    if (this._expireTimer) clearInterval(this._expireTimer)
    this._expireTimer = null
    this._stopMeetTimer()
    if (this._blinkTimer) clearInterval(this._blinkTimer)
    this._blinkTimer = null
    if (this._tapTimer) clearTimeout(this._tapTimer)
    this._tapTimer = null
    if (this._regionTimer) clearTimeout(this._regionTimer)
    this._regionTimer = null
    if (this._splashTimer) clearTimeout(this._splashTimer)
    this._splashTimer = null
    if (this._themeResumeTimer) clearTimeout(this._themeResumeTimer)
    this._themeResumeTimer = null
    if (this._fadeTimer) clearTimeout(this._fadeTimer)
    this._fadeTimer = null
    if (this._voiceTipTimer) clearTimeout(this._voiceTipTimer)
    this._voiceTipTimer = null
    this._lastTap = null
    if (this.data.recording && this.recorder) this.recorder.stop()
    if (this.audio) {
      this.audio.destroy()
      this.audio = null
    }
  },

  /* ---------------- 欢迎封面 & 启动定位 ---------------- */

  onShow() {
    // 从注册页返回：点「完成注册」保存成功 → 直接进入地图；
    // 点左上角返回 → 回到调用的上一级表单（欢迎页进入则停留欢迎页）
    if (this._fromRegister) {
      this._fromRegister = false
      // 注册成功标记（register 页保存成功时写入）
      let enterMap = false
      try {
        enterMap = !!wx.getStorageSync(REGISTER_ENTER_MAP_KEY)
        if (enterMap) wx.removeStorageSync(REGISTER_ENTER_MAP_KEY)
      } catch (e) {
        enterMap = false
      }
      // 欢迎页进入注册：完成注册保存 → 直接进入地图；未保存返回 → 停留欢迎页
      const fromSplash = !!this._registerFromSplash && !enterMap
      this._registerFromSplash = false
      const profile = this._readProfile()
      // 用户名可能已更改：作废上一用户的表单草稿
      this._draft = null
      this._lastFormUser = ''
      if (fromSplash) {
        this.setData({
          hasProfile: !!profile,
          profileName: profile ? profile.nickname : '',
          profileAvatar: profile ? profile.avatar || '' : '',
          splashTip: profile ? '' : this.data.splashTip,
          userList: this._registeredUsers()
        })
        return
      }
      if (profile) {
        this.setData({
          hasProfile: true,
          profileName: profile.nickname,
          profileAvatar: profile.avatar || ''
        })
      }
      // 同步管理员登录态与第四项标签（注册返回）
      const regIsAdmin = !!wx.getStorageSync(ADMIN_KEY)
      this.setData({ isAdmin: regIsAdmin, tabs: this._tabsData(regIsAdmin) })
      // 用户管理打开时：注册返回刷新用户列表并清空勾选
      if (this.data.showUserMgr) this.setData({ mgrUsers: this._readUserList(), mgrSel: {} })
      this._applyList(this.data.activeTab)
      this._hideSplash()
    }
    // 游客提示页「注册账号」→ 注册完成返回：直接打开邀请搭子表单
    if (this._afterRegisterPick) {
      this._afterRegisterPick = false
      const profile = this._readProfile()
      if (profile && !this._isGuestNick(profile.nickname)) {
        const start = this.userLocation || this._centerPoint()
        this._openAddForm({
          latitude: start.latitude,
          longitude: start.longitude
        })
      }
    }
    // 回到页面时检查搭子是否超过 2 小时
    this._purgeBuddies()
  },

  _startSplash() {
    // 有注册用户时，欢迎页展示最近一次注册的用户（昵称 + 头像）
    const profile = this._latestProfile()
    if (profile) {
      // 最近注册的用户即本次进入的当前用户
      try {
        wx.setStorageSync(PROFILE_KEY, profile)
      } catch (e) {
        /* 忽略存储失败 */
      }
    }
    this.setData({
      showSplash: true,
      splashHide: false,
      hasProfile: !!profile,
      profileName: profile ? profile.nickname : '',
      profileAvatar: profile ? profile.avatar || '' : '',
      switching: false,
      showNavMenu: false,
      userList: this._registeredUsers(),
      splashTip: profile ? '' : '正在定位所在城市…'
    })
    this._locateStartCity()
    // 不再自动进入：必须点头像 / 欢迎语昵称 / 「进入」按钮
    this._splashTimer = setTimeout(() => this._hideSplash(), 2000)
  },

  /**
   * 最近一次注册的用户：
   * 优先取本机用户列表里 updatedAt 最新（时间相同取列表靠后）的注册用户，
   * 没有注册用户时返回当前登录的游客资料
   */
  _latestProfile() {
    const list = this._readUserList().filter((u) => u && u.nickname && !this._isGuestNick(u.nickname))
    let latest = null
    list.forEach((u) => {
      if (!latest) {
        latest = u
        return
      }
      const a = Number(u.updatedAt) || 0
      const b = Number(latest.updatedAt) || 0
      if (a >= b) 
      latest = u
    })
    return latest || this._readProfile()
  },

  /** 本机注册过的用户列表（旧版本只存过单用户时自动补进列表） */
  /** 切换用户下拉列表：只显示注册用户（游客不入列） */
  _registeredUsers() {
    return this._readUserList().filter(
      (u) => u && u.nickname && !this._isGuestNick(u.nickname)
      
    )
  },

  _readUserList() {
    const profile = this._readProfile()
    let list = []
    try {
      list = wx.getStorageSync(USER_LIST_KEY) || []
    } catch (e) {
      list = []
    }
    if (!Array.isArray(list)) list = []
    // 游客 / 管理员资料不加入本机用户列表（退出后不出现在最近登录用户中）
    if (
      profile &&
      !this._isGuestNick(profile.nickname) &&
      !this._isAdminNick(profile.nickname) &&
      !list.some((u) => u && u.nickname === profile.nickname)
    ) {
      list.push(profile)
    }
    return list
  },

  /** 欢迎页右上角导航菜单 */
  toggleSplashNav() {
    this.setData({ showNavMenu: !this.data.showNavMenu, switching: false })
  },

  /** 点欢迎封面其他区域：导航菜单失去焦点自动关闭 */
  onSplashOutsideTap() {
    if (this.data.showNavMenu || this.data.switching) {
      this.setData({ showNavMenu: false, switching: false })
    }
  },

  /** 阻止导航菜单内部点击冒泡到封面根节点（避免误关） */
  onMenuStop() {},

  /** 导航菜单里的「切换用户」：展开本机用户下拉（单项选择） */
  onSwitchUserTap() {
    const switching = !this.data.switching
    this.setData({ switching, userList: switching ? this._registeredUsers() : this.data.userList })
  },

  /** 单项选择：切换到选中的用户（更新当前用户与本机列表） */
  onSwitchUser(e) {
    const name = e.currentTarget.dataset.name
    const target = this._readUserList().find((u) => u && u.nickname === name)
    if (!target) return
    try {
      wx.setStorageSync(PROFILE_KEY, target)
    } catch (err) {
      /* 忽略存储失败 */
    }
    this.setData({
      profileName: target.nickname,
      profileAvatar: target.avatar || '',
      hasProfile: true,
      switching: false,
      showNavMenu: false
    })
    // 换人登录：上一用户的表单草稿作废；列表 / 搭子表格按新用户名重建「我」标记
    this._draft = null
    this._lastFormUser = ''
    this._applyList(this.data.activeTab)
    // 切换到普通用户：退出管理员（删除按钮 / 复选框随之隐藏）
    this._adminLogout()
    // 新登录用户有未读留言 → 弹出收到的信息面板
    this._checkInbox()
  },

  /** 退出管理员登录态：清除 storage 标记与勾选集合，第四项标签恢复「我」 */
  _adminLogout() {
    try {
      wx.removeStorageSync(ADMIN_KEY)
    } catch (e) {
      /* 忽略 */
    }
    // 管理员昵称不列入本机用户列表（最近登录用户）
    try {
      const list = (wx.getStorageSync(USER_LIST_KEY) || []).filter(
        (u) => u && String(u.nickname || '').trim().toLowerCase() !== ADMIN_NAME
      )
      wx.setStorageSync(USER_LIST_KEY, list)
    } catch (e) {
      /* 忽略 */
    }
    this.setData({ isAdmin: false, adminSel: {}, tabs: this._tabsData(false), userList: [] })
  },

  /** 点封面头像：注册用户 → 进入地图；游客 / 未注册 → 提示注册，打开注册页 */
  onAvatarTap() {
    if (this.data.hasProfile) {
      // 游客身份登录：点头像提示注册，打开注册页
      if (this._isGuest()) {
        this.onEditProfile()
        return
      }
      this._hideSplash()
      return
    }
    this.onEditProfile()
  },

  /** 点欢迎语（昵称）：已注册 → 进入地图；未注册 → 去注册页 */
  onWelcomeTap() {
    this.onAvatarTap()
  },

  /** swiper 同时显示 3 项：current 为最左项，中间项 = (current + 1) % 总数 */
  onThemeSwiperChange(e) {
    const cur = Number(e && e.detail && e.detail.current) || 0
    const total = this.data.themeCards.length
    if (!total) return
    const center = (cur + 1) % total
    if (center !== this.data.centerThemeIndex) this.setData({ centerThemeIndex: center })
  },

  /** 鼠标 / 手指划过主题卡片：暂停轮播，卡片由 hover-class 上浮弹起 */
  pauseThemeCarousel() {
    if (this.data.selectedTheme.name) return
    if (this._themeResumeTimer) {
      clearTimeout(this._themeResumeTimer)
      this._themeResumeTimer = null
    }
    if (this.data.carouselPlaying) this.setData({ carouselPlaying: false })
  },

  /** 划过但未点击：3 秒后恢复从右向左轮播 */
  scheduleThemeResume() {
    if (this.data.selectedTheme.name) return
    if (this._themeResumeTimer) clearTimeout(this._themeResumeTimer)
    this._themeResumeTimer = setTimeout(() => {
      this._themeResumeTimer = null
      if (!this.data.selectedTheme.name) this.setData({ carouselPlaying: true })
    }, 3000)
  },

  /** 点击主题卡片：品牌「约X么」中间换成该项目，四张提示卡同步换文案，轮播停止 */
  onThemeCardTap(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const item = this.data.themeCards[idx]
    if (!item) return
    if (this._themeResumeTimer) {
      clearTimeout(this._themeResumeTimer)
      this._themeResumeTimer = null
    }
    this.setData({
      selectedTheme: { name: item.name, logo: item.logo, color: item.color },
      featureHints: item.hints.slice(),
      carouselPlaying: false
    })
    wx.showToast({ title: '已切换到' + item.name, icon: 'none' })
  },

  /** 点「进入」按钮：已注册 → 进入地图；未注册 → 游客进入 */
  onEnterTap() {
    if (this.data.hasProfile) {
      this._hideSplash()
      return
    }
    this.onGuestTap()
  },

  /** 进入注册页（欢迎页头像 / 欢迎语 / 导航菜单「用户注册」）：返回时仍回到欢迎页 */
  onEditProfile() {
    this._fromRegister = true
    this._registerFromSplash = true
    wx.navigateTo({ url: '/pages/register/register' })
  },

  /** 欢迎页导航「注销用户」：打开用户注销页（仅注册用户可注销；游客 / 管理员无需注销） */
  onDeregisterTap() {
    const profile = this._readProfile() || {}
    if (!profile.nickname || this._isGuest() || this._isAdminNick(profile.nickname)) {
      wx.showToast({ title: '当前未注册，无需注销', icon: 'none' })
      return
    }
    this.setData({ showDeregister: true, deregNick: profile.nickname })
  },

  /** 用户注销页：取消 */
  cancelDeregister() {
    this.setData({ showDeregister: false, deregNick: '' })
  },

  /** 用户注销页：确认注销 —— 本地资料删除 + 云端账号及其记录/留言标记历史数据 */
  doDeregister() {
    const nick = String(this.data.deregNick || '').trim()
    if (!nick) return
    wx.showModal({
      title: '确认注销',
      content:
        '将注销用户「' + nick + '」：本地注册资料删除，云端账号及其发布的搭子 / 场地、发送的留言标记为历史数据，不可恢复',
      confirmText: '注销',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        // 1) 云端 user 表：只在本次登录的那条登录文档上追加注销标记与注销时间（不新建文档）
        cloudSync.markDeregister()
        // 2) 云端级联：该用户发布的搭子 / 球场 / 场馆记录标记历史（自己创建的有写权限）；
        //    未同步过的记录先入待标记队列，syncAll 推送后再打 isHistory
        table.allVenues().forEach((v) => {
          if (String(v.loginNick || '').trim() === nick) {
            cloudSync.markRecordInvalid(v.id, v.category)
          }
        })
        // 3) 云端级联：该用户发送的留言标记历史
        const msgs = wx.getStorageSync(MSG_KEY) || []
        if (Array.isArray(msgs)) {
          msgs.forEach((m) => {
            if (m && String(m.fromNick || '').trim() === nick) {
              cloudSync.markMsgInvalid(m.id)
            }
          })
        }
        // 4) 本地：注册用户列表移除 + 清空当前登录资料（回到未注册状态）+ 退出管理员态
        try {
          wx.setStorageSync(
            USER_LIST_KEY,
            this._readUserList().filter((u) => u && u.nickname !== nick)
          )
          wx.removeStorageSync(PROFILE_KEY)
        } catch (e) {
          /* 忽略存储失败 */
        }
        this._adminLogout()
        this.setData({
          showDeregister: false,
          deregNick: '',
          hasProfile: false,
          profileName: '',
          profileAvatar: '',
          userList: this._registeredUsers()
        })
        // 立即同步一次：推送未同步记录 → 待标记队列全部落到云端（isHistory）
        cloudSync.syncAll().catch(() => {})
        // 程序内部信息更改 → 标志位置 true，30 秒监测各端重新加载
        if (cloudSync.markDirty) cloudSync.markDirty()
        wx.showToast({ title: '用户已注销', icon: 'none' })
      }
    })
  },

  onGuestTap() {
    this.setData({ showNavMenu: false, switching: false })
    // 游客身份：退出管理员（删除按钮 / 复选框随之隐藏）
    this._adminLogout()
    this._useGuestProfile()
    this._hideSplash()
  },

  /** 游客进入：自动生成「游客 + 8 位随机数」昵称作为当前用户 */
  _useGuestProfile() {
    const nickname = this._guestNickname()
    this._saveProfile({
      nickname,
      avatar: '',
      gender: '',
      intro: '',
      guest: true,
      updatedAt: Date.now()
    })
  },

  /** 游客昵称：游客 + 8 位随机数字（与已有昵称重复则重新生成） */
  _guestNickname() {
    const used = {}
    this._readUserList().forEach((u) => {
      if (u && u.nickname) used[String(u.nickname).trim()] = true
    })
    for (let i = 0; i < 20; i++) {
      const nick = '游客' + this._randomDigits(8)
      if (!used[nick]) return nick
    }
    return '游客' + String(Date.now()).slice(-8)
  },

  _randomDigits(len) {
    let s = ''
    for (let i = 0; i < len; i++) s += Math.floor(Math.random() * 10)
    return s
  },

  /** 是否管理员昵称（忽略大小写） */
  _isAdminNick(nick) {
    return String(nick || '').trim().toLowerCase() === ADMIN_NAME
  },

  /** 写入当前用户资料并同步本机用户列表（游客 / 管理员不入用户列表） */
  _saveProfile(profile) {
    try {
      wx.setStorageSync(PROFILE_KEY, profile)
    } catch (err) {
      /* 忽略存储失败 */
    }
    let list = []
    try {
      list = wx.getStorageSync(USER_LIST_KEY) || []
    } catch (err) {
      list = []
    }
    if (!Array.isArray(list)) list = []
    const isGuest = this._isGuestNick(profile.nickname)
    const isAdmin = this._isAdminNick(profile.nickname)
    if (isGuest || isAdmin) {
      // 游客 / 管理员：只更新当前登录资料，不写入本机用户列表；
      // 并把历史遗留的游客 / 管理员条目清出列表
      list = list.filter(
        (u) =>
          u &&
          u.nickname &&
          !this._isGuestNick(u.nickname) &&
          !this._isAdminNick(u.nickname)
      )
    } else {
      const idx = list.findIndex((u) => u && u.nickname === profile.nickname)
      if (idx >= 0) list[idx] = profile
      else list.push(profile)
    }
    try {
      wx.setStorageSync(USER_LIST_KEY, list)
    } catch (err) {
      /* 忽略存储失败 */
    }
    this.setData({
      hasProfile: true,
      profileName: isAdmin ? '' : profile.nickname,
      profileAvatar: isAdmin? '' : profile.avatar || '',
      userList: this._registeredUsers()
    })
    // 程序内部信息（用户名 / 资料）有更改 → 数据库更改标志位置 true，30 秒监测重新加载
    if (cloudSync.markDirty) cloudSync.markDirty()
  },

  /** 读取注册资料（昵称 / 头像 / 性别 / 个人简介） */
  _readProfile() {
    try {
      const p = wx.getStorageSync(PROFILE_KEY)
      return p && p.nickname ? p : null
    } catch (e) {
      return null
    }
  },

  /** 封面逐步透明消失，露出主界面；进入后地图以当前位置为显示中心 */
  _hideSplash() {
    if (this._splashHidden) return
    this._splashHidden = true
    this.setData({ splashHide: true })
    // 用户进入主界面第一时间：本地缓存与云端比对（云端为准），过期缓存立即清理
    cloudSync.syncAll().catch(() => {})
    // 登录用户（含游客）：基本信息 + 登录时间记入云端 user 表；退出时补记退出时间
    const enterProfile = this._readProfile()
    if (enterProfile && enterProfile.nickname) {
      cloudSync.userLogin(enterProfile).catch(() => {})
    }
    // 进入主界面：按当前登录用户重建列表与搭子表格（「我」标记随用户变化）
    this._draft = null
    this._applyList(this.data.activeTab)
    this._fadeTimer = setTimeout(() => this.setData({ showSplash: false }), SPLASH_FADE)
    // 登录进入地图：取一次最新定位，以当前位置为地图显示中心
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        const loc = { latitude: res.latitude, longitude: res.longitude }
        this.userLocation = loc
        this.meOverride = null
        this._centerOnUser(LOCATED_SCALE)
      },
      fail: () => {
        // 定位失败：沿用启动城市中心，不打断进入
      }
    })
    // 进入主界面：当前登录用户有新留言 → 弹出收到的信息面板
    this._checkInbox()
  },

  /** 后台定位：把当前位置所在城市作为小程序启动的默认城市 */
  _locateStartCity() {
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        const loc = { latitude: res.latitude, longitude: res.longitude }
        this.userLocation = loc
        this.viewCenter = loc
        const city = matchCity(loc)
        if (city) {
          this.startCity = city
          this._saveCity(city.name)
          // 欢迎页城市显示框：更新为当前位置所在城市（已定位标记）
          this.setData({ splashCity: city.name, splashCityLocated: true })
        }
        const patch = {
          locating: false,
          locationState: 'ok',
          mapCenter: { latitude: loc.latitude, longitude: loc.longitude },
          mapScale: CITY_SCALE
        }
        // 已收录城市显示定位结果；未收录时不显示任何提示
        if (city) patch.splashTip = '已定位到 ' + city.name
        else patch.splashTip = ''
        this.setData(patch)
        this._refreshList()
      },
      fail: () => {
        this.setData({
          locating: false,
          locationState: 'fail',
          splashTip: '未获取定位，已使用默认城市 ' + this.startCity.name
        })
      }
    })
  },

  /** 上次定位到的城市（下次启动先用它，避免闪一下默认城市） */
  _savedCity() {
    try {
      const name = wx.getStorageSync(START_CITY_KEY)
      if (!name) return null
      return CITIES.find((c) => c.name === name) || null
    } catch (e) {
      return null
    }
  },

  _saveCity(name) {
    try {
      wx.setStorageSync(START_CITY_KEY, name)
    } catch (e) {
      /* 忽略存储失败 */
    }
  },

  /* ---------------- 数据 & 标记 ---------------- */

  applyTab(key, opt) {
    const tab = TABS.find((t) => t.key === key) || TABS[0]

    this.selectedVenue = null
    this.routeDest = null
    const extra = {
      activeTab: tab.key,
      activeLabel: tab.label,
      selected: null,
      showVideo: false,
      mediaIndex: 0,
      route: null,
      polyline: []
    }
    // 逻辑状态先行（供 _syncMarkers 判定），视觉状态随列表 / 标记一起提交
    Object.assign(this.data, extra)
    this._applyList(tab.key, !opt || opt.fit !== false, extra)
  },

  /** 距离计算基准点：地图当前中心 → 我的位置 → 默认城市 */
  _centerPoint() {
    return this.viewCenter || this.userLocation || this.data.mapCenter
  },

  /**
   * 地图选点（当前中心）所属城市，未识别返回 null
   * 不回落默认城市，避免把异地场馆当成同城展示
   */
  _resolveCity() {
    const city = matchCity(this._centerPoint())
    return city ? city.name : null
  },

  /**
   * 构建列表 + 空态文案，并刷新标记。
   * 渐进加载：首屏只放中心附近 INITIAL_LOAD 条（与地图同时出现），
   * 剩余数据在后台按 LOAD_STEP 分批补齐，避免一次性 setData 大量 marker 卡顿。
   */
  _applyList(key, fit, extraPatch) {
    const cityName = this._resolveCity()
    const full = this._buildList(key, cityName)
    // 搭子页地图概览还要叠加同城场馆，一起纳入渐进计数
    this._buddyOverviewVenues = key === 'buddy' ? this._collectOverviewVenues(cityName) : []
    const target = Math.max(full.length, this._buddyOverviewVenues.length)
    const first = full.slice(0, INITIAL_LOAD)
    const shown = Math.min(INITIAL_LOAD, target)
    // 数据变更 / 切分类 / 地图移动：取消上一轮补齐，从新数据重新开始
    this._clearLoadTimer()
    this._fullList = full
    this._loadCursor = first.length
    this._shownCount = shown
    const patch = Object.assign({}, extraPatch || {}, {
      list: first,
      loadedCount: shown,
      loadTarget: target,
      loadingMore: shown < target,
      cityName: cityName || '',
      addLabel: ADD_LABEL[key] || '添加',
      // 说明信息只在菜单列表 / 表单打开时显示
      hint: this.data.showList || this.data.showForm ? this._hintFor(cityName) : ''
    })
    let center = null
    if (fit) {
      center = this._centerPoint()
      const firstVisit = !this._tabVisited[key]
      const max = first.reduce((m, v) => Math.max(m, metersBetween(center, v)), 0)
      patch.mapCenter = { latitude: center.latitude, longitude: center.longitude }
      // 三个菜单首次进入统一用较远视野（默认 scale 16 看不到数据），之后按实际距离计算
      patch.mapScale = firstVisit
        ? FIRST_TAB_SCALE
        : (first.length ? this._scaleFor(max) : this._scaleFor(FREE_RADIUS))
      if (firstVisit) this._tabVisited[key] = true
      this._ignoreRegion()
    }
    // 列表、视野、标记合并为同一次 setData：点击菜单当帧即可看到地标
    this._syncMarkers(patch, first)
    if (fit && center && this.mapCtx) {
      setTimeout(() => {
        this.mapCtx.moveToLocation(center)
        // 原生地图改变视野会重建标记图层：移动后必须整数组重设一次，
        // 否则标记数据虽在 this.data.markers 里，地图上却看不到。
        this._syncMarkers()
      }, 60)
    }
    // 附近搭子：先按本地数据重建表格；云端数据到达后再重建一次
    if (key === 'buddy') {
      this._buildBuddyTable()
      // 以云端为准：拉取云端有效搭子（其他用户 / 其他端发布的）合并本地后重建表格
      cloudSync
        .refreshBuddies()
        .then((ok) => {
          if (ok && this.data.activeTab === 'buddy') this._buildBuddyTable()
        })
        .catch(() => {})
    }
    // 首屏渲染完成后再分批补齐剩余数据
    if (shown < target) this._scheduleNextBatch()
  },

  /** 取消尚未完成的渐进加载 */
  _clearLoadTimer() {
    if (this._loadTimer) {
      clearTimeout(this._loadTimer)
      this._loadTimer = null
    }
  },

  /**
   * 搭子页地图概览的同城场馆（同城 + 未取消，按中心点距离由近到远）。
   * 与 _appendBuddyOverview 共用，保证列表筛选与地图标记一致。
   */
  _collectOverviewVenues(cityName) {
    const moves = this._venueMoves()
    const hidden = this._venueHidden()
    const center = this._centerPoint()
    return VENUES.concat(table.allVenues())
      .filter((v) => {
        if (v.category !== 'free' && v.category !== 'training') return false
        if (hidden[v.id]) return false
        const vCity = this._venueCity(v)
        return cityName ? vCity === cityName : vCity === ''
      })
      .map((v) => {
        const base = moves[v.id] ? Object.assign({}, v, moves[v.id]) : v
        return Object.assign({}, base, { distance: metersBetween(center, base) })
      })
      .sort((a, b) => a.distance - b.distance)
  },

  /**
   * 分批补齐剩余场馆 / 搭子。
   * 列表可按路径追加；原生 map 组件只认完整 markers 数组，按 markers[N] 追加
   * 不会触发地图重绘（表现为「数据已加载但地图没有地标」），必须整数组重设。
   */
  _appendBatchToView(next, more) {
    const listStart = this.data.list.length
    const patch = { loadedCount: this._shownCount, loadingMore: more }
    next.forEach((v, i) => {
      patch['list[' + (listStart + i) + ']'] = v
    })
    this.setData(patch)
    this._syncMarkers()
  },

  /** 分批补齐剩余场馆 / 搭子 */
  _scheduleNextBatch() {
    if (this._loadTimer) return
    const full = this._fullList || []
    const target = Math.max(full.length, (this._buddyOverviewVenues || []).length)
    if (this._shownCount >= target) {
      this.setData({ loadingMore: false })
      return
    }
    this._loadTimer = setTimeout(() => {
      this._loadTimer = null
      this._shownCount = Math.min(this._shownCount + LOAD_STEP, target)
      const next = full.slice(this._loadCursor, this._loadCursor + LOAD_STEP)
      this._loadCursor += next.length
      this._appendBatchToView(next, this._shownCount < target)
      if (this._shownCount < target) this._scheduleNextBatch()
    }, LOAD_INTERVAL)
  },

  /** 日期 → YYYY-MM-DD */
  _ymd(d) {
    const p = (n) => (n < 10 ? '0' + n : '' + n)
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
  },

  /**
   * 附近搭子表格：三个月内的有效搭子按约定日期分组（日期由近到远）
   * 同一天内按场地分组（到当前位置距离由近到远），组内按约定时间先后排列
   */
  _buildBuddyTable() {
    const center = this.userLocation || this._centerPoint()
    const now = Date.now()
    // 登录昵称：与搭子昵称一致 → 该条为自己的搭子（昵称栏显示「我」+ 红色「不找了」）
    const profile = this._readProfile()
    const nick = profile && profile.nickname ? String(profile.nickname).trim() : ''
    // 只展示三个月内（含今天）的搭子
    const limitD = new Date(now)
    limitD.setMonth(limitD.getMonth() + 3)
    const limit = limitD.getTime()
    const pad2 = (n) => (n < 10 ? '0' + n : '' + n)
    const all = VENUES.concat(table.allVenues())
    // 有效场馆集合：搭子关联的场馆记录丢失（不在本地列表）→ 该条搭子等同无效记录
    // （本地已同步场馆被标记历史 / 物理删除后即从列表移除，故"找不到"涵盖两种情况；
    //   内置场地 id 非 u- 前缀、自定义选点无 locId，始终有效）
    // id → 场馆：一次建索引，避免下面对每条搭子做 all.find() 的 O(n²) 扫描
    const venueById = {}
    all.forEach((v) => {
      if (v.category !== 'buddy') venueById[v.id] = v
    })
    const locValid = (locId) => {
      if (!locId || String(locId).indexOf('u-') !== 0) return true
      return !!venueById[locId]
    }
    const sections = []
    const dateMap = {}
    // 排除原因统计（表格无数据时打日志，便于定位是云端没拉到还是被过滤）
    const stats = { buddy: 0, expired: 0, otherCity: 0, badTime: 0, lostVenue: 0, shown: 0 }
    all.forEach((v) => {
      if (v.category !== 'buddy') return
      stats.buddy++
      // 关联场馆丢失 / 已被标记历史 → 搭子等同无效记录，不显示
      if (!locValid(v.locId)) {
        stats.lostVenue++
        return
      }
      // 只统计仍有效（未过期）的搭子
      if (v.expireAt && v.expireAt < now) {
        stats.expired++
        return
      }
      // 约定地点在登录者同城才显示（v.city 为空视为默认城市）
      if (!this._sameCityBuddy(v)) {
        stats.otherCity++
        return
      }
      const ts = Number(v.meetTs) || 0
      if (!ts || ts > limit) {
        stats.badTime++
        return
      }
      stats.shown++
      // 按约定日期分组
      const dateKey = this._ymd(new Date(ts))
      let sec = dateMap[dateKey]
      if (!sec) {
        sec = {
          key: dateKey,
          dateText: this._meetTexts(dateKey, '00:00').date,
          groups: [],
          map: {}
        }
        dateMap[dateKey] = sec
        sections.push(sec)
      }
      // 有关联场地（locId）→ 归入该场地；否则按自定位置坐标归组
      const venue = v.locId ? venueById[v.locId] || null : null
      const gKey = venue
        ? venue.id
        : 'addr-' + Math.round((v.latitude || 0) * 1000) + ',' + Math.round((v.longitude || 0) * 1000)
      let g = sec.map[gKey]
      if (!g) {
        g = {
          key: gKey,
          // 关联场地的记录 id（点场地名称打开该场地详情）；自定位置为空
          venueId: venue ? venue.id : '',
          name: venue ? venue.name : v.address || '自定位置',
          distance: Math.round(metersBetween(center, venue || v)),
          // 表格填充色：免费球场 → 绿；训练场馆 → 粉红；自定位置 → 浅紫
          tone: venue ? (venue.category === 'training' ? 'training' : 'free') : 'custom',
          buddies: []
        }
        sec.map[gKey] = g
        sec.groups.push(g)
      }
      const t = new Date(ts)
      const mine = !!nick && String(v.name || '').trim() === nick
      g.buddies.push({
        id: v.id,
        // 自己的搭子昵称栏显示「我」
        name: mine ? '我' : v.name,
        mine,
        meetText: pad2(t.getHours()) + ':' + pad2(t.getMinutes()),
        meetTs: ts,
        first: false
      })
    })
    // 日期由近到远；同一天内场地按距离由近到远，组内按时间先后
    sections.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    sections.forEach((sec) => {
      sec.groups.sort((a, b) => a.distance - b.distance)
      sec.groups.forEach((g) => {
        g.buddies.sort((a, b) => a.meetTs - b.meetTs)
        if (g.buddies.length) g.buddies[0].first = true
      })
      delete sec.map
    })

    this.setData({ buddySections: sections, btSel: {} })
  },

  /** 附近搭子表格：点场地名称打开该场地详情页，并把地图移动该地点 */
  onBtVenueTap(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    const venue =
      VENUES.concat(table.allVenues()).find((v) => v.id === id) ||
      this.data.list.find((v) => v.id === id)
    if (!venue) return
    console.log('onBtvenue', venue.subtitle)
    this.openDetail(venue)
  },

  /** 管理列表双击检测：600ms 内两次点击同一项 → 执行回调（打开详情页） */
  _adminDblTap(key, fn) {
    const now = Date.now()
    const last = this._adminLastTap
    if (last && last.key === key && now - last.time < 600) {
      this._adminLastTap = null
      fn()
      return
    }
    this._adminLastTap = { key: key, time: now }
  },

  /** 搭子管理页：双击搭子昵称 → 打开该搭子详情页 */
  onBtBuddyNameTap(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    this._adminDblTap('btbuddy-' + id, () => {
      const v = table.allVenues().find((x) => x.id === id)
      console.log('onBtBuddyNameTap', v.subtitle)
      if (v) this.openDetail(v)
    })
  },

  /** 球场 / 场馆管理页：双击场地名称 → 打开该场地详情页 */
  onAdminVenueNameTap(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    this._adminDblTap('admven-' + id, () => {
      const v = VENUES.concat(table.allVenues()).find((x) => x.id === id)
      if (v) this.openDetail(v)
    })
  },

  /** 附近搭子表格：管理员勾选 / 取消勾选一条搭子 */
  onBtCheck(e) {
    if (!this.data.isAdmin) return
    const id = e.currentTarget.dataset.id
    if (!id) return
    const sel = Object.assign({}, this.data.btSel)
    if (sel[id]) delete sel[id]
    else sel[id] = true
    this.setData({ btSel: sel })
  },

  /** 附近搭子表格：点表头「删除」删除勾选的搭子（先弹确认模态窗） */
  onBtDeleteChecked() {
    if (!this.data.isAdmin) return
    const sel = this.data.btSel || {}
    const ids = Object.keys(sel)
    if (!ids.length) {
      wx.showToast({ title: '请先勾选要删除的搭子', icon: 'none' })
      return
    }
    wx.showModal({
      title: '批量删除',
      content: '将删除勾选的 ' + ids.length + ' 条搭子记录',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        let removed = 0
        ids.forEach((id) => {
          const v =
            table.allVenues().find((x) => x.id === id) ||
            VENUES.find((x) => x.id === id)
          if (v) {
            // 管理员删除：本地移除 + 云端标记历史（含关联留言，不硬删除）
            this._adminRemoveVenue(v, true)
            removed++
          }
        })
        this.setData({ btSel: {} })
        this._refreshList()
        this._syncMarkers()
        wx.showToast({ title: '已删除 ' + removed + ' 条搭子', icon: 'none' })
      }
    })
  },

  /** 附近搭子表格：自己的搭子点「不找了」删除这一条记录 */
  onBtRemoveMine(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    if (table.removeById('buddy', id)) {
      // 删除搭子信息：与其关联的留言随之删除；云端记录一并删除
      this._deleteMsgsByBuddy(id)
      cloudSync.markRecordInvalid(id, 'buddy')
      cloudSync.syncAll().catch(() => {})
      this._refreshList()
      this._syncMarkers()
      wx.showToast({ title: '已删除搭子', icon: 'none' })
    }
  },

  /** 附近搭子表格：点「详细信息」打开该搭子的详情页 */
  onBtDetail(e) {
    const id = e.currentTarget.dataset.id
    const venue =
      this.data.list.find((v) => v.id === id) ||
      VENUES.concat(table.allVenues()).find((v) => v.id === id)
      console.log('onBtDetail', venue.subtitle)
    if (venue) this.openDetail(venue)
  },

  /** 地图上方说明文案：当前菜单项的内容提示（三类菜单都只看同城数据） */
  _hintFor(cityName) {
    const city = cityName || ''
    if (!city) return '当前地图选点不在已收录城市 · 长按地图可标注或添加 · 长按地标查看详情'
    return city + '同城 · 由近到远 · 长按地图任意点弹出添加菜单 · 长按地标查看详情'
  },

  /** 场地所属城市：优先 city 字段；云端批量导入无 city 时按坐标匹配最近收录城市 */
  _venueCity(v) {
    if (!v) return ''
    if (v.city !== undefined && v.city !== null && String(v.city).trim()) return v.city
    if (v.latitude && v.longitude) {
      const m = matchCity({ latitude: Number(v.latitude), longitude: Number(v.longitude) })
      if (m) return m.name
    }
    return v.city === undefined ? CITY.name : ''
  },

  /**
   * 按分类构建列表：
   * 免费球场 / 训练场馆 / 附近搭子 → 均只显示与地图选点同城的数据
   * 按距离由近到远排序
   */
  _buildList(key, cityName) {
    // 距离基准点：球场 / 场馆列表用地地图选点（无选点用地地图中心点）；
    // 搭子列表用当前实际位置（未定位退回地图中心点）
    const center =
      key === 'buddy'
        ? this.userLocation || this._centerPoint()
        : (this.data.pickPoint && this.data.pickPoint.latitude
            ? this.data.pickPoint
            : this._centerPoint())
    const city = cityName || ''
    const moves = this._venueMoves()
    const hidden = this._venueHidden()
    // 本机登录昵称：搭子列表置顶「我找搭子」；球场/场馆列表判断标注者是否本人
    const profile = this._readProfile()
    const nick = profile && profile.nickname ? String(profile.nickname).trim() : ''
    // 球场 / 场馆：每个场地关联的搭子数量（按 locId 统计，过期不计）
    const buddyCounts = key === 'buddy' ? null : this._buddyCountMap()
    // 搭子：接收到的信息数量（有效留言按 buddyId 关联）；
    // 有登录者发送的信息 → 数字 logo 闪烁提示
    let msgMap = null
    if (key === 'buddy') {
      const nowMs = Date.now()
      msgMap = {}
      this._readMsgs().forEach((m) => {
        if (!m || !m.buddyId) return
        if (m.expireAt && m.expireAt <= nowMs) return // 过期留言不计
        const e = msgMap[m.buddyId] || (msgMap[m.buddyId] = { count: 0, mine: false })
        e.count++
        if (nick && m.fromNick === nick) e.mine = true
      })
    }
    return VENUES.concat(table.allVenues())
      .filter((v) => v.category === key)
      .filter((v) => !hidden[v.id]) // 已取消的搭子不再显示
      .filter((v) => {
        const vCity = this._venueCity(v)
        // 已收录城市：只显示同城；未收录城市：只显示在该区域添加的记录
        return city !== '' ? vCity === city : vCity === ''
      })
      .map((v) => {
        // 内置示例数据被拖动过：应用 storage 里的位置覆盖
        const base = moves[v.id] ? Object.assign({}, v, moves[v.id]) : v
        const d = metersBetween(center, base)
        const mine = !!nick && String(base.name || '').trim() === nick
        // 球场 / 场馆：备注「昵称添加于时间」中「添加于」之前的昵称与登录昵称一致
        // → 「我添加于 + 时间」；否则原样显示
        let remark = String(base.subtitle || '').trim()
        const sepIdx = remark.indexOf('添加于')
        const remarkOwner = sepIdx >= 0 ? remark.slice(0, sepIdx).trim() : ''
        const remarkMine = key !== 'buddy' && !!nick && !!remarkOwner && remarkOwner === nick
        if (remarkMine) remark = '我' + remark.slice(sepIdx)
        return Object.assign({}, base, {
          distance: d,
          distanceText: formatDistance(d),
          initial: base.name[0],
          mine,
          remarkMine,
          // 该场地关联的搭子数量（球场 / 场馆行标题后显示「N个搭子」）
          buddyCount: buddyCounts ? buddyCounts[base.id] || 0 : 0,
          // 搭子：接收到的信息数量（数字 logo）；含登录者发送的信息 → 闪烁
          msgCount: msgMap ? (msgMap[base.id] ? msgMap[base.id].count : 0) : 0,
          msgMine: msgMap ? !!(msgMap[base.id] && msgMap[base.id].mine) : false,
          // 第三行备注内容（匹配时昵称替换为「我」）
          remark,
          // 当前登录昵称（列表展示备用）
          loginNick: nick || '游客',
          // 自己的搭子在列表中显示为「我找搭子」，不显示昵称；简介行显示搭子的约定位置
          displayName: mine ? '我找搭子' : base.name,
          // subtitle: mine
          //   ? (base.address && base.address !== '未填写地址' ? base.address : '未设置约定位置')
          //   : base.subtitle
          subtitle: base.subtitle||''
        })
      })
      // 排序：自己的搭子第一；球场/场馆备注匹配（我）的排前；组内按距离由近到远
      .sort(
        (a, b) =>
          (b.mine ? 1 : 0) - (a.mine ? 1 : 0) ||
          (b.remarkMine ? 1 : 0) - (a.remarkMine ? 1 : 0) ||
          a.distance - b.distance
      )
  },

  /** 只按新中心点刷新列表与标记，不移动地图 */
  _refreshList() {
    this._applyList(this.data.activeTab)
  },

  /** 根据离中心点最远的点选择地图比例 */
  _scaleFor(meters) {
    if (meters <= 300) return 16
    if (meters <= 700) return 15
    if (meters <= 1500) return 14
    if (meters <= 3000) return 13
    if (meters <= 7000) return 12
    if (meters <= 15000) return 11
    if (meters <= 30000) return 10
    return 9
  },

  /** 程序触发的视野变化，短时间内忽略 regionchange，避免反复重算 */
  _ignoreRegion() {
    this._ignoreRegionUntil = Date.now() + 1200
  },

  /**
   * 选中球场 / 场馆或地图选点后：地图快速居中到该点并放到最大显示比例。
   * 原生地图改变视野会重建标记图层，移动后需整数组重设一次。
   */
  _focusOnPoint(point) {
    if (!point || point.latitude == null || point.longitude == null) return
    const target = { latitude: Number(point.latitude), longitude: Number(point.longitude) }
    if (!target.latitude || !target.longitude) return
    this._ignoreRegion()
    // 已是目标比例就不再写入，避免先拉远再拉近的抖动；标记只重设一次
    const patch = { mapCenter: target }
    if (this.data.mapScale !== DETAIL_SCALE) patch.mapScale = DETAIL_SCALE
    this.setData(patch)
    this._syncMarkers()
  },

  /** 标记图标：收费（红）/ 免费（绿）/ 搭子人物（男蓝 / 女粉 / 未知黑），其余按分类 */
  _markerIcon(v) {
    if (v.category === 'buddy') {
      if (v.gender === 'male') return ICON.buddyMale
      if (v.gender === 'female') return ICON.buddyFemale
      return ICON.buddy
    }
    if (v.price === 'paid') return ICON.paid
    if (v.price === 'free') return ICON.free
    return ICON[v.category] || ICON.free
  },

  /** 「附近搭子」焦点闪烁：开启 / 关闭交替闪烁定时器 */
  _ensureBlinkTimer(on) {
    if (on && !this._blinkTimer) {
      this._blinkTimer = setInterval(() => {
        this._blinkOn = !this._blinkOn
        this._syncMarkers()
      }, 600)
    } else if (!on && this._blinkTimer) {
      clearInterval(this._blinkTimer)
      this._blinkTimer = null
      this._blinkOn = false
    }
  },

  /**
   * 「附近搭子」焦点模式的地图标注（随渐进加载逐步补齐）：
   * 1. 已加载的同城球场 / 场馆地标常亮；
   * 2. 有搭子的场地：地标图标与「搭子数量 logo」交替闪烁；
   * 3. 不在球场 / 场馆上的搭子：在其实际位置闪烁人物 logo
   */
  _appendBuddyOverview(markers, listOverride) {
    const on = !!this._blinkOn
    const all = this._buddyOverviewVenues || []
    // 归属判定用全量场馆，避免尚未加载到的场馆被误判为「自定位置」
    const venueIds = {}
    all.forEach((v) => {
      venueIds[v.id] = true
    })
    // 渐进显示：只渲染已加载的前 loadedCount 个场馆
    const venues = all.slice(0, this.data.loadedCount || all.length)
    const counts = this._buddyCountMap()
    venues.forEach((v, i) => {
      const base = {
        latitude: v.latitude,
        longitude: v.longitude,
        anchor: { x: 0.5, y: 1 },
        zIndex: 10
      }
      const count = counts[v.id] || 0
      if (!count) {
        // 无搭子：地标常亮
        markers.push(Object.assign(base, {
          id: 20000 + i,
          iconPath: this._markerIcon(v),
          width: 30,
          height: 30,
          alpha: 1
        }))
        return
      }
      // 有搭子：地标与数量 logo 交替闪烁（相位互补）
      markers.push(Object.assign(base, {
        id: 20000 + i,
        iconPath: this._markerIcon(v),
        width: 30,
        height: 30,
        alpha: on ? 1 : 0
      }))
      markers.push(Object.assign({}, base, {
        id: 30000 + i,
        iconPath: ICON.buddy,
        width: 30,
        height: 30,
        alpha: on ? 0 : 1,
        label: {
          content: String(count),
          color: '#ffffff',
          bgColor: '#ec4899',
          borderRadius: 10,
          padding: 4,
          fontSize: 11,
          anchorX: -8,
          anchorY: -36
        }
      }))
    })
    // 不在球场 / 场馆上的搭子：在实际位置闪烁人物 logo
    let loneId = 40000
    ;(listOverride || this.data.list).forEach((v) => {
      if (v.category !== 'buddy') return
      if (v.locId && venueIds[v.locId]) return // 已计入场地数量，由场地交替闪烁
      markers.push({
        id: loneId++,
        latitude: v.latitude,
        longitude: v.longitude,
        iconPath: this._markerIcon(v),
        width: 30,
        height: 30,
        anchor: { x: 0.5, y: 1 },
        alpha: on ? 1 : 0.25,
        zIndex: 12
      })
    })
  },

  /**
   * 重建 markers（含路线的起点/终点标记）。
   * basePatch / listOverride：菜单点击时把列表、视野和标记合并为同一次 setData，
   * 保证点击当帧就出地标，而不是分多次提交造成延迟。
   */
  _syncMarkers(basePatch, listOverride) {
    const list = listOverride || this.data.list
    const selId = this.selectedVenue && this.selectedVenue.id
    const hasPanel = !!(this.data.selected || this.data.route)
    const markers = []
    // 当前位置图标（启动定位成功后显示；长按选点后移动到点按位置）
    const meAt = this.meOverride || this.userLocation
    if (meAt) {
      markers.push({
        id: ME_MARKER_ID,
        latitude: meAt.latitude,
        longitude: meAt.longitude,
        iconPath: ICON.me,
        width: 36,
        height: 36,
        anchor: { x: 0.5, y: 0.5 },
        zIndex: 95
      })
    }
    // 菜单「附近搭子」获取焦点：地图标注所有球场 / 场馆地标；
    // 有搭子的场地「地标 ↔ 搭子数量 logo」交替闪烁，不在场地上的搭子在实际位置闪烁
    const buddyOverview =
      this.data.activeTab === 'buddy' &&
      !this.data.showForm &&
      !this.data.showMenu &&
      !this.data.showProfile &&
      !this.data.pickMode &&
      !this.data.dragMode &&
      !this.data.selected &&
      !this.data.route
    this._ensureBlinkTimer(buddyOverview)
    if (!buddyOverview) {
      list.forEach((v, i) => {
        const sel = !!selId && v.id === selId
        const dragging = this.data.dragMode && i + 1 === this._dragMarkerId
        markers.push({
          id: i + 1,
          latitude: v.latitude,
          longitude: v.longitude,
          iconPath: this._markerIcon(v),
          width: dragging ? 46 : sel ? 42 : 30,
          height: dragging ? 46 : sel ? 42 : 30,
          anchor: { x: 0.5, y: 1 },
          alpha: this.data.dragMode ? (dragging ? 1 : 0.3) : hasPanel && !sel ? 0.8 : 1,
          zIndex: dragging ? 120 : sel ? 100 : 10
        })
      })
    } else {
      this._appendBuddyOverview(markers, list)
    }
    // 添加表单打开期间：在选点位置显示对应分类的 logo（搭子为男/女/神秘人物图标）
    if (this.data.showForm && this.data.form && this.data.form.latitude) {
      markers.push({
        id: FORM_MARKER_ID,
        latitude: Number(this.data.form.latitude),
        longitude: Number(this.data.form.longitude),
        iconPath: this._markerIcon(this.data.form),
        width: 42,
        height: 42,
        anchor: { x: 0.5, y: 1 },
        zIndex: 102
      })
    }
    // 选点位置：下拉菜单打开时用 menuPoint，选点模式单击后用 pickPoint
    const pickAt =
      (this.data.showMenu && this.data.menuPoint) ||
      (this.data.pickMode && this.data.pickPoint) ||
      null
    if (pickAt) {
      markers.push({
        id: PICK_MARKER_ID,
        latitude: pickAt.latitude,
        longitude: pickAt.longitude,
        iconPath: ICON.point,
        width: 40,
        height: 40,
        anchor: { x: 0.5, y: 1 },
        zIndex: 102
      })
    }
    if (this.routeDest) {
      if (this.routeStart) {
        markers.push({
          id: START_MARKER_ID,
          latitude: this.routeStart.latitude,
          longitude: this.routeStart.longitude,
          iconPath: ICON.start,
          width: 26,
          height: 26,
          anchor: { x: 0.5, y: 0.5 },
          zIndex: 98
        })
      }
      markers.push({
        id: DEST_MARKER_ID,
        latitude: this.routeDest.latitude,
        longitude: this.routeDest.longitude,
        iconPath: ICON.point,
        width: 40,
        height: 40,
        anchor: { x: 0.5, y: 1 },
        zIndex: 101
      })
    }
    this.setData(Object.assign({}, basePatch || {}, { markers }))
  },

  /** 以当前中心点居中，并按最远点的距离调整比例，让已显示的地标都在视野内 */
  _fitToList() {
    if (!this.mapCtx) return
    const center = this._centerPoint()
    // 按当前已加载的列表计算：全量数据可能远在视野之外，按其缩放会把中心附近地标挤成一点
    const list = this.data.list
    const max = list.reduce((m, v) => Math.max(m, metersBetween(center, v)), 0)
    const scale = list.length ? this._scaleFor(max) : this._scaleFor(FREE_RADIUS)
    this._ignoreRegion()
    this.setData({
      mapCenter: { latitude: center.latitude, longitude: center.longitude },
      mapScale: scale
    })
    this._syncMarkers()
    setTimeout(() => {
      this.mapCtx.moveToLocation(center)
      // 地图视野变化会让原生图层重建标记，移动后再整数组重设一次
      this._syncMarkers()
    }, 60)
  },

  _fitRoute() {
    if (!this.mapCtx) return
    const start = this._activeStart()
    this.mapCtx.includePoints({
      points: [
        { latitude: start.latitude, longitude: start.longitude },
        { latitude: this.routeDest.latitude, longitude: this.routeDest.longitude }
      ],
      padding: [90, 60, 320, 60]
    })
  },

  /* ---------------- 定位 ---------------- */

  locateMe() {
    if (this.data.locating) return
    // 添加菜单失去焦点 → 自动关闭
    if (this.data.showMenu) this.closeMenu()
    this.setData({ locating: true })
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        // 打印定位坐标：模拟器为「模拟位置」，真机为真实 GPS，便于对比排查
        this.userLocation = { latitude: res.latitude, longitude: res.longitude }
        this.viewCenter = { latitude: res.latitude, longitude: res.longitude }
        // 重新定位成功：当前位置图标恢复真实定位
        this.meOverride = null
        this.setData({
          locating: false,
          locationState: 'ok'
        })
        // 以当前位置为中心，按列表内最远的点自动调整比例
        this.applyTab(this.data.activeTab, { fit: true })
      },
      fail: () => {
        this.userLocation = null
        this.viewCenter = null
        this.setData({
          locating: false,
          locationState: 'fail'
        })
        this.applyTab(this.data.activeTab, { fit: true })
        wx.showToast({ title: '未授权定位，已显示默认城市', icon: 'none' })
      }
    })
  },

  /** 回到当前位置：居中 + 指定比例，并刷新距离排序 */
  _centerOnUser(scale) {
    const loc = this.userLocation
    if (!loc) return
    this.viewCenter = { latitude: loc.latitude, longitude: loc.longitude }
    this._ignoreRegion()
    this.setData({
      mapCenter: { latitude: loc.latitude, longitude: loc.longitude },
      mapScale: scale || LOCATED_SCALE
    })
    if (!this.data.selected && !this.data.route) this._refreshList()
    if (!this.mapCtx) return
    setTimeout(() => {
      this.mapCtx.moveToLocation({ latitude: loc.latitude, longitude: loc.longitude })
      this._syncMarkers()
    }, 80)
  },

  /* ---------------- tab 切换 ---------------- */

  onTabTap(e) {
    const key = e.currentTarget.dataset.key
    if (!key) return
    // 主动点击菜单：清除「管理表单 → 下级列表」来源标记
    this._adminFromMenu = false
    // 添加菜单失去焦点 → 自动关闭
    if (this.data.showMenu) this.closeMenu()
    // 添加表单打开时先保存或取消，避免内容落到别的表格
    if (this.data.showForm) return
    // 打开了「我」详情页时切到其他菜单：先关闭详情页
    if (this.data.showProfile && key !== 'me') {
      this.setData({ showProfile: false })
    }
    // 「我」/「管理员」：关闭之前打开的二级表单（搭子 / 球场 / 场馆详情页、路线、
    // 视频播放、数据列表），再打开相应信息面板
    if (key === 'me') {
      if (this.data.showProfile) {
        this.setData({ showProfile: false })
        return
      }
      const hadDetail = !!(this.data.selected || this.data.route)
      if (hadDetail) {
        this.selectedVenue = null
        this.routeDest = null
        this._stopDetailMedia()
      }
      const profile = this._readProfile() || {}
      // 我发布的搭子列表 / 我发出的留言（打开面板时重建）
      const mine = this._buildMyBuddyData()
      this.setData({
        showProfile: true,
        showList: false,
        hint: '',
        // 二级详情页 / 路线 / 视频一并关闭
        selected: null,
        route: null,
        polyline: [],
        showVideo: false,
        showUserMgr: false,
        mgrUsers: [],
        // 我找搭子 / 联系搭子
        myBuddyList: mine.myBuddyList,
        mySentMsgs: mine.mySentMsgs,
        myBuddySel: {},
        showMyBuddy: false,
        showContact: false,
        myProfile: {
          nickname: profile.nickname || '游客',
          avatar: profile.avatar || '',
          intro: profile.intro || '这个人很懒，什么都没写~',
          gender: profile.gender || ''
        }
      })
      if (hadDetail) this._syncMarkers()
      return
    }
    // 再点当前菜单：收起 / 展开该分类的数据列表
    if (key === this.data.activeTab) {
      const showList = !this.data.showList
      // 默认 activeTab 就是 free：首次点「免费球场」走的就是这条分支。
      // 必须和切换菜单一样重建列表并调整视野，否则地图停留在进入时的定位缩放
      // （scale 16），球场标记虽已写入但全在视野之外，表现为「地图不显示」。
      this._applyList(key, true)
      this.setData({
        showList,
        // 展开才显示该菜单的内容说明，收起则隐藏
        hint: showList ? this._hintFor(this.data.cityName) : ''
      })
      return
    }
    this.applyTab(key, { fit: true })
    // 点击菜单项 → 以无序列表展示该分类的数据（按距离由近到远）
    this.setData({ showList: true, hint: this._hintFor(this.data.cityName) })
  },

  closeList() {
    this.setData({ showList: false, hint: '' })
    // 从管理表单进入的下一级列表：关闭时返回管理表单页面
    if (this._adminFromMenu) {
      this._adminFromMenu = false
      const profile = this._readProfile() || {}
      this.setData({
        showProfile: true,
        showUserMgr: false,
        mgrUsers: [],
        mgrSel: {},
        myProfile: {
          nickname: profile.nickname || '游客',
          avatar: profile.avatar || '',
          intro: profile.intro || '这个人很懒，什么都没写~',
          gender: profile.gender || ''
        }
      })
    }
  },

  /** 关闭「我」详情页 */
  closeProfile() {
    this.setData({
      showProfile: false,
      showUserMgr: false,
      mgrUsers: [],
      mgrSel: {},
      // 我找搭子 / 联系搭子 / 历史数据二级表单一并复位
      showMyBuddy: false,
      showContact: false,
      showHistory: false,
      myBuddySel: {}
    })
  },

  /* ---------------- 「我」详情页：我找搭子 / 联系搭子 ---------------- */

  /** 构建我发布的搭子列表（按发布时间由新到旧）与我发出的留言列表 */
  _buildMyBuddyData() {
    const profile = this._readProfile() || {}
    const nick = String(profile.nickname || '').trim()
    const now = Date.now()
    const all = VENUES.concat(table.allVenues())
    const msgs = this._readMsgs().filter((m) => !m.expireAt || m.expireAt > now)
    // 留言摘要：文字或媒体类型缩写
    const briefOf = (m) => {
      if (!m) return ''
      const media =
        (m.voice ? '[语音]' : '') +
        (m.images && m.images.length ? '[图片' + m.images.length + '张]' : '') +
        (m.video ? '[视频]' : '')
      return m.text || media || '[媒体]'
    }
    // 我发布的找搭子信息：昵称与当前登录昵称一致
    const myBuddyList = all
      .filter((v) => v.category === 'buddy' && String(v.name || '').trim() === nick)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .map((v) => {
        const locVenue = v.locId
          ? all.find((x) => x.id === v.locId && x.category !== 'buddy')
          : null
        // 该搭子记录关联的留言（有留言则显示留言内容）
        const rel = msgs.filter((m) => m.buddyId === v.id)
        const last = rel.length ? rel[rel.length - 1] : null
        return {
          id: v.id,
          userAdded: !!v.userAdded,
          meetText: v.meetTs ? table.formatTime(v.meetTs) : '时间未定',
          place: locVenue
            ? locVenue.name + (locVenue.address ? '（' + locVenue.address + '）' : '')
            : v.address || '自定位置',
          wish: v.desc || '暂未填写',
          msgText: last
            ? '留言 ' + rel.length + ' 条 · ' + last.fromNick + '：' + briefOf(last)
            : ''
        }
      })
    // 我给搭子发出的信息：发送者 = 当前登录昵称，按发送时间由新到旧
    const mySentMsgs = msgs
      .filter((m) => m.fromNick === nick)
      .sort((a, b) => (b.sentAt || 0) - (a.sentAt || 0))
      .map((m) => ({
        id: m.id,
        toNick: m.toNick,
        sentText: m.sentText || '',
        brief: briefOf(m)
      }))
    return { myBuddyList, mySentMsgs }
  },

  /** 我找搭子列表：勾选 / 取消勾选一条 */
  onMyBuddyCheck(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    const sel = Object.assign({}, this.data.myBuddySel)
    if (sel[id]) delete sel[id]
    else sel[id] = true
    this.setData({ myBuddySel: sel })
  },

  /** 我找搭子：删除勾选的记录（确认后删除，关联留言随之删除） */
  onMyBuddyDeleteChecked() {
    const ids = Object.keys(this.data.myBuddySel || {})
    if (!ids.length) {
      wx.showToast({ title: '请先勾选要删除的搭子', icon: 'none' })
      return
    }
    wx.showModal({
      title: '批量删除',
      content: '将删除勾选的 ' + ids.length + ' 条找搭子记录',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        let removed = 0
        ids.forEach((id) => {
          const v =
            table.allVenues().find((x) => x.id === id) || VENUES.find((x) => x.id === id)
          if (v && v.userAdded) {
            if (table.removeById('buddy', id)) {
              this._deleteMsgsByBuddy(id)
              // 本地移除后云端标记为无效（历史数据保留，仅管理员可最终处理）
              cloudSync.markRecordInvalid(id, 'buddy')
              removed++
            }
          } else {
            // 内置示例数据：包内文件不可写，标记隐藏
            this._hideVenue(id)
            removed++
          }
        })
        cloudSync.syncAll().catch(() => {})
        this._refreshList()
        this._syncMarkers()
        // 重建「我找搭子 / 联系搭子」列表并清空勾选
        const mine = this._buildMyBuddyData()
        this.setData({
          myBuddySel: {},
          myBuddyList: mine.myBuddyList,
          mySentMsgs: mine.mySentMsgs
        })
        wx.showToast({ title: '已删除 ' + removed + ' 条搭子', icon: 'none' })
      }
    })
  },

  /** 「我找搭子」按钮：打开二级表单（我发布的找搭子信息） */
  onMyBuddyOpen() {
    this.setData({ showMyBuddy: true, showContact: false, myBuddySel: {} })
  },

  /** 我找搭子二级表单：返回我的详情页 */
  onMyBuddyBack() {
    this.setData({ showMyBuddy: false, myBuddySel: {} })
  },

  /** 「联系搭子」按钮：打开二级表单（我发出的信息列表） */
  onContactOpen() {
    this.setData({ showContact: true, showMyBuddy: false })
  },

  /** 联系搭子二级表单：返回我的详情页 */
  onContactBack() {
    this.setData({ showContact: false })
  },

  /** 管理员页「用户管理」：展开注册用户列表（先按本地显示，云端同步完成后以云端为准重建） */
  onAdminUserManage() {
    this.setData({ showUserMgr: true, mgrUsers: this._readUserList(), mgrSel: {} })
    // 用户列表同步云端（云端为准）：本地新增补写云端、云端已删除的用户从本地移除
    cloudSync
      .refreshUsers(this._readUserList())
      .then((merged) => {
        if (!merged || !this.data.showUserMgr) return
        try {
          wx.setStorageSync(USER_LIST_KEY, merged)
        } catch (e) {
          /* 忽略存储失败 */
        }
        this.setData({ mgrUsers: this._readUserList(), mgrSel: {} })
        wx.showToast({ title: '用户列表已同步云端', icon: 'none' })
      })
      .catch(() => {})
  },

  /** 用户管理：新增用户（昵称唯一，云端 user 表同步创建账号文档） */
  onUserMgrAdd() {
    wx.showModal({
      title: '新增用户',
      editable: true,
      placeholderText: '请输入昵称（2-6 个字符）',
      confirmText: '创建',
      success: (res) => {
        if (!res.confirm) return
        const nick = String(res.content || '').trim()
        if (nick.length < 2 || nick.length > 6) {
          wx.showToast({ title: '昵称需 2-6 个字符', icon: 'none' })
          return
        }
        const list = this._readUserList()
        if (list.some((u) => u && u.nickname === nick)) {
          wx.showToast({ title: '该昵称已存在', icon: 'none' })
          return
        }
        const profile = {
          nickname: nick,
          avatar: '',
          gender: '',
          intro: '',
          createdAt: Date.now()
        }
        list.push(profile)
        try {
          wx.setStorageSync(USER_LIST_KEY, list)
        } catch (e) {
          /* 忽略存储失败 */
        }
        this.setData({ mgrUsers: this._readUserList(), mgrSel: {} })
        // 云端 user 表同步创建账号文档（以云端为准的增删一致）
        cloudSync.pushUserAccount(profile)
        wx.showToast({ title: '用户已创建并同步云端', icon: 'none' })
      }
    })
  },

  /** 管理员页「历史数据」：打开历史数据管理面板并加载云端统计 */
  onHistoryOpen() {
    this.setData({ showHistory: true, historyStats: null })
    this._loadHistoryStats()
  },

  /** 历史数据：返回管理员菜单 */
  onHistoryBack() {
    this.setData({ showHistory: false })
  },

  /** 加载云端历史数据统计（free / training / buddy / message） */
  _loadHistoryStats() {
    cloudSync.adminHistoryStats().then((r) => {
      this.setData({
        historyStats: r && r.ok ? r.stats : { free: 0, training: 0, buddy: 0, message: 0 }
      })
      if (!r || !r.ok) {
        wx.showToast({ title: (r && r.msg) || '统计失败（需先登录后端）', icon: 'none' })
      }
    })
  },

  /** 历史数据：把云端已过期数据标记为历史数据（保留不删除，普通用户不再检索到） */
  onHistoryMark() {
    wx.showModal({
      title: '标记历史数据',
      content: '将把云端已过期的搭子 / 留言标记为历史数据保留（不删除）',
      success: (res) => {
        if (!res.confirm) return
        cloudSync.adminMarkExpired().then((r) => {
          wx.showToast({ title: (r && r.msg) || (r && r.ok ? '已标记' : '标记失败'), icon: 'none' })
          this._loadHistoryStats()
        })
      }
    })
  },

  /** 历史数据：按分类一键删除（data-cat = free / training / buddy / message / all） */
  onHistoryDelete(e) {
    const cat = e.currentTarget.dataset.cat
    const labels = { free: '历史球场', training: '历史场馆', buddy: '历史搭子', message: '历史留言', all: '全部分类' }
    wx.showModal({
      title: '删除' + (labels[cat] || '历史数据'),
      content: '将永久删除该分类的全部历史数据，不可恢复',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        cloudSync.adminDeleteHistory(cat).then((r) => {
          wx.showToast({ title: (r && r.msg) || (r && r.ok ? '已删除' : '删除失败'), icon: 'none' })
          this._loadHistoryStats()
        })
      }
    })
  },

  /** 用户管理：返回管理员菜单 */
  onUserMgrBack() {
    this.setData({ showUserMgr: false, mgrUsers: [], mgrSel: {} })
  },

  /** 用户管理：勾选 / 取消勾选一个用户（当前登录用户不可勾选） */
  onUserMgrCheck(e) {
    const name = e.currentTarget.dataset.name
    if (!name) return
    const profile = this._readProfile() || {}
    if (name === profile.nickname) {
      wx.showToast({ title: '当前登录用户不可删除', icon: 'none' })
      return
    }
    const sel = Object.assign({}, this.data.mgrSel)
    if (sel[name]) delete sel[name]
    else sel[name] = true
    this.setData({ mgrSel: sel })
  },

  /** 用户管理：删除勾选的用户（当前登录用户自动跳过） */
  onUserMgrDeleteChecked() {
    const sel = this.data.mgrSel || {}
    const names = Object.keys(sel)
    if (!names.length) {
      wx.showToast({ title: '请先勾选要删除的用户', icon: 'none' })
      return
    }
    const profile = this._readProfile() || {}
    wx.showModal({
      title: '批量删除',
      content: '将删除勾选的 ' + names.length + ' 个用户',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        const removed = names.filter((n) => n !== profile.nickname).length
        const deletedNames = names.filter((n) => n !== profile.nickname)
        try {
          const list = (wx.getStorageSync(USER_LIST_KEY) || []).filter(
            (u) => u && !(sel[u.nickname] && u.nickname !== profile.nickname)
          )
          wx.setStorageSync(USER_LIST_KEY, list)
        } catch (err) {
          /* 忽略存储失败 */
        }
        this.setData({ mgrUsers: this._readUserList(), mgrSel: {} })
        // 云端同步：user 账号文档标记历史数据，并级联把该用户的搭子/球场/场馆记录、
        // 该用户发送的留言一并标记为历史数据（云函数 admin markUserInvalidByNick）
        deletedNames.forEach((n) => {
          cloudSync.adminMarkUserInvalidByNick(n)
        })
        // 用户删除也属于程序内部信息更改 → 数据库更改标志位置 true
        if (cloudSync.markDirty) cloudSync.markDirty()
        wx.showToast({ title: '已删除 ' + removed + ' 个用户并同步云端', icon: 'none' })
      }
    })
  },

  /** 管理员页「搭子 / 球场 / 场馆管理」：切到对应菜单并展开数据列表（关闭时返回管理表单） */
  onAdminManage(e) {
    const key = e.currentTarget.dataset.key
    if (!key) return
    // 标记来源：管理表单 → 下级列表关闭时回管理表单
    this._adminFromMenu = true
    this.setData({ showProfile: false })
    if (key !== this.data.activeTab) this.applyTab(key, { fit: true })
    this.setData({ showList: true, hint: this._hintFor(this.data.cityName) })
  },

  /** 管理员页「密码管理」：修改管理员登录密码 */
  onAdminPwdManage() {
    wx.showModal({
      title: '密码管理',
      editable: true,
      placeholderText: '请输入新的管理员密码',
      success: (res) => {
        if (!res.confirm) return
        const pwd = String(res.content || '').trim()
        if (!pwd) {
          wx.showToast({ title: '密码不能为空', icon: 'none' })
          return
        }
        try {
          wx.setStorageSync(ADMIN_PWD_KEY, pwd)
        } catch (e) {
          /* 忽略存储失败 */
        }
        // 云端管理员密码同步更新（后端登录校验用）
        cloudSync.adminSetPassword(pwd).catch(() => {})
        wx.showToast({ title: '密码已更新', icon: 'success' })
      }
    })
  },

  /** 「我」详情页「退出」：先把本次会话退出时间同步到云端 user 表（含游客），再退出回到欢迎封面 */
  onLogoutTap() {
    const profile = this._readProfile()
    // 登录用户（含游客）：第一步同步退出时间到云端 user 登录文档，完成后再继续退出流程
    if (profile && profile.nickname) {
      cloudSync
        .userLogout()
        .catch(() => {})
        .then(() => this._finishLogout())
      return
    }
    this._finishLogout()
  },

  /** 「退出」第二步：退出管理员态并回到欢迎封面（可切换用户 / 注册 / 游客进入） */
  _finishLogout() {
    this._adminLogout()
    this._adminFromMenu = false
    this._splashHidden = false
    // 退出登录：关闭所有面板，上一用户的表单草稿作废
    this._draft = null
    this._lastFormUser = ''
    // 管理员退出：清除当前登录的 admin 资料，欢迎页回到未登录状态
    const profile = this._readProfile()
    const wasAdmin = !!profile && this._isAdminNick(profile.nickname)
    if (wasAdmin) {
      try {
        wx.removeStorageSync(PROFILE_KEY)
      } catch (e) {
        /* 忽略存储失败 */
      }
    }
    this.setData({
      showProfile: false,
      showList: false,
      showForm: false,
      showGuestTip: false,
      hint: '',
      // 回到欢迎封面：切换用户下拉重新读取用户列表（管理员昵称已移出，不显示）
      userList: this._registeredUsers(),
      showSplash: true,
      splashHide: false,
      // 管理员退出后封面回到未登录态：点「进入」以游客身份进入，点头像去注册页
      hasProfile: wasAdmin ? false : this.data.hasProfile,
      profileName: wasAdmin ? '' : this.data.profileName,
      profileAvatar: wasAdmin ? '' : this.data.profileAvatar,
      splashTip: wasAdmin ? '正在定位所在城市…' : ''
    })
  },

  /** 点击底部横滑列表中的卡片，等同于单击标记 */
  onCardTap(e) {
    const id = e.currentTarget.dataset.id
    const venue = this.data.list.find((v) => v.id === id)
    if (venue) this.openDetail(venue)
  },

  /* ---------------- 地图拖动：按中心点重新筛选免费球场 ---------------- */

  onRegionChange(e) {
    const type = (e.detail && e.detail.type) || e.type
    if (type !== 'end') return
    // 程序内触发的居中/缩放不参与筛选
    if (Date.now() < (this._ignoreRegionUntil || 0)) return
    // 拖动 / 缩放地图：添加菜单失去焦点，自动关闭
    if (this.data.showMenu) this.closeMenu()
    if (this._regionTimer) clearTimeout(this._regionTimer)
    this._regionTimer = setTimeout(() => this._refreshByMapCenter(), 300)
  },

  _refreshByMapCenter() {
    if (!this.mapCtx) return
    this.mapCtx.getCenterLocation({
      success: (res) => {
        this.viewCenter = { latitude: res.latitude, longitude: res.longitude }
        if (this.data.selected || this.data.route) return
        this._refreshList()
      }
    })
  },

  /* ---------------- 地图选点添加（三张数据表格） ---------------- */

  /** 列表面板底部 + 按钮：附近搭子直接打开邀请表单；球场 / 场馆仍先地图选点 */
  onListAddTap() {
    const start = this.userLocation || this._centerPoint()
    if (this.data.activeTab === 'buddy') {
      // 非注册用户（游客）邀请搭子：仍先弹出注册提示页
      if (this._isGuest()) {
        this.setData({ showGuestTip: true })
        return
      }
      // 注册用户：取消地图选点，直接打开表单
      this._openAddForm({ latitude: start.latitude, longitude: start.longitude })
      return
    }
    // 免费球场 / 训练场馆：先选点（起点为当前位置 / 地图中心），选完打开表单
    const category = this.data.activeTab
    this._pickThenOpenForm(category, priceOfCategory(category), {
      latitude: start.latitude,
      longitude: start.longitude
    })
  },

  /** 当前登录用户是否为游客（未注册） */
  _isGuest() {
    const profile = this._readProfile()
    return !profile || this._isGuestNick(profile.nickname)
  },

  /** 游客提示页：关闭 */
  closeGuestTip() {
    this.setData({ showGuestTip: false })
  },

  /** 游客提示页「注册账号」：去注册页，注册完成后直接打开邀请搭子表单 */
  onGuestTipRegister() {
    this.setData({ showGuestTip: false })
    this._afterRegisterPick = true
    this._fromRegister = true
    wx.navigateTo({ url: '/pages/register/register' })
  },

  /** 游客提示页「取消，继续使用游客身份」：直接打开邀请搭子表单（不做地图选点） */
  onGuestTipCancel() {
    this.setData({ showGuestTip: false })
    const start = this.userLocation || this._centerPoint()
    this._openAddForm({ latitude: start.latitude, longitude: start.longitude })
  },

  /**
   * 先打开微信地图选点窗口（起点 = 当前位置 / 地图中心 / 已选位置），
   * 选择成功 → 打开对应表单，位置编辑框显示选点 POI 名称；
   * 取消 → 仍以起点打开表单，位置内容由逆地理编码回填
   */
  _pickThenOpenForm(category, price, start) {
    this._draft = null
    wx.chooseLocation({
      latitude: start.latitude,
      longitude: start.longitude,
      success: (res) => {
        const point =
          res && res.latitude != null
            ? { latitude: res.latitude, longitude: res.longitude }
            : start
        this._openDescribe(category, price, point, res || null)
      },
      fail: () => {
        this._openDescribe(category, price, start)
      }
    })
  },

  /** 「球场位置 / 场馆位置」只读框：点击重新进行地图选点 */
  onVenuePoiPick() {
    const form = this.data.form
    if (!form) return
    const lat = Number(form.latitude) || this.data.mapCenter.latitude
    const lng = Number(form.longitude) || this.data.mapCenter.longitude
    wx.chooseLocation({
      latitude: lat,
      longitude: lng,
      success: (res) => {
        if (!res || res.latitude == null || res.longitude == null) return
        this.setData({
          // 名称由用户手动输入，不回填选点内容；
          // 「球场位置 / 场馆位置」框显示地图选点第一行内容（地点名称），居中显示
          'form.locationText': (res.name || res.address || '').trim(),
          'form.latitude': res.latitude,
          'form.longitude': res.longitude
        })
        // 地图快速定位到所选地点并放到最大比例
        this._focusOnPoint({ latitude: res.latitude, longitude: res.longitude })
      },
      fail: () => {
        /* 用户取消选择 */
      }
    })
  },

  startPick() {
    this._draft = null
    this.selectedVenue = null
    this.routeDest = null
    this.setData({
      pickMode: true,
      showMenu: false,
      menuPoint: null,
      showList: false,
      showForm: false,
      hint: '',
      selected: null,
      route: null,
      polyline: [],
      pickPoint: null,
      pickTip: '单击地图选择位置 · 长按打开「' + this.data.activeLabel + '」添加表单'
    })
    this._syncMarkers()
  },

  cancelPick() {
    this._draft = null
    // 取消选点：清除选点位置图标，当前位置图标恢复真实定位
    this.meOverride = null
    this.setData({ pickMode: false, pickTip: '', hint: '', pickPoint: null })
    this._syncMarkers()
  },

  /** 统一构造描述页面的表单数据（搭子自动填入注册资料） */
  _makeForm(category, price, point, draft) {
    const tab = TABS.find((t) => t.key === category) || TABS[0]
    const realPrice = price || priceOfCategory(category)
    const labels = labelOfForm(category, realPrice)
    const profile = this._readProfile()
    const form = Object.assign(
      {
        category: tab.key,
        categoryLabel: tab.label,
        price: realPrice,
        title: labels.title,
        labels,
        name: profile ? profile.nickname : '',
        subtitle: profile ? profile.intro || '' : '',
        desc: '',
        address: '',
        gender: profile ? profile.gender || '' : '',
        avatar: profile ? profile.avatar || '' : '',
        voice: '',
        voiceDuration: 0,
        video: '',
        videoThumb: '',
        images: []
      },
      draft || {},
      {
        category: tab.key,
        categoryLabel: tab.label,
        price: realPrice,
        title: labels.title,
        labels,
        gender: draft && draft.gender ? draft.gender : profile ? profile.gender || '' : '',
        avatar: draft && draft.avatar ? draft.avatar : profile ? profile.avatar || '' : '',
        voice: draft && draft.voice ? draft.voice : '',
        voiceDuration: (draft && draft.voiceDuration) || 0,
        video: draft && draft.video ? draft.video : '',
        videoThumb: draft && draft.videoThumb ? draft.videoThumb : '',
        latitude: Number(point.latitude.toFixed(6)),
        longitude: Number(point.longitude.toFixed(6))
      }
    )
    // 搭子：位置单选（免费球场 / 训练场馆 / 自定位置）
    const d = new Date()
    const pad = (n) => (n < 10 ? '0' + n : '' + n)
    if (category === 'buddy') {
      const locMode = (draft && draft.locMode) || 'custom'
      form.locMode = locMode
      if (locMode === 'custom') {
        // 已保存的搭子（keepLocationText）沿用保存内容，其余留空由逆地理编码回填
        form.locationText = draft && draft.keepLocationText ? draft.locationText || '' : ''
        if (!draft) {
          // 第一次打开表单（约定位置未确定）：
          // 当前位置 100 米内有球场 / 场馆 → 默认选中最近的一个
          const near = this._nearestVenue(point)
          if (near) {
            form.locMode = near.category === 'free' ? 'court' : 'venue'
            form.locVenueId = near.id
            form.locationText = near.name + (near.address ? '（' + near.address + '）' : '')
            form.latitude = Number(near.latitude.toFixed(6))
            form.longitude = Number(near.longitude.toFixed(6))
          } else {
            // 100 米内没有球场 / 场馆：约定位置留空，显示「请选择球场/场馆/地图选点」
            form.locEmpty = true
          }
        }
      } else {
        // 选定球场 / 场馆：位置保持所选场地，不跟随重新选点
        form.locationText = (draft && draft.locationText) || ''
        if (draft && draft.latitude && draft.longitude) {
          form.latitude = Number(draft.latitude)
          form.longitude = Number(draft.longitude)
        }
      }
      // 约定时间：默认为当前时间
      const meetDefault = new Date(d.getTime() )
      form.meetDate = (draft && draft.meetDate) || meetDefault.getFullYear() + '-' + pad(meetDefault.getMonth() + 1) + '-' + pad(meetDefault.getDate())
      form.meetTime = (draft && draft.meetTime) || pad(meetDefault.getHours()) + ':' + pad(meetDefault.getMinutes())
      // 游客身份添加搭子仅限当天：草稿携带的非当天约定时间作废，回到当前时刻
      if (this._isGuest() && form.meetDate !== this._ymd(d)) {
        form.meetDate = meetDefault.getFullYear() + '-' + pad(meetDefault.getMonth() + 1) + '-' + pad(meetDefault.getDate())
        form.meetTime = pad(meetDefault.getHours()) + ':' + pad(meetDefault.getMinutes())
      }
      // 日历可选日期上限：当前时间 + 3 个月；游客仅限当天
      const maxDate = new Date(d)
      maxDate.setMonth(maxDate.getMonth() + 3)
      form.meetDateEnd = this._isGuest()
        ? this._ymd(d)
        : maxDate.getFullYear() + '-' + pad(maxDate.getMonth() + 1) + '-' + pad(maxDate.getDate())
      // 日历可选日期下限：今天（约定时间不能早于当前时间）
      form.meetDateStart = meetDefault.getFullYear() + '-' + pad(meetDefault.getMonth() + 1) + '-' + pad(meetDefault.getDate())
      // 选今天时，时刻选择的起点为当前时间
      form.meetTimeStart = this._meetTimeStart(form.meetDate)
      const meetTexts = this._meetTexts(form.meetDate, form.meetTime)
      form.meetDateText = meetTexts.date
      form.meetTimeText = meetTexts.time
    } else {
      form.locMode = ''
      // 球场 / 场馆：位置框留空，打开表单后由逆地理编码回填附近 POI（取 pois[0].title）
      form.locationText = (draft && draft.locationText) || ''
      // 球场 / 场馆：名称不用昵称填充，留空走缺省提示（必填，xxx）
      form.name = (draft && draft.name) || ''
      // 约定时间仅搭子表单使用
      form.meetDate = ''
      form.meetTime = ''
      form.meetDateStart = ''
      form.meetDateEnd = ''
      form.meetTimeStart = ''
      form.meetDateText = ''
      form.meetTimeText = ''
      // 备注 = 登录昵称 + 添加于 + 当前时间（打开表单时刻）；游客统一为「游客添加于 …」
      let nick = String((profile && profile.nickname) || '').trim()
     // if (!nick || this._isGuestNick(nick)) nick = '游客'
      const now = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
      form.subtitle = nick + '添加于' + now
    }
    form.locked = this._formLocked(form)
    return form
  },

  /** 昵称是否以「游客」开头 */
  _isGuestNick(name) {
    return String(name || '').trim().indexOf('游客') === 0
  },

  /** 搭子表单：注册用户与游客统一内容，昵称 / 头像 / 性别等一律由登录资料带入，表单内不再提供输入 */
  _formLocked(form) {
    return !!form && form.category === 'buddy'
  },

  /** 选点完成 → 打开描述页面（可一键切换免费球场 / 训练场馆 / 搭子） */
  _openAddForm(point) {
    let draft = this._draft
    // 校验用户：当前登录昵称与草稿所属用户不一致（退出后换号 / 改名重新登录）
    // → 丢弃上一用户的草稿，表单内容按新用户名生成
    const curProfile = this._readProfile()
    const curNick = curProfile ? String(curProfile.nickname).trim() : ''
    if (draft && draft.user && draft.user !== curNick) draft = null
    this._lastFormUser = curNick
    this._draft = null
    const category = (draft && draft.category) || this.data.activeTab
    this.selectedVenue = null
    this.routeDest = null
    this.setData({
      pickMode: false,
      pickTip: '',
      pickPoint: null,
      showMenu: false,
      showForm: true,
      showLocSheet: false,
      showList: false,
      hint: this._hintFor(this.data.cityName),
      selected: null,
      route: null,
      polyline: [],
      form: this._makeForm(category, draft && draft.price, point, draft)
    })
    // 约定位置自动匹配到球场 / 场馆时，同步位置选项列表与选中态
    this._syncFormLocOptions()
    // 位置内容：约定位置留空待选时不自动回填；其余逆地理编码回填附近 POI
    if (!this.data.form.locEmpty) this._fillFormLocation(point)
    // 搭子表单：时间选择框下限每分钟刷新
    if (category === 'buddy') this._startMeetTimer()
    this._syncMarkers()
  },

  onFormInput(e) {
    const field = e.currentTarget.dataset.field
    if (!field) return
    const patch = {}
    patch['form.' + field] = e.detail.value
    // 改昵称后重新判定：以「游客」开头才解锁昵称 / 性别 / 头像
    if (field === 'name') {
      patch['form.locked'] = this._formLocked(
        Object.assign({}, this.data.form, { name: e.detail.value || '' })
      )
    }
    this.setData(patch)
  },

  /** 搭子性别（决定地图人物 logo：男蓝 / 女粉 / 空 黑色轮廓） */
  onFormGender(e) {
    if (this.data.form.locked) return
    const gender = e.currentTarget.dataset.gender || ''
    this.setData({ 'form.gender': gender })
    // 同步地图上选点位置的搭子 logo（男蓝 / 女粉 / 神秘黑）
    this._syncMarkers()
  },

  /* ---------------- 约定时间（搭子表单） ---------------- */

  /** 约定时间显示文本：2026-10-01 + 15:30 → 「2026年10月1日」+「15时30分」 */
  _meetTexts(meetDate, meetTime) {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(meetDate || '')
    const t = /^(\d{1,2}):(\d{1,2})$/.exec(meetTime || '')
    return {
      date: m ? Number(m[1]) + '年' + Number(m[2]) + '月' + Number(m[3]) + '日' : '',
      time: t ? Number(t[1]) + '时' + (t[2].length < 2 ? '0' + t[2] : t[2]) + '分' : ''
    }
  },

  /** 约定时间：选择日期（打开日历） */
  onMeetDateChange(e) {
    const value = e.detail.value
    if (!value) return
    // 游客身份添加搭子仅限当天：非今天的选择直接忽略
    if (this._isGuest() && value !== this._ymd(new Date())) {
      wx.showToast({ title: '游客身份添加搭子仅限当天', icon: 'none' })
      return
    }
    this._setMeet(value, this.data.form.meetTime)
  },

  /** 约定时间：选择时刻（打开时间选择） */
  onMeetTimeChange(e) {
    const value = e.detail.value
    if (!value) return
    this._setMeet(this.data.form.meetDate, value)
  },

  _setMeet(meetDate, meetTime) {
    const texts = this._meetTexts(meetDate, meetTime)
    this.setData({
      'form.meetDate': meetDate,
      'form.meetTime': meetTime,
      // 选今天时，时刻选择的起点为当前时刻（约定时间不能早于当前时间）
      'form.meetTimeStart': this._meetTimeStart(meetDate),
      'form.meetDateText': texts.date,
      'form.meetTimeText': texts.time
    })
  },

  /** 时刻选择起点：约定日期为今天时从「当前时间」起，其余日期从 00:00 起 */
  _meetTimeStart(meetDate) {
    const d = new Date(Date.now())
    const pad = (n) => (n < 10 ? '0' + n : '' + n)
    const today = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
    return meetDate === today ? pad(d.getHours()) + ':' + pad(d.getMinutes()) : '00:00'
  },

  /** 搭子表单打开期间：时间选择框的下限每分钟按当前实际时间刷新一次 */
  _startMeetTimer() {
    this._stopMeetTimer()
    this._meetTimer = setInterval(() => {
      const form = this.data.form
      if (!form || form.category !== 'buddy' || !this.data.showForm) {
        this._stopMeetTimer()
        return
      }
      const d = new Date(Date.now())
      const pad = (n) => (n < 10 ? '0' + n : '' + n)
      const patch = {
        // 时刻选择起点：今天 → 当前时间
        'form.meetTimeStart': this._meetTimeStart(form.meetDate),
        // 日历可选日期下限同步刷新
        'form.meetDateStart': d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
      }
      // 游客仅限当天：跨天后日历上限也保持当天
      if (this._isGuest()) patch['form.meetDateEnd'] = this._ymd(d)
      this.setData(patch)
    }, 60 * 1000)
  },

  _stopMeetTimer() {
    if (this._meetTimer) clearInterval(this._meetTimer)
    this._meetTimer = null
  },

  /** 约定时间时间戳（保存 / 更新搭子时计算，速览按它排序） */
  _meetTs(form) {
    const t = new Date(String(form.meetDate || '').replace(/-/g, '/') + ' ' + (form.meetTime || '00:00'))
    return isNaN(t.getTime()) ? Date.now() : t.getTime()
  },

  /* ---------------- 列表：场地搭子数量与速览 ---------------- */

  /** 搭子是否为登录者同城（v.city 为保存时记录的城市；未标注 / 未识别为空 → 按默认城市，不因缺标注被隐藏） */
  _sameCityBuddy(v) {
    if (!v) return false
    const myCity = this.data.cityName || (this.startCity && this.startCity.name) || CITY.name
    const vCity = this._venueCity(v) || CITY.name
    return vCity === myCity
  },

  /** 搭子数量统计：按关联的球场 / 场馆 id（locId）汇总，过期搭子不计入，只统计同城搭子 */
  _buddyCountMap() {
    const now = Date.now()
    const counts = {}
    VENUES.concat(table.allVenues()).forEach((v) => {
      if (v.category !== 'buddy' || !v.locId) return
      if (v.expireAt && v.expireAt < now) return
      if (!this._sameCityBuddy(v)) return
      counts[v.locId] = (counts[v.locId] || 0) + 1
    })
    return counts
  },

  /** 点击「N个搭子」：只有 1 个搭子 → 直接打开该搭子详情页；多个 → 按约定时间先后弹出简介列表（只统计同城搭子） */
  onVenueBuddies(e) {
    const id = e.currentTarget.dataset.id
    const venue = this.data.list.find((v) => v.id === id)
    if (!venue) return
    const now = Date.now()
    const buddies = VENUES.concat(table.allVenues())
      .filter((v) => v.category === 'buddy' && v.locId === venue.id)
      .filter((v) => !v.expireAt || v.expireAt > now)
      .filter((v) => this._sameCityBuddy(v))
      .sort((a, b) => (a.meetTs || a.createdAt || 0) - (b.meetTs || b.createdAt || 0))
    // 只有 1 个搭子：跳过二级简介列表，直接打开详情页（同样先过云端有效性检查）
    if (buddies.length === 1) {
      this.openDetail(buddies[0])
      return
    }
    this._peekBuddies = buddies
    this.setData({
      buddyPeek: {
        venueName: venue.displayName || venue.name,
        list: buddies.map((v) => ({
          id: v.id,
          name: v.name,
          genderText: v.gender === 'male' ? '男' : v.gender === 'female' ? '女' : '保密',
          // 约定时间统一「2026-11-20 11:20」格式（旧记录按时间戳重排）
          meetAt: v.meetTs ? table.formatTime(v.meetTs) : v.meetAt || '时间未定',
          subtitle: v.subtitle || v.desc || ''
        }))
      }
    })
  },

  /** 关闭搭子速览 */
  closeBuddyPeek() {
    this._peekBuddies = null
    this._peekRestore = null
    this.setData({ buddyPeek: null })
  },

  /** 点击速览里的搭子：弹出该搭子的详细信息页面。
   * 简介列表只是隐藏（不销毁）：退出详情页后恢复到该简介列表状态 */
  onPeekItemTap(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const venue = (this._peekBuddies || [])[idx]
    if (!venue) return
    console.log('onPeekItemTap', venue.subtitle)
    this._peekRestore = this.data.buddyPeek
    this.setData({ buddyPeek: null })
    this.openDetail(venue)
  },

  /** 点击详情页搭子列表项：打开该搭子的详情页 */
  onDetailBuddyTap(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const buddy = (this._detailBuddies || [])[idx]
    if (buddy) {
      this._saveParentDetail()
      this.openDetail(buddy, true)
    }
  },

  /** 详情页「我找搭子」：打开邀请搭子表单并预选当前球场 / 场馆 */
  onDetailFindBuddy() {
    const venue = this.data.selected
    if (!venue || venue.category === 'buddy') return
    const lat = Number(Number(venue.latitude).toFixed(6))
    const lng = Number(Number(venue.longitude).toFixed(6))
    const point = { latitude: lat, longitude: lng }
    this._saveParentDetail()
    // 表单、位置选项、选中态一次性构造好，避免「详情 → 表单 → 二级列表 → 关闭列表」
    // 多次 setData 造成整屏闪烁；地图中心 / 比例 / 标记保持详情状态不变
    const form = this._makeForm('buddy', '', point, null)
    const mode = venue.category === 'free' ? 'court' : 'venue'
    form.locMode = mode
    form.locVenueId = venue.id
    form.locationText = venue.name + (venue.address ? '（' + venue.address + '）' : '')
    form.latitude = lat
    form.longitude = lng
    form.locEmpty = false
    const options = this._buildLocOptions(mode === 'court' ? 'free' : 'training')
    const idx = options.findIndex((o) => o.id === venue.id)
    this._openDescribe('buddy', '', point, null, {
      form,
      locOptions: options,
      locIndex: idx,
      locSheetTitle: mode === 'court' ? '免费球场' : '训练场馆',
      locSheetTone: mode,
      skipLocOptions: true,
      skipFillLocation: true,
      skipRedraw: true
    })
  },

  /** 距离 point 最近且在 100 米内的球场 / 场馆（同城），没有返回 null */
  _nearestVenue(point) {
    const city = matchCity(point)
    const cityName = city ? city.name : ''
    let best = null
    let bestD = 100
    VENUES.concat(table.allVenues()).forEach((v) => {
      if (v.category !== 'free' && v.category !== 'training') return
      const vCity = this._venueCity(v)
      if (cityName ? vCity !== cityName : vCity !== '') return
      const d = metersBetween(point, v)
      if (d < bestD) {
        bestD = d
        best = v
      }
    })
    return best
  },

  /** 位置单选项：免费球场 / 训练场馆 → 同城场地列表（名称 / 距离 / 地址 / 坐标） */
  _buildLocOptions(key) {
    return this._buildList(key, this._resolveCity()).map((v) => ({
      id: v.id,
      name: v.name,
      label: v.name + '（' + v.distanceText + '）',
      address: v.address || '',
      latitude: v.latitude,
      longitude: v.longitude
    }))
  },

  /** 表单打开后：已预选球场 / 场馆（10 米内自动匹配）时，同步位置选项列表与选中下标 */
  _syncFormLocOptions() {
    const form = this.data.form
    if (!form || form.category !== 'buddy' || form.locMode === 'custom' || !form.locVenueId) return
    const options = this._buildLocOptions(form.locMode === 'court' ? 'free' : 'training')
    const idx = options.findIndex((o) => o.id === form.locVenueId)
    this.setData({ locOptions: options, locIndex: idx })
  },

  /** 常去位置单选：点免费球场 / 训练场馆 → 弹出二级列表表单（同城选项，按距离由近到远），地图选点取 POI */
  onLocMode(e) {
    const mode = e.currentTarget.dataset.mode
    const form = this.data.form
    if (!form || form.category !== 'buddy') return
    if (mode === 'custom') {
      // 地图选点：取建筑 / 单位名称（编辑框也支持手动输入）
      this.setData({ 'form.locMode': 'custom', showLocSheet: false })
      this.chooseLandmark()
      return
    }
    const cat = mode === 'court' ? 'free' : 'training'
    // 直接复用主菜单列表数据：行内容（名称/距离/描述/备注/搭子数）与主菜单完全一致
    const options = this._buildLocOptions(cat)
    // 已选场地仍在列表里时保留选中态；切换类别时清除
    const idx = mode === form.locMode ? options.findIndex((o) => o.id === form.locVenueId) : -1
    this.setData({
      'form.locMode': mode,
      locOptions: options,
      locIndex: idx,
      locSheetTitle: mode === 'court' ? '免费球场' : '训练场馆',
      locSheetTone: mode,
      showLocSheet: true
    })
  },

  /** 关闭二级列表表单：点表单外部 / 表单失去焦点 */
  closeLocSheet() {
    if (this.data.showLocSheet) this.setData({ showLocSheet: false })
  },

  /** 阻止二级表单内部点击冒泡到遮罩（不关闭） */
  onLocSheetStop() {},

  /** 点选下拉列表里的球场 / 场馆 */
  onLocSelect(e) {
    this._applyLocOption(Number(e.currentTarget.dataset.index))
  },

  /** 兼容 picker 选择（保留入口） */
  onLocPick(e) {
    this._applyLocOption(Number(e.detail.value))
  },

  /** 选定球场 / 场馆：搭子位置与位置信息更新为所选场地，并关闭二级列表表单 */
  _applyLocOption(idx, keepMap) {
    const opt = this.data.locOptions[idx]
    if (!opt) return
    this.setData({
      locIndex: idx,
      showLocSheet: false,
      'form.locVenueId': opt.id,
      'form.locationText': opt.name + (opt.address ? '（' + opt.address + '）' : ''),
      'form.latitude': opt.latitude,
      'form.longitude': opt.longitude
    })
    // 从详情页「我找搭子」预选场地时，表单打开已重绘过标记，这里不再触碰地图
    if (!keepMap) this._focusOnPoint({ latitude: opt.latitude, longitude: opt.longitude })
  },

  /**
   * 位置文案（自定位置用）：坐标 → 逆地理编码附近 POI 名称（取 pois[0].title）
   * 请求失败 / 未配置 Key 时回调空串，由调用方显示「手动输入」提示
   */
  _landmarkText(point, cb) {
    const done = typeof cb === 'function' ? cb : function () {}
    if (!LBS_KEY || !point || point.latitude == null || point.longitude == null) {
      done('')
      return
    }
    wx.request({
      url: 'https://apis.map.qq.com/ws/geocoder/v1/',
      data: {
        location: point.latitude + ',' + point.longitude,
        key: LBS_KEY,
        // 返回附近 POI（按远近排序，取第一个的地标名）
        get_poi: 1
      },
      timeout: 5000,
      success: (res) => {
        const result = res.data && res.data.result
        const pois = (result && result.pois) || []
        done((pois[0] && pois[0].title) || '')
      },
      fail: () => done('')
    })
  },

  /**
   * 表单打开后异步回填位置内容：
   * 取地图中心点 / 当前位置逆地理编码的 pois[0].title；为空时提示「点击地图选点」；
   * 表单已关闭 / 重新打开 / 用户已编辑位置内容时不覆盖
   */
  _fillFormLocation(point) {
    const form = this.data.form
    if (!form) return
    // 约定位置已选定球场 / 场馆的搭子表单不覆盖
    if (form.locMode && form.locMode !== 'custom') return
    this._locToken = (this._locToken || 0) + 1
    const token = this._locToken
    const initial = form.locationText || ''
    const pos = point && point.latitude != null ? point : this.userLocation || this.data.mapCenter
    this._landmarkText(pos, (text) => {
      if (!this.data.form || this._locToken !== token) return
      if ((this.data.form.locationText || '') !== initial) return
      this.setData({ 'form.locationText': text || '点击地图选点' })
    })
  },

  /**
   * 自定位置「地图选点」：打开微信地图选点，
   * 直接取该处的 POI 名称（某建筑 / 某单位），并同步经纬度与地图 logo
   */
  chooseLandmark() {
    const form = this.data.form
    if (!form) return
    // 地图选点属于切换操作：先关闭二级列表表单
    this.closeLocSheet()
    const lat = Number(form.latitude) || this.data.mapCenter.latitude
    const lng = Number(form.longitude) || this.data.mapCenter.longitude
    wx.chooseLocation({
      latitude: lat,
      longitude: lng,
      success: (res) => {
        if (!res || res.latitude == null || res.longitude == null) return
        // 优先 POI 名称（建筑 / 单位），没有则用地址
        const text = (res.name || res.address || '').trim()
        this.setData({
          // 选点即切到「地图选点」状态：下方出现可编辑的地点名称输入框
          'form.locMode': 'custom',
          // 改为自定位置：清除之前选中的球场 / 场馆关联
          'form.locVenueId': '',
          'form.latitude': res.latitude,
          'form.longitude': res.longitude,
          'form.locationText': text,
          mapCenter: { latitude: res.latitude, longitude: res.longitude }
        })
        // 地图上的搭子 logo 移到所选地点
        this._syncMarkers()
      },
      fail: () => {
        // 用户取消选择
      }
    })
  },

  /* ---------------- 长按：图标拖动 / 空白处下拉菜单 ---------------- */

  /** map 原生长按事件（若基础库支持） */
  onMapLongPress(e) {
    // 双指长按：不弹「已选位置」添加表单，只保留地图系统行为
    if (this._multiTouch || (e.touches && e.touches.length) > 1) return
    const detail = e.detail || {}
    // 事件自带的长按坐标最准：直接用它，标注才会落在手指按下的位置
    const hasPoint = detail.latitude != null && detail.longitude != null
    const point = hasPoint
      ? { latitude: detail.latitude, longitude: detail.longitude }
      : { latitude: this.data.mapCenter.latitude, longitude: this.data.mapCenter.longitude }
    const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0])
    this._longPressAt(t ? t.clientX : null, t ? t.clientY : null, point, hasPoint)
  },

  /** 兜底：按触摸时长判定长按（部分基础库不支持 map 的 longpress） */
  onMapTouchStart(e) {
    // 双指（捏合缩放 / 双指拖动）手势：交给地图系统处理，不参与长按 / 点击判定
    if ((e.touches && e.touches.length) > 1) {
      this._multiTouch = true
      this._touchStart = null
      return
    }
    this._multiTouch = false
    const t = e.touches && e.touches[0]
    this._touchStart = t ? { time: Date.now(), x: t.clientX, y: t.clientY } : null
  },

  /** 拖动/缩放手势不算长按；拖动模式下让图标跟着手指走 */
  onMapTouchMove(e) {
    if (this.data.dragMode) {
      this.onDragTouchMove(e)
      return
    }
    // 手势进行中由单指变为双指（开始缩放）：取消长按判定，交给系统缩放
    if ((e.touches && e.touches.length) > 1) {
      this._multiTouch = true
      this._touchStart = null
      return
    }
    const t = e.touches && e.touches[0]
    if (!t || !this._touchStart) return
    const moved = Math.abs(t.clientX - this._touchStart.x) + Math.abs(t.clientY - this._touchStart.y)
    if (moved > 12) this._touchStart = null
  },

  onMapTouchEnd(e) {
    // 长按图标进入拖动后松手：结束本次拖动
    if (this.data.dragMode) {
      this._touchStart = null
      this.onDragTouchEnd()
      return
    }
    // 双指缩放手势结束：只执行系统放大 / 缩小，不弹添加菜单；
    // 保持 _multiTouch 标记，捏合后基础库补发的 tap 不再作用于表单（下次单指按下时复位）
    if (this._multiTouch || ((e.changedTouches && e.changedTouches.length) > 1)) {
      this._touchStart = null
      return
    }
    const s = this._touchStart
    this._touchStart = null
    if (!s) return
    if (Date.now() - s.time < LONG_PRESS_MS) return
    this._longPressAt(
      s.x,
      s.y,
      {
        latitude: this.data.mapCenter.latitude,
        longitude: this.data.mapCenter.longitude
      },
      false
    )
  },

  /**
   * 统一长按入口：
   * 按在图标上 → 进入拖动模式；按在空白处 → 弹出添加菜单 / 打开添加表单
   * hasPoint：长按事件自带准确坐标（优先使用，标注才会落在手指按下的位置）
   */
  _longPressAt(x, y, fallbackPoint, hasPoint) {
    // 双指手势（捏放 / 双指长按）：不弹添加菜单 / 表单，单指长按不受影响
    if (this._multiTouch) return
    if (Date.now() - (this._lastLongPressAt || 0) < 1200) return
    this._lastLongPressAt = Date.now()
    // 选点模式：长按地图直接打开当前菜单项的添加表单
    if (this.data.pickMode) {
      if (hasPoint || x == null || y == null) {
        this._focusOnPoint(fallbackPoint)
        this._openAddForm(fallbackPoint)
        return
      }
      this._hitTestMarker(x, y, (markerId) => {
        const marker = markerId ? this.data.markers.find((m) => m.id === markerId) : null
        if (marker) {
          const point = { latitude: marker.latitude, longitude: marker.longitude }
          this._focusOnPoint(point)
          this._openAddForm(point)
          return
        }
        this._latLngFromScreen(x, y, (point) => {
          this._focusOnPoint(point)
          this._openAddForm(point)
        })
      })
      return
    }
    if (x == null || y == null) {
      this._openMenu(fallbackPoint)
      return
    }
    this._hitTestMarker(x, y, (markerId) => {
      if (markerId) {
        // 长按同城球场 / 场馆 / 搭子地标：打开对应的详情页
        const venue = this.data.list[markerId - 1]
        if (venue) {
          this.openDetail(venue)
          return
        }
      }
      // 有事件坐标：直接用，避免屏幕换算造成的偏移（会显示在手指下方）
      if (hasPoint) {
        this._openMenu(fallbackPoint)
        return
      }
      this._latLngFromScreen(x, y, (point) => this._openMenu(point))
    })
  },

  /** 命中检测：长按位置 40px 内最近的列表标记（marker id），无命中返回 null */
  _hitTestMarker(x, y, cb) {
    if (!this.mapCtx) {
      cb(null)
      return
    }
    this.mapCtx.getRegion({
      success: (region) => {
        wx.createSelectorQuery()
          .in(this)
          .select('#mainMap')
          .boundingClientRect((rect) => {
            const sw = region && region.southwest
            const ne = region && region.northeast
            if (!rect || !sw || !ne) {
              cb(null)
              return
            }
            const spanLat = ne.latitude - sw.latitude
            const spanLng = ne.longitude - sw.longitude
            let best = null
            let bestDist = 40
            this.data.list.forEach((v, i) => {
              // 线性近似：标记经纬度 → 屏幕坐标
              const mx = rect.left + ((v.longitude - sw.longitude) / spanLng) * rect.width
              const my = rect.top + (1 - (v.latitude - sw.latitude) / spanLat) * rect.height
              const d = Math.hypot(mx - x, my - y)
              if (d <= bestDist) {
                bestDist = d
                best = i + 1 // marker id = 列表下标 + 1
              }
            })
            cb(best)
          })
          .exec()
      },
      fail: () => cb(null)
    })
  },

  /**
   * 屏幕坐标 → 经纬度：
   * 先用当前视野（getRegion + 地图实际区域）换算，与命中检测同一套算法，
   * 保证标注落在手指位置；失败再退回 fromScreenLocation
   */
  _latLngFromScreen(x, y, cb) {
    if (!this.mapCtx) return
    this._latLngFromScreenByRegion(x, y, (point) => {
      if (point) {
        cb(point)
        return
      }
      if (!this.mapCtx.fromScreenLocation) return
      this.mapCtx.fromScreenLocation({
        x,
        y,
        success: (res) => cb({ latitude: res.latitude, longitude: res.longitude })
      })
    })
  },

  _latLngFromScreenByRegion(x, y, cb) {
    if (!this.mapCtx) {
      cb(null)
      return
    }
    this.mapCtx.getRegion({
      success: (region) => {
        wx.createSelectorQuery()
          .in(this)
          .select('#mainMap')
          .boundingClientRect((rect) => {
            const sw = region && region.southwest
            const ne = region && region.northeast
            if (!rect || !sw || !ne) {
              cb(null)
              return
            }
            cb({
              latitude: ne.latitude - ((y - rect.top) / rect.height) * (ne.latitude - sw.latitude),
              longitude:
                sw.longitude + ((x - rect.left) / rect.width) * (ne.longitude - sw.longitude)
            })
          })
          .exec()
      },
      fail: () => cb(null)
    })
  },

  /* ---------------- 手指按住图标拖动 ---------------- */

  /** 开始拖动某列表标记（markerId = 列表下标 + 1） */
  _startDrag(markerId) {
    const venue = this.data.list[markerId - 1]
    if (!venue) return
    this._dragMarkerId = markerId
    this._dragPoint = null
    this._dragProj = null
    this.setData({
      dragMode: true,
      dragName: venue.name,
      showMenu: false,
      showForm: false,
      showList: false,
      hint: '',
      selected: null,
      route: null,
      polyline: [],
      pickMode: false,
      pickTip: ''
    })
    this._syncMarkers()
    this._prepareDragProj()
    if (wx.vibrateShort) wx.vibrateShort({ type: 'light' })
  },

  /** 缓存拖动期间 屏幕↔经纬度 换算参数（拖动时地图被锁住，视野不变） */
  _prepareDragProj() {
    if (!this.mapCtx) return
    this.mapCtx.getRegion({
      success: (region) => {
        wx.createSelectorQuery()
          .in(this)
          .select('#mainMap')
          .boundingClientRect((rect) => {
            const sw = region && region.southwest
            const ne = region && region.northeast
            if (!rect || !sw || !ne) return
            this._dragProj = { rect, sw, ne }
          })
          .exec()
      }
    })
  },

  onDragTouchStart() {
    this._dragPoint = null
  },

  /** 手指移动：拖动中的图标实时跟随（遮罩锁住地图，地图不跟着动） */
  onDragTouchMove(e) {
    const t = e.touches && e.touches[0]
    const proj = this._dragProj
    if (!t || !proj) return
    if (e.touches && e.touches.length > 1) return
    const point = {
      latitude:
        proj.ne.latitude -
        ((t.clientY - proj.rect.top) / proj.rect.height) * (proj.ne.latitude - proj.sw.latitude),
      longitude:
        proj.sw.longitude +
        ((t.clientX - proj.rect.left) / proj.rect.width) * (proj.ne.longitude - proj.sw.longitude)
    }
    this._dragPoint = point
    const idx = this.data.markers.findIndex((m) => m.id === this._dragMarkerId)
    if (idx >= 0) {
      this.setData({
        ['markers[' + idx + '].latitude']: point.latitude,
        ['markers[' + idx + '].longitude']: point.longitude
      })
    }
  },

  onDragTouchEnd() {
    const point = this._dragPoint
    const markerId = this._dragMarkerId
    this._dragPoint = null
    this._dragProj = null
    this._endDrag(markerId, point)
  },

  cancelDrag() {
    this._endDrag(this._dragMarkerId, null)
  },

  /** 结束拖动：有位移 → 保存新位置；无位移 / 位移太小 → 恢复原状 */
  _endDrag(markerId, point) {
    const venue = markerId ? this.data.list[markerId - 1] : null
    this._dragMarkerId = null
    this._dragPoint = null
    this._dragProj = null
    const moved =
      !!point && !!venue && metersBetween(venue, point) > 15 // 15m 内视为没动
    this.setData({ dragMode: false, dragName: '' })
    if (!moved || !venue) {
      this._syncMarkers()
      return
    }
    if (venue.userAdded) {
      // 运行时添加的记录：新位置写回表格
      table.updatePosition(venue.category, venue.id, point.latitude, point.longitude)
    } else {
      // 内置示例数据：包内文件不可写，位置覆盖存 storage
      this._saveVenueMove(venue.id, point)
    }
    this._refreshList()
    wx.showToast({ title: '「' + venue.name + '」位置已更新', icon: 'none' })
  },

  /** 小块配置 storage 的读取缓存：这类数据只在页面内部写入，写后缓存对象即被更新 */
  _cachedStorage(key, cacheName) {
    if (this[cacheName] !== undefined) return this[cacheName]
    let value = {}
    try {
      const raw = wx.getStorageSync(key)
      value = raw && typeof raw === 'object' ? raw : {}
    } catch (e) {
      value = {}
    }
    this[cacheName] = value
    return value
  },

  /** 内置示例数据被拖动后的位置覆盖 */
  _venueMoves() {
    return this._cachedStorage(VENUE_MOVES_KEY, '_movesCache')
  },

  _saveVenueMove(id, point) {
    try {
      const moves = this._venueMoves()
      moves[id] = { latitude: point.latitude, longitude: point.longitude }
      wx.setStorageSync(VENUE_MOVES_KEY, moves)
    } catch (e) {
      /* 忽略存储失败 */
    }
  },

  /** 弹出下拉菜单：到这去 / 标注免费 / 标注收费 / 添加搭子 */
  _openMenu(point) {
    this._lastLongPressAt = Date.now()
    this.selectedVenue = null
    this.routeDest = null
    // 长按选点：当前位置图标更新到点按的位置（重新定位或点击该图标时恢复）
    this.meOverride = {
      latitude: Number(point.latitude.toFixed(6)),
      longitude: Number(point.longitude.toFixed(6))
    }
    this.setData({
      showMenu: true,
      showForm: false,
      showList: false,
      pickMode: false,
      pickTip: '',
      hint: '',
      selected: null,
      route: null,
      polyline: [],
      menuPoint: {
        latitude: Number(point.latitude.toFixed(6)),
        longitude: Number(point.longitude.toFixed(6))
      }
    })
    this._syncMarkers()
  },

  closeMenu() {
    this.setData({ showMenu: false, menuPoint: null })
    this._syncMarkers()
  },

  onMenuAction(e) {
    const action = e.currentTarget.dataset.action
    const point = this.data.menuPoint
    if (!point) return
    if (action === 'route') {
      // 到这去：以该点为终点规划路线
      this.setData({ showMenu: false, menuPoint: null })
      this.startRoute({
        id: 'map-point',
        name: '地图选点',
        address: '长按选中的位置',
        latitude: point.latitude,
        longitude: point.longitude
      })
      return
    }
    // 标注免费 → 绿色标记；标注收费 → 红色标记；添加搭子 → 粉色标记
    // 先打开微信地图选点（起点为已选位置），选择或取消后打开对应表单
    if (action === 'free') this._pickThenOpenForm('free', 'free', point)
    else if (action === 'paid') this._pickThenOpenForm('training', 'paid', point)
    else if (action === 'buddy') this._pickThenOpenForm('buddy', '', point)
  },

  /** 描述页面：标注免费 / 标注收费 / 添加搭子（poi：微信地图选点结果，可空）
   *  opts.form / locOptions / locIndex：详情页「我找搭子」预构造，合并为同一次 setData；
   *  skip* 跳过二次写入、逆地理编码回填和标记重绘，避免整屏闪烁。
   */
  _openDescribe(category, price, point, poi, opts) {
    opts = opts || {}
    this._draft = null
    this.selectedVenue = null
    this.routeDest = null
    const form = opts.form || this._makeForm(category, price, point, null)
    if (poi && (poi.name || poi.address)) {
      // 位置编辑框显示微信地图选点的 POI 内容；搭子表单视为自定位置
      if (category === 'buddy') {
        form.locMode = 'custom'
        form.locVenueId = ''
      }
      form.locationText = (poi.name || poi.address || '').trim()
    }
    const patch = {
      showMenu: false,
      showForm: true,
      showList: false,
      pickMode: false,
      showLocSheet: false,
      hint: this._hintFor(this.data.cityName),
      selected: null,
      route: null,
      polyline: [],
      menuPoint: null,
      form
    }
    if (opts.locOptions) {
      patch.locOptions = opts.locOptions
      patch.locIndex = opts.locIndex == null ? -1 : opts.locIndex
      if (opts.locSheetTitle) patch.locSheetTitle = opts.locSheetTitle
      if (opts.locSheetTone) patch.locSheetTone = opts.locSheetTone
    }
    this.setData(patch)
    // 约定位置自动匹配到球场 / 场馆时，同步位置选项列表与选中态
    if (!opts.skipLocOptions) this._syncFormLocOptions()
    // 未带微信选点结果时：位置内容由逆地理编码回填附近 POI（取 pois[0].title，取不到提示「手动输入」）
    if (!opts.skipFillLocation && !(poi && (poi.name || poi.address))) this._fillFormLocation(point)
    // 搭子表单：时间选择框下限每分钟刷新
    if (category === 'buddy') {
      this._startMeetTimer()
      if (!opts.skipRedraw) this._syncMarkers()
    } else {
      // 免费球场 / 训练场馆：一级菜单加号 → 微信地图选点后打开表单，
      // 地图同样快速定位到选点并放到最大比例
      this._focusOnPoint(point)
    }
  },

  /* ---------------- 描述页面的图片上传 ---------------- */

  /**
   * 「照片/视频」：弹出拍摄 / 相册选择。
   * 选中后首先检查文件：视频时长 >30s、照片 >40M 的直接禁止采用，
   * 提示「尺寸超限」，只有合规文件写入表单。
   * 拍摄场景由 maxDuration: 30 在录制时直接限制时长。
   */
  choosePhotoVideo() {
    const hasVideo = !!this.data.form.video
    const rest = 6 - (this.data.form.images || []).length
    if (rest <= 0 && hasVideo) {
      wx.showToast({ title: '照片最多 6 张，可先删除再上传', icon: 'none' })
      return
    }
    wx.chooseMedia({
      count: Math.max(rest, hasVideo ? 0 : 1),
      mediaType: ['mix'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      maxDuration: 30,
      success: (res) => {
        const MAX_IMG = 40 * 1024 * 1024
        // 第一步：先做尺寸检查，超限文件直接拒绝
        const files = res.tempFiles || []
        const ok = files.filter((f) => {
          if (!f) return false
          const isVideo = f.duration != null || !!f.thumbTempFilePath
          if (isVideo) return Number(f.duration) <= 30
          return !f.size || f.size <= MAX_IMG
        })
        const overVideo = files.some(
          (f) => f && (f.duration != null || !!f.thumbTempFilePath) && Number(f.duration) > 30
        )
        const overImg = files.some((f) => f && !(f.duration != null || !!f.thumbTempFilePath) && f.size > MAX_IMG)
        if (overVideo) wx.showToast({ title: '尺寸超限：视频不能超过 30 秒', icon: 'none' })
        if (overImg) wx.showToast({ title: '尺寸超限：照片不能超过 40M', icon: 'none' })
        if (!ok.length) return
        // 第二步：只写入合规文件
        const images = (this.data.form.images || []).slice()
        const patch = {}
        ok.forEach((f, i) => {
          const isVideo = f.duration != null || !!f.thumbTempFilePath
          if (isVideo) {
            // 视频只保留一个：新选覆盖旧选
            patch['form.video'] = this._persistImage(f.tempFilePath, 'v' + i)
            patch['form.videoThumb'] = f.thumbTempFilePath
              ? this._persistImage(f.thumbTempFilePath, 'vt' + i)
              : ''
          } else if (images.length < 6) {
            images.push(this._persistImage(f.tempFilePath, images.length))
          }
        })
        if (images.length !== (this.data.form.images || []).length) patch['form.images'] = images
        if (Object.keys(patch).length) this.setData(patch)
      }
    })
  },

  /** 临时图片保存到用户目录，保证下次启动仍能显示 */
  _persistImage(tempFilePath, index) {
    try {
      const fs = wx.getFileSystemManager()
      const ext = (String(tempFilePath).split('.').pop() || 'jpg').toLowerCase()
      const target = wx.env.USER_DATA_PATH + '/upload-' + Date.now() + '-' + index + '.' + ext
      fs.saveFileSync(tempFilePath, target)
      return target
    } catch (err) {
      return tempFilePath
    }
  },

  /** 单击「照片/视频」：已有内容 → 打开缩略图预览页（可删除）；无内容 → 直接选择 */
  onPhotoVideoTap() {
    if ((this.data.form.images || []).length || this.data.form.video) {
      this.setData({ mediaReview: true })
      return
    }
    this.choosePhotoVideo()
  },

  /** 预览页里的「＋ 添加」：关闭预览并进入选择 */
  reviewAddMore() {
    this.setData({ mediaReview: false })
    this.choosePhotoVideo()
  },

  closeMediaReview() {
    this.setData({ mediaReview: false })
  },

  removeImage(e) {
    const index = Number(e.currentTarget.dataset.index)
    const images = (this.data.form.images || []).slice()
    images.splice(index, 1)
    // 预览页里删光照片且无视频时自动关闭预览层
    const patch = { 'form.images': images }
    if (!images.length && !this.data.form.video) patch.mediaReview = false
    this.setData(patch)
  },

  previewImage(e) {
    const url = e.currentTarget.dataset.url
    wx.previewImage({ current: url, urls: this.data.form.images || [] })
  },

  /* ---------------- 搭子：头像 / 语音 / 视频 ---------------- */

  /** 邀请搭子表单第一行头像：有图单击预览，无图单击选择 */
  onProfileAvatarTap() {
    if (this.data.form.avatar) this.previewAvatar()
    else this.chooseAvatar()
  },

  chooseAvatar() {
    // 注册昵称（非游客开头）锁定头像，不可更换
    if (this.data.form.locked) return
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: (res) => {
        const file = (res.tempFiles || [])[0]
        if (!file) return
        // 头像图片同样不超过 40M
        if (file.size && file.size > 40 * 1024 * 1024) {
          wx.showToast({ title: '图片超过 40M，请换一张', icon: 'none' })
          return
        }
        this.setData({ 'form.avatar': this._persistImage(file.tempFilePath, 0) })
      }
    })
  },

  previewAvatar() {
    const url = this.data.form.avatar
    if (url) wx.previewImage({ current: url, urls: [url] })
  },

  removeAvatar() {
    if (this.data.form.locked) return
    this.setData({ 'form.avatar': '' })
  },

  /** 录音器（单例，避免重复注册回调）；_recTarget 区分录音归属（表单 / 发送信息面板） */
  _recorder() {
    if (!this.recorder) {
      this.recorder = wx.getRecorderManager()
      this.recorder.onStop((res) => {
        this.setData({ recording: false })
        if (!res || !res.tempFilePath) return
        const url = this._persistImage(res.tempFilePath, 0)
        const dur = Math.max(1, Math.round((res.duration || 0) / 1000))
        if (this._recTarget === 'msg') {
          // 发送信息面板：语音输入
          this.setData({ msgVoice: url, msgVoiceDuration: dur })
        } else {
          this.setData({ 'form.voice': url, 'form.voiceDuration': dur })
        }
      })
      this.recorder.onError(() => {
        this.setData({ recording: false })
        wx.showToast({ title: '录音失败，请检查麦克风权限', icon: 'none' })
      })
    }
    return this.recorder
  },

  /** 单击「语音留言」：有语音 → 播放；没有 → 提示长按录音 */
  onVoiceBtnTap() {
    if (this.data.recording) return
    if (this.data.form.voice) {
      this.playVoice()
      return
    }
    // 单击：在按钮下方显示半透明提示框「长按录音」，1.6s 后自动隐藏
    if (this._voiceTipTimer) clearTimeout(this._voiceTipTimer)
    this.setData({ voiceTip: true })
    this._voiceTipTimer = setTimeout(() => {
      this._voiceTipTimer = null
      this.setData({ voiceTip: false })
    }, 1600)
  },

  /** 长按「语音留言」按钮：开始录音（松开后用新语音替换旧语音） */
  startVoice() {
    if (this.data.recording) return
    // 开始录音即隐藏「长按录音」提示框
    if (this._voiceTipTimer) {
      clearTimeout(this._voiceTipTimer)
      this._voiceTipTimer = null
    }
    if (this.data.voiceTip) this.setData({ voiceTip: false })
    if (this.data.form.voice) {
      this.setData({ 'form.voice': '', 'form.voiceDuration': 0 })
    }
    this._recorder().start({ duration: 60000, format: 'mp3', sampleRate: 16000, numberOfChannels: 1 })
    this.setData({ recording: true })
  },

  /** 松开按钮：结束录音 */
  stopVoice() {
    if (!this.data.recording) return
    this._recorder().stop()
  },

  removeVoice() {
    this.setData({ 'form.voice': '', 'form.voiceDuration': 0 })
  },

  _audio() {
    if (!this.audio) this.audio = wx.createInnerAudioContext()
    return this.audio
  },

  playVoice() {
    const src = this.data.form.voice
    if (!src) return
    const audio = this._audio()
    audio.stop()
    // 表单里的语音试听只播一遍
    audio.loop = false
    audio.src = src
    audio.play()
  },

  previewVideo() {
    const url = this.data.form.video
    if (!url) return
    if (wx.previewMedia) {
      wx.previewMedia({ sources: [{ url, type: 'video' }] })
      return
    }
    wx.showToast({ title: '当前版本不支持预览', icon: 'none' })
  },

  removeVideo() {
    // 预览页里删掉视频且无照片时自动关闭预览层
    const patch = { 'form.video': '', 'form.videoThumb': '' }
    if (!(this.data.form.images || []).length) patch.mediaReview = false
    this.setData(patch)
  },

  /** 详情面板里播放搭子的语音留言（只播一遍，结束后点「播放」重播） */
  playDetailVoice() {
    const src = this.data.selected && this.data.selected.voice
    if (!src) return
    const audio = this._audio()
    audio.stop()
    // 搭子详情：语音不循环，播完即停
    audio.loop = false
    audio.src = src
    audio.play()
  },

  /** 录音中离开表单时先结束录音 */
  _stopRecording() {
    if (this.data.recording && this.recorder) {
      this.recorder.stop()
      this.setData({ recording: false })
    }
  },

  cancelForm() {
    this._stopRecording()
    this._stopMeetTimer()
    this._draft = null
    // 关闭表单：地图上方说明与录音提示一并隐藏
    if (this._voiceTipTimer) {
      clearTimeout(this._voiceTipTimer)
      this._voiceTipTimer = null
    }
    this.setData({ showForm: false, showLocSheet: false, hint: '', voiceTip: false, mediaReview: false })
    // 从详情页「我找搭子」进来的表单：取消后返回父详情（地图不重绘，避免抖动）
    if (this._restoreParentDetail(true)) return
    // 关闭表单后「附近搭子」要恢复场馆 + 搭子概览标记，其余分类移除表单选点图标
    this._syncMarkers()
  },

  /**
   * 保存时的位置：搭子页不再显示位置栏，直接取选点坐标；
   * 坐标缺失（如未选点直接加搭子）时用地图中心兜底
   */
  _formPoint() {
    const form = this.data.form
    const lat = Number(form.latitude)
    const lng = Number(form.longitude)
    if (lat && lng && !isNaN(lat) && !isNaN(lng)) {
      return { latitude: lat, longitude: lng }
    }
    const c = this.data.mapCenter || this._centerPoint()
    return { latitude: Number(c.latitude), longitude: Number(c.longitude) }
  },

  /** 保存到对应的数据表格（data/table-*.js 的 storageKey）；搭子保存前先同步云端有效数据用于校验 */
  async saveForm() {
    this._stopRecording()
    this._stopMeetTimer()
    const form = this.data.form
    // 搭子：未输入昵称时采用缺省昵称「游客 + 8 位随机数」
    const name =
      form.category === 'buddy' && !(form.name || '').trim()
        ? '游客' + String(Math.floor(10000000 + Math.random() * 90000000))
        : (form.name || '').trim()
    if (!name) {
      wx.showToast({ title: '请填写名称', icon: 'none' })
      return
    }
    // 昵称规则：至少 2 个字符（输入框最多 6 个字符）
    if (form.category === 'buddy' && name.length < NICK_MIN) {
      wx.showToast({ title: '昵称至少 ' + NICK_MIN + ' 个字符', icon: 'none' })
      return
    }
    // 搭子：位置三选一必填 —— 免费球场 / 训练场馆 / 地图选点，必须有一项操作才能保存
    if (form.category === 'buddy') {
      const locMode = form.locMode || 'custom'
      const locText = String(form.locationText || '').trim()
      const pickedVenue = locMode !== 'custom' && !!form.locVenueId // 已选定球场 / 场馆
      const pickedCustom =
        locMode === 'custom' && !!locText && locText !== '点击地图选点' // 已地图选点 / 输入地点
      if (!pickedVenue && !pickedCustom) {
        wx.showToast({ title: '请选择免费球场、训练场馆或地图选点', icon: 'none' })
        return
      }
    }
    // 位置自动记入表格，无需手动填写
    const point = this._formPoint()
    if (!point.latitude || !point.longitude || isNaN(point.latitude) || isNaN(point.longitude)) {
      wx.showToast({ title: '未获取到位置，请重新选点', icon: 'none' })
      return
    }
    const city = matchCity(point)
    const price = form.price || priceOfCategory(form.category)
    const isBuddy = form.category === 'buddy'

    // 搭子：约定时间不能早于当前时间，也不能超过三个月后
    if (isBuddy) {
      // 以云端有效数据为准：先拉取云端搭子记录合并到本地，再执行校验
      // （本地缓存可能落后于其他端 / 其他用户在云数据库中的发布）
      const refreshed = await cloudSync.refreshBuddies()
      if (!refreshed) {
        wx.showToast({ title: '无法连接云端，暂不能发布搭子，请稍后重试', icon: 'none' })
        return
      }
      const meet = new Date(String(form.meetDate || '').replace(/-/g, '/') + ' ' + (form.meetTime || '00:00'))
      if (isNaN(meet.getTime())) {
        wx.showToast({ title: '请选择约定时间', icon: 'none' })
        return
      }
      // 游客身份添加搭子仅限当天：约定日期必须是今天
      if (this._isGuest() && form.meetDate !== this._ymd(new Date())) {
        wx.showToast({ title: '游客身份添加搭子仅限当天', icon: 'none' })
        return
      }
      // 约定时间只能是当前时间及之后：按分钟比较，当前这一分钟内的时间（即当前时间）都可以约
/*      const nowMin = new Date()
      nowMin.setSeconds(0, 0)
      if (meet.getTime() < nowMin.getTime()) {
        wx.showToast({ title: '约定时间只能是当前时间及之后', icon: 'none' })
        return
      }*/
      // 注册用户：约定时间最多三个月之内（游客已被限制为当天，此条兜底）
      const maxMeet = new Date()
      maxMeet.setMonth(maxMeet.getMonth() + 3)
      if (meet.getTime() > maxMeet.getTime()) {
        wx.showToast({ title: '约定时间不能超过三个月', icon: 'none' })
        return
      }
      // 检索同一用户已有的搭子记录：约定时间与本次相差不足 2 小时 → 提示重新选择
      // 同一用户判定：搭子昵称相同，或（注册用户）登录昵称相同 —— 换昵称发布也逃不过校验
      const GAP = 2 * 60 * 60 * 1000
      const newTs = meet.getTime()
      const profileNick = String((this._readProfile() || {}).nickname || '').trim()
      let conflict = null
      table.allVenues().forEach((v) => {
        if (conflict) return
        if (v.category !== 'buddy') return
        const sameUser =
          (v.name || '').trim() === name ||
          (!!profileNick && !this._isGuest() && (v.loginNick || '').trim() === profileNick)
        if (!sameUser) return
        // 只统计仍有效（未过期）的搭子
        if (v.expireAt && v.expireAt < Date.now()) return
        const ts = Number(v.meetTs) || 0
        if (ts > 0 && Math.abs(newTs - ts) < GAP) conflict = v
      })
      if (conflict) {
        // 不关闭表单，让用户重新输入约定时间（meetAt 直接显示，避免旧格式解析异常）
        wx.showToast({
          title: '您在' + (conflict.meetAt.match(/\d{1,2}:\d{1,2}$/) || '之前') + '已约，两次约定间隔少于两小时',
          // title: '您在' + (conflict.meetAt|| '之前') + '已约，两次约定间隔少于两小时',
          icon: 'none'
        })
        return
      }
    }

    // 同一用户可多次添加搭子：每次保存都新增一条记录（不再按昵称覆盖旧记录）
    {
      // 标注者昵称 = 保存当时的登录者昵称（未登录/无资料时记「游客」）
      const profile = this._readProfile()
      const loginNick = String((profile && profile.nickname) || '').trim() || '游客'
      table.add(form.category, {
        name,
        price,
        // creator：搭子昵称；loginNick：保存时的登录昵称（同一用户多次添加搭子据此识别）
        creator: isBuddy ? name : loginNick,
        loginNick,
        // 搭子有效期 = 约定时间 + 2 小时（到约定时间两小时后失效）
        expireAt: isBuddy ? this._meetTs(form) + BUDDY_TTL : 0,
        gender: isBuddy ? form.gender || '' : '',
        subtitle: (form.subtitle || '').trim(),
        // 搭子：对搭子的要求 / 常去位置信息（所选球场场馆，或自定位置文本）
        desc: (form.desc || '').trim(),
        // 搭子：约定时间（2026年10月1日15时30分）
//        meetAt: isBuddy ? ((form.meetDateText || '') + (form.meetTimeText || '')) : '',
        meetAt: isBuddy ? ((form.meetDate || '') + ' ' + (form.meetTime || '')) : '',
        // 搭子：约定时间时间戳（速览排序用）与关联的球场 / 场馆 id（用于统计该场地搭子数量）
        meetTs: isBuddy ? this._meetTs(form) : 0,
        locId: isBuddy ? form.locVenueId || '' : '',
        // 地址：搭子取约定位置文本；球场 / 场馆取地图选点内容位置编辑框（form.locationText，
        // 原 bug 误取 form.address（该字段从未由选点编辑框写入）→ 保存后恒为「未填写地址」）
        address: (form.locationText || '').trim(),
        latitude: point.latitude,
        longitude: point.longitude,
        city: city ? city.name : '',
        images: form.images || [],
        avatar: isBuddy ? form.avatar || '' : '',
        // 三类表单统一保存语音与视频
        voice: form.voice || '',
        voiceDuration: Number(form.voiceDuration) || 0,
        video: form.video || '',
        videoThumb: form.videoThumb || ''
      })
    }

    this._draft = null
    this.viewCenter = point
    this._ignoreRegion()
    // 保存后进入新记录展示，不再返回父详情
    this._parentDetail = null
    // 表单关闭：菜单项 / 二级列表表单与地图上方说明一并取消
    this.setData({ showForm: false, showLocSheet: false, hint: '' })
    // 切到对应菜单，并把地图移到新位置，立即看到新标记
    this.applyTab(form.category, { fit: false })
    this.setData({
      mapCenter: { latitude: point.latitude, longitude: point.longitude },
      mapScale: LOCATED_SCALE
    })
    this._syncMarkers()
    if (this.mapCtx) {
      setTimeout(() => {
        this.mapCtx.moveToLocation(point)
        this._syncMarkers()
      }, 60)
    }
    wx.showToast({
      title: '已保存到「' + table.labelOf(form.category) + '」表格',
      icon: 'none'
    })
    // 新增 / 更新的记录（含媒体文件）同步到远端微信云服务器
    cloudSync.syncAll().catch(() => {})
  },
/*
同一用户可以发布多次找搭子信息，两次连续信息之间的时间不少于两个小时。浏览搭子页面第一行显示日期，默认是当前日期，由用户日历选择，当前日期之前的，以及当前日期之后三个月的日期都不能选择。按日期将有搭子的场地按距离排成一个表格，展现在日期下面，表格第一列表头是“场馆名称”，是按距离由近到远显示的场地名称，第二列表头是“距离(米)”，该场地到当前位置的距离，第三列表头是“搭子昵称”，下面对应内容是对应的该场地当天的搭子昵称列表，第四列是“预定时间”，第五列是"搭子简介"，点击对应列打开搭子详细信息。
*/
  /** 同一昵称的搭子已存在：更新它的位置等资料，保证昵称对应唯一的地图位置
   * 
  */
  _updateBuddyByName(existing, form, point, city) {
    const isRuntime = !!existing.createdAt && String(existing.id || '').indexOf('u-') === 0
    if (isRuntime) {
      const ok = table.updateByName('buddy', existing.name, {
        latitude: point.latitude,
        longitude: point.longitude,
        city: city ? city.name : '',
        // 再次发布：登录昵称同步为当前登录用户；有效期 = 约定时间 + 2 小时
        loginNick: String((this._readProfile() || {}).nickname || '').trim() || '游客',
        createdAt: Date.now(),
        expireAt: this._meetTs(form) + BUDDY_TTL,
        gender: form.gender || '',
        avatar: form.avatar || '',
        subtitle: (form.subtitle || '').trim(),
        // 对搭子的要求 / 约定位置信息同步更新
        desc: (form.desc || '').trim(),
        // 约定时间统一为「2026-11-20 11:20」格式（与新增保存一致）
        meetAt: (form.meetDate || '') + ' ' + (form.meetTime || ''),
        meetTs: this._meetTs(form),
        locId: form.locVenueId || '',
        address: (form.locationText || '').trim(),
        voice: form.voice || '',
        voiceDuration: Number(form.voiceDuration) || 0,
        video: form.video || '',
        videoThumb: form.videoThumb || '',
        images: Array.isArray(form.images) ? form.images.slice() : []
      })
      if (ok) return true
    }
    // 内置示例数据里的搭子：包内文件不可写，位置覆盖存 storage
    this._saveVenueMove(existing.id, point)
    return true
  },

  /* ---------------- 搭子：约定时间后 2 小时自动清除 / 取消搭子 ---------------- */

  /** 清除已过有效期（约定时间 + 2 小时）的搭子，返回清除条数 */
  _purgeBuddies() {
    let removedRows = []
    try {
      removedRows = table.purgeExpired('buddy', BUDDY_TTL)
    } catch (e) {
      removedRows = []
    }
    const removed = Array.isArray(removedRows) ? removedRows.length : 0
    // 云端：过期数据标记为无效（历史数据保留，不删除）；标记失败的留在队列由管理员处理
    if (removed > 0) {
      removedRows.forEach((r) => {
        if (r && r.id) cloudSync.markRecordInvalid(r.id, 'buddy')
      })
      cloudSync.syncAll().catch(() => {})
      this._refreshList()
      wx.showToast({ title: '已清除 ' + removed + ' 个超过 2 小时的搭子', icon: 'none' })
    }
    // 留言有效期与搭子一致：过期的留言一并清除
    this._purgeMsgs()
    return removed
  },

  /** 已保存的搭子记录 → 表单草稿（再次打开「邀请搭子」时回填上次保存的内容） */
  _draftFromBuddy(name) {
    const row = table.findByName('buddy', name)
    if (!row) return null
    return {
      category: 'buddy',
      // 草稿所属用户（打开表单时校验：换人后草稿作废）
      user: String((this._readProfile() || {}).nickname || '').trim(),
      name: row.name || '',
      gender: row.gender || '',
      avatar: row.avatar || '',
      subtitle: row.subtitle || '',
      desc: row.desc || '',
      // 约定位置：沿用保存内容，不再按地标重新生成
      locMode: 'custom',
      locationText: row.address || '',
      keepLocationText: true,
      latitude: Number(row.latitude) || 0,
      longitude: Number(row.longitude) || 0,
      voice: row.voice || '',
      voiceDuration: Number(row.voiceDuration) || 0,
      video: row.video || '',
      videoThumb: row.videoThumb || '',
      images: Array.isArray(row.images) ? row.images.slice() : []
    }
  },

  /** 当前登录用户自己发布的搭子 */
  _myBuddy() {
    const profile = this._readProfile()
    if (!profile || !profile.nickname) return null
    const nick = String(profile.nickname).trim()
    return (
      this.data.list.find((v) => v.category === 'buddy' && String(v.name || '').trim() === nick) ||
      null
    )
  },

  /** 管理员入口：未登录打开登录框；已登录确认退出 */
  onAdminTap() {
    if (this.data.isAdmin) {
      wx.showModal({
        title: '退出管理员',
        content: '退出后列表不再显示删除功能',
        confirmColor: '#dc2626',
        success: (res) => {
          if (!res.confirm) return
          try {
            wx.removeStorageSync(ADMIN_KEY)
          } catch (e) {
            /* 忽略 */
          }
          this.setData({ isAdmin: false, adminSel: {} })
        }
      })
      return
    }
    this.setData({ showAdminLogin: true, adminName: '', adminPwd: '' })
  },

  onAdminNameInput(e) {
    this.setData({ adminName: e.detail.value })
  },

  onAdminPwdInput(e) {
    this.setData({ adminPwd: e.detail.value })
  },

  cancelAdminLogin() {
    this.setData({ showAdminLogin: false, adminName: '', adminPwd: '' })
  },

  /** 管理员登录：admin / 123 —— 登录后昵称为 admin，并进入小程序主界面 */
  doAdminLogin() {
    // 管理员昵称忽略大小写（Admin / ADMIN / admin 均可）
    const adminPwdInput = this.data.adminPwd
    if (this.data.adminName.trim().toLowerCase() === ADMIN_NAME && this.data.adminPwd === this._adminPwd()) {
      try {
        wx.setStorageSync(ADMIN_KEY, true)
      } catch (e) {
        /* 忽略 */
      }
      this.setData({
        isAdmin: true,
        showAdminLogin: false,
        adminName: '',
        adminPwd: '',
        // 第四项标签「我」→「管理员」
        tabs: this._tabsData(true)
      })
      
      // 管理员身份即当前用户：昵称 admin（保留原头像），进入主界面
      this._saveProfile({
        nickname: 'admin',
        avatar: (this._readProfile() || {}).avatar || '',
        gender: '',
        intro: '管理员',
        admin: true,
        updatedAt: Date.now()
      })
      // 换人：上一用户表单草稿作废，列表 / 搭子表格按 admin 重建「我」标记
      this._draft = null
      this._lastFormUser = ''
      this._applyList(this.data.activeTab)
      // 管理员登录云端后端：密码校验通过后本机 openid 记入管理员名单（之后才能管理远端数据）
      cloudSync.adminLogin(adminPwdInput).then((r) => {
        if (r && r.ok) {
          // 顺带把云端已过期的搭子 / 留言标记为历史数据（不删除，普通用户不再检索到）
          cloudSync.adminMarkExpired().catch(() => {})
        }
      }).catch(() => {})
      // 仍在欢迎封面时：登录即进入小程序
      if (!this._splashHidden) this._hideSplash()
      wx.showToast({ title: '管理员已登录', icon: 'success' })
    } else {
      wx.showToast({ title: '账号或密码错误', icon: 'none' })
    }
  },

  /** 管理员：勾选 / 取消勾选某个数据项 */
  onAdminCheck(e) {
    const id = e.currentTarget.dataset.id
    const sel = Object.assign({}, this.data.adminSel)
    if (sel[id]) delete sel[id]
    else sel[id] = true
    this.setData({ adminSel: sel })
  },

  /** 管理员：删除单个数据项 */
  onAdminDeleteRow(e) {
    const id = e.currentTarget.dataset.id
    const venue = this.data.list.find((v) => v.id === id)
    if (!venue) return
    wx.showModal({
      title: '删除数据？',
      content: '将删除「' + venue.name + '」这条记录',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        this._adminRemoveVenue(venue)
        this._refreshList()
        this._syncMarkers()
        wx.showToast({ title: '已删除', icon: 'none' })
      }
    })
  },

  /** 管理员：表头「删除」批量删除所有勾选的数据项 */
  onAdminDeleteChecked() {
    const sel = this.data.adminSel || {}
    const targets = this.data.list.filter((v) => sel[v.id])
    if (!targets.length) {
      wx.showToast({ title: '请先勾选要删除的数据项', icon: 'none' })
      return
    }
    wx.showModal({
      title: '批量删除',
      content: '将删除勾选的 ' + targets.length + ' 条数据',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        targets.forEach((v) => this._adminRemoveVenue(v, true))
        this.setData({ adminSel: {} })
        this._refreshList()
        this._syncMarkers()
        wx.showToast({ title: '已删除 ' + targets.length + ' 条', icon: 'none' })
      }
    })
  },

  /**
   * 管理员删除一条数据：本地移除；云端全部标记为历史数据（不硬删除）。
   * 级联：删场地 → 关联搭子（locId）→ 搭子的留言；删搭子 → 其留言。
   */
  _adminRemoveVenue(venue, silent) {
    if (!venue) return
    if (venue.category === 'buddy') {
      // 管理员删搭子：本机移除 + 云端标记历史（含关联留言）
      if (venue.userAdded) table.removeByName('buddy', venue.name)
      else this._hideVenue(venue.id)
      cloudSync.adminMarkBuddyInvalid(venue.id).catch(() => {})
    } else {
      // 管理员删场地：级联删除该场地关联的搭子与留言
      if (venue.userAdded) table.removeByName(venue.category, venue.name)
      else this._hideVenue(venue.id)
      const buddies = VENUES.concat(table.allVenues()).filter(
        (b) => b.category === 'buddy' && b.locId === venue.id
      )
      buddies.forEach((b) => {
        // 本机：运行时新增的移出表格；内置示例标记隐藏
        if (b.userAdded) table.removeById('buddy', b.id)
        else this._hideVenue(b.id)
        // 云端：搭子与其关联留言标记为历史数据
        cloudSync.adminMarkBuddyInvalid(b.id).catch(() => {})
      })
      // 场地本身也标记为历史数据
      cloudSync.adminMarkVenueInvalid(venue.id, venue.category).catch(() => {})
    }
    if (!silent) {
      this._refreshList()
      this._syncMarkers()
    }
  },

  /** 列表里「我找搭子」右侧「不用找了」：只删除这一条搭子记录（同名多条互不影响） */
  onRemoveMine(e) {
    const id = e.currentTarget.dataset.id
    const venue = this.data.list.find((v) => v.id === id && v.mine)
    if (!venue) return
    if (venue.userAdded) {
      table.removeById('buddy', venue.id)
      // 本机记录删除后同步删除云端记录与关联留言
      this._deleteMsgsByBuddy(venue.id)
      cloudSync.markRecordInvalid(venue.id, 'buddy')
      cloudSync.syncAll().catch(() => {})
    } else this._hideVenue(venue.id) // 内置示例数据：包内文件不可写，标记隐藏
    this._draft = null
    this._refreshList()
    this._syncMarkers()
    wx.showToast({ title: '已删除搭子', icon: 'none' })
  },

  /** 点自己的昵称 / 地图上自己的 logo：确认是否取消搭子 */
  _confirmCancelBuddy(venue) {
    if (!venue) return
    wx.showModal({
      title: '取消搭子？',
      content: '将移除「' + venue.name + '」在地图上的标签，并清空表单中该昵称的全部内容',
      confirmText: '取消搭子',
      confirmColor: '#dc2626',
      cancelText: '再等等',
      success: (res) => {
        if (res.confirm) this._cancelBuddy(venue)
      }
    })
  },

  /** 取消搭子：删除表格记录（内置数据则隐藏），并清空表单中该昵称的全部数据 */
  _cancelBuddy(venue) {
    if (!venue) return
    if (venue.userAdded) table.removeByName('buddy', venue.name)
    else this._hideVenue(venue.id)
    this._draft = null
    this._stopRecording()
    const point = { latitude: venue.latitude, longitude: venue.longitude }
    this.setData({
      // 表单重置为空白（昵称/性别/头像仍取自注册资料，其余已填内容全部清掉）
      form: this._makeForm('buddy', '', point, null),
      showForm: false,
      selected: null,
      showList: false
    })
    this._refreshList()
    wx.showToast({ title: '已取消搭子', icon: 'none' })
  },

  /** 隐藏内置示例数据里的某条（包内文件不可写，存 storage） */
  _hideVenue(id) {
    try {
      const map = this._venueHidden()
      map[id] = 1
      wx.setStorageSync(VENUE_HIDDEN_KEY, map)
    } catch (e) {
      /* 忽略存储失败 */
    }
  },

  _venueHidden() {
    return this._cachedStorage(VENUE_HIDDEN_KEY, '_hiddenCache')
  },

  /** 点附近搭子表单里自己的昵称：确认取消搭子 */
  onNameTap() {
    const form = this.data.form
    if (!form || form.category !== 'buddy') return
    const profile = this._readProfile()
    if (!profile || !profile.nickname) return
    if (String(form.name || '').trim() !== String(profile.nickname).trim()) return
    const venue = this._myBuddy()
    if (!venue) {
      wx.showToast({ title: '你还没有发布搭子', icon: 'none' })
      return
    }
    this._confirmCancelBuddy(venue)
  },
  /* ---------------- 地图点击：单击 / 双击 ---------------- */

  onMarkerTap(e) {
    const id = e.detail && e.detail.markerId != null ? e.detail.markerId : e.markerId
    // 点击标记后的短时间内，忽略地图区域的 tap（避免误关闭面板）
    this._markerGuardUntil = Date.now() + TAP_INTERVAL * 2

    if (this.data.showForm) return
    if (this.data.showMenu) {
      this.setData({ showMenu: false })
      return
    }
    // 选点模式：直接以该标记的位置作为新增位置
    if (this.data.pickMode) {
      const marker = this.data.markers.find((m) => m.id === id)
      if (marker) this._openAddForm({ latitude: marker.latitude, longitude: marker.longitude })
      return
    }
    if (id === ME_MARKER_ID) {
      // 点击当前位置图标：清除选点覆盖，重新回到真实定位位置
      this.meOverride = null
      this._centerOnUser(LOCATED_SCALE + 1)
      this._syncMarkers()
      return
    }
    if (id === DEST_MARKER_ID) {
      this._handleTap('dest', DEST_MARKER_ID, this.routeDest)
      return
    }
    const venue = this.data.list[id - 1]
    if (!venue) return
    // 点地图上自己发布的位置 logo：确认是否取消搭子
    const mine = this._myBuddy()
    if (mine && mine.id === venue.id) {
      this._confirmCancelBuddy(venue)
      return
    }
    this._handleTap('marker', venue.id, venue)
  },

  onMapTap(e) {
    // 双指捏放（缩放）后的补发 tap：只执行系统缩放，不作用于已选位置表单
    if (this._multiTouch) return
    // 二级列表表单打开时点地图：视为点表单外部 → 只关闭，不触发选点
    if (this.data.showLocSheet) {
      this.closeLocSheet()
      return
    }
    // 添加菜单失去焦点（点了地图别处）→ 自动关闭
    if (this.data.showMenu) {
      this.closeMenu()
      return
    }
    // 表单打开时单击地图：邀请搭子直接走地图选点（取建筑 / 单位名称）
    if (this.data.showForm) {
      if (this.data.form.category === 'buddy') {
        this.chooseLandmark()
      }
      return
    }
    // 长按刚触发过的那次抬手，不再当作点击
    if (Date.now() - (this._lastLongPressAt || 0) < 1000) return
    if (Date.now() < (this._markerGuardUntil || 0)) return
    const detail = e.detail || {}
    const point =
      detail.latitude != null
        ? { latitude: detail.latitude, longitude: detail.longitude }
        : { latitude: this.data.mapCenter.latitude, longitude: this.data.mapCenter.longitude }
    // 选点模式：单击只选中位置（显示定位图标），长按地图才打开添加表单
    if (this.data.pickMode) {
      // 当前位置图标更新到点按的位置
      this.meOverride = { latitude: point.latitude, longitude: point.longitude }
      this.setData({ pickPoint: point })
      // 地图快速定位到选中的点并放到最大比例
      this._focusOnPoint(point)
      return
    }
    // key 固定为 'map'：双击时地图可能缩放导致两次坐标不同，以第一次点击的坐标为准
    this._handleTap('map', 'map', point)
  },

  /**
   * 统一的单击/双击判定：
   * 单击 → 300ms 后执行单击逻辑；期间再次点击同一目标 → 双击逻辑
   */
  _handleTap(type, key, payload) {
    const now = Date.now()
    const last = this._lastTap

    if (last && last.type === type && last.key === key && now - last.time < TAP_INTERVAL * 2) {
      this._lastTap = null
      if (this._tapTimer) {
        clearTimeout(this._tapTimer)
        this._tapTimer = null
      }
      this._onDouble(type, this._lastPayload || payload)
      return
    }
    this._lastTap = { type, key, time: now }
    this._lastPayload = payload
    if (this._tapTimer) clearTimeout(this._tapTimer)
    this._tapTimer = setTimeout(() => {
      this._tapTimer = null
      this._onSingle(type, payload)
    }, TAP_INTERVAL)
  },

  _onSingle(type, payload) {
    if (type === 'marker') {
      this.openDetail(payload)
    } else if (type === 'map') {
      // 单击空白处：收起面板 / 路线
      this.closeAll()
    } else if (type === 'dest') {
      this.startNavigation()
    }
  },

  _onDouble(type, payload) {
    if (type === 'marker') {
      this.startRoute(payload)
    } else if (type === 'dest') {
      this.startNavigation()
    }
    // 双击地图不再弹出添加菜单（添加菜单改为长按空白处弹出）
  },

  /* ---------------- 详情面板（轮播图 / 视频） ---------------- */

  async openDetail(venue, asChild) {
    // 非从父详情进入：清空返回栈，避免残留的父详情被误恢复
    if (!asChild) this._parentDetail = null
    // 运行时记录（u- 前缀，云端有对应文档）：打开详情前先检查云端该记录是否仍有效
    // 无效（已被删除 / 标记历史 / 已过期）→ 提示并阻止打开；内置示例记录不查云端直接打开
    if (venue && venue.id && String(venue.id).indexOf('u-') === 0) {
      const valid = await cloudSync.checkRecordValid(venue.id, venue.category)
      if (!valid) {
        wx.showToast({
          title: venue.category === 'buddy' ? '这条找搭子记录已无效' : '该场地已不能正常使用',
          icon: 'none'
        })
        return
      }
    }
    this.selectedVenue = venue
    this.routeDest = null
    const isBuddy = venue.category === 'buddy'
    const hasVideo = !!(venue.video && venue.video.url)
    // 媒体区仅在确有图片 / 视频时显示：球场 / 场馆无媒体文件 → 不保留媒体播放区，直接显示其余内容
    const media = isBuddy ? (venue.media || []).filter((m) => m.url) : venue.media || []
    const hasMedia = media.length > 0 || hasVideo
    // 球场 / 场馆：详情页里的搭子列表（按约定时间先后，过期不计，只显示同城搭子）
    const now = Date.now()
    const selectedBuddies =
      venue.category !== 'buddy'
        ? VENUES.concat(table.allVenues())
            .filter((v) => v.category === 'buddy' && v.locId === venue.id)
            .filter((v) => !v.expireAt || v.expireAt > now)
            .filter((v) => this._sameCityBuddy(v))
            .sort((a, b) => (a.meetTs || a.createdAt || 0) - (b.meetTs || b.createdAt || 0))
        : []
    // 保留完整搭子对象：点击列表项打开搭子详情页用
    this._detailBuddies = selectedBuddies
    const buddyRows = selectedBuddies.map((v) => ({
      id: v.id,
      name: v.name,
      // 约定时间统一「2026-11-20 11:20」格式（旧记录按时间戳重排）
      meetAt: v.meetTs ? table.formatTime(v.meetTs) : v.meetAt || '时间未定'
    }))
    // 球场 / 场馆：「添加时间」一项由搭子列表替代
    const meta = (venue.meta || []).filter(
      (m) => !(venue.category !== 'buddy' && m.label === '添加时间')
    )
    // 搭子：传入的 venue 可能是列表行对象 —— _buildList 对本人发布的搭子把行 subtitle
    // 覆盖为约定位置文本（场馆名（地址）），该行又被 onBtDetail 等入口直接传进来。
    // 详情简介不能信任传入对象的 subtitle → 按 id 从原始记录重取（原始记录 subtitle = 简介）
    const rawBuddy = isBuddy ? table.allVenues().find((v) => v.id === venue.id) : null
    const buddySubtitle = rawBuddy ? rawBuddy.subtitle : venue.subtitle
    // 搭子：第三部分的约定信息（约定地点 / 约定时间 / 过期时间 / 添加时间 / 对搭子的期望）
    let buddyInfo = null
    if (isBuddy) {
      const locVenue = venue.locId
        ? VENUES.concat(table.allVenues()).find(
            (x) => x.id === venue.locId && x.category !== 'buddy'
          )
        : null
      // 是否为登录者本人发布的搭子（昵称与当前登录昵称一致）
      const curProfile = this._readProfile()
      const curNick = curProfile && curProfile.nickname ? String(curProfile.nickname).trim() : ''
      const mineBuddy = !!curNick && String(venue.name || '').trim() === curNick
      console.log('curprofile', curProfile)
      console.log('venu.subtitle', venue.subtitle)
      buddyInfo = {
        // 本人发布的搭子：底部「发送信息」按钮变为「不找了」（删除该条记录）
        mine: mineBuddy,
        // 头像：记录有头像 → 原图；没有 → 他人显示「神秘人」logo；
        // 本人发布的搭子（注册头像也没有）→ 留空，页面显示「我」字头像
        avatar: venue.avatar || (mineBuddy ? '' : '/assets/avatar-secret.png'),
        // 简介：未填写（table.js 兜底为「我添加的附近搭子」）→ 显示「这个人很懒…」占位，
        // 与列表 / 我的详情页口径一致；取原始记录 subtitle（列表行已被覆盖为位置文本）
        intro:
          buddySubtitle && buddySubtitle !== '我添加的附近搭子'
            ? buddySubtitle
            : '这个人很懒，什么都没写~',
        // 约定地点：选了球场 / 场馆 → 场馆名称（地址）；自定位置 → 保存的位置文字
        place: locVenue
          ? locVenue.name + (locVenue.address ? '（' + locVenue.address + '）' : '')
          : venue.address || '自定位置',
        // 约定时间统一「2026-11-20 11:20」格式（旧记录按时间戳重排）
        meetAt: venue.meetTs ? table.formatTime(venue.meetTs) : venue.meetAt || '时间未定',
        expireAt: venue.expireAt ? table.formatTime(venue.expireAt) : '长期有效',
        createdAt: venue.createdAtText || '',
        wish: venue.desc || '暂未填写',
        voice: venue.voice || '',
        voiceDuration: venue.voiceDuration || 0
      }
      console.log('buddyInfo', buddyInfo)
    }
    // 球场 / 场馆详情第二行：显示添加时的地图选点位置文本（venue.address），
    // 不再显示「昵称添加于时间」；搭子详情第二行 = 原始记录的简介（未填写 → 「这个人很懒…」，
    // 不再显示 table.js 兜底的「我添加的附近搭子」，也不会显示列表行覆盖成的位置文本）
    const detailSubtitle = isBuddy
      ? (buddySubtitle && buddySubtitle !== '我添加的附近搭子'
          ? buddySubtitle
          : '这个人很懒，什么都没有留下')
      : (venue.address && venue.address !== '未填写地址' ? venue.address : venue.subtitle || '')
      console.log('detailSubtitle', detailSubtitle)
    this.setData({
      selected: Object.assign({}, venue, { meta, media, hasMedia, buddyInfo, subtitle: detailSubtitle }),
      selectedBuddies: buddyRows,
      route: null,
      polyline: [],
      detailDimmed: false,
      showList: false,
      hint: '',
      // 有视频直接切到视频页自动播放
      showVideo: hasVideo,
      mediaIndex: 0
    })
    this._syncMarkers()
    // 自动播放搭子的视频（等 video 组件渲染完成）；语音留言改为第三部分提示播放
    if (hasVideo) {
      setTimeout(() => {
        const ctx = wx.createVideoContext('detailVideo', this)
        if (ctx && ctx.play) ctx.play()
      }, 320)
    }
    // 选中场地 / 搭子：地图快速定位到该点并放大（原来只调用 moveToLocation，没有缩放）
    this._focusOnPoint({ latitude: venue.latitude, longitude: venue.longitude })
  },

  /* ---------------- 搭子留言：发送 / 收件箱（本机多用户模拟收发） ---------------- */

  /** 读取全部留言（含已过期，读取后过滤） */
  _readMsgs() {
    try {
      const list = wx.getStorageSync(MSG_KEY)
      return Array.isArray(list) ? list.filter((m) => m && m.id) : []
    } catch (e) {
      return []
    }
  },

  /** 保存全部留言 */
  _saveMsgs(list) {
    try {
      wx.setStorageSync(MSG_KEY, list)
    } catch (e) {
      /* 忽略存储失败 */
    }
  },

  /** 清除已过期留言（有效期与搭子信息一致）；云端同步标记为无效（历史数据保留） */
  _purgeMsgs() {
    const now = Date.now()
    const removed = this._readMsgs().filter((m) => m.expireAt && m.expireAt <= now)
    if (!removed.length) return
    this._saveMsgs(this._readMsgs().filter((m) => !m.expireAt || m.expireAt > now))
    removed.forEach((m) => {
      if (m.id) cloudSync.markMsgInvalid(m.id)
    })
    cloudSync.syncAll().catch(() => {})
  },

  /** 删除搭子记录时级联处理关联留言（本地移除；云端标记无效，历史数据仅管理员可处理） */
  _deleteMsgsByBuddy(buddyId) {
    if (!buddyId) return
    const removed = this._readMsgs().filter((m) => m.buddyId === buddyId)
    const kept = this._readMsgs().filter((m) => m.buddyId !== buddyId)
    this._saveMsgs(kept)
    // 云端：全部改为标记无效（isHistory），失败的（他人留言）留在队列由管理员后续处理
    removed.forEach((m) => {
      cloudSync.markMsgInvalid(m.id)
    })
    cloudSync.syncAll().catch(() => {})
  },

  /** 检查收件箱：当前登录用户有未读且未过期的留言 → 弹出信息展示面板 */
  _checkInbox() {
    const profile = this._readProfile()
    const nick = profile && profile.nickname ? String(profile.nickname).trim() : ''
    if (!nick) return
    const now = Date.now()
    const all = this._readMsgs()
    const fresh = all.filter(
      (m) => m.toNick === nick && !m.seen && (!m.expireAt || m.expireAt > now)
    )
    if (!fresh.length) return
    // 标记已读：之后不再自动弹出
    this._saveMsgs(
      all.map((m) => (fresh.some((f) => f.id === m.id) ? Object.assign({}, m, { seen: true }) : m))
    )
    this.setData({
      showInbox: true,
      showMsgPanel: false,
      inboxMsgs: fresh
    })
  },

  /** 关闭收到的信息面板 */
  closeInbox() {
    this.setData({ showInbox: false, inboxMsgs: [] })
  },

  /** 收件箱图片预览 */
  previewMsgImage(e) {
    const url = e.currentTarget.dataset.url
    if (url) wx.previewImage({ current: url, urls: [url] })
  },

  /** 发送面板：预览附加的视频 */
  previewMsgVideo() {
    const url = this.data.msgVideo
    if (!url) return
    if (wx.previewMedia) {
      wx.previewMedia({ sources: [{ url, type: 'video' }] })
      return
    }
    wx.showToast({ title: '当前版本不支持预览', icon: 'none' })
  },

  /** 发送面板：播放已录语音 */
  msgPlayVoiceTap() {
    const src = this.data.msgVoice
    if (!src) return
    const audio = this._audio()
    audio.stop()
    audio.loop = false
    audio.src = src
    audio.play()
  },

  /** 收件箱语音播放（只播一遍） */
  playInboxVoice(e) {
    const url = e.currentTarget.dataset.url
    if (!url) return
    const audio = this._audio()
    audio.stop()
    audio.loop = false
    audio.src = url
    audio.play()
  },

  /** 搭子详情页「发送信息」：打开信息输入面板（上一级详情面板置灰、按钮禁用） */
  onDetailMessage() {
    const v = this.data.selected
    if (!v || !v.buddyInfo || this.data.detailDimmed) return
    this.setData({
      showMsgPanel: true,
      detailDimmed: true,
      msgTarget: v.name || '搭子',
      msgText: '',
      msgVoice: '',
      msgVoiceDuration: 0,
      msgImages: [],
      msgVideo: '',
      msgVideoThumb: ''
    })
    // 留言有效期与该搭子信息的有效期一致
    this._msgBuddyId = v.id
    this._msgExpireAt =
      Number(v.expireAt) || (v.meetTs ? v.meetTs + BUDDY_TTL : Date.now() + BUDDY_TTL)
  },

  /** 关闭发送信息面板 */
  closeMsgPanel() {
    this._stopRecording()
    this.setData({ showMsgPanel: false, detailDimmed: false })
  },

  /** 信息内容输入 */
  onMsgInput(e) {
    this.setData({ msgText: e.detail.value })
  },

  /** 单击「语音输入」：有语音 → 播放；没有 → 提示长按录音 */
  onMsgVoiceBtnTap() {
    if (this.data.recording) return
    if (this.data.msgVoice) {
      const audio = this._audio()
      audio.stop()
      audio.loop = false
      audio.src = this.data.msgVoice
      audio.play()
      return
    }
    if (this._voiceTipTimer) clearTimeout(this._voiceTipTimer)
    this.setData({ msgVoiceTip: true })
    this._voiceTipTimer = setTimeout(() => {
      this._voiceTipTimer = null
      this.setData({ msgVoiceTip: false })
    }, 1600)
  },

  /** 长按「语音输入」：开始录音（松开后保存） */
  msgStartVoice() {
    if (this.data.recording) return
    if (this._voiceTipTimer) {
      clearTimeout(this._voiceTipTimer)
      this._voiceTipTimer = null
    }
    if (this.data.msgVoiceTip) this.setData({ msgVoiceTip: false })
    if (this.data.msgVoice) this.setData({ msgVoice: '', msgVoiceDuration: 0 })
    this._recTarget = 'msg'
    this._recorder().start({ duration: 60000, format: 'mp3', sampleRate: 16000, numberOfChannels: 1 })
    this.setData({ recording: true })
  },

  /** 松开按钮：结束录音 */
  msgStopVoice() {
    if (!this.data.recording || this._recTarget !== 'msg') return
    this._recorder().stop()
  },

  /** 删除已录语音 */
  msgRemoveVoice() {
    this.setData({ msgVoice: '', msgVoiceDuration: 0 })
  },

  /** 「附加媒体」：选择照片 / 视频随信息发送 */
  msgChooseMedia() {
    const hasVideo = !!this.data.msgVideo
    const rest = 6 - (this.data.msgImages || []).length
    if (rest <= 0 && hasVideo) {
      wx.showToast({ title: '照片最多 6 张，可先删除再上传', icon: 'none' })
      return
    }
    wx.chooseMedia({
      count: Math.max(rest, hasVideo ? 0 : 1),
      mediaType: ['mix'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      maxDuration: 30,
      success: (res) => {
        const MAX_IMG = 40 * 1024 * 1024
        const files = res.tempFiles || []
        const ok = files.filter((f) => {
          if (!f) return false
          const isVideo = f.duration != null || !!f.thumbTempFilePath
          if (isVideo) return Number(f.duration) <= 30
          return !f.size || f.size <= MAX_IMG
        })
        if (!ok.length) return
        const images = (this.data.msgImages || []).slice()
        const patch = {}
        ok.forEach((f, i) => {
          const isVideo = f.duration != null || !!f.thumbTempFilePath
          if (isVideo) {
            patch.msgVideo = this._persistImage(f.tempFilePath, 'mv' + i)
            patch.msgVideoThumb = f.thumbTempFilePath
              ? this._persistImage(f.thumbTempFilePath, 'mvt' + i)
              : ''
          } else if (images.length < 6) {
            images.push(this._persistImage(f.tempFilePath, 'mi' + images.length))
          }
        })
        patch.msgImages = images
        this.setData(patch)
      }
    })
  },

  /** 删除附加照片 */
  msgRemoveImage(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const images = (this.data.msgImages || []).slice()
    if (idx < 0 || idx >= images.length) return
    images.splice(idx, 1)
    this.setData({ msgImages: images })
  },

  /** 删除附加视频 */
  msgRemoveVideo() {
    this.setData({ msgVideo: '', msgVideoThumb: '' })
  },

  /** 发送：写入留言表（收件人 = 搭子昵称，有效期 = 搭子有效期） */
  msgSend() {
    const text = String(this.data.msgText || '').trim()
    const hasMedia =
      (this.data.msgImages || []).length || this.data.msgVideo || this.data.msgVoice
    if (!text && !hasMedia) {
      wx.showToast({ title: '请输入信息或附加媒体', icon: 'none' })
      return
    }
    const profile = this._readProfile() || {}
    const now = Date.now()
    const msg = {
      id: 'msg-' + now,
      // 关联的搭子记录 id：删除搭子信息时留言随之删除
      buddyId: this._msgBuddyId || '',
      toNick: this.data.msgTarget,
      fromNick: String(profile.nickname || '').trim() || '游客',
      fromAvatar: profile.avatar || '',
      fromIntro: profile.intro || '',
      text,
      images: (this.data.msgImages || []).slice(),
      video: this.data.msgVideo || '',
      videoThumb: this.data.msgVideoThumb || '',
      voice: this.data.msgVoice || '',
      voiceDuration: this.data.msgVoiceDuration || 0,
      sentAt: now,
      sentText: table.formatTime(now),
      // 信息有效时间与搭子信息的有效时间一致
      expireAt: this._msgExpireAt || 0
    }
    const list = this._readMsgs()
    list.push(msg)
    this._saveMsgs(list)
    this._stopRecording()
    this.setData({ showMsgPanel: false, detailDimmed: false })
    wx.showToast({ title: '已发送给 ' + msg.toNick, icon: 'none' })
    // 刷新搭子列表：接收信息数量 logo 即时更新（含本人发送 → 闪烁）
    this._refreshList()
    // 留言（含媒体）同步到远端微信云服务器
    cloudSync.syncAll().catch(() => {})
  },

  /** 搭子详情页「不找了」：登录者本人的搭子，删除该条记录并关闭详情 */
  onDetailRemoveMine() {
    const v = this.data.selected
    if (!v || !v.buddyInfo || !v.buddyInfo.mine || this.data.detailDimmed) return
    if (table.removeById('buddy', v.id)) {
      // 删除搭子信息：与其关联的留言随之删除；云端记录一并删除
      this._deleteMsgsByBuddy(v.id)
      cloudSync.markRecordInvalid(v.id, 'buddy')
      cloudSync.syncAll().catch(() => {})
      this.closeAll()
      this._refreshList()
      this._syncMarkers()
      wx.showToast({ title: '已删除搭子', icon: 'none' })
    }
  },

  /** 停止详情里的语音 / 视频播放 */
  _stopDetailMedia() {
    if (this.audio) {
      try {
        this.audio.stop()
      } catch (e) {
        /* 忽略停止失败 */
      }
    }
  },

  /** 打开下一级页面前保存当前详情，供取消后返回 */
  _saveParentDetail() {
    const parent = this.data.selected
    if (!parent) return
    this._parentDetail = {
      selected: Object.assign({}, parent),
      buddies: (this._detailBuddies || []).slice()
    }
  },

  /** 存在父详情则恢复并返回 true；skipRedraw 用于避免地图标记重复重绘抖动 */
  _restoreParentDetail(skipRedraw) {
    const parent = this._parentDetail
    if (!parent) return false
    this._parentDetail = null
    this._detailBuddies = parent.buddies
    this.selectedVenue = parent.selected
    this.setData({
      selected: Object.assign({}, parent.selected),
      selectedBuddies: parent.buddies.map((v) => ({
        id: v.id,
        name: v.name,
        meetAt: v.meetTs ? table.formatTime(v.meetTs) : v.meetAt || '时间未定'
      })),
      showForm: false,
      showLocSheet: false,
      showMsgPanel: false,
      showList: false,
      route: null,
      polyline: [],
      showVideo: false,
      detailDimmed: false,
      hint: ''
    })
    if (!skipRedraw) this._syncMarkers()
    return true
  },

  closeAll() {
    if (!this.data.selected && !this.data.route && !this.data.showList) return
    // 从详情页进入的下一级页面：取消 / 关闭时回到父详情，而不是主地图
    if (this._restoreParentDetail()) return
    const fromDetail = !!this.data.selected
    this.selectedVenue = null
    this.routeDest = null
    // 关掉详情里的语音播放
    this._stopDetailMedia()
    // 二级表单关闭后回到上一级列表（附近搭子等菜单的列表页）
    this.setData({
      selected: null,
      route: null,
      polyline: [],
      showVideo: false,
      detailDimmed: false,
      showList: fromDetail,
      hint: fromDetail ? this._hintFor(this.data.cityName) : ''
    })
    // 从场地「N个搭子」简介列表进入详情：退出详情后恢复该简介列表状态
    if (this._peekRestore && this.data.showList) {
      this.setData({ buddyPeek: this._peekRestore })
    }
    this._peekRestore = null
    this._syncMarkers()
  },

  onSwiperChange(e) {
    this.setData({ mediaIndex: e.detail.current })
  },

  onMediaError(e) {
    const index = e.currentTarget.dataset.index
    if (index == null || !this.data.selected) return
    const patch = {}
    patch['selected.media[' + index + '].failed'] = true
    this.setData(patch)
  },

  showVideo() {
    const video = this.data.selected && this.data.selected.video
    if (!video) return
    if (!video.url) {
      wx.showToast({ title: '示例未配置视频地址，可在 data/venues.js 中配置', icon: 'none', duration: 2200 })
      return
    }
    this.setData({ showVideo: true })
    // 手动切到视频页也自动播放
    setTimeout(() => {
      const ctx = wx.createVideoContext('detailVideo', this)
      if (ctx && ctx.play) ctx.play()
    }, 320)
  },

  hideVideo() {
    this.setData({ showVideo: false })
  },

  /* ---------------- 路线规划 & 导航 ---------------- */

  startRoute(dest) {
    if (!dest) return
    this.selectedVenue = null
    this.setData({ showList: false, hint: '' })
    this.routeDest = {
      id: dest.id,
      name: dest.name,
      address: dest.address || '地图选点位置',
      latitude: dest.latitude,
      longitude: dest.longitude
    }
    this._applyRoute()
    this._syncMarkers()
    this._drawRouteLine()
    setTimeout(() => this._fitRoute(), 120)
  },

  _activeStart() {
    return (
      this.routeStart || {
        latitude: this.userLocation ? this.userLocation.latitude : CITY.latitude,
        longitude: this.userLocation ? this.userLocation.longitude : CITY.longitude,
        label: this.userLocation ? '我的位置' : CITY.name + '中心（未定位）'
      }
    )
  },

  _applyRoute() {
    const dest = this.routeDest
    if (!dest) return
    const start = this._activeStart()
    const meters = metersBetween(start, dest)
    const est = estimateTexts(meters)
    this.setData({
      route: {
        startLabel: start.label,
        destName: dest.name,
        destAddress: dest.address,
        distanceText: formatDistance(meters),
        walkText: est.walkText,
        bikeText: est.bikeText
      }
    })
  },

  _drawRouteLine() {
    const start = this._activeStart()
    const dest = this.routeDest
    if (!dest) return
    this.setData({
      polyline: [
        {
          points: [
            { latitude: start.latitude, longitude: start.longitude },
            { latitude: dest.latitude, longitude: dest.longitude }
          ],
          color: '#0ea5e9CC',
          width: 5,
          dottedLine: true,
          borderColor: '#ffffff',
          borderWidth: 2
        }
      ]
    })
  },

  /** 更换起点（默认为当前位置） */
  chooseStart() {
    const center = this._activeStart()
    wx.chooseLocation({
      latitude: center.latitude,
      longitude: center.longitude,
      success: (res) => {
        this.routeStart = {
          latitude: res.latitude,
          longitude: res.longitude,
          label: res.name || res.address || '自定义出发点'
        }
        this._applyRoute()
        this._syncMarkers()
        this._drawRouteLine()
        setTimeout(() => this._fitRoute(), 120)
      },
      fail: () => {
        // 用户取消选择
      }
    })
  },

  /** 恢复为当前位置作为起点 */
  resetStart() {
    this.routeStart = null
    this._applyRoute()
    this._syncMarkers()
    this._drawRouteLine()
    setTimeout(() => this._fitRoute(), 120)
  },

  /** 在微信内置地图中打开导航 */
  startNavigation() {
    const dest = this.routeDest
    if (!dest) return
    wx.openLocation({
      latitude: dest.latitude,
      longitude: dest.longitude,
      name: dest.name,
      address: dest.address,
      scale: 17,
      fail: () => {
        wx.showToast({ title: '无法打开内置地图', icon: 'none' })
      }
    })
  },

  cancelRoute() {
    this.routeDest = null
    this.setData({ route: null, polyline: [], detailDimmed: false })
    this._syncMarkers()
  },

  /** 点击详情面板中的按钮，从详情切换到路线（上一级详情面板置灰、按钮禁用） */
  routeFromDetail() {
    if (!this.data.selected || this.data.detailDimmed) return
    this.startRoute(this.data.selected)
    this.setData({ detailDimmed: true })
  },

  navigateFromDetail() {
    if (!this.data.selected || this.data.detailDimmed) return
    this.startRoute(this.data.selected)
    this.setData({ detailDimmed: true })
    setTimeout(() => this.startNavigation(), 60)
  }
})
/*
wx.request({
  url: 'https://apis.map.qq.com/ws/geocoder/v1/',
  data: {
    location: latitude + ',' + longitude,
    key: '5XJBZ-EHUCU-LLJVT-G3R5Q-VKVRF-U3FA2',
    get_poi: 1 // 返回附近 POI 列表
  },
  success: (res) => {
    const r = res.data.result
    // r.formatted_addresses.recommend → 推荐地址（如「锦江区红星路三段」）
    // r.address_component → 省/市/区/街道
    // r.pois → 附近 POI 数组 [{title, address, distance, location}, ...]
    //        取 pois[0].title 即该点最近的地标名称
  }
  fail: () => {
    // 返回默认数据
  }
})
*/