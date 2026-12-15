/**
 * 云函数 admin：后端管理入口（仅管理员可用）
 *
 * 数据表（集合）：
 *   freeTables     —— 免费球场（free）记录
 *   paidTables    —— 运动场馆（training）记录
 *   buddy_records    —— 搭子（buddy）记录
 *   messages         —— 搭子留言
 *   admin_config     —— doc 'password'（管理员密码，缺省 123）、doc 'openids'（管理员 openid 名单）
 *
 * 操作：
 *   login                 —— 管理员登录：校验密码，通过后把调用者 openid 记入管理员名单
 *   setPassword           —— 修改管理员密码
 *   markVenueInvalid      —— 把任意球场 / 场馆 / 搭子记录标记为历史数据（event.id + event.category，不删除）
 *   markMsgInvalid        —— 把任意留言标记为历史数据（event.id，不删除）
 *   markMsgsInvalidByBuddy —— 把某条搭子关联的全部留言标记为历史数据（event.buddyId，不删除）
 *   markUserInvalidByNick  —— 把某用户标记为历史数据（event.nick），并级联把该用户发布的
 *                             全部球场 / 场馆 / 搭子记录、该用户发送的全部留言标记为历史数据
 *   markExpired           —— 过期数据不删除：标记为历史数据保留（isHistory / historyAt）
 *   historyStats          —— 历史数据统计（free / training / buddy / message）
 *   deleteHistory         —— 按分类一键清除历史数据（event.cat = free|training|buddy|message|all）
 *   importVenueRecords    —— 批量导入 / 更新球场场馆（event.records：name / latitude / longitude / category）
 *   updateVenueRecord     —— 管理员直接更新正式场馆记录，场地条件压缩为 12 位 venueCode
 *   createBackup          —— 导出各数据表有效数据为 god.zip 并保存到云端存储（createGodBackup 为同义动作）
 *
 * 除 login 外的所有操作：调用者 openid 必须已在管理员名单中，否则拒绝。
 */
const cloud = require('wx-server-sdk')
const AdmZip = require('adm-zip')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const DEFAULT_PWD = '123'
/** 三类运行期记录分别管理的云端集合 */
const COL_FREE = 'freeTables'
const COL_TRAINING = 'paidTables'
const COL_BUDDY = 'buddy_records'
const RECORD_COLS = [COL_FREE, COL_TRAINING, COL_BUDDY]
const COL_MSGS = 'messages'
const COL_CONFIG = 'admin_config'
const COL_USERS = 'user'
const COL_SUPPLEMENTS = 'venue_supplements'
const COL_DETAILS = 'venue_details'
const COL_SYNC_FLAGS = 'sync_flags'
const SYNC_CHANGE_LIMIT = 120
const SYNC_CHANGE_KEYS = [
  'records', 'messages', 'supplements', 'details',
  'removedRecords', 'removedMessages', 'removedSupplements', 'removedDetails'
]

/** 只把有业务意义的 id 写进 sync_flags；变化过多时回退 full，让客户端重新拉全量 */
function normalizeSyncChanges(changes) {
  const out = {}
  if (!changes || typeof changes !== 'object') return null
  SYNC_CHANGE_KEYS.forEach((key) => {
    if (!Array.isArray(changes[key])) return
    const seen = {}
    const list = []
    changes[key].forEach((item) => {
      let v = null
      if (key === 'records' || key === 'removedRecords') {
        if (typeof item === 'string' || typeof item === 'number') {
          v = { id: String(item), category: '' }
        } else if (item && item.id) {
          v = { id: String(item.id), category: String(item.category || '') }
        }
      } else if (item !== undefined && item !== null) {
        v = String(item)
      }
      if (!v) return
      const mark = typeof v === 'string' ? v : v.id + '|' + v.category
      if (seen[mark]) return
      seen[mark] = true
      list.push(v)
    })
    if (list.length) out[key] = list
  })
  return Object.keys(out).length ? out : null
}

/** 合并两组变化 id（按 key 去重），用于连续写入 sync_flags 时不丢失上一次的变化 */
function mergeSyncChanges(base, extra) {
  const out = {}
  SYNC_CHANGE_KEYS.forEach((key) => {
    const a = (base && Array.isArray(base[key]) && base[key]) || []
    const b = (extra && Array.isArray(extra[key]) && extra[key]) || []
    if (!a.length && !b.length) return
    const seen = {}
    const list = []
    a.concat(b).forEach((item) => {
      let v = null
      if (key === 'records' || key === 'removedRecords') {
        if (typeof item === 'string' || typeof item === 'number') {
          v = { id: String(item), category: '' }
        } else if (item && item.id) {
          v = { id: String(item.id), category: String(item.category || '') }
        }
      } else if (item !== undefined && item !== null) {
        v = String(item)
      }
      if (!v) return
      const mark = typeof v === 'string' ? v : v.id + '|' + v.category
      if (seen[mark]) return
      seen[mark] = true
      list.push(v)
    })
    if (list.length) out[key] = list
  })
  return Object.keys(out).length ? out : null
}

/** 云函数直接写业务表后更新远端同步标志；其他客户端 30 秒内据此增量拉取 */
async function touchSyncFlags(changes) {
  let norm = normalizeSyncChanges(changes)
  // 上一次写入的仍是增量变化时与之合并：连续两次调用（如先标记留言、再标记记录）
  // 否则后一次会覆盖前一次的 changes，其他端增量拉取时就漏掉了留言删除
  if (norm) {
    try {
      const old = await db.collection(COL_SYNC_FLAGS).doc('db').get()
      const prev = (old && old.data) || {}
      if (prev.scope === 'incremental' && prev.changes) {
        norm = mergeSyncChanges(prev.changes, norm)
      }
    } catch (e) {
      /* 文档不存在 / 读取失败：仅写入本次变化 */
    }
  }
  const count = norm
    ? SYNC_CHANGE_KEYS.reduce((n, key) => n + ((norm[key] && norm[key].length) || 0), 0)
    : 0
  const incremental = !!norm && count <= SYNC_CHANGE_LIMIT
  const data = {
    at: Date.now(),
    scope: incremental ? 'incremental' : 'full',
    changes: incremental ? norm : null
  }
  try {
    await db.collection(COL_SYNC_FLAGS).doc('db').update({
      data: Object.assign({ rev: _.inc(1) }, data)
    })
  } catch (e) {
    const code = String((e && (e.code || e.errCode)) || '')
    const msg = String((e && (e.message || e.errMsg)) || '')
    if (code !== '-502004' && !/not exist|not found|不存在/i.test(msg)) return
    try {
      await db.collection(COL_SYNC_FLAGS).doc('db').set({
        data: Object.assign({ rev: 1 }, data)
      })
    } catch (e2) {
      /* 标志写入失败不影响本次业务操作 */
    }
  }
}

/** 分页读取整个集合 */
async function fetchAll(collectionName) {
  const out = []
  const PAGE = 100
  for (let skip = 0; ; skip += PAGE) {
    const res = await db.collection(collectionName).skip(skip).limit(PAGE).get()
    const list = (res && res.data) || []
    out.push(...list)
    if (list.length < PAGE) break
  }
  return out
}

/**
 * god.zip 导出清单：逻辑名称 → 云端集合候选名。
 * 注意：POI 云函数写入的 KTV 集合为大写，这里兼容大小写两种命名；bar 重复项只导出一次。
 */
const GOD_BACKUP_COLLECTIONS = [
  { name: 'freeTables', candidates: ['freeTables'] },
  { name: 'paidTables', candidates: ['paidTables'] },
  { name: 'ktv', candidates: ['KTV', 'ktv'] },
  { name: 'bar', candidates: ['bar'] },
  { name: 'swim', candidates: ['swim'] },
  { name: 'badminton', candidates: ['badminton'] },
  { name: 'fit', candidates: ['fit'] },
  { name: 'health', candidates: ['health'] },
  { name: 'park', candidates: ['park'] },
  { name: 'buddy_records', candidates: ['buddy_records'] }
]

/** 有效数据判定：与小程序端一致（未标记历史、未过期） */
function isGodBackupValid(row, now) {
  if (!row) return false
  if (row.isHistory === true) return false
  if (row.expireAt && Number(row.expireAt) <= now) return false
  return true
}

/** 生成 god.zip：导出指定集合有效数据并上传到云端 backup/god.zip（同名覆盖） */
async function buildGodBackup() {
  const now = Date.now()
  const data = {}
  const counts = {}
  const actualCollections = {}
  const missing = []
  const errors = []

  for (const item of GOD_BACKUP_COLLECTIONS) {
    let rows = null
    let used = ''
    let lastErr = null
    for (const col of item.candidates) {
      try {
        rows = await fetchAll(col)
        used = col
        break
      } catch (e) {
        lastErr = e
      }
    }
    if (rows === null) {
      missing.push(item.name)
      errors.push({
        collection: item.name,
        msg: (lastErr && (lastErr.message || lastErr.errMsg)) || '读取失败'
      })
      continue
    }
    const valid = rows.filter((row) => isGodBackupValid(row, now))
    data[item.name] = valid
    counts[item.name] = valid.length
    actualCollections[item.name] = used
  }

  const zip = new AdmZip()
  Object.keys(data).forEach((key) => {
    zip.addFile('data/' + key + '.json', Buffer.from(JSON.stringify(data[key], null, 2)))
  })
  const manifest = {
    createdAt: new Date(now).toISOString(),
    source: 'cloud',
    file: 'god.zip',
    filter: 'isHistory !== true && (!expireAt || expireAt > now)',
    collections: GOD_BACKUP_COLLECTIONS.map((item) => item.name),
    actualCollections,
    counts,
    total: Object.keys(counts).reduce((n, key) => n + counts[key], 0),
    missing,
    errors
  }
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)))

  const buf = zip.toBuffer()
  const cloudPath = 'backup/god.zip'
  const uploaded = await cloud.uploadFile({ cloudPath, fileContent: buf })
  const fileID = uploaded.fileID
  // 记录云端文件信息到 sync_flags/backup（所有用户可读），供小程序首次启动下载 god.zip / hot.zip
  try {
    const s = String(fileID || '')
    const start = s.indexOf('cloud://') === 0 ? 8 : 0
    const slash = s.indexOf('/', start)
    const root = slash > 0 ? s.slice(0, slash + 1) : ''
    let prev = {}
    try {
      const old = await db.collection('sync_flags').doc('backup').get()
      prev = (old && old.data) || {}
    } catch (e) {
      prev = {}
    }
    delete prev._id
    const info = Object.assign({}, prev, {
      godFileID: fileID,
      godCloudPath: cloudPath,
      root: root || prev.root || '',
      godUpdatedAt: Date.now()
    })
    await db.collection('sync_flags').doc('backup').set({ data: info })
  } catch (e) {
    /* 记录失败不影响 god.zip 已上传的结果 */
  }
  return {
    ok: true,
    fileID,
    cloudPath,
    size: buf.length,
    counts,
    actualCollections,
    total: manifest.total,
    missing,
    errors
  }
}

/** 分类 → 云端集合 */
function recordCol(category) {
  return category === 'free' ? COL_FREE : category === 'training' ? COL_TRAINING : COL_BUDDY
}

/** 从记录 id（u-<category>-...）推断分类，兼容客户端未传 category 的老调用 */
function categoryOfId(id) {
  const m = String(id || '').match(/^u-(free|training|buddy)-/)
  return m ? m[1] : 'buddy'
}

/** 经纬度统一到 6 位小数作为场地唯一键 */
function coordKey(lat, lng) {
  return Number(lat).toFixed(6) + ',' + Number(lng).toFixed(6)
}

/** 地址是否为空 / null / 未填写地址 */
function missingVenueAddress(address) {
  const raw = String(address == null ? '' : address).trim()
  return !raw || /^(null|未填写地址|暂无地址|批量导入)$/i.test(raw)
}

/** 由 venueCode 指针决定是否写入云端的可选字段 */
const VENUE_OPTIONAL_FIELDS = [
  'images', 'video', 'videoThumb', 'voice', 'voiceDuration', 'desc',
  'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime'
]

/** 统一提取图片 / 视频，兼容 images、media 与字符串视频 */
function venueMediaInfo(v) {
  const src = v || {}
  let images = Array.isArray(src.images) ? src.images.filter(Boolean).slice() : []
  if (!images.length) {
    images = (src.media || [])
      .filter((m) => {
        if (!m) return false
        if (typeof m === 'string') return !!m
        return !!m.url && m.type !== 'video'
      })
      .map((m) => (typeof m === 'string' ? m : m.url))
  }
  const rawVideo = src.video && typeof src.video === 'object' ? src.video.url : src.video
  const videoUrl = String(rawVideo || '').trim()
  return { images, videoUrl, hasVideo: !!videoUrl, hasMedia: images.length > 0 || !!videoUrl }
}

/**
 * 12 位场地特征字符串：室内/户外、灯光/围挡/地胶/球网、开放模式、球台数量、
 * 图片数、视频、语音留言、文字信息。云端正式记录只存该字符串，前端读取后还原。
 */
function encodeVenueCode(v) {
  const src = v || {}
  const bit = (key) => (src[key] === 'yes' ? '1' : '0')
  const type = src.venueType === 'indoor' ? '0' : '1'
  const openMode = src.openMode === 'allday' ? '0' : '1'
  const raw = Number(src.courtCount)
  const count = Math.min(99, Math.max(0, isFinite(raw) ? Math.round(raw) : 0))
  const media = venueMediaInfo(src)
  const imageCount = Math.min(9, Math.max(0, media.images.length))
  const videoUrl = media.videoUrl
  const desc = String(src.desc || '').trim()
  const hasText = !!desc && desc !== '暂未填写描述'
  return type + bit('hasLight') + bit('hasFence') + bit('hasCourt') + bit('hasNet') +
    openMode + ('0' + count).slice(-2) + String(imageCount) +
    (videoUrl ? '1' : '0') + (src.voice ? '1' : '0') + (hasText ? '1' : '0')
}

/** 特征值 → 需要写入 / 检索的可选字段指针 */
function venueCodeFields(code) {
  const s = String(code || '')
  if (!/^\d{12}$/.test(s)) return []
  const fields = []
  if (s[5] === '1') fields.push('openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime')
  if (Number(s[8]) > 0) fields.push('images')
  if (s[9] === '1') fields.push('video', 'videoThumb')
  if (s[10] === '1') fields.push('voice', 'voiceDuration')
  if (s[11] === '1') fields.push('desc')
  return fields
}

/** 批量导入记录的 doc id：按经纬度生成，同一坐标不会重复写入 */
function importDocId(category, lat, lng) {
  return 'imp-' + category + '-' + encodeURIComponent(coordKey(lat, lng))
}

/** 云端是否已有同一经纬度的有效场地（免费球场 + 运动场馆） */
async function coordExists(lat, lng) {
  const counts = await Promise.all(
    [COL_FREE, COL_TRAINING].map((col) =>
      db
        .collection(col)
        .where({ latitude: Number(lat), longitude: Number(lng), isHistory: _.neq(true) })
        .count()
        .catch(() => ({ total: 0 }))
    )
  )
  return counts.some((res) => ((res && res.total) || 0) > 0)
}

/** 同坐标云端记录地址缺失时，用导入行补全地址；返回更新条数 */
async function fillExistingAddresses(row) {
  if (!row || !row.address || missingVenueAddress(row.address)) return 0
  let updated = 0
  for (const col of [COL_FREE, COL_TRAINING]) {
    const res = await db
      .collection(col)
      .where({
        latitude: Number(row.latitude),
        longitude: Number(row.longitude),
        isHistory: _.neq(true)
      })
      .get()
      .catch(() => ({ data: [] }))
    const docs = (res && res.data) || []
    for (const doc of docs) {
      if (!missingVenueAddress(doc.address)) continue
      try {
        await db.collection(col).doc(doc._id).update({
          data: { address: row.address, updatedAt: Date.now() }
        })
        updated++
      } catch (e) {
        /* 单条更新失败不影响整批导入 */
      }
    }
  }
  return updated
}

/** 规范化导入字段；返回 null 表示跳过 */
function normalizeImportRow(row) {
  if (!row || typeof row !== 'object') return null
  const name = String(row.name || '').trim()
  const lat = Number(row.latitude)
  const lng = Number(row.longitude)
  const cat = String(row.category || '').trim()
  if (!name || !isFinite(lat) || !isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return null
  if (cat !== 'free' && cat !== 'training') return null
  const flat = Number(lat.toFixed(6))
  const flng = Number(lng.toFixed(6))
  const now = Date.now()
  return {
    id: importDocId(cat, flat, flng),
    category: cat,
    price: cat === 'free' ? 'free' : 'paid',
    name,
    subtitle: '批量导入',
    desc: '',
    address: missingVenueAddress(row.address) ? '' : String(row.address).trim(),
    latitude: flat,
    longitude: flng,
    city: String(row.city || ''),
    images: [],
    avatar: '',
    voice: '',
    voiceDuration: 0,
    video: '',
    videoThumb: '',
    locId: '',
    meetAt: '',
    meetTs: 0,
    expireAt: 0,
    creator: 'admin',
    loginNick: 'admin',
    createdAt: now,
    updatedAt: now,
    isHistory: false,
    cloudSynced: true,
    importSource: String(row.importSource || '批量导入')
  }
}

/** 读取管理员配置文档（不存在时返回 null） */
async function getConfigDoc(id) {
  try {
    const res = await db.collection(COL_CONFIG).doc(id).get()
    return res.data || null
  } catch (e) {
    return null
  }
}

/** cloud:// fileID → 存储根前缀（cloud://环境.桶/） */
function filePrefixOf(fileID) {
  const s = String(fileID || '')
  const start = s.indexOf('cloud://') === 0 ? 8 : 0
  const slash = s.indexOf('/', start)
  return slash > 0 ? s.slice(0, slash + 1) : ''
}

/**
 * 读取 / 探测云端备份 zip（god.zip / hot.zip）的 fileID：
 *   1. 优先取 sync_flags/backup 中记录的文件信息；
 *   2. 记录缺失（如手动上传 zip 到云端存储）时，探测 backup/ 与根目录下的固定文件名，
 *      探测结果写回 sync_flags/backup 供所有客户端直接读取。
 */
async function getBackupStorageInfo() {
  let info = {}
  try {
    const old = await db.collection(COL_SYNC_FLAGS).doc('backup').get()
    info = (old && old.data) || {}
  } catch (e) {
    info = {}
  }
  const out = {
    godFileID: String(info.godFileID || ''),
    hotFileID: String(info.hotFileID || ''),
    root: String(info.root || '')
  }
  if (!out.root) out.root = filePrefixOf(out.godFileID) || filePrefixOf(out.hotFileID)

  let probeFileID = ''
  if (!out.root) {
    try {
      const up = await cloud.uploadFile({
        cloudPath: 'backup/.probe',
        fileContent: Buffer.from('probe')
      })
      probeFileID = (up && up.fileID) || ''
      out.root = filePrefixOf(probeFileID)
    } catch (e) {
      out.root = ''
    }
  }
  if (out.root && (!out.godFileID || !out.hotFileID)) {
    const candidates = []
    if (!out.godFileID) {
      ;['backup/god.zip', 'god.zip', 'data/god.zip', 'static/god.zip'].forEach((p) => candidates.push(out.root + p))
    }
    if (!out.hotFileID) {
      ;['backup/hot.zip', 'hot.zip', 'data/hot.zip', 'static/hot.zip'].forEach((p) => candidates.push(out.root + p))
    }
    if (candidates.length) {
      try {
        const res = await cloud.getTempFileURL({ fileList: candidates })
        const list = (res && res.fileList) || []
        list.forEach((item) => {
          if (!item || item.status !== 0 || !item.tempFileURL) return
          const fid = String(item.fileID || '')
          if (!fid) return
          const lower = fid.toLowerCase()
          if (!out.godFileID && /(^|\/)god\.zip$/.test(lower)) out.godFileID = fid
          else if (!out.hotFileID && /(^|\/)hot\.zip$/.test(lower)) out.hotFileID = fid
        })
      } catch (e) {
        /* 探测失败：保持原值 */
      }
    }
  }
  if (probeFileID) {
    try {
      await cloud.deleteFile({ fileList: [probeFileID] })
    } catch (e) {
      /* 忽略探测文件清理失败 */
    }
  }
  // 云端还没有 god.zip：自动从云端集合生成一次（含免费球场 / 运动场馆等），失败限频重试
  if (!out.godFileID) {
    const lastTry = Number(info.godAutoAt) || 0
    if (Date.now() - lastTry > 5 * 60 * 1000) {
      try {
        const built = await buildGodBackup()
        if (built && built.ok && built.fileID) {
          out.godFileID = String(built.fileID)
          out.root = filePrefixOf(out.godFileID) || out.root
          console.log('[getBackupInfo] 已自动生成 god.zip，有效数据', built.total)
        }
      } catch (e) {
        console.log('[getBackupInfo] 自动生成 god.zip 失败', e && (e.message || e.errMsg))
      }
      info = Object.assign({}, info, { godAutoAt: Date.now() })
    }
  }
  if (
    out.godFileID !== String(info.godFileID || '') ||
    out.hotFileID !== String(info.hotFileID || '') ||
    (out.root && out.root !== String(info.root || ''))
  ) {
    try {
      const next = Object.assign({}, info, {
        root: out.root || info.root || '',
        godFileID: out.godFileID || info.godFileID || '',
        hotFileID: out.hotFileID || info.hotFileID || '',
        updatedAt: Date.now()
      })
      delete next._id
      await db.collection(COL_SYNC_FLAGS).doc('backup').set({ data: next })
    } catch (e) {
      /* 写回失败不影响本次返回 */
    }
  }
  return Object.assign({ ok: true }, out)
}

async function handle(event) {
  const { OPENID } = cloud.getWXContext()
  const action = event.action || ''

  // 备份 zip 信息（god.zip / hot.zip 的 fileID）：所有用户首次启动都需要读取
  if (action === 'getBackupInfo') {
    return await getBackupStorageInfo()
  }

  // 管理员登录：校验密码 → openid 记入名单（首次使用时用缺省密码 123 初始化）
  if (action === 'login') {
    const pwdDoc = await getConfigDoc('password')
    const pwd = (pwdDoc && pwdDoc.value) || DEFAULT_PWD
    if (String(event.password || '') !== String(pwd)) {
      return { ok: false, msg: '管理员密码错误' }
    }
    const openDoc = await getConfigDoc('openids')
    const list = (openDoc && openDoc.list) || []
    if (list.indexOf(OPENID) < 0) {
      list.push(OPENID)
      await db.collection(COL_CONFIG).doc('openids').set({ data: { list } })
    }
    return { ok: true, msg: '管理员已登录后端' }
  }

  // 场馆地址回填：普通用户也可在同步时补全缺失地址，且只允许写入原本为空的地址
  if (action === 'updateVenueAddress') {
    const id = String(event.id || '').trim()
    const category = String(event.category || '')
    const address = String(event.address || '').trim()
    if (!id || !address || missingVenueAddress(address)) {
      return { ok: false, msg: '缺少记录 id 或有效地址' }
    }
    if (category !== 'free' && category !== 'training') {
      return { ok: false, msg: '只支持球场 / 场馆地址回填' }
    }
    try {
      const res = await db.collection(recordCol(category)).doc(id).get()
      const doc = res && res.data
      if (!doc) return { ok: false, msg: '云端记录不存在' }
      if (!missingVenueAddress(doc.address)) return { ok: true, updated: false }
      await db.collection(recordCol(category)).doc(id).update({
        data: { address, updatedAt: Date.now() }
      })
      await touchSyncFlags({ records: [{ id, category }] })
      return { ok: true, updated: true }
    } catch (e) {
      return { ok: false, msg: (e && (e.message || e.errMsg)) || '地址回填失败' }
    }
  }

  // 其余操作：仅管理员 openid（后端只能 admin 登录并管理）
  const openDoc = await getConfigDoc('openids')
  const admins = (openDoc && openDoc.list) || []
  if (admins.indexOf(OPENID) < 0) {
    return { ok: false, msg: '无权限：仅管理员可管理后端' }
  }

  switch (action) {
    case 'setBackupInfo': {
      // 管理员上传 god.zip / hot.zip 到云端存储后，登记 fileID 供所有客户端启动时下载
      const godFileID = String(event.godFileID || '').trim()
      const hotFileID = String(event.hotFileID || '').trim()
      if (!godFileID && !hotFileID) return { ok: false, msg: '缺少 zip 文件信息' }
      let prev = {}
      try {
        const old = await db.collection(COL_SYNC_FLAGS).doc('backup').get()
        prev = (old && old.data) || {}
      } catch (e) {
        prev = {}
      }
      delete prev._id
      const next = Object.assign({}, prev, {
        root: filePrefixOf(godFileID) || filePrefixOf(hotFileID) || prev.root || '',
        updatedAt: Date.now()
      })
      if (godFileID) {
        next.godFileID = godFileID
        next.godUpdatedAt = Date.now()
      }
      if (hotFileID) {
        next.hotFileID = hotFileID
        next.hotUpdatedAt = Date.now()
      }
      await db.collection(COL_SYNC_FLAGS).doc('backup').set({ data: next })
      return { ok: true, msg: '备份文件信息已登记', godFileID: next.godFileID || '', hotFileID: next.hotFileID || '' }
    }
    case 'createBackup':
    case 'createGodBackup': {
      try {
        return await buildGodBackup()
      } catch (e) {
        return { ok: false, msg: (e && (e.message || e.errMsg)) || '生成 god.zip 失败' }
      }
    }
    case 'updateVenueRecord': {
      // 管理员保存场馆资料：只写 8 位特征字符串，正式云端记录不再冗余存条件明细
      const id = String(event.id || '').trim()
      const category = String(event.category || '')
      const patch = event.patch && typeof event.patch === 'object' ? event.patch : {}
      if (!id || (category !== 'free' && category !== 'training')) {
        return { ok: false, msg: '缺少记录 id 或场馆分类' }
      }
      try {
        const col = db.collection(recordCol(category))
        const exist = await col.doc(id).get().catch(() => null)
        const old = (exist && exist.data) || {}
        const merged = Object.assign({}, old, patch)
        const conditionKeys = [
          'venueType', 'courtCount', 'hasFence', 'hasLight', 'hasCourt', 'hasNet',
          'openMode', 'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime'
        ]
        const hasConditionPatch = conditionKeys.some((k) =>
          Object.prototype.hasOwnProperty.call(patch, k)
        )
        // desc / images / video / voice 也决定 venueCode 的后四位指针；
        // 只改这些字段时同样要重算 code，否则云端会按旧指针把新字段丢掉。
        const hasOptionalPatch = ['desc', 'images', 'video', 'videoThumb', 'voice', 'voiceDuration']
          .some((k) => Object.prototype.hasOwnProperty.call(patch, k))
        const oldCodeValid = /^\d{12}$/.test(String(old.venueCode || ''))
        const venueCode = hasConditionPatch || hasOptionalPatch || !oldCodeValid
          ? encodeVenueCode(merged)
          : old.venueCode
        const data = {
          category,
          name: String(merged.name || '').trim(),
          address: String(merged.address || '').trim(),
          // 联系电话是基础字段，不依赖 venueCode 指针
          phone: String(merged.phone || '').trim(),
          desc: String(merged.desc || '').trim(),
          voice: merged.voice || '',
          voiceDuration: Number(merged.voiceDuration) || 0,
          images: Array.isArray(merged.images) ? merged.images : [],
          // 旧 media 字段会掩盖 images 的删除结果，正式记录统一清空
          media: [],
          video: merged.video || '',
          videoThumb: merged.videoThumb || '',
          venueCode,
          latitude: Number(merged.latitude),
          longitude: Number(merged.longitude),
          isHistory: false,
          cloudSynced: true,
          updatedAt: Date.now()
        }
        conditionKeys.forEach((key) => { delete data[key] })
        // 可选字段按 venueCode 指针写入，避免云端存储无意义空字段
        const pointer = venueCodeFields(venueCode)
        const optional = {}
        // media 不在 venueCode 指针里，但必须显式清空，否则旧的派生媒体会一直保留
        data.media = []
        VENUE_OPTIONAL_FIELDS.forEach((key) => {
          optional[key] = data[key]
          delete data[key]
        })
        pointer.forEach((key) => {
          if (optional[key] !== undefined) data[key] = optional[key]
        })
        // update() 不会删除未出现的字段：被删除的可选内容必须显式写空，
        // 否则旧 desc / images / video / voice 会继续留在云端并在下次拉取时复活。
        VENUE_OPTIONAL_FIELDS.forEach((key) => {
          if (pointer.indexOf(key) < 0 && data[key] === undefined) {
            if (key === 'images') {
              data[key] = []
            } else if (key === 'openStart' || key === 'openEnd' ||
              key === 'openStart2' || key === 'openEnd2' || key === 'openTime') {
              data[key] = ''
            } else if (key === 'voiceDuration') {
              data[key] = 0
            } else {
              data[key] = ''
            }
          }
        })
        if (!data.name || !isFinite(data.latitude) || !isFinite(data.longitude)) {
          return { ok: false, msg: '场馆名称或坐标无效' }
        }
        if (exist && exist.data) {
          await col.doc(id).update({ data })
        } else {
          await col.doc(id).set({
            data: Object.assign(
              { creator: 'admin', loginNick: 'admin', createdAt: Date.now() },
              data
            )
          })
        }
        await touchSyncFlags({ records: [{ id, category }] })
        return { ok: true, updated: true, venueCode }
      } catch (e) {
        return { ok: false, msg: (e && (e.message || e.errMsg)) || '正式记录写入失败' }
      }
    }
    case 'setPassword': {
      const pwd = String(event.password || '').trim()
      if (!pwd) return { ok: false, msg: '密码不能为空' }
      await db.collection(COL_CONFIG).doc('password').set({ data: { value: pwd } })
      return { ok: true, msg: '云端管理员密码已更新' }
    }
    case 'markVenueInvalid': {
      // 球场 / 场馆 / 搭子：按分类标记对应的云端记录表（保留不删除）
      if (!event.id) return { ok: false, msg: '缺少记录 id' }
      const cat = event.category || categoryOfId(event.id)
      await db
        .collection(recordCol(cat))
        .doc(event.id)
        .update({ data: { isHistory: true, invalidAt: Date.now() } })
      await touchSyncFlags({ records: [{ id: event.id, category: cat }] })
      return { ok: true, msg: '云端记录已标记为历史数据' }
    }
    case 'markMsgInvalid': {
      if (!event.id) return { ok: false, msg: '缺少留言 id' }
      await db
        .collection(COL_MSGS)
        .doc(event.id)
        .update({ data: { isHistory: true, invalidAt: Date.now() } })
      await touchSyncFlags({ messages: [event.id] })
      return { ok: true, msg: '云端留言已标记为历史数据' }
    }
    case 'markMsgsInvalidByBuddy': {
      // 搭子关联的全部留言：标记为历史数据（保留不删除）
      if (!event.buddyId) return { ok: false, msg: '缺少搭子 id' }
      // 先收集受影响留言 id，写入同步标志后其他端才能按增量移除本地留言
      const msgIds = []
      try {
        for (let skip = 0; ; skip += 100) {
          const res = await db
            .collection(COL_MSGS)
            .where({ buddyId: event.buddyId })
            .field({ _id: true })
            .skip(skip)
            .limit(100)
            .get()
          const docs = (res && res.data) || []
          docs.forEach((d) => {
            if (d && d._id) msgIds.push(String(d._id))
          })
          if (docs.length < 100) break
        }
      } catch (e) {
        /* 收集失败时仍执行标记，同步标志回退全量 */
      }
      await db
        .collection(COL_MSGS)
        .where({ buddyId: event.buddyId })
        .update({ data: { isHistory: true, invalidAt: Date.now() } })
      if (msgIds.length) await touchSyncFlags({ messages: msgIds })
      return { ok: true, msg: '云端关联留言已标记为历史数据' }
    }
    case 'markUserInvalidByNick': {
      // 删除用户（标记为历史数据）：user 集合该用户文档 + 该用户发布的全部
      // 球场 / 场馆 / 搭子记录（三张记录表 loginNick）
      // + 该用户发送的全部留言（messages.fromNick）一并标记 isHistory，保留不删除
      const nick = String(event.nick || '').trim()
      if (!nick) return { ok: false, msg: '缺少用户昵称' }
      const now2 = Date.now()
      const markAll = async (col, where) => {
        try {
          // where().update 一次最多更新 100 条：分批取 id 逐条标记，直到无剩余
          let total = 0
          for (;;) {
            const res = await db
              .collection(col)
              .where(Object.assign({}, where, { isHistory: _.neq(true) }))
              .limit(100)
              .get()
            const docs = (res && res.data) || []
            if (!docs.length) break
            for (const d of docs) {
              try {
                await db
                  .collection(col)
                  .doc(d._id)
                  .update({ data: { isHistory: true, invalidAt: now2 } })
                total++
              } catch (err) {
                /* 单条失败忽略，继续 */
              }
            }
            if (docs.length < 100) break
          }
          return total
        } catch (e) {
          return 0
        }
      }
      const users = await markAll('user', { nickname: nick, type: 'account' })
      let records = 0
      for (const col of RECORD_COLS) {
        records += await markAll(col, { loginNick: nick })
      }
      const msgs = await markAll(COL_MSGS, { fromNick: nick })
      if (users || records || msgs) await touchSyncFlags()
      return {
        ok: true,
        msg: '已标记历史数据：用户 1、其记录 ' + records + ' 条、其留言 ' + msgs + ' 条'
      }
    }
    case 'markExpired': {
      // 过期数据不删除：标记为历史数据保留（isHistory + historyAt）
      const now = Date.now()
      const expiredCond = _.and(_.gt(0), _.lt(now))
      let recordUpdated = 0
      for (const col of RECORD_COLS) {
        const r = await db
          .collection(col)
          .where({ expireAt: expiredCond, isHistory: _.neq(true) })
          .update({ data: { isHistory: true, historyAt: now } })
        recordUpdated += (r && r.stats && r.stats.updated) || 0
      }
      const r2 = await db
        .collection(COL_MSGS)
        .where({ expireAt: expiredCond, isHistory: _.neq(true) })
        .update({ data: { isHistory: true, historyAt: now } })
      if (recordUpdated || (r2 && r2.stats && r2.stats.updated)) await touchSyncFlags()
      return {
        ok: true,
        msg:
          '已标记历史数据：球场/场馆/搭子 ' +
          recordUpdated +
          ' 条、留言 ' +
          ((r2 && r2.stats && r2.stats.updated) || 0) +
          ' 条'
      }
    }
    case 'historyStats': {
      // 历史数据统计：按分类（free 球场 / training 场馆 / buddy 搭子）与历史留言
      const count = async (col, where) => {
        try {
          const r = await db.collection(col).where(where).count()
          return (r && r.total) || 0
        } catch (e) {
          return 0
        }
      }
      const cond = { isHistory: true }
      return {
        ok: true,
        stats: {
          free: await count(COL_FREE, cond),
          training: await count(COL_TRAINING, cond),
          buddy: await count(COL_BUDDY, cond),
          message: await count(COL_MSGS, cond)
        }
      }
    }
    case 'deleteHistory': {
      // 按分类一键删除历史数据：cat = free | training | buddy | message | all
      const cat = event.cat || 'all'
      let removed = 0
      const rm = async (col, where) => {
        try {
          const r = await db.collection(col).where(where).remove()
          return (r && r.stats && r.stats.removed) || 0
        } catch (e) {
          return 0
        }
      }
      if (cat === 'message' || cat === 'all') {
        removed += await rm(COL_MSGS, { isHistory: true })
      }
      if (cat === 'all') {
        for (const col of RECORD_COLS) {
          removed += await rm(col, { isHistory: true })
        }
      } else if (cat !== 'message') {
        removed += await rm(recordCol(cat), { isHistory: true })
      }
      if (removed) await touchSyncFlags()
      return { ok: true, msg: '已删除历史数据 ' + removed + ' 条' }
    }
    case 'importVenueRecords': {
      // 批量导入 / 更新：数据文件字段 name / latitude / longitude / category（categorie）
      const rows = Array.isArray(event.records) ? event.records : []
      if (!rows.length) return { ok: false, msg: '没有可导入的数据' }
      if (rows.length > 500) return { ok: false, msg: '单次最多导入 500 条，请分批上传' }
      const valid = []
      const skipped = []
      rows.forEach((r, i) => {
        const row = normalizeImportRow(r)
        if (row) valid.push(row)
        else skipped.push(i + 1)
      })
      if (!valid.length) return { ok: false, msg: '文件中没有有效记录（需包含 name / latitude / longitude / category）' }
      let imported = 0
      let existing = 0
      let addressFilled = 0
      const importedChanges = []
      const failed = []
      const seen = {}
      // 经纬度相同视为同一场地：不重复写入；但云端已有记录地址缺失时，用最近 POI 地址补全。
      // 客户端已按 10 条一批调用，这里仍按 10 条并发兜底。
      for (let i = 0; i < valid.length; i += 10) {
        const chunk = valid.slice(i, i + 10)
        const results = await Promise.all(
          chunk.map(async (row) => {
            const key = coordKey(row.latitude, row.longitude)
            if (seen[key]) {
              existing++
              addressFilled += await fillExistingAddresses(row)
              return false
            }
            seen[key] = true
            try {
              if (await coordExists(row.latitude, row.longitude)) {
                existing++
                addressFilled += await fillExistingAddresses(row)
                return false
              }
              const data = Object.assign({}, row, { updatedAt: Date.now() })
              await db.collection(recordCol(row.category)).doc(row.id).set({ data })
              return { id: row.id, category: row.category }
            } catch (e) {
              failed.push(row.name)
              return false
            }
          })
        )
        const succeeded = results.filter(Boolean)
        importedChanges.push(...succeeded)
        imported += succeeded.length
      }
      if (importedChanges.length || addressFilled) {
        await touchSyncFlags(addressFilled ? null : { records: importedChanges })
      }
      return {
        ok: true,
        imported,
        skipped: skipped.length + existing,
        existing,
        failed: failed.length,
        addressFilled,
        msg:
          '云端导入完成：成功 ' + imported + ' 条，跳过 ' + (skipped.length + existing) +
          ' 条（经纬度重复 ' + existing + ' 条），失败 ' + failed.length +
          ' 条，补全地址 ' + addressFilled + ' 条'
      }
    }
    default:
      return { ok: false, msg: '未知操作：' + action }
  }
}

/** 统一入口：任何未捕获异常都转成结构化失败结果，避免客户端只看到“云函数调用失败” */
exports.main = async (event) => {
  try {
    return await handle(event)
  } catch (e) {
    return { ok: false, msg: '云函数执行异常：' + ((e && (e.message || e.errMsg)) || String(e)) }
  }
}
