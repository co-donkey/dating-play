/**
 * 注册页：昵称 + 头像（内置男/女/神秘 logo 或自行上传）+ 个人简介
 * 保存到 storage 的 user_profile，供「等搭子来」描述页自动填充
 */
const PRESETS = [
  { key: 'male', label: '男', src: '/assets/avatar-male.png' },
  { key: 'female', label: '女', src: '/assets/avatar-female.png' },
  { key: 'secret', label: '神秘', src: '/assets/avatar-secret.png' }
]
const PROFILE_KEY = 'user_profile'
/** 本机注册过的全部用户（切换用户用） */
const USER_LIST_KEY = 'user_profiles'
/** 注册成功标记：主页面读到后直接进入地图 */
const REGISTER_ENTER_MAP_KEY = 'register_enter_map'
/** 昵称最少字符数 */
const NICK_MIN = 2
/** 昵称最多字符数 */
const NICK_MAX = 16
/** 常规电话号码：手机号（含 +86）/ 座机（含区号、可选分机） */
const PHONE_RE = /^(?:(?:\+?86[\s-]?)?1[3-9]\d{9}|0\d{2,3}[\s-]?\d{7,8}(?:[\s-]?\d{1,6})?)$/
const cloudSync = require('../../utils/cloud')

/** 欢迎页运动卡片带入注册页的项目色（与欢迎页图标底块一致） */
const SPORT_COLORS = {
  乒乓球: '#FF7A4D',
  羽毛球: '#5FB6FF',
  骑行: '#B7ED3F',
  郊游: '#FFC24D',
  跳舞: '#F472B6',
  游泳: '#4FE0C0',
  撸铁: '#FF6FA5',
  定制: '#C9FF4F'
}

Page({
  data: {
    presets: PRESETS,
    nickname: '',
    avatar: '/assets/avatar-secret.png',
    /** 是否为用户自选头像（WXML 不支持方法调用，用该标志控制「＋」与图片切换） */
    avatarCustom: false,
    gender: '',
    intro: '',
    contact: '',
    phone: '',
    wechat: '',
    phoneTip: '',
    isNew: true,
    nickTip: '',
    // 从欢迎页卡片进入时携带的项目（展示在页首横幅）
    sport: '',
    sportColor: '#C9FF4F',
    // 记住我：勾选后加入本机用户列表，便于欢迎页「切换用户」；默认勾选
    rememberMe: true
  },

  onLoad(options) {
    const sport = options && options.sport ? decodeURIComponent(options.sport) : ''
    if (sport) {
      this.setData({ sport, sportColor: SPORT_COLORS[sport] || '#C9FF4F' })
      wx.setNavigationBarTitle({ title: '约' + sport + ' · 注册' })
    }
  /*
    const profile = this._readProfile()
    // 游客身份进入注册：昵称留空（游客昵称不能作为注册昵称，避免提示「不能用游客开头」）
    if (profile && /^游客/.test((profile.nickname || '').trim())) {
      this.setData({
        nickname: '',
        avatar: profile.avatar || '',
        gender: profile.gender || '',
        intro: profile.intro || '',
        isNew: true,
        nickTip: ''
      })
      return
    }
    if (profile) {
      this.setData({
        nickname: profile.nickname || '',
        avatar: profile.avatar || '',
        gender: profile.gender || '',
        intro: profile.intro || '',
        isNew: true //false
      })
    }
    */
    const profile = this._readProfile()
    // 游客身份进入注册：昵称留空（游客昵称不能作为注册昵称，避免提示「不能用游客开头」）
    if (profile && /^游客/.test((profile.nickname || '').trim())) {
      const split = this._splitContact(profile.contact)
      const avatar = profile.avatar || '/assets/avatar-secret.png'
      this.setData({
        nickname: '',
        avatar,
        // 自选头像（非内置 /assets/avatar-* 路径）时显示图片而不是「＋」
        avatarCustom: avatar.indexOf('/assets/avatar-') !== 0,
        gender: profile.gender || '',
        intro: profile.intro || '',
        contact: profile.contact || '',
        phone: profile.phone || split.phone,
        wechat: profile.wechat || split.wechat,
        phoneTip: '',
        isNew: true,
        nickTip: ''
      })
      return
    }
  },

  _readProfile() {
    try {
      const p = wx.getStorageSync(PROFILE_KEY)
      return p && p.nickname ? p : null
    } catch (e) {
      return null
    }
  },

  onNick(e) {
    const nickname = e.detail.value || ''
    this.setData({ nickname, nickTip: this._checkNick(nickname) })
  },

  /** 本机已注册用户列表 */
  _userList() {
    let list = []
    try {
      list = wx.getStorageSync(USER_LIST_KEY) || []
    } catch (e) {
      list = []
    }
    return Array.isArray(list) ? list : []
  },

  /**
   * 昵称校验：2–16 个字符、不能包含转义字符、不能用「游客」开头、且不能被本机其他用户占用
   * 返回空串表示通过，否则返回提示文案
   */
  _checkNick(nickname) {
    const nick = (nickname || '').trim()
    if (!nick) return ''
    if (nick.length < NICK_MIN) return '昵称至少 ' + NICK_MIN + ' 个字符'
    if (nick.length > NICK_MAX) return '昵称最多 ' + NICK_MAX + ' 个字符'
    // 转义字符：反斜杠与控制字符（\n \t \r 等）一律不允许
    if (/[\u0000-\u001f\u007f\\]/.test(nick)) return '昵称不能包含转义字符'
    // 「游客」开头是游客身份专用前缀，注册用户不可使用
    if (/^游客/.test(nick)) return '昵称不能以「游客」开头'
    // 与管理员昵称相同（忽略大小写）→ 不允许使用
    if (this._isAdminName(nick)) return '该名称不能使用'
    const mine = this.data.isNew ? '' : (this._readProfile() || {}).nickname || ''
    const taken = this._userList().some(
      (u) => u && (u.nickname || '').trim() === nick && (u.nickname || '').trim() !== mine.trim()
    )
    return taken ? '该昵称已被用，请重新输入' : ''
  },

  onIntro(e) {
    this.setData({ intro: e.detail.value })
  },

  /** 旧 contact 文本拆分为电话 / 微信，兼容历史资料 */
  _splitContact(contact) {
    const raw = String(contact || '').trim()
    if (!raw) return { phone: '', wechat: '' }
    const m = raw.match(/(?:(?:\+?86[\s-]?)?1[3-9]\d{9}|0\d{2,3}[\s-]?\d{7,8}(?:[\s-]?\d{1,6})?)/)
    if (m) {
      const phone = m[0]
      const wechat = raw
        .replace(phone, '')
        .replace(/(电话|微信)\s*[:：]?/g, '')
        .replace(/^[\s,，;；]+|[\s,，;；]+$/g, '')
        .trim()
      return { phone, wechat }
    }
    return { phone: '', wechat: raw.replace(/^微信\s*[:：]?/, '').trim() }
  },

  /** 电话格式校验：空值视为选填，非空必须匹配常规号码规则 */
  _checkPhone(phone) {
    const value = String(phone || '').trim()
    if (!value) return ''
    return PHONE_RE.test(value) ? '' : '电话格式不正确，请输入手机号或座机号码'
  },

  /** 合并联系方式，供登录框 / 我的详情页统一显示 */
  _joinContact(phone, wechat) {
    const parts = []
    if (String(phone || '').trim()) parts.push('电话：' + String(phone).trim())
    if (String(wechat || '').trim()) parts.push('微信：' + String(wechat).trim())
    return parts.join('  ')
  },

  onPhone(e) {
    const phone = e.detail.value || ''
    this.setData({
      phone,
      phoneTip: this._checkPhone(phone),
      contact: this._joinContact(phone, this.data.wechat)
    })
  },

  onWechat(e) {
    const wechat = e.detail.value || ''
    this.setData({
      wechat,
      contact: this._joinContact(this.data.phone, wechat)
    })
  },

  onContact(e) {
    const contact = e.detail.value || ''
    const split = this._splitContact(contact)
    this.setData({
      contact,
      phone: split.phone,
      wechat: split.wechat,
      phoneTip: this._checkPhone(split.phone)
    })
  },

  /** 选择内置头像（男 / 女 / 神秘），同时决定地图人物 logo 的性别 */
  selectPreset(e) {
    const key = e.currentTarget.dataset.key || ''
    const preset = PRESETS.find((p) => p.key === key)
    if (!preset) return
    this.setData({ avatar: preset.src, avatarCustom: false, gender: key === 'secret' ? '' : key })
  },

  /** 上传自己的头像图片（性别沿用当前选择，默认保密 → 黑色人物轮廓） */
  chooseAvatar() {
    const apply = (tempFilePath) => {
      if (!tempFilePath) return
      // avatarCustom：WXML 里不能用 indexOf 等方法调用，用标志位控制头像区显示图片
      this.setData({ avatar: this._persist(tempFilePath), avatarCustom: true })
    }
    const onFail = () => {
      wx.showToast({ title: '选择图片失败，请重试', icon: 'none' })
    }
    // 首选 chooseImage（真机稳定性最好），不可用再回退 chooseMedia
    if (typeof wx.chooseImage === 'function') {
      wx.chooseImage({
        count: 1,
        sizeType: ['compressed'],
        sourceType: ['album', 'camera'],
        success: (res) => apply((res.tempFilePaths || [])[0]),
        fail: onFail
      })
    } else if (typeof wx.chooseMedia === 'function') {
      wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sourceType: ['album', 'camera'],
        sizeType: ['compressed'],
        success: (res) => apply(((res.tempFiles || [])[0] || {}).tempFilePath),
        fail: onFail
      })
    }
  },

  /** 保存到用户目录，保证下次启动仍能显示 */
  _persist(tempFilePath) {
    if (!tempFilePath) return tempFilePath
    try {
      const fs = wx.getFileSystemManager()
      const ext = (String(tempFilePath).split('.').pop() || 'jpg').toLowerCase()
      const target = wx.env.USER_DATA_PATH + '/avatar-' + Date.now() + '.' + ext
      // 新版推荐 copyFileSync，旧版 saveFileSync；都不可用则退回临时路径
      if (typeof fs.copyFileSync === 'function') fs.copyFileSync(tempFilePath, target)
      else fs.saveFileSync(tempFilePath, target)
      return target
    } catch (err) {
      console.warn('[register] 头像保存到本地失败，退回临时路径:', err)
      return tempFilePath
    }
  },

  /** 是否与管理员昵称相同（忽略大小写） */
  _isAdminName(nick) {
    return String(nick || '').trim().toLowerCase() === 'admin'
  },

  onRememberChange(e) {
    this.setData({ rememberMe: !!e.detail.value })
  },

  save() {
    const nickname = (this.data.nickname || '').trim()
    if (!nickname) {
      wx.showToast({ title: '请填写昵称', icon: 'none' })
      return
    }
    // 昵称唯一且至少 4 个字符；与管理员同名直接拦截
    const tip = this._checkNick(nickname)
    if (tip) {
      this.setData({ nickTip: tip })
      wx.showToast({ title: tip, icon: 'none' })
      return
    }
    const phone = (this.data.phone || '').trim()
    const phoneTip = this._checkPhone(phone)
    if (phoneTip) {
      this.setData({ phoneTip })
      wx.showToast({ title: phoneTip, icon: 'none' })
      return
    }
    const wechat = (this.data.wechat || '').trim()
    const profile = {
      nickname,
      avatar: this.data.avatar || '/assets/avatar-secret.png',
      gender: this.data.gender || '',
      intro: (this.data.intro || '').trim(),
      phone,
      wechat,
      contact: this._joinContact(phone, wechat),
      updatedAt: Date.now()
    }
    this._doSave(profile)
  },

  /** 校验通过后的实际保存：写入当前登录用户与用户列表 */
  _doSave(profile) {
    const nickname = profile.nickname
    // 当前登录用户
    wx.setStorageSync(PROFILE_KEY, profile)
    // 本机用户列表：昵称相同的覆盖，不同的追加（供欢迎页「切换用户」）
    let list = []
    try {
      list = wx.getStorageSync(USER_LIST_KEY) || []
    } catch (e) {
      list = []
    }
    if (!Array.isArray(list)) list = []
    const idx = list.findIndex((u) => u && u.nickname === nickname)
    // 保留首次注册时间：已有用户沿用原 createdAt，新注册写入当前时间
    if (!profile.createdAt) {
      profile.createdAt = (idx >= 0 && list[idx] && list[idx].createdAt) || Date.now()
    }
    if (this.data.rememberMe) {
      // 记住我：加入 / 更新本机用户列表，欢迎页可切换用户
      if (idx >= 0) list[idx] = profile
      else list.push(profile)
    } else if (idx >= 0) {
      // 不记住：移除本机记录，当前会话仍可直接进入主程序
      list.splice(idx, 1)
    }
    wx.setStorageSync(USER_LIST_KEY, list)
    // 注册 / 资料更新：云端 user 表同步创建 / 更新账号文档（type = 'account'，
    // 文档 id 按昵称确定）。保证用户自助注销时有写权限（文档为本人创建）可标记历史
    cloudSync.pushUserAccount(profile)
    // 注册成功：通知主页面返回后直接进入地图
    try {
      wx.setStorageSync(REGISTER_ENTER_MAP_KEY, true)
    } catch (e) {
      /* 忽略存储失败 */
    }
    wx.showToast({ title: this.data.isNew ? '注册成功' : '资料已更新', icon: 'success' })
    setTimeout(() => wx.navigateBack(), 500)
  }
})
