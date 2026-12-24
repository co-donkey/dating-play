/**
 * 云函数 archiveTask：超级管理员专属的「过期 / 历史数据转移」任务。
 *
 * 触发方式（提示与执行解耦，避免多端频繁更新标志引发转移）：
 *   唯一入口：超管在面板点「归档过期数据」手动调用（客户端 utils/cloud.js 有会话守卫，
 *   普通用户不调用）。不设任何定时触发器、不做登录自动执行、不做闲时自动清理，
 *   因此归档频率完全由超管的手动操作决定，不会因 sync_flags 快速更新而频发转移。
 *   新增无效行只在 sync_flags/archive_pending 里原子累计 count 作面板提醒，不触发任何归档。
 * 目的：把删除主表 / 写 history 的权限与风险集中在超管端与云端，
 *       普通客户端不因云函数报错、超时或权限不足出现错误。
 *
 * 权限：服务端权限读写数据库，不需要把任何主表设为「所有用户可读写」。
 *   鉴权两条路：admin_auth 中标记 super 的 openid 直接放行；
 *   否则必须带正确的超管密码（event.name=admin + event.password），通过后把该 openid 登记为 super。
 *
 * 数据流：遍历每个城市的 poi<code> / buddy_records<code> / messages<code>，
 *   按 {isHistory:true} 与 {expireAt <= now} 精准取无效行，
 *   整条写入唯一的 history 集合（字段与客户端 buildArchiveData 完全一致）后再删主表。
 *   先写后删：写成功但删除失败时主表保留，下次执行幂等重试，不丢数据。
 *   归档完成后判断本次删除涉及了哪些城市，只更新这些城市的 sync_flags/city_<code>
 *   （带 cities 作用域与 removed* 索引），其它城市的标志与数据一次都不碰。
 */
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command
const { CITY_LIST, padCode, cityNameOfCode } = require('./cityTable')

const HISTORY_COLLECTION = 'history'
const COL_CONFIG = 'admin_config'
const COL_ADMIN_AUTH = 'admin_auth'
const COL_SYNC_FLAGS = 'sync_flags'
const ARCHIVE_PENDING_DOC = 'archive_pending'
const DEFAULT_PWD = '123'
const PAGE = 100
const MAX_ROUNDS = 50

/** 读取累计提示（count / lastArchiveAt）；文档不存在视为全 0 */
async function getPendingInfo() {
  try {
    const res = await db.collection(COL_SYNC_FLAGS).doc(ARCHIVE_PENDING_DOC).get()
    const d = (res && res.data) || {}
    return { count: Math.max(0, Number(d.count) || 0), lastArchiveAt: Number(d.lastArchiveAt) || 0 }
  } catch (e) {
    return { count: 0, lastArchiveAt: 0 }
  }
}

/** 手动归档成功后复位累计提示：count 归零、记录本次执行时间（服务端权限，可靠） */
async function resetPendingInfo() {
  const now = Date.now()
  const data = { count: 0, lastArchiveAt: now, updatedAt: now }
  try {
    await db.collection(COL_SYNC_FLAGS).doc(ARCHIVE_PENDING_DOC).update({ data })
  } catch (e) {
    try {
      await db.collection(COL_SYNC_FLAGS).doc(ARCHIVE_PENDING_DOC).set({ data })
    } catch (e2) { /* 复位失败不影响本次归档结果 */ }
  }
}

function collectionOf(base, code) {
  return String(base) + code
}

function openIdOf() {
  try { return String((cloud.getWXContext() || {}).OPENID || '') } catch (e) { return '' }
}

async function getDoc(collection, id) {
  try {
    const res = await db.collection(collection).doc(id).get()
    return (res && res.data) || null
  } catch (e) {
    return null
  }
}

/** 仅超管可执行：super 名单直接放行；首次凭超管密码登记 */
async function authorize(event, openid) {
  if (!openid) return { ok: false, msg: '缺少调用者身份' }
  const auth = await getDoc(COL_ADMIN_AUTH, openid)
  if (auth && auth.super === true) return { ok: true, registered: false }
  const pwdDoc = await getDoc(COL_CONFIG, 'password')
  const pwd = (pwdDoc && pwdDoc.value) || DEFAULT_PWD
  const name = String((event && event.name) || 'admin').trim().toLowerCase()
  if (name !== 'admin' || String((event && event.password) || '') !== String(pwd)) {
    return { ok: false, msg: '仅超级管理员可执行归档' }
  }
  try {
    await db.collection(COL_ADMIN_AUTH).doc(openid).set({
      data: { openid, name: 'admin', super: true, registeredAt: Date.now(), updatedAt: Date.now() }
    })
  } catch (e) { /* 登记失败不阻断本次执行 */ }
  return { ok: true, registered: true }
}

function invalidReason(d) {
  if (!d) return ''
  if (d.isHistory === true) return 'history'
  if (d.expireAt && Number(d.expireAt) <= Date.now()) return 'expired'
  return ''
}

/** 与 utils/cloud.js 的 recordCategory 保持一致 */
function recordCategory(row) {
  if (row && (row.category === 'free' || row.category === 'training' || row.category === 'buddy')) {
    return row.category
  }
  const m = row && String(row.id || '').match(/^(?:u|imp)-(free|training|buddy)-/)
  return m ? m[1] : 'buddy'
}

/** 与 utils/cloud.js 的 archiveCategory 保持一致 */
function archiveCategory(collectionName, doc) {
  const base = String(collectionName || '').replace(/\d{3}$/, '')
  if (base === 'messages') return 'message'
  if (base === 'buddy_records') return 'buddy'
  if (base === 'poi') {
    const c = doc && (doc.collection || doc.category)
    if (c === 'freeTables' || c === 'free') return 'free'
    if (c === 'Tablse' || c === 'training') return 'training'
  }
  return recordCategory(doc)
}

function archiveDocId(collectionName, docId) {
  return String(collectionName || '') + '_' + String(docId)
}

/** 与 utils/cloud.js 的 buildArchiveData 保持字段一致，保证管理员统计 / 清理可用 */
function buildArchiveData(collectionName, doc, code, cityName) {
  const data = Object.assign({}, doc)
  delete data._id
  delete data._openid
  const now = Date.now()
  data.sourceCollection = collectionName
  data.sourceBase = String(collectionName || '').replace(/\d{3}$/, '')
  data.cityCode = code
  data.city = cityName
  data.sourceDocId = String(doc._id || doc.id || '')
  data.category = archiveCategory(collectionName, doc)
  data.archivedAt = now
  data.archiveReason = invalidReason(doc) || 'history'
  data.isHistory = true
  data.invalidAt = Number(doc.invalidAt) || now
  return data
}

async function ensureHistoryCollection() {
  try { await db.createCollection(HISTORY_COLLECTION) } catch (e) { /* 已存在 */ }
}

/** 记录本次物理删除影响了哪个城市 / 哪类主表：归档完成后只更新这些城市的同步标志 */
function cityChangeKey(collectionName) {
  const base = String(collectionName || '').replace(/\d{3}$/, '')
  if (base === 'buddy_records') return 'records'
  if (base === 'messages') return 'messages'
  return 'poi'
}

function recordCityChange(report, code, collectionName, id) {
  if (!code || !id) return
  if (!report.byCity[code]) report.byCity[code] = { records: [], messages: [], poi: 0 }
  const bucket = report.byCity[code]
  const key = cityChangeKey(collectionName)
  if (key === 'records') bucket.records.push({ id: String(id), category: 'buddy' })
  else if (key === 'messages') bucket.messages.push(String(id))
  else bucket.poi++
}

/** 按本次归档涉及的城市更新 sync_flags/city_<code>（服务端权限，不受集合 ACL 限制）。
 *  只写被改动城市的标志，且带 cities 作用域；其它城市一次都不碰。
 *  有明确删除 id 时给 incremental 索引（其它端按 id 增量移除本地行），
 *  索引过大或只有 poi 变更时标 baseline（有缓存端只推进 rev，不整表重建）。 */
async function notifyChangedCities(report) {
  const codes = Object.keys(report.byCity || {}).filter((c) => /^\d{3}$/.test(c))
  if (!codes.length) return
  const cities = codes.slice()
  for (const code of codes) {
    const bucket = report.byCity[code]
    const total = bucket.records.length + bucket.messages.length
    const indexed = total > 0 && total <= 100
    const changes = indexed ? {} : null
    if (indexed) {
      if (bucket.records.length) changes.removedRecords = bucket.records
      if (bucket.messages.length) changes.removedMessages = bucket.messages
    }
    const data = {
      city: cityNameOfCode(code) || '',
      code,
      cities,
      at: Date.now(),
      by: 'archiveTask',
      scope: indexed ? 'incremental' : 'baseline',
      changes
    }
    const doc = db.collection(COL_SYNC_FLAGS).doc('city_' + code)
    try {
      await doc.update({ data: Object.assign({ rev: _.inc(1) }, data) })
    } catch (e) {
      try {
        await doc.set({ data: Object.assign({ rev: 1 }, data) })
      } catch (e2) { /* 标志写失败不影响本次归档结果 */ }
    }
  }
  report.notifiedCities = codes
}

async function archiveCollection(collectionName, code, cityName, report) {
  const queries = [{ isHistory: true }, { expireAt: _.lte(Date.now()) }]
  for (const where of queries) {
    // 每轮都取第一页：删除后后续行会前移；整轮无成功即停，避免权限失败时死循环
    for (let round = 0; round < MAX_ROUNDS; round++) {
      let res
      try {
        res = await db.collection(collectionName).where(where).limit(PAGE).get()
      } catch (e) {
        report.errors.push(collectionName + '：' + String((e && (e.errMsg || e.message)) || e))
        break // 集合不存在 / 读取失败：留待下次执行
      }
      const rows = (res && res.data) || []
      if (!rows.length) break
      let done = 0
      for (const row of rows) {
        const id = String((row && (row._id || row.id)) || '')
        if (!id) continue
        const doc = Object.assign({}, row, { _id: id })
        try {
          await db.collection(HISTORY_COLLECTION)
            .doc(archiveDocId(collectionName, id))
            .set({ data: buildArchiveData(collectionName, doc, code, cityName) })
          await db.collection(collectionName).doc(id).remove()
          done++
          recordCityChange(report, code, collectionName, id)
        } catch (e) {
          report.errors.push(collectionName + '/' + id + '：' + String((e && (e.errMsg || e.message)) || e))
        }
      }
      report.archived += done
      report.byCollection[collectionName] = (report.byCollection[collectionName] || 0) + done
      if (!done || rows.length < PAGE) break
    }
  }
}

/** 处理普通客户端积压的「待归档队列」：按集合 + 文档 id 直接转移（服务端权限，无需标记）
 *  返回已清理的 { collection, docId } 列表，客户端据此清掉本地队列。 */
async function archivePending(pending, report) {
  const cleared = []
  const seen = {}
  const allowed = ['poi', 'buddy_records', 'messages']
  for (const item of (pending || [])) {
    const collection = String((item && item.collection) || '')
    const docId = String((item && item.docId) || '')
    const base = collection.replace(/\d{3}$/, '')
    const key = collection + '|' + docId
    if (allowed.indexOf(base) < 0 || !/^\d{3}$/.test(collection.slice(-3)) || !docId || seen[key]) continue
    seen[key] = true
    let doc
    try {
      const res = await db.collection(collection).doc(docId).get()
      doc = res && res.data
    } catch (e) {
      cleared.push({ collection, docId }) // 主表已无该文档：视为清理完成
      continue
    }
    if (!doc) { cleared.push({ collection, docId }); continue }
    const code = collection.slice(-3)
    const cityName = cityNameOfCode(code) || ''
    try {
      await db.collection(HISTORY_COLLECTION)
        .doc(archiveDocId(collection, docId))
        .set({ data: buildArchiveData(collection, Object.assign({}, doc, { _id: docId }), code, cityName) })
      await db.collection(collection).doc(docId).remove()
      report.archived++
      report.byCollection[collection] = (report.byCollection[collection] || 0) + 1
      recordCityChange(report, code, collection, docId)
      cleared.push({ collection, docId })
    } catch (e) {
      report.errors.push(collection + '/' + docId + '：' + String((e && (e.errMsg || e.message)) || e))
    }
  }
  return cleared
}

exports.main = async (event) => {
  try {
    // 所有调用一律走超管鉴权：没有定时触发器，也不承认任何"云端自触发"绕过路径
    const auth = await authorize(event, openIdOf())
    if (!auth.ok) return { ok: false, msg: auth.msg }
    const pendingInfo = await getPendingInfo()
    await ensureHistoryCollection()
    const report = {
      ok: true, archived: 0, byCollection: {}, byCity: {}, errors: [], cleared: [],
      notifiedCities: [], registered: auth.registered, count: pendingInfo.count
    }
    report.cleared = await archivePending(event && event.pending, report)
    // 城市较多（内置 83 城）时分批并发扫表，避免 60s 超时；同一集合内部仍先写后删、串行
    const jobs = []
    const seen = {}
    for (const item of CITY_LIST) {
      const code = padCode(item && item.code)
      if (!code || seen[code]) continue
      seen[code] = true
      const cityName = cityNameOfCode(code) || ''
      ;[collectionOf('poi', code), collectionOf('buddy_records', code), collectionOf('messages', code)]
        .forEach((col) => jobs.push({ col, code, cityName }))
    }
    for (let i = 0; i < jobs.length; i += 6) {
      await Promise.all(jobs.slice(i, i + 6)
        .map((j) => archiveCollection(j.col, j.code, j.cityName, report)))
    }
    await resetPendingInfo() // 本次手动执行完把累计提示复位为 0，并记录执行时间
    await notifyChangedCities(report) // 只抬本次涉及城市的同步标志（带 cities 作用域）
    report.msg = '已归档 ' + report.archived + ' 条到 history'
    return report
  } catch (e) {
    return { ok: false, msg: '云函数执行异常：' + String((e && (e.message || e.errMsg)) || e) }
  }
}
