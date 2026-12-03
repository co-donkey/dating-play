/**
 * 云函数 admin：后端管理入口（仅管理员可用）
 *
 * 数据表（集合）：
 *   buddy_records —— 搭子 / 球场 / 场馆记录
 *   messages      —— 搭子留言
 *   admin_config  —— doc 'password'（管理员密码，缺省 123）、doc 'openids'（管理员 openid 名单）
 *
 * 操作：
 *   login                 —— 管理员登录：校验密码，通过后把调用者 openid 记入管理员名单
 *   setPassword           —— 修改管理员密码
 *   markVenueInvalid      —— 把任意搭子 / 球场 / 场馆记录标记为历史数据（event.id，不删除）
 *   markMsgInvalid        —— 把任意留言标记为历史数据（event.id，不删除）
 *   markMsgsInvalidByBuddy —— 把某条搭子关联的全部留言标记为历史数据（event.buddyId，不删除）
 *   markUserInvalidByNick  —— 把某用户标记为历史数据（event.nick），并级联把该用户发布的
 *                             全部搭子 / 球场 / 场馆记录、该用户发送的全部留言标记为历史数据
 *   markExpired           —— 过期数据不删除：标记为历史数据保留（isHistory / historyAt）
 *   historyStats          —— 历史数据统计（free / training / buddy / message）
 *   deleteHistory         —— 按分类一键清除历史数据（event.cat = free|training|buddy|message|all）
 *
 * 除 login 外的所有操作：调用者 openid 必须已在管理员名单中，否则拒绝。
 */
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = cloud.database()
const _ = db.command

const DEFAULT_PWD = '123'
const COL_RECORDS = 'buddy_records'
const COL_MSGS = 'messages'
const COL_CONFIG = 'admin_config'

/** 读取管理员配置文档（不存在时返回 null） */
async function getConfigDoc(id) {
  try {
    const res = await db.collection(COL_CONFIG).doc(id).get()
    return res.data || null
  } catch (e) {
    return null
  }
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext()
  const action = event.action || ''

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

  // 其余操作：仅管理员 openid（后端只能 admin 登录并管理）
  const openDoc = await getConfigDoc('openids')
  const admins = (openDoc && openDoc.list) || []
  if (admins.indexOf(OPENID) < 0) {
    return { ok: false, msg: '无权限：仅管理员可管理后端' }
  }

  switch (action) {
    case 'setPassword': {
      const pwd = String(event.password || '').trim()
      if (!pwd) return { ok: false, msg: '密码不能为空' }
      await db.collection(COL_CONFIG).doc('password').set({ data: { value: pwd } })
      return { ok: true, msg: '云端管理员密码已更新' }
    }
    case 'markVenueInvalid': {
      // 搭子 / 球场 / 场馆：标记为历史数据（保留不删除）
      if (!event.id) return { ok: false, msg: '缺少记录 id' }
      await db
        .collection(COL_RECORDS)
        .doc(event.id)
        .update({ data: { isHistory: true, invalidAt: Date.now() } })
      return { ok: true, msg: '云端记录已标记为历史数据' }
    }
    case 'markMsgInvalid': {
      if (!event.id) return { ok: false, msg: '缺少留言 id' }
      await db
        .collection(COL_MSGS)
        .doc(event.id)
        .update({ data: { isHistory: true, invalidAt: Date.now() } })
      return { ok: true, msg: '云端留言已标记为历史数据' }
    }
    case 'markMsgsInvalidByBuddy': {
      // 搭子关联的全部留言：标记为历史数据（保留不删除）
      if (!event.buddyId) return { ok: false, msg: '缺少搭子 id' }
      await db
        .collection(COL_MSGS)
        .where({ buddyId: event.buddyId })
        .update({ data: { isHistory: true, invalidAt: Date.now() } })
      return { ok: true, msg: '云端关联留言已标记为历史数据' }
    }
    case 'markUserInvalidByNick': {
      // 删除用户（标记为历史数据）：user 集合该用户文档 + 该用户发布的全部
      // 搭子 / 球场 / 场馆记录（buddy_records.loginNick）+ 该用户发送的全部留言
      // （messages.fromNick）一并标记 isHistory，保留不删除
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
      const records = await markAll(COL_RECORDS, { loginNick: nick })
      const msgs = await markAll(COL_MSGS, { fromNick: nick })
      return {
        ok: true,
        msg: '已标记历史数据：用户 1、其记录 ' + records + ' 条、其留言 ' + msgs + ' 条'
      }
    }
    case 'markExpired': {
      // 过期数据不删除：标记为历史数据保留（isHistory + historyAt）
      const now = Date.now()
      const expiredCond = _.and(_.gt(0), _.lt(now))
      const r1 = await db
        .collection(COL_RECORDS)
        .where({ expireAt: expiredCond, isHistory: _.neq(true) })
        .update({ data: { isHistory: true, historyAt: now } })
      const r2 = await db
        .collection(COL_MSGS)
        .where({ expireAt: expiredCond, isHistory: _.neq(true) })
        .update({ data: { isHistory: true, historyAt: now } })
      return {
        ok: true,
        msg:
          '已标记历史数据：搭子/球场/场馆 ' +
          ((r1 && r1.stats && r1.stats.updated) || 0) +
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
          free: await count(COL_RECORDS, Object.assign({ category: 'free' }, cond)),
          training: await count(COL_RECORDS, Object.assign({ category: 'training' }, cond)),
          buddy: await count(COL_RECORDS, Object.assign({ category: 'buddy' }, cond)),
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
      if (cat !== 'message') {
        const where =
          cat === 'all'
            ? { isHistory: true }
            : { isHistory: true, category: cat }
        removed += await rm(COL_RECORDS, where)
      }
      return { ok: true, msg: '已删除历史数据 ' + removed + ' 条' }
    }    default:
      return { ok: false, msg: '未知操作：' + action }
  }
}
