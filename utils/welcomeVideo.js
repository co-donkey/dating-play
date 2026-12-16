/**
 * 欢迎页启动视频 welcome.mp4：
 * - 启动第一时间检查本地缓存（已保存到 USER_DATA_PATH/welcome.mp4），存在则直接播放；
 * - 本地没有时，从云端存储（backup/welcome.mp4 等候选路径）换取临时播放地址立即流式播放，
 *   同时在后台下载并保存到本地，供下次启动直接播放。
 */
const zipData = require('./zipData')

const LOCAL_NAME = 'welcome.mp4'
const BACKUP_INFO_KEY = 'god_hot_backup_info'
const VIDEO_FILEID_KEY = 'welcome_video_fileid'
/** 云端存储里 welcome.mp4 的候选路径（按优先级） */
const WELCOME_PATHS = ['backup/welcome.mp4', 'welcome.mp4', 'data/welcome.mp4', 'static/welcome.mp4']

function readStorage(key, fallback) {
  try {
    const v = wx.getStorageSync(key)
    if (v === '' || v === undefined || v === null) return fallback
    return v
  } catch (e) {
    return fallback
  }
}

function localPath() {
  const base = (wx.env && wx.env.USER_DATA_PATH ? wx.env.USER_DATA_PATH : '') || ''
  return base ? base + '/' + LOCAL_NAME : ''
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
  add(readStorage(VIDEO_FILEID_KEY, ''))
  if (info) {
    add(info.welcomeFileID)
    const root =
      info.root || filePrefixFromFileID(info.godFileID) || filePrefixFromFileID(info.hotFileID)
    if (root) {
      if (info.welcomeCloudPath) add(root + String(info.welcomeCloudPath).replace(/^\/+/, ''))
      WELCOME_PATHS.forEach((p) => add(root + p))
    }
  }
  return out
}

async function getBackupInfo() {
  const cached = readStorage(BACKUP_INFO_KEY, null)
  if (cached && (cached.root || cached.welcomeFileID || cached.godFileID || cached.hotFileID)) {
    return cached
  }
  if (zipData && zipData.getBackupInfo) {
    try {
      return await zipData.getBackupInfo()
    } catch (e) {
      /* 忽略：退回本地缓存 */
    }
  }
  return cached
}

/** 一次性换取候选列表的临时播放地址，返回第一个可用的 fileID + HTTPS 地址 */
function resolveRemoteVideo() {
  return getBackupInfo()
    .then((info) => {
      // 备份信息里直接配置了 http(s) 地址：直接作为播放 / 下载源
      const directUrl = info && String(info.welcomeUrl || '').trim()
      if (directUrl && /^https?:\/\//i.test(directUrl)) {
        return { fileID: '', url: directUrl }
      }
      const candidates = buildCandidates(info)
      if (!candidates.length) return null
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
                try {
                  wx.setStorageSync(VIDEO_FILEID_KEY, fileID)
                } catch (e) {
                  /* 忽略存储失败 */
                }
                resolve({ fileID, url })
                return
              }
            }
            resolve(null)
          },
          fail: () => resolve(null)
        })
      })
    })
    .catch(() => null)
}

/** 把下载后的临时文件保存到本地持久路径（USER_DATA_PATH/welcome.mp4） */
function saveToLocal(tempFilePath) {
  return new Promise((resolve) => {
    const target = localPath()
    if (!target || !tempFilePath) {
      resolve('')
      return
    }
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

/** 后台下载 welcome.mp4 并保存到本地（下次启动直接播放） */
function downloadToLocal(fileID) {
  return new Promise((resolve) => {
    if (!fileID || !wx.cloud || typeof wx.cloud.downloadFile !== 'function') {
      resolve('')
      return
    }
    wx.cloud.downloadFile({
      fileID,
      success: (res) => {
        const temp = res && (res.tempFilePath || res.tempFileURL)
        if (!temp) {
          resolve('')
          return
        }
        saveToLocal(temp).then(resolve)
      },
      fail: () => resolve('')
    })
  })
}

/** 直接 URL 下载 welcome.mp4 并保存到本地 */
function downloadUrlToLocal(url) {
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
        saveToLocal(res.tempFilePath).then(resolve)
      },
      fail: () => resolve('')
    })
  })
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
  try {
    wx.removeStorageSync(VIDEO_FILEID_KEY)
  } catch (e) {
    /* 忽略存储失败 */
  }
}

module.exports = {
  localPath,
  hasLocal: () => fileExists(localPath()),
  resolveRemoteVideo,
  downloadToLocal,
  downloadUrlToLocal,
  removeLocal,
  clearCachedFileID
}
