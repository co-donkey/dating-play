// app.js
/** 云开发数据层：搭子信息 / 留言 / 媒体远端存储与同步 */
const cloudSync = require('./utils/cloud')
/** 首次启动本地缓存：下载解压 god.zip / hot.zip 并生成场馆搭子数据 */
const zipData = require('./utils/zipData')
/** 云端城市列表：首次下载 83city.json 并缓存，后续启动直接使用本地缓存 */
const cityCatalog = require('./utils/cityCatalog')

/** 注册资料 / 本机用户列表缓存 key（与 pages/index、pages/register 保持一致） */
const PROFILE_KEY = 'user_profile'
const USER_LIST_KEY = 'user_profiles'
/** 搭子表格缓存 key（与 data/table-buddy.js 的 storageKey 一致） */
const BUDDY_TABLE_KEY = 'table_buddy'

/** 游客数据保留时长（ms）：退出后 2 小时内保留，超过才清理 */
const GUEST_TTL = 2 * 60 * 60 * 1000

/** 是否为游客账号：标记了 guest，或昵称以「游客」开头 */
function isGuestProfile(p) {
  if (!p) return false
  if (p.guest === true) return true
  return String(p.nickname || '').trim().indexOf('游客') === 0
}

function readStorage(key, fallback) {
  try {
    return wx.getStorageSync(key)
  } catch (e) {
    return fallback
  }
}

function writeStorage(key, value) {
  try {
    wx.setStorageSync(key, value)
  } catch (e) {
    /* 忽略存储失败 */
  }
}

/** 游客是否已超过保留期：以退出时间戳（无则用注册/更新时间）计算 */
function guestExpired(u, now) {
  const t = Number(u.exitedAt) || Number(u.updatedAt) || 0
  return !t || now - t >= GUEST_TTL
}

/**
 * 退到后台 / 退出时给游客打退出时间戳：
 * 之后 2 小时内冷启动不清游客数据（资料、昵称、发布的搭子都保留）
 */
function stampGuestExit() {
  const now = Date.now()
  const profile = readStorage(PROFILE_KEY, null)
  if (isGuestProfile(profile)) {
    profile.exitedAt = now
    writeStorage(PROFILE_KEY, profile)
  }
  const list = readStorage(USER_LIST_KEY, [])
  if (Array.isArray(list) && list.length) {
    let changed = false
    list.forEach((u) => {
      if (isGuestProfile(u)) {
        u.exitedAt = now
        changed = true
      }
    })
    if (changed) writeStorage(USER_LIST_KEY, list)
  }
}

/**
 * 冷启动清理超过保留期（2 小时）的游客数据：
 * 删除过期游客的注册资料、本机用户列表里的账号及其发布的搭子记录；
 * 未过期（退出后 2 小时内）的游客数据全部保留，注册用户的数据不受影响
 */
function clearExpiredGuests() {
  const now = Date.now()
  const expiredNames = {}

  // 当前登录的游客：过期才删
  const profile = readStorage(PROFILE_KEY, null)
  if (isGuestProfile(profile)) {
    const nick = String(profile.nickname || '').trim()
    if (guestExpired(profile, now)) {
      if (nick) expiredNames[nick] = true
      try {
        wx.removeStorageSync(PROFILE_KEY)
      } catch (e) {
        /* 忽略存储失败 */
      }
    }
  }

  // 本机用户列表：只去掉已过期的游客账号
  const list = readStorage(USER_LIST_KEY, [])
  if (Array.isArray(list) && list.length) {
    const kept = list.filter((u) => {
      if (!isGuestProfile(u)) return true
      const nick = String((u && u.nickname) || '').trim()
      if (guestExpired(u, now)) {
        if (nick) expiredNames[nick] = true
        return false
      }
      return true
    })
    if (kept.length !== list.length) writeStorage(USER_LIST_KEY, kept)
  }

  // 过期游客发布的搭子记录（未过期游客的记录保留）
  const names = Object.keys(expiredNames)
  if (!names.length) return
  const rows = readStorage(BUDDY_TABLE_KEY, [])
  if (!Array.isArray(rows) || !rows.length) return
  const keptRows = rows.filter((r) => !r || names.indexOf(String(r.name || '').trim()) === -1)
  if (keptRows.length !== rows.length) writeStorage(BUDDY_TABLE_KEY, keptRows)
}

App({
  onLaunch() {
    // 城市列表：已有本地缓存立即生效；没有则在云开发初始化后异步下载 83city.json
    cityCatalog.applyCached()
    // 游客数据在退出后保留 2 小时：冷启动只清理超过保留期的游客
    clearExpiredGuests()
    // 初始化微信云开发（环境 ID 见 utils/cloud.js），并把本地数据同步到远端：
    // 推送本地新增的搭子 / 留言 / 媒体 → 拉取云端记录合并（远端微信服务器为数据主库）
    if (cloudSync.init()) {
      // 延后到首帧之后再异步下载解压 god.zip / hot.zip（热搭子生成已改为分批异步）并同步云端，
      // 避免启动阶段同步占用主线程造成卡顿
      setTimeout(() => {
        // 首次启动下载云端城市列表（缓存存在时 ensure 会直接返回，不再下载）
        cityCatalog.ensure().then((cities) => {
          if (!cities || !cities.length) return
          try {
            const pages = getCurrentPages()
            const page = pages && pages.length ? pages[pages.length - 1] : null
            if (page && typeof page._refreshCityList === 'function') page._refreshCityList()
          } catch (e) { /* 忽略 */ }
        }).catch(() => {})
        zipData
          .ensure()
          .catch(() => {})
          .then(() => {
            setTimeout(() => {
              cloudSync.syncAll().catch(() => {})
            }, 0)
          })
          .catch(() => {})
      }, 0)
    }
  },
  onHide() {
    // 退到后台 / 退出：记录退出时刻，作为 2 小时保留期的起点
    stampGuestExit()
    // 登录用户本次会话补记退出时间到云端 user 表
    cloudSync.userLogout().catch(() => {})
  }
})
