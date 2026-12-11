/**
 * 微信云开发数据层：把本地搭子信息 / 留言 / 上传的音视频等保存到远端微信云服务器
 *
 * 云数据库集合（数据表）：
 *   free_records     —— 免费球场（free）运行时新增记录（场地条件压缩为 12 位 venueCode）
 *   training_records —— 运动场馆（training）运行时新增记录（同上）
 *   buddy_records    —— 搭子（buddy）运行时新增记录
 *   messages         —— 搭子留言（_id = 留言 id）
 *   venue_supplements —— 用户在详情页提交的场馆描述 / 音视频补充表单（status = pending / approved / rejected）
 *   venue_details     —— 管理员审核后写入的正式场馆描述 / 音视频覆盖（_id = 场馆 id）
 *   sync_flags       —— 多客户端同步标志：doc 'db' = { rev: 自增版本号, at: 最近更改时间 }
 *                        （权限需设为「所有用户可读写」，仅存一个数字，多端据此感知云端有更改）
 *   admin_config     —— 后端管理员配置：
 *                        doc 'password' = { value: '123' }（管理员密码，缺省 123）
 *                        doc 'openids'  = { list: [...] }（已登录过云端的管理员 openid）
 * 云存储：头像 / 语音 / 视频 / 照片等媒体文件（fileID 可直接用于 image / video / audio 组件）
 *
 * 集合权限（云开发控制台手动设置）：
 *   free_records / training_records / buddy_records / messages：「所有用户可读，仅创建者可写」
 *   —— 本人可读写 / 标记无效自己的记录，别人的记录只能读；admin_config 仅由云函数（服务端）读写。
 *   venue_supplements / venue_details：「所有用户可读写」（提交补充 / 跨端同步审核结果）。
 *
 * 无效数据（历史数据）策略：
 *   普通用户的删除 / 不找了 / 数据过期 → 云端只打 isHistory 标记（保留数据，不硬删除）；
 *   客户端检索时过滤无效数据，只看到有效数据；
 *   无效数据只有管理员可以处理（统计 / 按分类一键删除，见云函数 admin 的 historyStats / deleteHistory）。
 *
 * 后端管理（cloudfunctions/admin 云函数）：只有 admin（openid 在 openids 名单中，
 * 由管理员登录时用密码换取）可以执行删除他人记录 / 清理过期数据 / 修改管理员密码等操作。
 *
 * 客户端策略：本地 wx.storage 仍是同步渲染的数据源（离线可用）；
 *   syncAll() 在启动与每次写操作后调用 —— 推送本地新记录到云端、拉取远端记录合并到本地。
 */

/** 云开发环境 ID：在「云开发控制台 - 设置 - 环境设置」查看，替换成自己的环境 ID */
const CLOUD_ENV = 'cloud1-d4g179qdffd9382ac'

/** 表格模块：云端合并直接写表 storage 后调用 invalidateCache() 失效 allVenues 缓存 */
const tableMod = require('./table')
const { encodeVenueCode, decodeVenueCode, venueCodeFields } = tableMod
/** 场馆描述 / 音视频补充数据（正式覆盖 + 待审核表单） */
const venueInfo = require('./venueInfo')

/** 三张数据表的本地缓存 key（与 data/table-*.js 的 storageKey 一致） */
const TABLE_KEYS = ['table_free', 'table_training', 'table_buddy']
/** 场地条件字段已压缩进 venueCode，云端正式记录不再逐项存储 */
const VENUE_CODE_FIELDS = [
  'venueType', 'courtCount', 'hasFence', 'hasLight', 'hasCourt', 'hasNet', 'openMode'
]
/** 由 venueCode 指针决定是否检索 / 写入的可选字段 */
const VENUE_OPTIONAL_FIELDS = [
  'images', 'video', 'videoThumb', 'voice', 'voiceDuration', 'desc',
  'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime'
]
/** 不依赖特征值、始终需要的基础字段 */
const VENUE_BASE_FIELDS = [
  'id', 'category', 'name', 'address', 'phone', 'latitude', 'longitude', 'city', 'price',
  'creator', 'loginNick', 'createdAt', 'updatedAt', 'isHistory', 'expireAt',
  'locId', 'meetAt', 'meetTs', 'subtitle', 'badge', 'badgeColor', 'bg', 'venueCode'
]

/** 三类运行期记录分别写入的云端集合 */
const COL_FREE = 'free_records'
const COL_TRAINING = 'training_records'
const COL_BUDDY = 'buddy_records'
const RECORD_COLLECTIONS = { free: COL_FREE, training: COL_TRAINING, buddy: COL_BUDDY }
/** 场馆信息补充：待审核表单（用户提交）与审核通过后的正式覆盖（管理员审核写入） */
const COL_VENUE_SUPPLEMENTS = 'venue_supplements'
const COL_VENUE_DETAILS = 'venue_details'

/** 从记录内容或 id（u-<category>-...）推断分类 */
function recordCategory(row) {
  if (row && (row.category === 'free' || row.category === 'training' || row.category === 'buddy')) {
    return row.category
  }
  const m = row && String(row.id || '').match(/^u-(free|training|buddy)-/)
  return m ? m[1] : 'buddy'
}

/** 分类对应的云端集合 */
function recordCollection(category) {
  return RECORD_COLLECTIONS[category] || COL_BUDDY
}

/** 留言本地缓存 key（与 pages/index/index.js 的 MSG_KEY 一致） */
const MSG_KEY = 'buddy_messages'
/**
 * 待标记无效（历史数据）的云端记录 / 留言 id 队列：
 * 普通用户的删除 / 不找了 / 过期都不再硬删除云端数据，只打 isHistory 标记；
 * 标记失败的（如权限不足）留在队列中，下次同步重试；只有管理员可最终处理。
 */
const PENDING_INVALIDS = 'cloud_pending_invalids'
const PENDING_MSG_INVALIDS = 'cloud_pending_msg_invalids'
/** 地址已按最近 POI 回填过的云端记录（避免每次同步重复逆地理编码） */
const ADDR_BACKFILL_KEY = 'cloud_addr_backfilled'
/** 腾讯位置服务 Key（逆地理编码补全省略地址用） */
const LBS_KEY = 'TJXBZ-ST6L4-KYMUE-FFHEL-KDIXS-KWFSD'

/**
 * 数据库更改标志位（dirty flag）：
 * 任何对程序内部数据的更改（用户名 / 搭子 / 场地 / 留言 / 删除等）→ markDirty() 置 true；
 * 超过 30 秒自动置为 false；客户端 watcher 每 30 秒监测，为 true 时重新加载数据库各表数据。
 */
const DIRTY_KEY = 'cloud_db_dirty'
/** 本机已同步到的远端版本号（30 秒监测比对基准） */
const LAST_REV_KEY = 'cloud_last_rev'
/** 媒体上传缓存：本地路径 → 云存储 fileID（避免重复上传同一文件） */
const UPLOAD_CACHE_KEY = 'cloud_upload_cache'

let _inited = false
let _dirtyTimer = null
let _watcher = null
/** 同步进行中标记：避免 30 秒监测与写操作触发的同步重复执行 */
let _syncing = false
/** 同步完成回调（页面注册：云端有拉取 / 删除变化时刷新列表与地图） */
let _onSynced = null

/** 云开发是否可用（基础库支持且已配置环境）。
 * 未初始化但环境已配置时补初始化一次：覆盖模拟器热重载 / wx.cloud 就绪较晚等场景 */
function ready() {
  if (_inited && wx.cloud && typeof wx.cloud.database === 'function') return true
  if (!_inited && wx.cloud && CLOUD_ENV && CLOUD_ENV !== 'YOUR_ENV_ID') init()
  return _inited && wx.cloud && typeof wx.cloud.database === 'function'
}

/** 同步诊断日志（开发者工具控制台可见，便于排查数据未入云端的原因） */
function cloudLog(msg, detail) {
  try {
    console.log('[云同步] ' + msg, detail === undefined ? '' : detail)
  } catch (e) {
    /* 忽略 */
  }
}

/** 初始化云开发（app.js onLaunch 调用一次；ready() 也会补初始化），失败原因只提示一次 */
let _initFailLogged = false
function init() {
  if (!wx.cloud) {
    if (!_initFailLogged) {
      _initFailLogged = true
      cloudLog('初始化失败：基础库不支持 wx.cloud（请检查基础库版本 ≥ 2.2.3）')
    }
    return false
  }
  if (!CLOUD_ENV || CLOUD_ENV === 'YOUR_ENV_ID') {
    if (!_initFailLogged) {
      _initFailLogged = true
      cloudLog('初始化失败：CLOUD_ENV 未配置环境 ID（utils/cloud.js 顶部）')
    }
    return false
  }
  try {
    wx.cloud.init({ env: CLOUD_ENV, traceUser: true })
    _inited = true
    cloudLog('初始化成功，环境：' + CLOUD_ENV)
    startWatcher()
    return true
  } catch (e) {
    if (!_initFailLogged) {
      _initFailLogged = true
      cloudLog('初始化异常：' + (e && e.message))
    }
    return false
  }
}

/* ---------------- 数据库更改标志位（多端共用远端版本号） ---------------- */

/**
 * 多客户端场景：本地标志位只对本机有效，跨端更改通知用远端版本号
 * （集合 sync_flags，doc 'db'：{ rev: 自增版本号, at: 最近更改时间 }）。
 * 任一客户端更改数据 → bumpRemoteRev() 使 rev + 1；
 * 所有客户端每 30 秒读一次 rev，比本机已同步的 rev 新 → 重新加载数据库。
 */

/** 数据库有更改：本地标志位置 true（30 秒后自动置 false）+ 远端版本号 +1（通知其他端） */
function markDirty() {
  writeStorage(DIRTY_KEY, { dirty: true, at: Date.now() })
  if (_dirtyTimer) clearTimeout(_dirtyTimer)
  _dirtyTimer = setTimeout(() => {
    _dirtyTimer = null
    writeStorage(DIRTY_KEY, { dirty: false, at: Date.now() })
  }, 30000)
  bumpRemoteRev()
}

/** 远端版本号 +1（去重：并发时只发一次，完成后补发） */
let _bumping = false
let _bumpPending = false
let _bumpWarned = false
function bumpRemoteRev() {
  if (!ready()) return
  if (_bumping) {
    _bumpPending = true
    return
  }
  _bumping = true
  const inc = db().command.inc(1)
  const finish = () => {
    _bumping = false
    if (_bumpPending) {
      _bumpPending = false
      bumpRemoteRev()
    }
  }
  db()
    .collection('sync_flags')
    .doc('db')
    .update({ data: { rev: inc, at: Date.now() } })
    .then(finish)
    .catch(() => {
      // doc 不存在（首次使用）→ 创建
      db()
        .collection('sync_flags')
        .doc('db')
        .set({ data: { rev: 1, at: Date.now() } })
        .then(finish)
        .catch((e) => {
          // 集合 sync_flags 不存在 / 权限不足：只提示一次，不影响数据同步本身
          if (!_bumpWarned) {
            _bumpWarned = true
            cloudLog('远端版本号更新失败（不影响数据同步）：' + (e && e.errMsg ? e.errMsg : e && e.message) + ' —— 请在云开发控制台创建集合 sync_flags（权限：所有用户可读写）')
          }
          finish()
        })
    })
}

/** 读取远端版本号；不可用返回 -1（跳过跨端比对，回退本地标志位） */
async function getRemoteRev() {
  if (!ready()) return -1
  try {
    const res = await db().collection('sync_flags').doc('db').get()
    return Number(res.data && res.data.rev) || 0
  } catch (e) {
    return -1
  }
}

/** 读取标志位（true = 数据库有更改待重新加载） */
function isDirty() {
  const v = readStorage(DIRTY_KEY, null)
  return !!(v && v.dirty === true)
}

/** 清除标志位（同步完成后调用） */
function clearDirty() {
  if (_dirtyTimer) {
    clearTimeout(_dirtyTimer)
    _dirtyTimer = null
  }
  writeStorage(DIRTY_KEY, { dirty: false, at: Date.now() })
}

/** 客户端每 30 秒监测：远端版本号比本机已同步的新（其他端有更改）或本地标志位为 true → 重新加载。
 * 连续失败时按次数退避（1 分钟 × 次数，封顶 5 分钟），避免权限等永久性失败导致无限循环读写 */
let _failStreak = 0
let _retryNotBefore = 0
function startWatcher() {
  if (_watcher) return
  _watcher = setInterval(() => {
    if (!ready() || _syncing) return
    if (Date.now() < _retryNotBefore) return
    getRemoteRev().then((rev) => {
      const last = readStorage(LAST_REV_KEY, 0)
      if (rev > last) {
        cloudLog('远端版本号更新：' + rev + ' > ' + last)
        syncAll()
      } else if (isDirty()) {
        cloudLog('本地标志位待同步 → syncAll')
        syncAll()
      }
    })
  }, 30000)
}

function db() {
  return wx.cloud.database()
}

/** 单个媒体文件上传到云存储，返回 fileID（失败返回原路径）。
 * 上传前先查本地缓存（本地路径 → fileID），同一文件不重复上传 */
function uploadMedia(path) {
  return new Promise((resolve) => {
    if (!path || /^cloud:\/\//.test(path) || /^http/.test(path) || !ready()) {
      resolve(path)
      return
    }
    const cache = readStorage(UPLOAD_CACHE_KEY, {})
    if (cache && cache[path]) {
      resolve(cache[path])
      return
    }
    const ext = (String(path).split('.').pop() || 'bin').toLowerCase()
    const cloudPath = 'media/' + Date.now() + '-' + Math.floor(Math.random() * 100000) + '.' + ext
    wx.cloud.uploadFile({
      cloudPath,
      filePath: path,
      success: (res) => {
        if (res.fileID) {
          cache[path] = res.fileID
          writeStorage(UPLOAD_CACHE_KEY, cache)
        }
        resolve(res.fileID || path)
      },
      fail: () => resolve(path)
    })
  })
}

/** 把记录中的媒体字段（头像 / 语音 / 视频 / 封面 / 照片数组）上传到云存储 */
async function uploadRowMedia(row) {
  const out = Object.assign({}, row)
  out.avatar = await uploadMedia(row.avatar)
  out.voice = await uploadMedia(row.voice)
  out.video = await uploadMedia(row.video)
  out.videoThumb = await uploadMedia(row.videoThumb)
  const images = Array.isArray(row.images) ? row.images : []
  const up = []
  images.forEach((p) => up.push(uploadMedia(p)))
  out.images = await Promise.all(up)
  return out
}

/** 场馆补充表单 / 正式覆盖里的音视频上传 */
async function uploadVenueInfoMedia(item) {
  const out = Object.assign({}, item)
  out.voice = await uploadMedia(out.voice)
  out.video = await uploadMedia(out.video)
  out.videoThumb = await uploadMedia(out.videoThumb)
  const images = Array.isArray(out.images) ? out.images : []
  out.images = await Promise.all(images.map((url) => uploadMedia(url)))
  return out
}

/** 推送一条待审核补充表单到云端（普通用户创建，管理员拉取审核） */
async function pushSupplement(s) {
  if (!ready() || !s || !s.id) return false
  try {
    const data = await uploadVenueInfoMedia(s)
    await db().collection(COL_VENUE_SUPPLEMENTS).doc(s.id).set({ data })
    cloudLog('场馆补充表单已写入云端：' + s.id)
    return true
  } catch (e) {
    cloudLog('场馆补充表单推送失败（' + s.id + '）：' + (e && (e.errMsg || e.message)))
    return false
  }
}

/** 推送管理员审核后的正式覆盖到云端（内置场馆也能跨端生效） */
async function pushVenueDetail(id) {
  if (!ready() || !id || venueInfo.isImportedId(id)) return false
  const d = venueInfo.detailOf(id)
  if (!d) return false
  try {
    const data = await uploadVenueInfoMedia(d)
    data.venueId = id
    await db().collection(COL_VENUE_DETAILS).doc(id).set({ data })
    cloudLog('场馆正式信息已写入云端：' + id)
    return true
  } catch (e) {
    cloudLog('场馆正式信息推送失败（' + id + '）：' + (e && (e.errMsg || e.message)))
    return false
  }
}

/** 拉取云端场馆补充表单 / 正式覆盖，失败返回 null（不能当作云端为空） */
async function pullVenueInfo() {
  if (!ready()) return null
  const [supplements, details] = await Promise.all([
    pullAll(COL_VENUE_SUPPLEMENTS),
    pullAll(COL_VENUE_DETAILS)
  ])
  if (!supplements || !details) return null
  return { supplements, details }
}

/** 场馆补充数据推送失败：回退同步标记，下次重试 */
function resetSupplementSynced(id) {
  venueInfo.markSupplementSynced(id, false)
}

function resetDetailSynced(id) {
  venueInfo.markDetailSynced(id, false)
}

/** 推送 / 更新一条记录到云端（doc(id).set：存在则覆盖，不存在则创建）；失败打日志便于排查 */
async function pushRecord(row) {
  if (!ready() || !row || !row.id) {
    cloudLog('推送记录跳过（云端不可用或记录缺少 id）', row && row.id)
    return false
  }
  try {
    const data = await uploadRowMedia(row)
    if (row.category !== 'buddy') {
      const code = encodeVenueCode(row)
      data.venueCode = code
      VENUE_CODE_FIELDS.forEach((key) => { delete data[key] })
      // 只写指针命中的可选字段，不枚举整行内容
      const pointer = venueCodeFields(code)
      const optional = {}
      VENUE_OPTIONAL_FIELDS.forEach((key) => {
        optional[key] = data[key]
        delete data[key]
      })
      pointer.forEach((key) => {
        if (optional[key] !== undefined) data[key] = optional[key]
      })
    }
    data.cloudSynced = true
    const col = recordCollection(recordCategory(row))
    await db().collection(col).doc(row.id).set({ data })
    // 同步过程内部不再 markDirty / 抬远端 rev（避免同步自身触发下一轮同步形成循环）；
    // 其他端的通知由 syncAll 成功后统一 bump 一次
    cloudLog('记录已写入云端 ' + col + '：' + row.id, row.category)
    return true
  } catch (e) {
    cloudLog('记录推送失败（' + row.id + '）：' + (e && e.errMsg ? e.errMsg : e && e.message), e)
    return false
  }
}

/** 普通用户只检索有效数据：排除历史标记与已过期记录 */
function isValidDoc(d) {
  if (!d) return false
  if (d.isHistory === true) return false
  if (d.expireAt && Number(d.expireAt) <= Date.now()) return false
  return true
}

/**
 * 分页拉取整个集合：小程序端单次 get 上限 20 条。
 * 先取第一页：数据少时一次请求即结束；数据多时按 8 页并发推进，
 * 1800 条记录的网络往返由 90 轮压缩到约 12 轮。
 * 拉取失败返回 null（调用方跳过合并，绝不能当作"远端为空"误删本地已同步数据）。
 */
async function pullAll(collectionName) {
  const PAGE = 20
  const CONCURRENCY = 8
  const MAX = 2000
  const all = []
  const query = (s) =>
    db().collection(collectionName).orderBy('_id', 'asc').skip(s).limit(PAGE).get()
  try {
    const first = await query(0)
    const firstData = (first && first.data) || []
    all.push.apply(all, firstData)
    if (firstData.length < PAGE) return all.map((d) => Object.assign({}, d, { id: d._id }))
    let skip = PAGE
    while (skip < MAX) {
      const skips = []
      for (let i = 0; i < CONCURRENCY && skip + i * PAGE < MAX; i++) skips.push(skip + i * PAGE)
      const batches = await Promise.all(skips.map(query))
      let short = false
      batches.forEach((res) => {
        const data = (res && res.data) || []
        all.push.apply(all, data)
        if (data.length < PAGE) short = true
      })
      if (short) break
      skip += CONCURRENCY * PAGE
    }
    return all.map((d) => Object.assign({}, d, { id: d._id }))
  } catch (e) {
    cloudLog('拉取 ' + collectionName + ' 失败：' + (e && e.errMsg ? e.errMsg : e && e.message), e)
    return null
  }
}

/** 拉取云端全部记录（含历史标记，供多端删除同步；新增合并时再按有效性过滤）
 * 三张记录表分别拉取。 */
async function pullRecords() {
  if (!ready()) return null
  const cols = [COL_FREE, COL_TRAINING, COL_BUDDY]
  const categoryByCol = {}
  categoryByCol[COL_FREE] = 'free'
  categoryByCol[COL_TRAINING] = 'training'
  categoryByCol[COL_BUDDY] = 'buddy'
  const all = []
  const seen = {}
  const counts = {}
  for (const col of cols) {
    const rows = await pullAll(col)
    if (!rows) return null // 任一集合拉取失败都不能当作远端为空
    counts[col] = rows.length
    rows.forEach((d) => {
      // 集合即分类：写入端已去重，载入时不再校验记录自身 category / source，
      // training_records 一律按 training 载入，只要没被标记 isHistory 就显示。
      const doc = Object.assign({}, d, { category: categoryByCol[col] })
      if (doc.id === 'imp-free-39.714420%2C116.066823') {
        cloudLog('[免费球场诊断] 云端拉取命中：' + JSON.stringify({
          id: doc.id, category: doc.category, isHistory: doc.isHistory,
          expireAt: doc.expireAt, city: doc.city,
          latitude: doc.latitude, longitude: doc.longitude
        }))
      }
      if (!seen[doc.id]) {
        seen[doc.id] = true
        all.push(doc)
      }
    })
  }
  cloudLog(
    '拉取记录完成：free ' + (counts[COL_FREE] || 0) +
      ' / training ' + (counts[COL_TRAINING] || 0) +
      ' / buddy ' + (counts[COL_BUDDY] || 0) +
      ' 条，去重后 ' + all.length + ' 条'
  )
  return all
}

/** 标记云端记录无效（历史数据保留，不删除；创建者有写权限） */
async function invalidateRecord(id, category) {
  if (!ready() || !id) return false
  const col = recordCollection(category || recordCategory({ id }))
  try {
    await db().collection(col).doc(id).update({ data: { isHistory: true, invalidAt: Date.now() } })
    // 同步过程内部不再 markDirty / 抬远端 rev（理由同 pushRecord）
    return true
  } catch (e) {
    if (!isDocNotFound(e)) {
      cloudLog('记录标记无效失败（' + col + '/' + id + '）：' + (e && e.errMsg ? e.errMsg : e && e.message))
    }
    return false
  }
}

/** 检查云端单条记录是否有效：存在、未标记历史（isHistory）、未过期（expireAt）。
 * 返回 true = 有效（或无法判定，不阻断操作）；false = 云端已删除 / 标记历史 / 已过期 */
async function checkRecordValid(id, category) {
  if (!ready() || !id) return true
  const col = recordCollection(category || recordCategory({ id }))
  try {
    const res = await db().collection(col).doc(id).get()
    const d = res && res.data
    if (!d) {
      cloudLog('云端记录不存在（' + col + '/' + id + '）→ 视为无效')
      return false
    }
    if (d.isHistory === true) return false
    if (d.expireAt && Number(d.expireAt) <= Date.now()) return false
    return true
  } catch (e) {
    // 文档不存在（已被删除）→ 无效；其他错误（网络 / 权限）→ 不阻断，按有效处理
    if (isDocNotFound(e)) {
      cloudLog('云端记录不存在（' + col + '/' + id + '）→ 视为无效')
      return false
    }
    cloudLog(
      '云端记录有效性查询失败（' + col + '/' + id + '）：' + ((e && (e.errMsg || e.message)) || '') + '（按有效处理）',
      e
    )
    return true
  }
}

/**
 * 保存搭子前刷新：拉取云端三张记录表，只把搭子类有效数据合并到本地缓存；
 * 场馆有效性映射来自 free/training 两张表。
 * 校验（同一用户 2 小时约定间隔等）以云端有效数据为准 —— 本地缓存可能落后于其他端的发布。
 * 返回 true = 已按云端刷新本地；false = 云端不可用 / 拉取失败（本地数据保留，调用方中止发布）
 */
async function refreshBuddies() {
  if (!ready()) {
    cloudLog('保存前刷新跳过：云开发不可用')
    return false
  }
  try {
    const remote = await pullRecords()
    if (!remote) return false
    const buddyDocs = remote.filter((d) => d.category === 'buddy')
    const local = readStorage('table_buddy', [])
    let rows = Array.isArray(local) ? local.slice() : []
    if (!remote.length) {
      cloudLog('云端三张记录表均为空（拉取成功）→ 以云端为准，移除本地已同步搭子缓存')
    }
    // 场馆有效性映射：搭子关联的场馆记录丢失（云端不存在）或已标记历史 → 该搭子等同无效记录
    // （内置场地 id 非 u- 前缀、自定义选点无 locId，始终视为有效）
    const venueMap = {}
    remote.forEach((d) => {
      if (d && d.category !== 'buddy') venueMap[d.id] = d
    })
    const venueValid = (locId) => {
      if (!locId || String(locId).indexOf('u-') !== 0) return true
      const v = venueMap[locId]
      return !!v && v.isHistory !== true
    }
    let changed = false
    // 其他端已标记历史 / 已物理删除 / 云端已不存在（如云端被清空）/ 关联场馆已无效 的记录 → 本地同步移除（仅已同步过的行）
    const kept = rows.filter((r) => {
      if (!r || !r.id || !r.cloudSynced) return true
      const d = buddyDocs.find((x) => x.id === r.id)
      if (!d || d.isHistory === true) {
        changed = true
        return false
      }
      // 关联场馆丢失 / 标记历史 → 搭子等同无效，本地移除
      if (!venueValid(r.locId)) {
        changed = true
        return false
      }
      return true
    })
    rows = kept
    // 合并云端有效搭子（按 id 去重，内容变化则更新；云端为准）
    let merged = 0
    let skippedInvalid = 0
    let skippedVenue = 0
    buddyDocs.forEach((doc) => {
      // 历史 / 已过期（约定时间 + 2 小时后失效）：不进本机，也不显示
      if (!isValidDoc(doc)) {
        skippedInvalid++
        return
      }
      // 关联场馆丢失 / 标记历史 → 搭子等同无效：不合并，本地已有则移除
      if (!venueValid(doc.locId)) {
        skippedVenue++
        const idx = rows.findIndex((r) => r && r.id === doc.id)
        if (idx >= 0) {
          rows.splice(idx, 1)
          changed = true
        }
        return
      }
      const row = Object.assign({}, doc, { cloudSynced: true })
      delete row._openid
      const idx = rows.findIndex((r) => r && r.id === doc.id)
      if (idx >= 0) {
        if (!contentEq(rows[idx], doc)) {
          rows[idx] = row
          changed = true
          merged++
        }
      } else {
        rows.push(row)
        changed = true
        merged++
      }
    })
    if (changed) writeStorage('table_buddy', rows)
    cloudLog(
      '保存前刷新：云端搭子 ' + buddyDocs.length + ' 条（新增/更新合并 ' + merged +
        '，历史/过期跳过 ' + skippedInvalid +
        '，场馆无效跳过 ' + skippedVenue + '）' +
        (changed ? '，本地已更新' : '，本地无需更新')
    )
    return true
  } catch (e) {
    cloudLog('保存前刷新失败：' + (e && e.errMsg ? e.errMsg : e && e.message), e)
    return false
  }
}

/* ---------------- 登录用户记录（user 表） ---------------- */

/** 数据库查询指令对象（_.push 等；调用时获取，避免 init 时机问题） */
function cmd() {
  return db().command
}

/**
 * 判断一次云端文档操作错误是否为「文档不存在」：
 * - 服务端 / 部分版本报 errCode -502004 或 "not exist"
 * - 客户端 SDK 报 "cannot find document with _id xxx"（后附权限提示语，但实际是文档不存在）
 * 同一用户的登录文档按昵称确定性生成，报这个错就是文档还没建过
 */
function isDocNotFound(e) {
  if (!e) return false
  const msg = String(e.errMsg || e.message || '')
  return e.errCode === -502004 || /not exist/i.test(msg) || /cannot find document/i.test(msg)
}

/** 当前登录用户的登录文档 id（每用户一条，按昵称确定性生成）与本次会话在 sessions 数组中的下标 */
let _userDocId = null
let _userSessionIdx = -1

/** 登录文档 id：按昵称确定性生成 —— 同一用户永远只有这一条登录文档 */
function userSessionDocId(nick) {
  return 'ulog-' + encodeURIComponent(String(nick || '').trim())
}

/**
 * 获取登录者公网 IP：客户端无法直接取公网 IP，调云函数 userip 读调用上下文的 CLIENTIP。
 * 云函数未部署 / 调用失败 → 返回空字符串（不阻断登录记录，仅打一次日志）
 */
let _ipFailLogged = false
function fetchLoginIp() {
  return new Promise((resolve) => {
    wx.cloud.callFunction({ name: 'userip' })
      .then((res) => {
        const r = res && res.result
        if (!r || !r.ip) _ipFailLogged = false
        resolve((r && r.ip) || '')
      })
      .catch((e) => {
        if (!_ipFailLogged) {
          _ipFailLogged = true
          cloudLog(
            '获取登录 IP 失败（云函数 userip 未部署或调用失败）→ 本次登录记录不带 IP：' +
              ((e && (e.errMsg || e.message)) || '')
          )
        }
        resolve('')
      })
  })
}

/** 用户进入小程序：在**该用户的原登录文档**（ulog-昵称）上追加本次登录记录。
 * 文档结构：基本信息 + sessions 数组（[{ loginAt, exitAt }]，每次登录追加一项，退出时回写对应 exitAt）。
 * 流程：先判断 docId 文档是否存在（get 不存在报 -502004 / not exist）→ 不存在先生成空文档 →
 * 再 get / update 追加本次登录时间；集合不存在 / 云端不可用 / 权限不足时仅打日志，不阻断进入 */
async function userLogin(profile, location) {
  if (!ready() || !profile || !profile.nickname) {
    cloudLog('user 表登录记录跳过（云端不可用或无登录资料）')
    return
  }
  const nick = String(profile.nickname || '').trim()
  const docId = userSessionDocId(nick)
  const loginAt = Date.now()
  const loginLat = location && isFinite(Number(location.latitude)) ? Number(location.latitude) : 0
  const loginLng = location && isFinite(Number(location.longitude)) ? Number(location.longitude) : 0
  _userDocId = docId
  _userSessionIdx = -1

  // 0) 获取登录者公网 IP（云函数 userip；失败留空，不阻断登录记录）
  const ip = await fetchLoginIp()

  // 1) 先判断登录文档是否存在：get 不存在（-502004 / not exist）→ 置 exists = false
  let sessions = []
  let exists = true
  try {
    const res = await db().collection('user').doc(docId).get()
    sessions = (res && res.data && res.data.sessions) || []
  } catch (e) {
    if (isDocNotFound(e)) {
      // 文档不存在 → 后面先生成空文档
      exists = false
    } else {
      // 网络 / 权限等其他错误：不写入登录记录，仅打日志
      _userDocId = null
      cloudLog('user 表登录文档查询失败：' + ((e && (e.errMsg || e.message)) || '') + '（本次登录不记录）', e)
      return
    }
  }

  try {
    if (!exists) {
      // 2) 文档不存在 → 先生成空文档（基本信息 + 空 sessions 数组，登录记录随后追加）
      await db()
        .collection('user')
        .doc(docId)
        .set({
          data: {
            type: 'login',
            nickname: nick,
            avatar: profile.avatar || '',
            gender: profile.gender || '',
            intro: profile.intro || '',
            guest: !!profile.guest,
            createdAt: loginAt,
            updatedAt: loginAt,
            lastLoginLatitude: loginLat,
            lastLoginLongitude: loginLng,
            lastLoginAt: loginAt,
            sessions: []
          }
        })
      _userSessionIdx = 0
      cloudLog('登录文档不存在 → 已生成空文档（doc: ' + docId + '）')
    } else {
      // 原文档已存在：本次会话追加后的下标（退出时按它回写 exitAt）
      _userSessionIdx = sessions.length
    }

    // 3) 在原登录文档追加本次登录时间
    await db()
      .collection('user')
      .doc(docId)
      .update({
        data: {
          updatedAt: loginAt,
          lastIp: ip,
          lastLoginLatitude: loginLat,
          lastLoginLongitude: loginLng,
          lastLoginAt: loginAt,
          sessions: cmd().push([{
            loginAt: loginAt,
            exitAt: 0,
            ip: ip,
            latitude: loginLat,
            longitude: loginLng
          }])
        }
      })
    // 登录文档只是本机会话信息，不抬远端 rev / 不触发数据同步（避免无谓的全量读写）
    cloudLog(
      '登录时间已追加到原登录文档：' + nick +
        '（doc: ' + docId + '，第 ' + (_userSessionIdx + 1) + ' 次' + (ip ? '，IP: ' + ip : '，IP 未获取') + '）'
    )
  } catch (e) {
    _userDocId = null
    _userSessionIdx = -1
    cloudLog('user 表登录记录失败：' + (e && (e.errMsg || e.message) || ''), e)
  }
}

/** 用户退出（退到后台 / 页面卸载）：在原登录文档的本次登录记录（sessions[本次下标]）上补写退出时间。
 * 不新建文档；下标未知时回退为补写最后一条未退出的记录 */
async function userLogout() {
  if (!ready() || !_userDocId) return
  const docId = _userDocId
  const idx = _userSessionIdx
  _userDocId = null
  _userSessionIdx = -1
  try {
    // 读原文档 → 回写本次会话的 exitAt → 整体更新 sessions（避免数组下标点号路径的兼容问题）
    const res = await db().collection('user').doc(docId).get()
    const sessions = (res && res.data && res.data.sessions) || []
    if (idx >= 0 && sessions[idx]) {
      sessions[idx].exitAt = Date.now()
    } else {
      // 兜底：补写最后一条还没退出时间的记录
      for (let i = sessions.length - 1; i >= 0; i--) {
        if (sessions[i] && !sessions[i].exitAt) {
          sessions[i].exitAt = Date.now()
          break
        }
      }
    }
    await db()
      .collection('user')
      .doc(docId)
      .update({ data: { sessions: sessions, updatedAt: Date.now() } })
    // 退出时间只写本机登录文档，不抬远端 rev / 不触发数据同步
    cloudLog('本次退出时间已补记到原登录文档（doc: ' + docId + '）')
  } catch (e) {
    cloudLog('user 表退出时间记录失败（' + docId + '）：' + (e && e.errMsg ? e.errMsg : e && e.message), e)
  }
}

/* ---------------- 留言 ---------------- */

async function pushMsg(msg) {
  if (!ready() || !msg || !msg.id) {
    cloudLog('推送留言跳过（云端不可用或留言缺少 id）', msg && msg.id)
    return false
  }
  try {
    const data = await uploadRowMedia(msg)
    data.cloudSynced = true
    await db().collection('messages').doc(msg.id).set({ data })
    // 同步过程内部不再 markDirty / 抬远端 rev（理由同 pushRecord）
    cloudLog('留言已写入云端 messages：' + msg.id)
    return true
  } catch (e) {
    cloudLog('留言推送失败（' + msg.id + '）：' + (e && e.errMsg ? e.errMsg : e && e.message), e)
    return false
  }
}

/** 拉取云端全部留言；失败返回 null（与记录一致，避免误判远端为空） */
async function pullMsgs() {
  if (!ready()) return null
  return pullAll('messages')
}

/** 标记云端留言无效（历史数据保留，不删除） */
async function invalidateMsg(id) {
  if (!ready() || !id) return false
  try {
    await db()
      .collection('messages')
      .doc(id)
      .update({ data: { isHistory: true, invalidAt: Date.now() } })
    // 同步过程内部不再 markDirty / 抬远端 rev（理由同 pushRecord）
    return true
  } catch (e) {
    cloudLog('留言标记无效失败（' + id + '）：' + (e && e.errMsg ? e.errMsg : e && e.message))
    return false
  }
}

/** 按搭子记录 id 批量标记关联留言无效（仅创建者自己的留言有权限） */
async function invalidateMsgsByBuddy(buddyId) {
  if (!ready() || !buddyId) return false
  try {
    await db()
      .collection('messages')
      .where({ buddyId })
      .update({ data: { isHistory: true, invalidAt: Date.now() } })
    markDirty()
    return true
  } catch (e) {
    return false
  }
}

/* ---------------- 待删除队列与合并 ---------------- */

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
    /* 忽略 */
  }
}

/** 地址是否为空 / null / 未填写地址 */
function missingVenueAddress(address) {
  const raw = String(address == null ? '' : address).trim()
  return !raw || /^(null|未填写地址|暂无地址|批量导入)$/i.test(raw)
}

/** 坐标 → 最近 POI 地址 */
function geocodePoiAddress(point) {
  return new Promise((resolve) => {
    if (!LBS_KEY || !point || point.latitude == null || point.longitude == null) {
      resolve('')
      return
    }
    wx.request({
      url: 'https://apis.map.qq.com/ws/geocoder/v1/',
      data: {
        location: point.latitude + ',' + point.longitude,
        key: LBS_KEY,
        get_poi: 1
      },
      timeout: 5000,
      success: (res) => {
        const body = res && res.data ? res.data : {}
        if (body.status !== 0) {
          resolve('')
          return
        }
        const result = body.result || {}
        const poi = (result.pois || [])[0] || {}
        resolve(
          String(
            poi.address || poi.title || poi.name ||
              (result.formatted_addresses && result.formatted_addresses.recommend) ||
              result.address || ''
          ).trim()
        )
      },
      fail: () => resolve('')
    })
  })
}

/** 同步拉取到的场馆地址缺失时，用最近 POI 回填本地与云端 */
async function backfillRemoteAddresses(remote) {
  if (!Array.isArray(remote)) return 0
  const done = readStorage(ADDR_BACKFILL_KEY, {}) || {}
  const targets = remote.filter((d) => {
    if (!d || (d.category !== 'free' && d.category !== 'training')) return false
    if (done[d.id] || !missingVenueAddress(d.address)) return false
    const lat = Number(d.latitude)
    const lng = Number(d.longitude)
    return isFinite(lat) && isFinite(lng)
  })
  if (!targets.length) return 0
  let filled = 0
  for (let i = 0; i < targets.length; i += 10) {
    await Promise.all(
      targets.slice(i, i + 10).map(async (doc) => {
        const address = await geocodePoiAddress({
          latitude: Number(doc.latitude),
          longitude: Number(doc.longitude)
        })
        if (!address) return
        doc.address = address
        let updated = false
        try {
          await db().collection(recordCollection(doc.category)).doc(doc.id).update({
            data: { address, updatedAt: Date.now() }
          })
          updated = true
        } catch (e) {
          cloudLog('场馆地址回填云端失败，尝试云函数接口（' + doc.id + '）')
        }
        if (!updated) {
          const res = await callAdmin('updateVenueAddress', {
            id: doc.id,
            category: doc.category,
            address
          }).catch(() => null)
          if (res && res.ok) {
            updated = true
          } else {
            cloudLog('场馆地址回填云端失败（' + doc.id + '）：' + ((res && res.msg) || '云函数未部署'))
          }
        }
        // 只有云端写入成功才标记完成，失败时下次同步继续重试
        if (updated) {
          done[doc.id] = true
          filled++
        }
      })
    )
  }
  writeStorage(ADDR_BACKFILL_KEY, done)
  return filled
}

/** 本地删除记录：加入待标记无效队列，下次同步时在云端打 isHistory 标记
 * 队列项带 category，确保本地行已删除后仍能定位到对应的云端集合；兼容旧版纯 id 队列项 */
function markRecordInvalid(id, category) {
  if (!id) return
  const cat = category || recordCategory({ id })
  const list = readStorage(PENDING_INVALIDS, []) || []
  const exists = list.some((x) => (typeof x === 'string' ? x : x && x.id) === id)
  if (!exists) list.push({ id, category: cat })
  writeStorage(PENDING_INVALIDS, list)
  markDirty()
}

function markMsgInvalid(id) {
  if (!id) return
  const list = readStorage(PENDING_MSG_INVALIDS, []) || []
  if (list.indexOf(id) < 0) list.push(id)
  writeStorage(PENDING_MSG_INVALIDS, list)
  markDirty()
}

/** 判断本地行与云端文档内容是否一致（忽略同步标记 / openid / 元信息），一致则跳过写入 */
function contentEq(local, remote) {
  const strip = (o) => {
    const c = Object.assign({}, o)
    delete c.cloudSynced
    delete c._openid
    delete c.id
    if (c.category !== 'buddy') {
      // 明细字段必须参与比较：否则只改 desc/images/video 而 venueCode 没变时，
      // 云端变化会被误判为相同，其他客户端永远拿不到更新。
      VENUE_CODE_FIELDS.forEach((key) => { delete c[key] })
      c.venueCode = c.venueCode || encodeVenueCode(c)
    }
    return JSON.stringify(c)
  }
  return strip(local) === strip(remote)
}

/**
 * 全量同步：推送本地新增 → 清理待删除 → 拉取云端合并
 * 优化：只推未同步的行 / 复用已上传媒体 / 拉取按 id 与内容去重，避免重复操作；
 * 同步进行中（_syncing）不再重入；全部推送成功才清标志位（失败保留，30 秒监测自动重试）。
 * 返回 Promise<{pushed, pushFailed, pulled, msgsPulled, removed}>
 */
async function syncAll() {
  const out = {
    pushed: 0,
    pushFailed: 0,
    pulled: 0,
    msgsPulled: 0,
    venueInfoPulled: 0,
    removed: 0,
    invalidated: 0,
    addressFilled: 0
  }
  if (!ready()) {
    // 逐项打印失败原因，定位是哪一环不通（模拟器常见：基础库过低 / 测试号 / 账号无云环境权限）
    cloudLog(
      '同步跳过：云开发不可用 —— ' +
        'wx.cloud:' + (typeof wx.cloud) +
        '，已初始化:' + _inited +
        '，环境ID:' + (CLOUD_ENV || '未配置') +
        '（模拟器请检查：调试基础库 ≥ 2.2.3 / 工具登录账号是否有该云环境权限 / 是否以测试号打开项目）'
    )
    return out
  }
  // 已有同步在跑时等待其结束，避免管理员保存后的这次 syncAll 被直接跳过
  if (_syncing) {
    for (let i = 0; i < 20 && _syncing; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (_syncing) return out
  }
  _syncing = true
  try {
    await doSyncAll(out)
    // 推送全部成功才清标志位；有失败保留 dirty，30 秒监测自动重试（带退避）
    if (out.pushFailed > 0) {
      _failStreak++
      _retryNotBefore = Date.now() + Math.min(_failStreak * 60000, 300000)
      cloudLog(
        '同步完成但有 ' + out.pushFailed + ' 条推送失败，标志位保留；' +
          _failStreak + ' 次连续失败 → ' + Math.round((_retryNotBefore - Date.now()) / 1000) + ' 秒后再重试'
      )
    } else {
      // 本次同步向云端写入了新数据（推送 / 打历史标记）→ 统一抬一次远端 rev 通知其他端；
      // 先 bump 再读 rev，本机已同步版本号包含自身 bump，不会自我触发下一轮同步
      if (out.pushed > 0 || out.invalidated > 0) bumpRemoteRev()
      const rev = await getRemoteRev()
      if (rev >= 0) writeStorage(LAST_REV_KEY, rev)
      clearDirty()
      _failStreak = 0
      _retryNotBefore = 0
    }
    cloudLog('同步完成：推送 ' + out.pushed + '（失败 ' + out.pushFailed + '）、标记历史 ' + out.invalidated + '、拉取记录 ' + out.pulled + '、拉取留言 ' + out.msgsPulled + '、同步删除 ' + out.removed)
    if (_onSynced && (out.pulled || out.msgsPulled || out.venueInfoPulled || out.removed)) {
      try {
        _onSynced(out)
      } catch (e) {
        /* 页面回调异常不阻断同步 */
      }
    }
  } catch (e) {
    _failStreak++
    _retryNotBefore = Date.now() + Math.min(_failStreak * 60000, 300000)
    cloudLog(
      '同步异常：' + (e && e.message) + '；' +
        _failStreak + ' 次连续失败 → ' + Math.round((_retryNotBefore - Date.now()) / 1000) + ' 秒后再重试',
      e
    )
    // 异常时不清标志位，退避后由 30 秒监测自动重试
  } finally {
    _syncing = false
  }
  return out
}

/** 注册同步完成回调：云端拉取 / 删除变化后通知页面刷新（多客户端数据一致性） */
function onSynced(cb) {
  _onSynced = typeof cb === 'function' ? cb : null
}

/** 推送失败的行回退 cloudSynced 标记（多端删除同步时避免被误判为远端已删除） */
function resetCloudSynced(id) {
  if (!id) return
  for (const key of TABLE_KEYS) {
    const rows = readStorage(key, [])
    if (!Array.isArray(rows)) continue
    const idx = rows.findIndex((r) => r && r.id === id)
    if (idx >= 0) {
      rows[idx] = Object.assign({}, rows[idx], { cloudSynced: false })
      writeStorage(key, rows)
      return
    }
  }
}

async function doSyncAll(out) {

  // 1. 推送本地未同步过的记录（三张表）；等待全部推送完成，失败回退标记
  const pushTasks = []
  TABLE_KEYS.forEach((key) => {
    const rows = readStorage(key, [])
    if (!Array.isArray(rows)) return
    const unsynced = rows.filter((r) => r && r.id && !r.cloudSynced)
    if (!unsynced.length) return
    out.pushed += unsynced.length
    // 标记后再推（异步）：避免重复推送
    const marked = rows.map((r) => (r && !r.cloudSynced && r.id ? Object.assign({}, r, { cloudSynced: true }) : r))
    writeStorage(key, marked)
    unsynced.forEach((r) => {
      pushTasks.push(
        pushRecord(marked.find((x) => x.id === r.id)).then((ok) => {
          if (!ok) {
            resetCloudSynced(r.id)
            out.pushFailed++
          }
        })
      )
    })
  })

  // 2. 推送本地未同步的留言；失败回退标记
  const msgs = readStorage(MSG_KEY, [])
  if (Array.isArray(msgs)) {
    const unsyncedMsgs = msgs.filter((m) => m && m.id && !m.cloudSynced)
    if (unsyncedMsgs.length) {
      const markedMsgs = msgs.map((m) => (m && !m.cloudSynced && m.id ? Object.assign({}, m, { cloudSynced: true }) : m))
      writeStorage(MSG_KEY, markedMsgs)
      unsyncedMsgs.forEach((m) => {
        pushTasks.push(
          pushMsg(markedMsgs.find((x) => x.id === m.id)).then((ok) => {
            if (!ok) {
              resetMsgSynced(m.id)
              out.pushFailed++
            }
          })
        )
      })
    }
  }
  // 2b. 推送场馆补充表单（用户提交）与正式覆盖（管理员审核）
  venueInfo.supplements().filter((s) => s && s.id && !s.cloudSynced).forEach((s) => {
    const id = s.id
    const marked = Object.assign({}, s, { cloudSynced: true })
    venueInfo.markSupplementSynced(id, true)
    out.pushed++
    pushTasks.push(
      pushSupplement(marked).then((ok) => {
        if (!ok) {
          resetSupplementSynced(id)
          out.pushFailed++
        }
      })
    )
  })
  Object.keys(venueInfo.details()).forEach((id) => {
    const d = venueInfo.detailOf(id)
    if (!d || d.cloudSynced) return
    venueInfo.saveDetail(id, { cloudSynced: true })
    out.pushed++
    pushTasks.push(
      pushVenueDetail(id).then((ok) => {
        if (!ok) {
          resetDetailSynced(id)
          out.pushFailed++
        }
      })
    )
  })
  // 等待推送全部结束（成功 / 失败都继续后续步骤）
  await Promise.all(pushTasks)

  // 3. 处理待标记无效队列：云端打 isHistory 标记（不删除）；失败保留待下次重试
  const invIds = readStorage(PENDING_INVALIDS, [])
  if (invIds.length) {
    const rest = []
    for (const item of invIds) {
      const id = typeof item === 'string' ? item : item && item.id
      const cat = typeof item === 'string' ? recordCategory({ id }) : item && item.category
      if (await invalidateRecord(id, cat)) out.invalidated++
      else rest.push(item)
    }
    writeStorage(PENDING_INVALIDS, rest)
  }
  const invMsgIds = readStorage(PENDING_MSG_INVALIDS, [])
  if (invMsgIds.length) {
    const restMsgs = []
    for (const id of invMsgIds) {
      if (await invalidateMsg(id)) out.invalidated++
      else restMsgs.push(id)
    }
    writeStorage(PENDING_MSG_INVALIDS, restMsgs)
  }

  // 4. 拉取云端记录合并到本地（多端一致：云端为准）
  //  - 远端标记 isHistory / 已物理删除 → 本地同步移除（其他端的删除在本机生效）
  //  - 远端有效记录：按 id 与内容去重合并；新增只收有效数据（历史 / 过期不进本机）
  //  - 拉取失败（网络）→ 跳过合并，本地数据保留
  //  - 拉取成功但远端为空（如云端数据被清空）→ 以云端为准：本地已同步记录全部移除
  // 记录与留言互不依赖：并发拉取，省掉一段串行网络往返
  const remoteMsgsPromise = pullMsgs()
  const remoteVenueInfoPromise = pullVenueInfo()
  const remote = await pullRecords()
  if (!remote) {
    cloudLog('跳过记录合并（拉取失败，本地数据保留）')
    return
  }
  // 场馆地址为空 / null / 未填写地址：用该坐标最近 POI 回填，并写回云端
  out.addressFilled = await backfillRemoteAddresses(remote)
  if (!remote.length) {
    cloudLog('云端三张记录表均为空（拉取成功）→ 以云端为准，移除本地已同步缓存记录')
  }
  const remoteMap = {}
  remote.forEach((d) => {
    remoteMap[d.id] = d
  })
  const tableRows = {}
  TABLE_KEYS.forEach((key) => {
    const rows = readStorage(key, [])
    tableRows[key] = Array.isArray(rows) ? rows : []
  })
  const dirtyKeys = {}

  // 4a. 跨端删除同步：本地已同步的行，远端已标记历史或已物理删除 → 本地移除
  TABLE_KEYS.forEach((key) => {
    const rows = tableRows[key]
    const kept = rows.filter((r) => {
      if (!r || !r.id || !r.cloudSynced) return true // 本地新增未推送成功 / 内置示例：保留
      const d = remoteMap[r.id]
      if (d && d.isHistory === true) return false // 其他端标记历史 → 本机同步移除
      if (!d) return false // 远端已物理删除（管理员清理历史）→ 本机同步移除
      return true
    })
    if (kept.length !== rows.length) {
      out.removed += rows.length - kept.length
      tableRows[key] = kept
      dirtyKeys[key] = true
    }
  })

  // 4b. 合并远端有效记录
  const keyByCat = { free: 'table_free', training: 'table_training', buddy: 'table_buddy' }
  remote.forEach((doc) => {
    if (!isValidDoc(doc)) return // 历史 / 过期：不进本机（上面已同步移除本地已有行）
    if (doc.id === 'imp-free-39.714420%2C116.066823') {
      cloudLog('[场馆拉取] 目标记录：' + JSON.stringify({
        id: doc.id,
        desc: doc.desc,
        images: (doc.images || []).length,
        media: (doc.media || []).length,
        video: doc.video,
        venueCode: doc.venueCode,
        updatedAt: doc.updatedAt
      }))
    }
    let found = null
    let idx = -1
    for (const key of TABLE_KEYS) {
      const rows = tableRows[key]
      idx = rows.findIndex((r) => r && r.id === doc.id)
      if (idx >= 0) {
        found = key
        break
      }
    }
    const localRow = found ? tableRows[found][idx] : null
    let row = Object.assign({}, doc, { cloudSynced: true })
    if (doc.category !== 'buddy' && doc.venueCode) {
      const decoded = decodeVenueCode(doc.venueCode, localRow || doc)
      if (decoded) {
        // 保留云端所有字段（含 desc / images / video / voice），再叠加 code 解码出的条件字段；
        // media 是旧的派生字段：清空它，避免 images 删除后旧媒体被回退读取。
        row = Object.assign({}, doc, decoded, { media: [], cloudSynced: true })
      }
    }
    delete row._openid
    const targetKey = keyByCat[doc.category] || 'table_buddy'
    if (found) {
      // 旧数据曾按腾讯 category 落进 table_buddy：迁移到集合对应的表，
      // 否则会被「清除超过 2 小时的搭子」当成过期搭子清掉
      if (found !== targetKey) {
        tableRows[found].splice(idx, 1)
        tableRows[targetKey].push(row)
        dirtyKeys[found] = true
        dirtyKeys[targetKey] = true
        out.pulled++
      } else if (!tableRows[found][idx].cloudSynced && !contentEq(tableRows[found][idx], doc)) {
        // 本地刚修改、尚未推云成功：不能被旧云端内容覆盖
      } else if (!contentEq(tableRows[found][idx], doc)) {
        // 本地已有该 id：内容一致 → 跳过（避免重复写入与页面重建）
        tableRows[found][idx] = row
        dirtyKeys[found] = true
        out.pulled++
      }
    } else {
      // 远端有、本地没有：按集合对应的分类落到本地缓存
      tableRows[targetKey].push(row)
      dirtyKeys[targetKey] = true
      out.pulled++
    }
  })
  Object.keys(dirtyKeys).forEach((key) => writeStorage(key, tableRows[key]))
  // 云端合并直接写表 storage（绕过 table.js 写函数）→ 失效 allVenues 缓存，
  // 否则「附近搭子」页签的定时器会一直用合并前的旧数据渲染
  if (Object.keys(dirtyKeys).length) tableMod.invalidateCache()

  // 5. 拉取云端留言合并到本地（按 id 与内容去重，仅新增 / 变化的写入；跨端删除同步）
  //    拉取失败 → 跳过留言合并（本地数据保留）
  const remoteMsgs = await remoteMsgsPromise
  if (!remoteMsgs) {
    cloudLog('跳过留言合并（拉取失败，本地数据保留）')
    return
  }
  const local = readStorage(MSG_KEY, [])
  // 5a. 其他端标记历史 / 已物理删除的留言 → 本机同步移除
  const keptMsgs = local.filter((m) => {
    if (!m || !m.id || !m.cloudSynced) return true
    const d = remoteMsgs.find((x) => x.id === m.id)
    if (d && d.isHistory === true) return false
    if (!d) return false
    return true
  })
  if (keptMsgs.length !== local.length) {
    out.removed += local.length - keptMsgs.length
    writeStorage(MSG_KEY, keptMsgs)
    local.length = 0
    keptMsgs.forEach((m) => local.push(m))
  }
  if (remoteMsgs.length) {
    const map = {}
    local.forEach((m) => {
      if (m && m.id) map[m.id] = m
    })
    let msgDirty = false
    remoteMsgs.forEach((m) => {
      if (!isValidDoc(m)) return
      if (!map[m.id]) {
        const c = Object.assign({}, m, { cloudSynced: true })
        delete c._openid
        local.push(c)
        map[m.id] = c
        out.msgsPulled++
        msgDirty = true
      } else if (!contentEq(map[m.id], m)) {
        // 远端内容更新（如本人改密码外的字段变化）→ 以云端为准覆盖
        const i = local.findIndex((x) => x && x.id === m.id)
        if (i >= 0) {
          local[i] = Object.assign({}, m, { cloudSynced: true })
          delete local[i]._openid
          msgDirty = true
        }
      }
    })
    if (msgDirty) writeStorage(MSG_KEY, local)
  }

  // 6. 拉取场馆补充表单 / 正式覆盖：跨端一致，审核状态以云端为准
  const remoteVenueInfo = await remoteVenueInfoPromise
  if (remoteVenueInfo) {
    const localSupps = venueInfo.supplements()
    let suppDirty = false
    remoteVenueInfo.supplements.forEach((doc) => {
      const row = Object.assign({}, doc, { id: doc.id || doc._id, cloudSynced: true })
      delete row._openid
      const idx = localSupps.findIndex((s) => s && s.id === row.id)
      if (idx < 0) {
        localSupps.push(row)
        suppDirty = true
        out.venueInfoPulled++
      } else if (!contentEq(localSupps[idx], row)) {
        localSupps[idx] = row
        suppDirty = true
        out.venueInfoPulled++
      }
    })
    if (suppDirty) {
      // 批量结果直接落 storage（addSupplement 只用于单条）
      try {
        wx.setStorageSync(venueInfo.SUPPLEMENT_KEY, localSupps)
      } catch (e) {
        /* 忽略 */
      }
    }
    const localDetails = venueInfo.details()
    let detailDirty = false
    remoteVenueInfo.details.forEach((doc) => {
      const id = doc.venueId || doc.id
      if (!id || venueInfo.isImportedId(id)) return
      const row = Object.assign({}, doc, { cloudSynced: true })
      delete row._openid
      delete row.id
      delete row._id
      if (!localDetails[id] || !contentEq(localDetails[id], row)) {
        localDetails[id] = row
        detailDirty = true
        out.venueInfoPulled++
      }
    })
    if (detailDirty) {
      try {
        wx.setStorageSync(venueInfo.DETAIL_KEY, localDetails)
      } catch (e) {
        /* 忽略 */
      }
    }
  }

  return out
}

/* ---------------- 后端管理（仅 admin） ---------------- */

/**
 * 管理员登录云端：校验密码（缺省 123），通过后把当前用户 openid
 * 记入 admin_config.openids 名单 —— 之后即可执行后端管理操作
 */
function adminLogin(password) {
  return new Promise((resolve) => {
    if (!ready()) {
      resolve({ ok: false, msg: '云开发未配置' })
      return
    }
    wx.cloud.callFunction({
      name: 'admin',
      data: { action: 'login', password },
      success: (res) => resolve(res.result || { ok: false }),
      fail: (e) => {
        const err = (e && (e.errMsg || e.message)) || '未知错误'
        cloudLog('云函数 admin 未部署或调用失败：' + err)
        resolve({ ok: false, msg: '云函数调用失败：' + err })
      }
    })
  })
}

/** 修改云端管理员密码 */
function adminSetPassword(password) {
  return callAdmin('setPassword', { password })
}

/** 管理员把云端任意球场 / 场馆 / 搭子记录标记为历史数据（不删除）
 * category 决定操作哪张云端记录表；缺省时按 id 前缀推断 */
function adminMarkVenueInvalid(id, category) {
  return callAdmin('markVenueInvalid', { id, category: category || recordCategory({ id }) })
}

/** 管理员把云端任意搭子记录标记为历史数据（含关联留言标记，不删除） */
function adminMarkBuddyInvalid(id) {
  return callAdmin('markMsgsInvalidByBuddy', { buddyId: id }).then(() =>
    callAdmin('markVenueInvalid', { id, category: 'buddy' })
  )
}

/** 管理员把某条搭子关联的全部留言标记为历史数据（不删除） */
function adminMarkMsgsInvalidByBuddy(buddyId) {
  return callAdmin('markMsgsInvalidByBuddy', { buddyId })
}

/** 管理员把云端任意留言标记为历史数据（不删除） */
function adminMarkMsgInvalid(id) {
  return callAdmin('markMsgInvalid', { id })
}

/** 管理员把云端已过期数据标记为历史数据保留（不删除） */
function adminMarkExpired() {
  return callAdmin('markExpired', {})
}

/** 管理员查询历史数据统计（free / training / buddy / message） */
function adminHistoryStats() {
  return callAdmin('historyStats', {})
}

/** 管理员按分类一键删除历史数据：cat = free | training | buddy | message | all */
function adminDeleteHistory(cat) {
  return callAdmin('deleteHistory', { cat })
}

/** 管理员批量导入 / 更新云端球场场馆：records = [{ name, latitude, longitude, category }] */
function adminImportVenueRecords(records) {
  return callAdmin('importVenueRecords', { records })
}

/** 管理员一键备份：云端打包数据 + 音视频为 zip，返回 fileID */
function createBackup() {
  return callAdmin('createBackup')
}

function callAdmin(action, data) {
  return new Promise((resolve) => {
    if (!ready()) {
      resolve({ ok: false, msg: '云开发未配置' })
      return
    }
    wx.cloud.callFunction({
      name: 'admin',
      data: Object.assign({ action }, data || {}),
      success: (res) => {
        const result = res.result || { ok: false }
        // 管理端操作成功 = 数据库有更改 → 标志位置 true（30 秒内各端重新加载）
        if (result.ok) markDirty()
        else cloudLog('管理操作失败（' + action + '）：' + (result.msg || '未知'))
        resolve(result)
      },
      fail: (e) => {
        const err = (e && (e.errMsg || e.message)) || '未知错误'
        cloudLog('云函数调用失败（' + action + '）：' + err + ' —— 请确认已在开发者工具部署 cloudfunctions/admin')
        resolve({ ok: false, msg: '云函数调用失败：' + err })
      }
    })
  })
}

/** 将补全后的场馆地址写入云端记录（仅允许写入缺失地址） */
function updateVenueAddress(id, category, address) {
  return callAdmin('updateVenueAddress', { id, category, address })
}

/** 管理员保存：直接写入正式云端场馆记录 */
function updateVenueRecord(id, category, patch) {
  return callAdmin('updateVenueRecord', { id, category, patch })
}

/** 推送失败的留言回退 cloudSynced 标记 */
function resetMsgSynced(id) {
  const msgs = readStorage(MSG_KEY, [])
  if (!Array.isArray(msgs)) return
  const idx = msgs.findIndex((m) => m && m.id === id)
  if (idx >= 0) {
    msgs[idx] = Object.assign({}, msgs[idx], { cloudSynced: false })
    writeStorage(MSG_KEY, msgs)
  }
}

/* ---------------- 用户账号（user 集合，type = 'account' 的账号文档） ---------------- */

/** 用户账号文档 id：按昵称确定性生成（同一个昵称在云端只有一个账号文档） */
function userAccountId(nick) {
  return 'uacc-' + encodeURIComponent(String(nick || '').trim())
}

/** 管理端新增 / 更新用户：以昵称为文档 id 写入 user 集合（type = 'account'） */
async function pushUserAccount(profile) {
  if (!ready() || !profile || !profile.nickname) return false
  const nick = String(profile.nickname).trim()
  try {
    await db()
      .collection('user')
      .doc(userAccountId(nick))
      .set({
        data: {
          type: 'account',
          nickname: nick,
          avatar: profile.avatar || '',
          gender: profile.gender || '',
          intro: profile.intro || '',
          contact: profile.contact || '',
          createdAt: profile.createdAt || Date.now(),
          isHistory: false,
          updatedAt: Date.now()
        }
      })
    markDirty()
    cloudLog('用户账号已写入云端 user 表：' + nick)
    return true
  } catch (e) {
    cloudLog('用户账号写入云端失败（' + nick + '）：' + (e && e.errMsg ? e.errMsg : e && e.message))
    return false
  }
}

/**
 * 管理端用户列表同步：拉取云端 user 集合账号文档（type = 'account'），以云端为准合并本地注册用户列表。
 *  - 本地有、云端没有的用户 → 先补写入云端（使云端成为完整主库）
 *  - 云端已标记 isHistory 的用户 → 本地同步移除
 * 返回 true = 同步成功；false = 云端不可用 / 拉取失败（本地列表保留）
 */
async function refreshUsers(localUsers) {
  if (!ready()) {
    cloudLog('用户列表同步跳过：云开发不可用')
    return false
  }
  const base = Array.isArray(localUsers) ? localUsers.filter((u) => u && u.nickname) : []
  // 1) 本地有、云端没有的账号 → 补写云端
  try {
    const res = await db().collection('user').where({ type: 'account' }).limit(1000).get()
    const cloudMap = {}
    ;(res.data || []).forEach((d) => {
      cloudMap[d.nickname] = d
    })
    for (const u of base) {
      const d = cloudMap[u.nickname]
      if (!d) {
        await pushUserAccount(u)
      } else if (d.isHistory === true) {
        // 云端已删除的用户 → 本地移除（在返回的列表里过滤掉）
        continue
      }
    }
    // 2) 以云端为准重建本地列表：云端非历史账号 + 本地与云端资料合并
    const merged = []
    ;(res.data || []).forEach((d) => {
      if (d.isHistory === true) return
      const local = base.find((u) => u.nickname === d.nickname) || {}
      merged.push({
        nickname: d.nickname,
        avatar: local.avatar || d.avatar || '',
        gender: local.gender || d.gender || '',
        intro: local.intro || d.intro || '',
        contact: local.contact || d.contact || '',
        createdAt: d.createdAt || local.createdAt || 0
      })
    })
    cloudLog('用户列表已按云端同步：云端账号 ' + merged.length + ' 个')
    return merged
  } catch (e) {
    cloudLog('用户列表同步失败（user 集合）：' + (e && e.errMsg ? e.errMsg : e && e.message))
    return false
  }
}

/** 管理端删除用户（云端）：标记 user 账号历史数据，并级联标记该用户的记录与留言为历史数据 */
async function adminMarkUserInvalidByNick(nick) {
  if (!ready() || !nick) return { ok: false, msg: '云端不可用或缺少昵称' }
  const result = await callAdmin('markUserInvalidByNick', { nick: String(nick).trim() })
  if (result.ok) markDirty()
  return result
}

/**
 * 用户自助注销：不新建任何文档，只在本次登录的那条登录文档（usess-*）上
 * 追加注销标记字段 isHistory + 注销时间 deregisterAt（该文档为本人创建，有写权限）。
 * 登录文档 id 在进入时即已记录（_userDocId）；登录文档未写入云端时无文档可标，仅打日志。
 */
async function markDeregister() {
  if (!ready()) return false
  const docId = _userDocId
  if (!docId) {
    cloudLog('注销标记跳过：本次登录文档不存在（登录未写入云端）')
    return false
  }
  try {
    await db()
      .collection('user')
      .doc(docId)
      .update({ data: { isHistory: true, deregisterAt: Date.now() } })
    markDirty()
    cloudLog('注销时间已记入本次登录文档（doc: ' + docId + '）')
    return true
  } catch (e) {
    cloudLog(
      '注销标记失败（doc: ' + docId + '）：' + (e && e.errMsg ? e.errMsg : e && e.message)
    )
    return false
  }
}

/* ---------------- 通用关键词 POI 云数据库（poiSync 云函数） ---------------- */

function callPoiSync(action, data) {
  return new Promise((resolve) => {
    if (!ready()) {
      resolve({ ok: false, msg: '云开发未配置' })
      return
    }
    wx.cloud.callFunction({
      name: 'poiSync',
      data: Object.assign({ action }, data || {}),
      success: (res) => resolve(res.result || { ok: false }),
      fail: (e) => {
        const err = (e && (e.errMsg || e.message)) || '未知错误'
        cloudLog('云函数 poiSync 调用失败（' + action + '）：' + err)
        resolve({ ok: false, msg: '云函数 poiSync 调用失败：' + err })
      }
    })
  })
}

/** 读取指定关键词集合的云端 POI（地图优先展示的数据源） */
function listPois(collection) {
  return callPoiSync('list', { collection })
}

/** 比对本次登录位置/时间与云端更新时间地点戳，决定是否要联网搜索 */
function checkPoiSync(collection, location) {
  const loc = location || {}
  return callPoiSync('check', {
    collection,
    latitude: Number(loc.latitude) || 0,
    longitude: Number(loc.longitude) || 0
  })
}

/** 按 30 公里 / 3 个月规则批量同步腾讯 POI 到云端；自动分批，每批 100 条 */
async function upsertPois(collection, records) {
  const list = Array.isArray(records) ? records : []
  if (!list.length) return { ok: false, msg: '没有可同步的数据' }
  const total = { ok: true, created: 0, updated: 0, skipped: 0, failed: 0, msg: '' }
  for (let i = 0; i < list.length; i += 100) {
    const res = await callPoiSync('upsert', { collection, records: list.slice(i, i + 100) })
    if (!res || !res.ok) {
      total.ok = false
      total.msg = (res && res.msg) || '同步失败'
      break
    }
    total.created += res.created || 0
    total.updated += res.updated || 0
    total.skipped += res.skipped || 0
    total.failed += res.failed || 0
  }
  return total
}

module.exports = {
  init,
  ready,
  syncAll,
  refreshBuddies,
  checkRecordValid,
  userLogin,
  userLogout,
  markDirty,
  clearDirty,
  onSynced,
  pushRecord,
  updateVenueAddress,
  updateVenueRecord,
  invalidateRecord,
  invalidateMsg,
  invalidateMsgsByBuddy,
  pushMsg,
  markRecordInvalid,
  markMsgInvalid,
  adminLogin,
  adminSetPassword,
  adminMarkVenueInvalid,
  adminMarkBuddyInvalid,
  adminMarkMsgsInvalidByBuddy,
  adminMarkMsgInvalid,
  adminMarkUserInvalidByNick,
  markDeregister,
  pushUserAccount,
  refreshUsers,
  adminMarkExpired,
  adminHistoryStats,
  adminDeleteHistory,
  adminImportVenueRecords,
  createBackup,
  listPois,
  checkPoiSync,
  upsertPois,
  CLOUD_ENV
}
