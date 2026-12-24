/**
 * 云端备份信息（sync_flags/backup）读取：
 *   启动视频 welcome.mp4 / 程序封面 cover / 轮播 logo 的 fileID 与云存储根路径。
 *
 * 读取顺序：本地缓存 → 数据库 sync_flags/backup（按城市覆盖）→ 本地探测云存储根路径。
 * 普通用户启动不调用云函数：只直读云数据库 / 云存储，异步完成，不阻塞界面。
 */
const BACKUP_INFO_KEY = 'god_hot_backup_info'
/** 本地探测到的云存储根路径缓存（cloud://env.bucket/） */
const CLOUD_ROOT_KEY = 'cloud_storage_root'
/** 探测云存储根路径用的临时文件路径（上传后立即删除） */
const PROBE_CLOUD_PATH = 'backup/.probe'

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

function cloudReady() {
  return !!(wx.cloud && typeof wx.cloud.database === 'function')
}

/** 当前城市（用于按城市读取启动视频 / 封面 / 轮播 logo） */
function currentCityName() {
  try {
    return String(wx.getStorageSync('start_city') || '').trim() || '北京'
  } catch (e) {
    return '北京'
  }
}

/**
 * 本地探测云存储根路径：客户端无法列举云存储文件，上传一个极小的临时文件拿到 fileID，
 * 从 fileID 前缀得到 cloud://env.bucket/ 后立即删除临时文件（纯云存储直连，不经过云函数）。
 */
let _rootProbePromise = null
function probeCloudRoot() {
  if (_rootProbePromise) return _rootProbePromise
  const run = (async () => {
    const cached = String(readStorage(CLOUD_ROOT_KEY, '') || '').trim()
    if (cached) return cached
    if (!cloudReady() || typeof wx.cloud.uploadFile !== 'function') return ''
    const base = (wx.env && wx.env.USER_DATA_PATH) || ''
    if (!base) return ''
    const filePath = base + '/cloud_probe.txt'
    try {
      wx.getFileSystemManager().writeFileSync(filePath, 'probe', 'utf8')
    } catch (e) {
      return ''
    }
    const up = await new Promise((resolve) => {
      try {
        wx.cloud.uploadFile({
          cloudPath: PROBE_CLOUD_PATH,
          filePath,
          success: (res) => resolve(res || null),
          fail: () => resolve(null)
        })
      } catch (e) {
        resolve(null)
      }
    })
    const fileID = (up && up.fileID) || ''
    const root = filePrefixFromFileID(fileID)
    if (fileID && typeof wx.cloud.deleteFile === 'function') {
      try {
        wx.cloud.deleteFile({ fileList: [fileID], success: () => {}, fail: () => {} })
      } catch (e) {
        /* 忽略临时探测文件清理失败 */
      }
    }
    if (root) writeStorage(CLOUD_ROOT_KEY, root)
    return root
  })()
  _rootProbePromise = run
  return run.then(
    (root) => {
      if (_rootProbePromise === run) _rootProbePromise = null
      return root || ''
    },
    () => {
      if (_rootProbePromise === run) _rootProbePromise = null
      return ''
    }
  )
}

/** 从备份信息中提取云存储根路径（root 优先，其次从 fileID 前缀推导，去掉末尾斜杠） */
function rootOfInfo(info) {
  if (!info) return ''
  const direct = String(info.root || '').trim()
  if (direct) return direct.replace(/\/+$/, '')
  const logo0 = Array.isArray(info.logoFileIDs) ? info.logoFileIDs[0] : ''
  return String(
    filePrefixFromFileID(info.welcomeFileID || info.coverFileID || logo0 || '') || ''
  ).replace(/\/+$/, '')
}

/** 从 fileID 推导的云存储根路径（保留末尾斜杠，供 root + cloudPath 拼接使用） */
function rootWithSlash(info) {
  if (!info) return ''
  const direct = String(info.root || '').trim()
  if (direct) return direct.replace(/\/+$/, '') + '/'
  const logo0 = Array.isArray(info.logoFileIDs) ? info.logoFileIDs[0] : ''
  return filePrefixFromFileID(info.welcomeFileID || info.coverFileID || logo0 || '')
}

/** 读取云存储根路径：本地缓存 → 直读 sync_flags/backup → 本地探测云存储（不调用云函数） */
async function getCloudRoot() {
  const cachedRoot = rootOfInfo(readStorage(BACKUP_INFO_KEY, null))
  if (cachedRoot) return cachedRoot
  const info = await readBackupInfo().catch(() => null)
  const root = rootOfInfo(info)
  if (root) return root
  const probed = await probeCloudRoot().catch(() => '')
  if (probed) return probed.replace(/\/+$/, '')
  return rootOfInfo(readStorage(BACKUP_INFO_KEY, null))
}

/** 读取管理员写入 sync_flags/backup 的文件信息（封面 / 欢迎视频 / 轮播 logo / 根路径） */
let _backupInfoPromise = null
async function readBackupInfo() {
  if (_backupInfoPromise) return _backupInfoPromise
  const run = _readBackupInfo()
  _backupInfoPromise = run
  try {
    return await run
  } finally {
    if (_backupInfoPromise === run) _backupInfoPromise = null
  }
}

async function _readBackupInfo() {
  const city = currentCityName()
  let info = null
  if (cloudReady()) {
    try {
      const res = await wx.cloud.database().collection('sync_flags').doc('backup').get()
      const d = res && res.data
      if (d) {
        info = Object.assign({}, d)
        delete info._id
      }
    } catch (e) {
      /* 文档不存在或权限不足：走本地缓存 */
    }
  }
  if (info) {
    const cityCfg = info.cities && info.cities[city] ? info.cities[city] : null
    if (cityCfg) {
      // 按城市覆盖启动视频 / 封面 / 轮播 logo（含各自的同步标志 updatedAt）
      if (cityCfg.welcomeFileID) {
        info.welcomeFileID = cityCfg.welcomeFileID
        info.welcomeCloudPath = cityCfg.welcomeCloudPath || ''
        if (cityCfg.welcomeUpdatedAt) info.welcomeUpdatedAt = cityCfg.welcomeUpdatedAt
      }
      if (cityCfg.coverFileID) {
        info.coverFileID = cityCfg.coverFileID
        info.coverCloudPath = cityCfg.coverCloudPath || ''
        info.coverType = cityCfg.coverType || ''
        if (cityCfg.coverUpdatedAt) info.coverUpdatedAt = cityCfg.coverUpdatedAt
      }
      if (Array.isArray(cityCfg.logoFileIDs)) {
        info.logoFileIDs = cityCfg.logoFileIDs
        info.logoCloudPaths = Array.isArray(cityCfg.logoCloudPaths) ? cityCfg.logoCloudPaths : []
        if (cityCfg.logosUpdatedAt) info.logosUpdatedAt = cityCfg.logosUpdatedAt
      }
    }
    // 没有城市专属配置时，回退到通用（根字段）：超级管理员上传的通用文件兜底
    // 欢迎词：城市专属 > 通用；都没有则标记未设置
    let welcomeOn = false
    let welcomeText = ''
    let welcomeSet = false
    if (cityCfg && typeof cityCfg.welcomeOn === 'boolean') {
      welcomeOn = !!cityCfg.welcomeOn
      welcomeText = String(cityCfg.welcomeText || '').slice(0, 20)
      welcomeSet = true
    } else if (typeof info.welcomeOn === 'boolean') {
      welcomeOn = !!info.welcomeOn
      welcomeText = String(info.welcomeText || '').slice(0, 20)
      welcomeSet = true
    }
    info.welcomeOn = welcomeOn
    info.welcomeText = welcomeText
    info.welcomeSet = welcomeSet
    // 欢迎视频开关：城市专属 > 通用；未设置时默认启用（true），关闭（false）则不播放欢迎视频
    let welcomeVideoOn = true
    if (cityCfg && typeof cityCfg.welcomeVideoOn === 'boolean') {
      welcomeVideoOn = !!cityCfg.welcomeVideoOn
    } else if (typeof info.welcomeVideoOn === 'boolean') {
      welcomeVideoOn = !!info.welcomeVideoOn
    }
    info.welcomeVideoOn = welcomeVideoOn
    // 缺少根路径时从已有 fileID 前缀推导（与云函数 getBackupStorageInfo 逻辑一致）
    if (info.root) {
      // 统一保留末尾斜杠，供 welcomeVideo 等 root + cloudPath 拼接使用
      info.root = String(info.root).trim().replace(/\/+$/, '') + '/'
    } else {
      const derived = rootWithSlash(info)
      if (derived) info.root = derived
    }
  }
  // 云端文档缺失，或还没有云存储根路径 → 本地探测云存储（上传极小临时文件取 fileID 前缀）
  if (!info || !info.root) {
    const probed = await probeCloudRoot()
    if (probed) info = Object.assign({}, info || {}, { root: probed })
  }
  if (
    info &&
    (info.root ||
      info.welcomeFileID ||
      info.coverFileID ||
      (info.logoFileIDs && info.logoFileIDs.length) ||
      (info.defaultLogoFileIDs && info.defaultLogoFileIDs.length) ||
      typeof info.welcomeVideoOn === 'boolean' ||
      typeof info.welcomeOn === 'boolean')
  ) {
    info._city = city
    writeStorage(BACKUP_INFO_KEY, info)
    return info
  }
  const cached = readStorage(BACKUP_INFO_KEY, null)
  // 缓存属于其它城市时不能复用，避免把旧城市的资源当成当前城市
  if (cached && (!cached._city || cached._city === city)) return cached
  return null
}

function filePrefixFromFileID(fileID) {
  const s = String(fileID || '')
  const start = s.indexOf('cloud://') === 0 ? 8 : 0
  const slash = s.indexOf('/', start)
  return slash > 0 ? s.slice(0, slash + 1) : ''
}

/** 合并本地缓存的备份信息（上传 cover / welcome / logo 后立即生效） */
function mergeBackupInfo(patch) {
  if (!patch || typeof patch !== 'object') return
  const cur = readStorage(BACKUP_INFO_KEY, {}) || {}
  writeStorage(BACKUP_INFO_KEY, Object.assign({}, cur, patch))
}

/**
 * 云端 logo 文件已不存在：把失效 fileID 从 sync_flags/backup 的登记名单里删掉。
 * 文件都没了，ID 就没有保留的意义；名单干净后所有客户端都不会再拿它去换临时地址。
 * 客户端直写云数据库，不经过任何云函数；同时同步清理本地缓存，避免旧名单被再次读回来。
 */
async function pruneLogoFileIDs(ids) {
  const bad = (Array.isArray(ids) ? ids : []).map((v) => String(v || '').trim()).filter(Boolean)
  if (!bad.length || !cloudReady()) return { ok: false, removed: 0 }
  let doc
  try {
    const res = await wx.cloud.database().collection('sync_flags').doc('backup').get()
    doc = (res && res.data) || null
  } catch (e) {
    return { ok: false, removed: 0 }
  }
  if (!doc) return { ok: false, removed: 0 }
  const clean = (list) =>
    Array.isArray(list)
      ? list.map((v) => String(v || '').trim()).filter((s) => s && bad.indexOf(s) < 0)
      : null
  const patch = {}
  const rootIds = clean(doc.logoFileIDs)
  if (rootIds && rootIds.length !== doc.logoFileIDs.length) {
    patch.logoFileIDs = rootIds
    patch.logoCloudPaths = rootIds.length ? (doc.logoCloudPaths || []) : []
  }
  const defaultIds = clean(doc.defaultLogoFileIDs)
  if (defaultIds && defaultIds.length !== doc.defaultLogoFileIDs.length) {
    patch.defaultLogoFileIDs = defaultIds
  }
  // 城市级 logo 登记同样清理
  if (doc.cities && typeof doc.cities === 'object') {
    const cities = Object.assign({}, doc.cities)
    let changed = false
    Object.keys(cities).forEach((city) => {
      const entry = cities[city] || {}
      const ids2 = clean(entry.logoFileIDs)
      if (ids2 && (!entry.logoFileIDs || ids2.length !== entry.logoFileIDs.length)) {
        cities[city] = Object.assign({}, entry, {
          logoFileIDs: ids2,
          logoCloudPaths: ids2.length ? (entry.logoCloudPaths || []) : []
        })
        changed = true
      }
    })
    if (changed) patch.cities = cities
  }
  if (!Object.keys(patch).length) return { ok: true, removed: 0 }
  patch.updatedAt = Date.now()
  try {
    await wx.cloud.database().collection('sync_flags').doc('backup').update({ data: patch })
  } catch (e) {
    return { ok: false, removed: 0 }
  }
  mergeBackupInfo(patch)
  return { ok: true, removed: bad.length }
}

module.exports = {
  getBackupInfo: readBackupInfo,
  getCloudRoot,
  mergeBackupInfo,
  pruneLogoFileIDs,
  filePrefixFromFileID
}
