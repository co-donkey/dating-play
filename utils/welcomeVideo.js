/**
 * 启动媒体：
 * - welcome 视频：小程序启动时在最上层播放，播完自动关闭进入小程序；
 * - cover 封面：原欢迎页背景视频/图片（支持图片或视频）；
 * - cover 视频文件与 welcome 视频文件缺一时，自动用另一个替代；
 * - 两者都没有时 welcome 不播放，cover 使用系统默认欢迎页。
 *
 * 本地缓存：
 * - welcome 缓存到 USER_DATA_PATH/welcome.mp4
 * - cover 缓存到 USER_DATA_PATH/cover.<ext>（图片或视频，元信息存 storage）
 */
const backupInfo = require('./backupInfo')

const WELCOME_LOCAL_NAME = 'welcome.mp4'
const BACKUP_INFO_KEY = 'god_hot_backup_info'
const VIDEO_FILEID_KEY = 'welcome_video_fileid'
const COVER_META_KEY = 'cover_media_meta'
/** 云端存储里 welcome.mp4 的候选路径（按优先级） */
const WELCOME_PATHS = ['backup/welcome.mp4', 'welcome.mp4', 'data/welcome.mp4', 'static/welcome.mp4', 'default/welcome.mp4']
/** 按城市后缀的候选路径（backup/<文件名>_<城市>.<ext>，平铺；无城市段返回空） */
function cityScopedPaths(city, names) {
  const seg = String(city || '').trim()
  if (!seg) return []
  return names.map((n) => {
    const dot = n.lastIndexOf('.')
    if (dot > 0) return 'backup/' + n.slice(0, dot) + '_' + seg + n.slice(dot)
    return 'backup/' + n + '_' + seg
  })
}
/** 云端存储里 cover 的候选路径（视频 + 图片） */
const COVER_PATHS = [
  'backup/cover.mp4',
  'backup/cover.mov',
  'backup/cover.jpg',
  'backup/cover.jpeg',
  'backup/cover.png',
  'backup/cover.webp',
  'cover.mp4',
  'cover.jpg',
  'cover.png',
  'data/cover.mp4',
  'data/cover.jpg',
  'static/cover.mp4',
  'static/cover.jpg',
  'default/cover.mp4',
  'default/cover.mov',
  'default/cover.m4v',
  'default/cover.avi',
  'default/cover.webm',
  'default/cover.jpg',
  'default/cover.jpeg',
  'default/cover.png',
  'default/cover.webp',
  'default/cover.gif',
  'default/cover.bmp'
]

function readStorage(key, fallback) {
  try {
    const v = wx.getStorageSync(key)
    if (v === '' || v === undefined || v === null) return fallback
    return v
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

function removeStorage(key) {
  try {
    wx.removeStorageSync(key)
  } catch (e) {
    /* 忽略存储失败 */
  }
}

function userBase() {
  return (wx.env && wx.env.USER_DATA_PATH ? wx.env.USER_DATA_PATH : '') || ''
}

function citySlug() {
  try {
    return String(currentCityName() || '').trim() || 'city'
  } catch (e) {
    return 'city'
  }
}

function videoFileIdKey() {
  return VIDEO_FILEID_KEY + '_' + citySlug()
}

function coverMetaKey() {
  return COVER_META_KEY + '_' + citySlug()
}

/** 本地缓存的欢迎视频同步标志（对应云端 welcomeUpdatedAt） */
function welcomeSyncKey() {
  return 'welcome_sync_' + citySlug()
}

function localPath() {
  const base = userBase()
  return base ? base + '/welcome_' + citySlug() + '.mp4' : ''
}

function coverMeta() {
  const m = readStorage(coverMetaKey(), null)
  return m && typeof m === 'object' ? m : null
}

function coverLocalPath(meta) {
  const m = meta || coverMeta()
  if (!m || !m.ext) return ''
  const base = userBase()
  return base ? base + '/cover_' + citySlug() + '.' + String(m.ext).replace(/^\./, '') : ''
}

function fileExists(path) {
  if (!path) return false
  try {
    const fs = wx.getFileSystemManager()
    if (!fs || typeof fs.accessSync !== 'function') return false
    fs.accessSync(path)
    if (typeof fs.statSync === 'function') {
      const stat = fs.statSync(path)
      if (stat && stat.size !== undefined && Number(stat.size) <= 0) return false
    }
    return true
  } catch (e) {
    return false
  }
}

function isVideoExt(ext) {
  return /^(mp4|mov|m4v|avi|webm|mkv)$/i.test(String(ext || '').replace(/^\./, ''))
}

function extOf(path) {
  const m = String(path || '').match(/\.([a-zA-Z0-9]+)(?:\?.*)?$/)
  return m && m[1] ? m[1].toLowerCase() : ''
}

function filePrefixFromFileID(fileID) {
  const s = String(fileID || '')
  const start = s.indexOf('cloud://') === 0 ? 8 : 0
  const slash = s.indexOf('/', start)
  return slash > 0 ? s.slice(0, slash + 1) : ''
}

/** 组装 welcome.mp4 的云端 fileID 候选列表 */
function buildCandidates(info) {
  const out = []
  const add = (id) => {
    const s = String(id || '').trim()
    if (s && out.indexOf(s) < 0) out.push(s)
  }
  // 上次成功解析到的 fileID 优先
  add(readStorage(videoFileIdKey(), ''))
  if (info) {
    add(info.welcomeFileID)
    const root = info.root || filePrefixFromFileID(info.welcomeFileID) || filePrefixFromFileID(info.coverFileID)
    if (root) {
      if (info.welcomeCloudPath) add(root + String(info.welcomeCloudPath).replace(/^\/+/, ''))
      cityScopedPaths(currentCityName(), ['welcome.mp4']).forEach((p) => add(root + p))
      WELCOME_PATHS.forEach((p) => add(root + p))
    }
  }
  return out
}

/** 组装 cover 的云端 fileID 候选列表 */
function buildCoverCandidates(info) {
  const out = []
  const add = (id) => {
    const s = String(id || '').trim()
    if (s && out.indexOf(s) < 0) out.push(s)
  }
  if (info) {
    add(info.coverFileID)
    const root = info.root || filePrefixFromFileID(info.coverFileID) || filePrefixFromFileID(info.welcomeFileID)
    if (root) {
      if (info.coverCloudPath) add(root + String(info.coverCloudPath).replace(/^\/+/, ''))
      cityScopedPaths(currentCityName(), ['cover.mp4', 'cover.mov', 'cover.jpg', 'cover.jpeg', 'cover.png', 'cover.webp']).forEach((p) => add(root + p))
      COVER_PATHS.forEach((p) => add(root + p))
    }
  }
  return out
}

function currentCityName() {
  try {
    return String(wx.getStorageSync('start_city') || '').trim() || '北京'
  } catch (e) {
    return '北京'
  }
}

async function getBackupInfo() {
  const city = currentCityName()
  const cached = readStorage(BACKUP_INFO_KEY, null)
  if (
    cached &&
    cached._city === city &&
    (cached.root || cached.welcomeFileID)
  ) {
    return cached
  }
  if (backupInfo && backupInfo.getBackupInfo) {
    try {
      return await backupInfo.getBackupInfo(city)
    } catch (e) {
      /* 忽略：退回本地缓存 */
    }
  }
  return cached
}

/** 从候选 fileID 列表中换取第一个可用的临时播放地址 */
function resolveFirstCandidate(candidates) {
  if (!candidates || !candidates.length) return Promise.resolve(null)
  return new Promise((resolve) => {
    if (!wx.cloud || typeof wx.cloud.getTempFileURL !== 'function') {
      resolve(null)
      return
    }
    wx.cloud.getTempFileURL({
      fileList: candidates,
      success: (res) => {
        const list = (res && res.fileList) || []
        for (let i = 0; i < list.length; i++) {
          const item = list[i] || {}
          const url = item.tempFileURL
          if (url && (item.status === 0 || item.status === undefined)) {
            const fileID = item.fileID || candidates[i]
            resolve({ fileID, url })
            return
          }
        }
        resolve(null)
      },
      fail: () => resolve(null)
    })
  })
}

/** 一次性换取 welcome 候选列表的临时播放地址，返回第一个可用的 fileID + HTTPS 地址 */
function resolveRemoteVideo() {
  return getBackupInfo()
    .then((info) => {
      const directUrl = info && String(info.welcomeUrl || '').trim()
      if (directUrl && /^https?:\/\//i.test(directUrl)) {
        return { fileID: '', url: directUrl, type: 'video', syncAt: String((info && info.welcomeUpdatedAt) || '') }
      }
      return resolveFirstCandidate(buildCandidates(info)).then((found) => {
        if (!found) return null
        writeStorage(videoFileIdKey(), found.fileID)
        return { fileID: found.fileID, url: found.url, type: 'video', syncAt: String((info && info.welcomeUpdatedAt) || '') }
      })
    })
    .catch(() => null)
}

/** 解析 cover（图片或视频）的云端临时地址 */
function resolveCoverRemote() {
  return getBackupInfo()
    .then((info) => {
      const directUrl = info && String(info.coverUrl || '').trim()
      if (directUrl && /^https?:\/\//i.test(directUrl)) {
        const type = String((info && info.coverType) || '') === 'video' || isVideoExt(extOf(directUrl)) ? 'video' : 'image'
        return { fileID: '', url: directUrl, type, syncAt: String((info && info.coverUpdatedAt) || '') }
      }
      return resolveFirstCandidate(buildCoverCandidates(info)).then((found) => {
        if (!found) return null
        let type = String((info && info.coverType) || '').trim()
        if (type !== 'video' && type !== 'image') {
          const cloudPath = String((info && info.coverCloudPath) || '')
          const ext = extOf(found.fileID) || extOf(cloudPath) || extOf(found.url)
          type = isVideoExt(ext) ? 'video' : 'image'
        }
        return { fileID: found.fileID, url: found.url, type, syncAt: String((info && info.coverUpdatedAt) || '') }
      })
    })
    .catch(() => null)
}

/** 把临时文件保存到指定本地文件名（覆盖保存） */
function saveTempToLocal(tempFilePath, targetName) {
  return new Promise((resolve) => {
    const base = userBase()
    if (!base || !tempFilePath || !targetName) {
      resolve('')
      return
    }
    const target = base + '/' + targetName
    try {
      const fs = wx.getFileSystemManager()
      if (!fs) {
        resolve('')
        return
      }
      const finish = () => resolve(fileExists(target) ? target : '')
      const fallbackSave = () => {
        try {
          if (typeof fs.saveFile === 'function') {
            fs.saveFile({
              tempFilePath,
              filePath: target,
              success: finish,
              fail: () => resolve('')
            })
          } else {
            resolve('')
          }
        } catch (e) {
          resolve('')
        }
      }
      if (typeof fs.copyFile === 'function') {
        fs.copyFile({
          srcPath: tempFilePath,
          destPath: target,
          success: finish,
          fail: fallbackSave
        })
      } else {
        fallbackSave()
      }
    } catch (e) {
      resolve('')
    }
  })
}

/** 把下载后的临时文件保存到本地持久路径（USER_DATA_PATH/welcome.mp4） */
function saveToLocal(tempFilePath) {
  const base = userBase()
  const name = base ? 'welcome_' + citySlug() + '.mp4' : WELCOME_LOCAL_NAME
  return saveTempToLocal(tempFilePath, name)
}

function downloadCloudFile(fileID) {
  return new Promise((resolve) => {
    if (!fileID || !wx.cloud || typeof wx.cloud.downloadFile !== 'function') {
      resolve('')
      return
    }
    wx.cloud.downloadFile({
      fileID,
      success: (res) => {
        const temp = res && (res.tempFilePath || res.tempFileURL)
        resolve(temp || '')
      },
      fail: () => resolve('')
    })
  })
}

function downloadHttpFile(url) {
  return new Promise((resolve) => {
    if (!url || typeof wx.downloadFile !== 'function') {
      resolve('')
      return
    }
    wx.downloadFile({
      url,
      success: (res) => {
        if (!res || res.statusCode !== 200 || !res.tempFilePath) {
          resolve('')
          return
        }
        resolve(res.tempFilePath)
      },
      fail: () => resolve('')
    })
  })
}

/** 后台下载 welcome.mp4 并保存到本地（下次启动直接播放） */
function downloadToLocal(fileID) {
  return downloadCloudFile(fileID).then((temp) => (temp ? saveToLocal(temp) : ''))
}

/** 直接 URL 下载 welcome.mp4 并保存到本地 */
function downloadUrlToLocal(url) {
  return downloadHttpFile(url).then((temp) => (temp ? saveToLocal(temp) : ''))
}

/** 后台缓存媒体到本地：kind = 'welcome' | 'cover' */
function cacheMedia(kind, media) {
  if (!media || !media.url || media.local || media.substituted) return Promise.resolve('')
  const fileID = media.fileID || ''
  const url = media.url
  const fetchTemp = fileID ? downloadCloudFile(fileID) : downloadHttpFile(url)
  return fetchTemp.then(async (temp) => {
    if (!temp) return ''
    if (kind === 'cover') {
      const ext = extOf(fileID) || extOf(media.cloudPath) || extOf(url) || (media.type === 'video' ? 'mp4' : 'jpg')
      const saved = await saveTempToLocal(temp, 'cover_' + citySlug() + '.' + ext)
      if (saved) {
        writeStorage(coverMetaKey(), {
          type: media.type || (isVideoExt(ext) ? 'video' : 'image'),
          ext,
          fileID,
          syncAt: String(media.syncAt || '')
        })
      }
      return saved
    }
    const saved = await saveToLocal(temp)
    if (saved) {
      if (fileID) writeStorage(videoFileIdKey(), fileID)
      writeStorage(welcomeSyncKey(), String(media.syncAt || ''))
    }
    return saved
  })
}

/** 启动时解析 cover / welcome：本地缓存 + 同步标志（云端 updatedAt）判断，无更新则复用本地缓存 */
function resolveStartupMedia() {
  const localCoverMeta = coverMeta()
  const localCoverPath = coverLocalPath(localCoverMeta)
  const coverLocal =
    localCoverMeta && localCoverPath && fileExists(localCoverPath)
      ? {
          type: localCoverMeta.type || (isVideoExt(localCoverMeta.ext) ? 'video' : 'image'),
          fileID: localCoverMeta.fileID || '',
          url: localCoverPath,
          local: true
        }
      : null
  const welcomeLocalPath = localPath()
  const welcomeLocal = fileExists(welcomeLocalPath)
    ? {
        type: 'video',
        fileID: readStorage(videoFileIdKey(), ''),
        url: welcomeLocalPath,
        local: true
      }
    : null

  // 直读云端备份信息拿同步标志（轻量）：本地缓存 syncAt 与云端 updatedAt 一致才复用本地，
  // 否则重新拉云端并后台缓存，避免每次启动都下载大文件
  return backupInfo
    .getBackupInfo()
    .then((info) => {
      // 欢迎视频开关关闭（welcomeVideoOn=false）：不解析 / 不播放欢迎视频，包括默认欢迎视频
      const videoOff = !!(info && info.welcomeVideoOn === false)
      const coverSyncAt = String((info && info.coverUpdatedAt) || '')
      const welcomeSyncAt = String((info && info.welcomeUpdatedAt) || '')
      const coverFresh = !!(coverLocal && coverSyncAt && String(localCoverMeta.syncAt || '') === coverSyncAt)
      const welcomeFresh = !videoOff && !!(welcomeLocal && welcomeSyncAt && String(readStorage(welcomeSyncKey(), '') || '') === welcomeSyncAt)

      return Promise.all([
        coverFresh ? Promise.resolve(coverLocal) : resolveCoverRemote(),
        videoOff ? Promise.resolve(null) : (welcomeFresh ? Promise.resolve(welcomeLocal) : resolveRemoteVideo())
      ]).then(([coverRemote, welcomeRemote]) => {
        let cover = coverFresh ? coverLocal : coverRemote || null
        let welcome = videoOff ? null : (welcomeFresh ? welcomeLocal : welcomeRemote || null)
        // cover 视频与 welcome 视频缺一时用另一个替代（关闭欢迎视频时不替代）
        if (!videoOff) {
          if (!cover && welcome) cover = Object.assign({}, welcome, { substituted: true })
          if (!welcome && cover && cover.type === 'video') {
            welcome = Object.assign({}, cover, { substituted: true })
          }
        }
        return { cover: cover || null, welcome: welcome || null }
      })
    })
    // 云端备份信息读取失败时，不回退到本地缓存：封面/欢迎视频按"未找到"处理，
    // 由调用方以无封面（默认欢迎页）展示，避免展示过期缓存数据
    .catch(() => ({ cover: null, welcome: null }))
}

/** 解析欢迎页底部轮播 logo 的临时访问地址（按上传顺序） */
/**
 * 按候选 fileID 分批换取临时地址（getTempFileURL 单次最多 50 个）。
 * 返回 { urls, invalidIds }：invalidIds 是云端明确返回「文件不存在」的 ID，会后从登记名单里删掉。
 * 整批 fail / 空返回 / 未逐项返回都判定不了，不算失效，避免误删登记。
 */
function fetchLogoUrls(ids) {
  const empty = { urls: [], invalidIds: [] }
  if (!ids.length || !wx.cloud || typeof wx.cloud.getTempFileURL !== 'function') return Promise.resolve(empty)
  const chunks = []
  for (let i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50))
  const urlMap = {}
  const invalidIds = []
  const run = chunks.reduce((chain, chunk) => {
    return chain.then(() =>
      new Promise((resolve) => {
        wx.cloud.getTempFileURL({
          fileList: chunk,
          success: (res) => {
            const list = (res && res.fileList) || []
            list.forEach((item) => {
              const f = item || {}
              const fid = String(f.fileID || '').trim()
              if (!fid) return
              if (f.tempFileURL && (f.status === 0 || f.status === undefined)) urlMap[fid] = f.tempFileURL
              else invalidIds.push(fid)
            })
            resolve()
          },
          fail: () => resolve()
        })
      })
    )
  }, Promise.resolve())
  return run.then(() => {
    const urls = []
    ids.forEach((id) => {
      if (urlMap[id]) urls.push(urlMap[id])
    })
    return { urls, invalidIds }
  })
}

/** 从备份信息里汇总自定义 logo 与默认 logo 候选 */
function collectLogoCandidates(info) {
  if (!info) return { customIds: [], defaultIds: [] }
  const customIds = []
  const add = (id) => {
    const s = String(id || '').trim()
    if (s && customIds.indexOf(s) < 0) customIds.push(s)
  }
  // 自定义/商业 logo 优先（logoFileIDs + logoCloudPaths 按 root 拼接）
  if (Array.isArray(info.logoFileIDs)) info.logoFileIDs.forEach(add)
  const root =
    info.root || filePrefixFromFileID(info.welcomeFileID) || filePrefixFromFileID(info.coverFileID)
  if (root && Array.isArray(info.logoCloudPaths)) {
    info.logoCloudPaths.forEach((p) => {
      const s = String(p || '').replace(/^\/+/, '')
      if (s) add(root + s)
    })
  }
  const defaultIds = Array.isArray(info.defaultLogoFileIDs)
    ? info.defaultLogoFileIDs.map((v) => String(v || '').trim()).filter(Boolean)
    : []
  return { customIds, defaultIds }
}

/**
 * logo 解析：有文件就播，没有就不播。
 * 简单缓存避免 onLoad / onShow 并发或反复联网：成功结果缓存 10 分钟，失败 10 分钟冷却。
 * 云端明确「文件不存在」的 ID 直接从 sync_flags/backup 登记名单里删掉——名单干净了，
 * 后续启动自然不会再拿它去换临时地址，不需要任何黑名单或分级冷却。
 */
const LOGO_URLS_KEY = 'welcome_logo_urls'
const LOGO_CACHE_MS = 10 * 60 * 1000
const LOGO_FAIL_COOLDOWN_MS = 10 * 60 * 1000
let _logoResolvePromise = null

function resolveLogos() {
  if (_logoResolvePromise) return _logoResolvePromise
  const now = Date.now()
  const cached = readStorage(LOGO_URLS_KEY, null)
  if (cached && Array.isArray(cached.urls) && cached.urls.length &&
      now - (Number(cached.at) || 0) < LOGO_CACHE_MS) {
    return Promise.resolve(cached.urls)
  }
  if (cached && Number(cached.failedAt) && now - Number(cached.failedAt) < LOGO_FAIL_COOLDOWN_MS) {
    return Promise.resolve([])
  }
  _logoResolvePromise = resolveLogosInner()
    .then((urls) => {
      if (urls.length) writeStorage(LOGO_URLS_KEY, { urls, at: Date.now() })
      else writeStorage(LOGO_URLS_KEY, { urls: [], failedAt: Date.now() })
      return urls
    })
    .catch(() => {
      writeStorage(LOGO_URLS_KEY, { urls: [], failedAt: Date.now() })
      return []
    })
    .then((urls) => {
      _logoResolvePromise = null
      return urls
    })
  return _logoResolvePromise
}

function resolveLogosInner() {
  return getBackupInfo()
    .then(async (info) => {
      if (!info) return []
      const c = collectLogoCandidates(info)
      let urls = []
      if (c.customIds.length) {
        const r1 = await fetchLogoUrls(c.customIds)
        pruneInvalid(r1.invalidIds)
        urls = r1.urls
      }
      // 自定义 logo 一个有效地址都没有时，回退默认 logo
      if (!urls.length && c.defaultIds.length) {
        const r2 = await fetchLogoUrls(c.defaultIds)
        pruneInvalid(r2.invalidIds)
        urls = r2.urls
      }
      return urls
    })
    .catch(() => [])
}

/** 文件不存在的 ID 没有保留意义：从云端登记名单里删掉（客户端直写，不等结果、不阻塞界面） */
function pruneInvalid(ids) {
  if (!ids || !ids.length) return
  backupInfo.pruneLogoFileIDs(ids).catch(() => {})
}

/** 管理员重新登记 / 同步 / 清空 logo 后清掉结果缓存，让新文件立即生效 */
function clearLogoCache() {
  writeStorage(LOGO_URLS_KEY, { urls: [], failedAt: 0 })
  _logoResolvePromise = null
}

function removeLocal() {
  const target = localPath()
  if (!target) return
  try {
    const fs = wx.getFileSystemManager()
    if (fs && typeof fs.unlinkSync === 'function') fs.unlinkSync(target)
  } catch (e) {
    /* 文件不存在 / 删除失败忽略 */
  }
}

function clearCachedFileID() {
  removeStorage(videoFileIdKey())
  removeStorage(welcomeSyncKey())
}

function removeCoverLocal() {
  const target = coverLocalPath()
  if (!target) return
  try {
    const fs = wx.getFileSystemManager()
    if (fs && typeof fs.unlinkSync === 'function') fs.unlinkSync(target)
  } catch (e) {
    /* 文件不存在 / 删除失败忽略 */
  }
}

function clearCoverCache() {
  removeStorage(coverMetaKey())
}

module.exports = {
  localPath,
  hasLocal: () => fileExists(localPath()),
  coverLocalPath,
  hasCoverLocal: () => {
    const m = coverMeta()
    return !!(m && fileExists(coverLocalPath(m)))
  },
  resolveRemoteVideo,
  resolveCoverRemote,
  resolveStartupMedia,
  resolveLogos,
  clearLogoCache,
  cacheMedia,
  downloadToLocal,
  downloadUrlToLocal,
  removeLocal,
  clearCachedFileID,
  removeCoverLocal,
  clearCoverCache
}
