/**
 * 云托管管理面板后端：独立于小程序的管理入口。
 * 登录用 admin_config/password（与小程序管理员共用密码），登录后签发短期 token；
 * 后续 list / update / remove / review / backup 均按 token 鉴权。
 */
const cloud = require('wx-server-sdk')
const fs = require('fs')
const crypto = require('crypto')
const AdmZip = require('adm-zip')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const DEFAULT_PWD = '123'
const TOKEN_TTL = 2 * 60 * 60 * 1000

const COLLECTIONS = {
  buddy: 'buddy_records',
  free: 'free_records',
  training: 'training_records',
  users: 'user',
  messages: 'messages',
  reviews: 'venue_supplements',
  details: 'venue_details'
}
const SYNC_CHANGE_LIMIT = 120
const SYNC_CHANGE_KEYS = [
  'records', 'messages', 'supplements', 'details',
  'removedRecords', 'removedMessages', 'removedSupplements', 'removedDetails'
]

/** 把管理面板的分类 / 文档 id 转成小程序可识别的增量变化 */
function syncChangesFor(category, id) {
  if (category === 'buddy' || category === 'free' || category === 'training') {
    return { records: [{ id, category }] }
  }
  if (category === 'messages') return { messages: [id] }
  if (category === 'reviews') return { supplements: [id] }
  if (category === 'details') return { details: [id] }
  return null
}

/** 云函数直接写业务表后更新远端同步标志；变化过多时回退 full */
async function touchSyncFlags(changes) {
  const norm = {}
  if (changes && typeof changes === 'object') {
    SYNC_CHANGE_KEYS.forEach((key) => {
      if (Array.isArray(changes[key]) && changes[key].length) norm[key] = changes[key]
    })
  }
  const hasNorm = Object.keys(norm).length > 0
  const count = hasNorm
    ? SYNC_CHANGE_KEYS.reduce((n, key) => n + ((norm[key] && norm[key].length) || 0), 0)
    : 0
  const incremental = hasNorm && count <= SYNC_CHANGE_LIMIT
  const data = {
    at: Date.now(),
    scope: incremental ? 'incremental' : 'full',
    changes: incremental ? norm : null
  }
  try {
    await db.collection('sync_flags').doc('db').update({
      data: Object.assign({ rev: db.command.inc(1) }, data)
    })
  } catch (e) {
    const code = String((e && (e.code || e.errCode)) || '')
    const msg = String((e && (e.message || e.errMsg)) || '')
    if (code !== '-502004' && !/not exist|not found|不存在/i.test(msg)) return
    try {
      await db.collection('sync_flags').doc('db').set({
        data: Object.assign({ rev: 1 }, data)
      })
    } catch (e2) {
      /* 标志写入失败不影响本次业务操作 */
    }
  }
}

function fail(msg) {
  return { ok: false, msg: msg || '操作失败' }
}

async function ensureTokenCollection() {
  try {
    await db.createCollection('admin_web_tokens')
  } catch (e) {
    // 已存在时忽略
  }
}

async function getConfig(id) {
  try {
    const res = await db.collection('admin_config').doc(id).get()
    return res.data || null
  } catch (e) {
    return null
  }
}

async function issueToken() {
  await ensureTokenCollection()
  const token = crypto.randomBytes(24).toString('hex')
  await db.collection('admin_web_tokens').doc(token).set({
    data: { createdAt: Date.now(), expireAt: Date.now() + TOKEN_TTL }
  })
  return token
}

async function verifyToken(token) {
  if (!token) return false
  try {
    const res = await db.collection('admin_web_tokens').doc(String(token)).get()
    return !!(res.data && res.data.expireAt > Date.now())
  } catch (e) {
    return false
  }
}

async function fetchAll(collectionName) {
  const out = []
  const PAGE = 100
  try {
    for (let skip = 0; ; skip += PAGE) {
      const res = await db.collection(collectionName).skip(skip).limit(PAGE).get()
      const list = (res && res.data) || []
      out.push(...list)
      if (list.length < PAGE) break
    }
  } catch (e) {
    return out
  }
  return out
}

function collectFileIds(value, set) {
  if (!value) return
  if (typeof value === 'string') {
    if (value.indexOf('cloud://') === 0) set.add(value)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((v) => collectFileIds(v, set))
    return
  }
  if (typeof value === 'object') {
    Object.keys(value).forEach((k) => collectFileIds(value[k], set))
  }
}

function safeName(fileID, index) {
  const m = String(fileID).match(/\.([a-zA-Z0-9]{1,8})(?:\?|$)/)
  const ext = m ? m[1].toLowerCase() : 'bin'
  return ('0000' + index).slice(-4) + '_' + String(fileID).replace(/[^a-zA-Z0-9]/g, '_').slice(-60) + '.' + ext
}

async function buildBackup() {
  const data = {}
  for (const key of Object.keys(COLLECTIONS)) {
    data[key] = await fetchAll(COLLECTIONS[key])
  }

  const fileIDs = new Set()
  Object.keys(data).forEach((key) => data[key].forEach((row) => collectFileIds(row, fileIDs)))

  const zip = new AdmZip()
  const media = []
  let index = 0
  for (const fileID of fileIDs) {
    index++
    try {
      const dl = await cloud.downloadFile({ fileID })
      const buf = fs.readFileSync(dl.tempFilePath)
      const fileName = safeName(fileID, index)
      zip.addFile('media/' + fileName, buf)
      media.push({ fileID, fileName, size: buf.length })
    } catch (e) {
      media.push({ fileID, error: (e && (e.message || e.errMsg)) || '下载失败' })
    }
  }

  Object.keys(data).forEach((key) => {
    zip.addFile('data/' + key + '.json', Buffer.from(JSON.stringify(data[key], null, 2)))
  })
  const stamp = Date.now()
  const manifest = {
    createdAt: new Date(stamp).toISOString(),
    source: 'cloud-hostadmin',
    counts: Object.keys(data).reduce((acc, key) => {
      acc[key] = data[key].length
      return acc
    }, {}),
    mediaCount: media.length,
    media
  }
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)))

  const cloudPath = 'backup/web_' + stamp + '.zip'
  const uploaded = await cloud.uploadFile({ cloudPath, fileContent: zip.toBuffer() })
  return { fileID: uploaded.fileID, cloudPath, counts: manifest.counts, mediaCount: media.length }
}

exports.main = async (event) => {
  const action = String((event && event.action) || '')

  if (action === 'login') {
    const pwdDoc = await getConfig('password')
    const pwd = (pwdDoc && pwdDoc.value) || DEFAULT_PWD
    if (String(event.password || '') !== String(pwd)) return fail('管理员密码错误')
    const token = await issueToken()
    return { ok: true, token, msg: '登录成功' }
  }

  if (!(await verifyToken(event && event.token))) {
    return fail('登录已过期，请重新登录')
  }

  if (action === 'check') return { ok: true }

  if (action === 'list') {
    const category = String(event.category || '')
    const col = COLLECTIONS[category]
    if (!col) return fail('未知数据分类')
    const keyword = String(event.keyword || '').trim().toLowerCase()
    let items = await fetchAll(col)
    if (keyword) items = items.filter((row) => JSON.stringify(row).toLowerCase().indexOf(keyword) >= 0)
    const total = items.length
    const page = Math.max(1, Number(event.page) || 1)
    const pageSize = Math.min(200, Math.max(10, Number(event.pageSize) || 50))
    const start = (page - 1) * pageSize
    return { ok: true, total, page, pageSize, items: items.slice(start, start + pageSize) }
  }

  if (action === 'update' || action === 'remove') {
    const category = String(event.category || '')
    const col = COLLECTIONS[category]
    const id = String(event.id || '').trim()
    if (!col || !id) return fail('缺少分类或记录 id')
    try {
      const changes = syncChangesFor(category, id)
      if (action === 'remove') {
        await db.collection(col).doc(id).remove()
        if (changes) await touchSyncFlags(changes)
        return { ok: true, msg: '已删除' }
      }
      const patch = event.patch && typeof event.patch === 'object' ? Object.assign({}, event.patch) : {}
      delete patch._id
      delete patch._openid
      patch.updatedAt = Date.now()
      await db.collection(col).doc(id).update({ data: patch })
      if (changes) await touchSyncFlags(changes)
      return { ok: true, msg: '已保存' }
    } catch (e) {
      return fail((e && (e.message || e.errMsg)) || '操作失败')
    }
  }

  if (action === 'reviewApprove' || action === 'reviewReject') {
    const id = String(event.id || '').trim()
    if (!id) return fail('缺少审核记录 id')
    try {
      const res = await db.collection(COLLECTIONS.reviews).doc(id).get()
      const item = res.data
      if (!item) return fail('审核记录不存在')
      if (action === 'reviewReject') {
        await db.collection(COLLECTIONS.reviews).doc(id).update({
          data: { status: 'rejected', reviewedAt: Date.now() }
        })
        await touchSyncFlags({ supplements: [id] })
        return { ok: true, msg: '已驳回' }
      }
      await db.collection(COLLECTIONS.reviews).doc(id).update({
        data: { status: 'approved', reviewedAt: Date.now() }
      })
      const changes = { supplements: [id] }
      const idText = String(item.venueId || '')
      const cat = item.category ||
        (idText.indexOf('u-training') === 0 || idText.indexOf('imp-training') === 0 ? 'training' : 'free')
      const patch = {}
      ;['address', 'desc', 'voice', 'voiceDuration', 'images', 'video', 'videoThumb', 'venueCode',
        'venueType', 'courtCount', 'hasFence', 'hasLight', 'hasCourt', 'hasNet',
        'openMode', 'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime'].forEach((k) => {
        if (Object.prototype.hasOwnProperty.call(item, k)) patch[k] = item[k]
      })
      if (Object.keys(patch).length && item.venueId) {
        await db.collection(COLLECTIONS[cat]).doc(item.venueId).update({
          data: Object.assign(patch, { updatedAt: Date.now() })
        })
        if (cat === 'free' || cat === 'training' || cat === 'buddy') {
          changes.records = [{ id: item.venueId, category: cat }]
        }
      }
      await touchSyncFlags(changes)
      return { ok: true, msg: '已通过并更新正式记录' }
    } catch (e) {
      return fail((e && (e.message || e.errMsg)) || '审核失败')
    }
  }

  if (action === 'backup') {
    try {
      const result = await buildBackup()
      return Object.assign({ ok: true, msg: '备份已生成' }, result)
    } catch (e) {
      return fail((e && (e.message || e.errMsg)) || '生成备份失败')
    }
  }

  return fail('未知操作：' + action)
}
