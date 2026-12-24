/* 验证「云开发读请求配额用尽」时的全局熔断与本地缓存降级：
 * 1) 首个集合报 OutOfReadRequestQuota 即熔断，只打一条清晰提示，不再逐集合 console.error 刷屏；
 * 2) 熔断期内 syncAll({forceFull:true}) / 30 秒轮询都不再发任何读请求；
 * 3) 拉取失败不被当成「远端为空」，本地缓存不清空；
 * 4) 诊断信息（getLastPullError / getReadQuotaState）可读、带冷却时间；
 * 5) 冷却结束且配额恢复后自动继续同步，云端数据正常写入本地。 */
const store = {}
const DATA = {}
const stats = { reads: 0, readsByCollection: {}, quotaWarns: 0, quotaErrors: 0 }
let quotaExceeded = true
const QUOTA_MSG = '[LimitExceeded.OutOfReadRequestQuota] Read overrun. Please improve read specifications, but if the problem cannot be solved, contact us. https://docs.cloudbase.net/error-code/basic/EXCEED_REQUEST_LIMIT'

const buddyDocs = []
for (let i = 0; i < 3; i++) {
  buddyDocs.push({
    _id: 'q-' + i, category: 'buddy', sport: '乒乓球', locId: 'court-1',
    name: '搭子' + i, city: '北京', meetTs: Date.now() + 3600000,
    expireAt: Date.now() + 7200000, cloudSynced: true
  })
}
DATA['buddy_records001'] = buddyDocs
DATA['messages001'] = []
DATA['venue_details001'] = []
DATA['venue_supplements001'] = []

const realNow = Date.now
let clockOffset = 0
Date.now = () => realNow() + clockOffset

function countRead(name, kind) {
  stats.reads++
  stats.readsByCollection[name] = (stats.readsByCollection[name] || 0) + 1
  return kind
}

function queryGet(name, skip, limit) {
  countRead(name, 'query')
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      if (quotaExceeded) {
        stats.quotaErrors++
        return reject(new Error(QUOTA_MSG))
      }
      const rows = DATA[name] || []
      resolve({ data: rows.slice(skip, skip + limit).map((d) => Object.assign({}, d)) })
    }, 2)
  })
}

function docGet(name, id) {
  countRead(name, 'doc')
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      if (quotaExceeded) {
        stats.quotaErrors++
        return reject(new Error(QUOTA_MSG))
      }
      if (name === 'sync_flags') {
        return resolve({ data: { city: '北京', code: '001', rev: 1, at: Date.now(), scope: 'full', changes: null } })
      }
      const rows = DATA[name] || []
      const hit = rows.find((d) => d._id === id)
      resolve({ data: hit ? Object.assign({}, hit) : null })
    }, 2)
  })
}

const dbObj = {
  command: {
    inc: (n) => ({ __inc: n }), push: (a) => ({ __push: a }),
    in: (a) => ({ __in: a }), and: (a) => a, or: (a) => a,
    neq: (v) => ({ __neq: v })
  },
  collection(name) {
    return {
      orderBy() {
        return { skip(s) { return { limit(n) { return { get: () => queryGet(name, s, n) } } } } }
      },
      where() {
        // 与真实云开发一致：pullAll 用 where(isHistory neq true) 后仍走 orderBy/skip/limit/get
        const q = {
          _skip: 0, _limit: 20,
          orderBy() { return q },
          skip(s) { q._skip = s; return q },
          limit(n) { q._limit = n; return q },
          get: () => queryGet(name, q._skip, q._limit),
          update: () => Promise.resolve({}),
          remove: () => Promise.resolve({})
        }
        return q
      },
      doc(id) {
        return {
          get: () => docGet(name, id),
          set: () => Promise.resolve({}),
          update: () => Promise.resolve({}),
          remove: () => Promise.resolve({})
        }
      },
      get: () => Promise.resolve({ data: [] }),
      count: () => Promise.resolve({ total: 0 }),
      add: () => Promise.resolve({})
    }
  }
}

global.wx = {
  getStorageSync: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : ''),
  setStorageSync: (k, v) => { store[k] = v },
  removeStorageSync: (k) => { delete store[k] },
  getStorageInfoSync: () => ({ keys: Object.keys(store) }),
  cloud: { init: () => {}, database: () => dbObj },
  request: () => {}
}
global.getApp = () => ({ globalData: {} })

const origWarn = console.warn
const origError = console.error
console.warn = function (...args) {
  if (String(args[0] || '').indexOf('读请求数') >= 0) stats.quotaWarns++
  origWarn.apply(console, args)
}
console.error = function (...args) {
  if (String(args[0] || '').indexOf('[cloud.pullAll 失败]') >= 0) stats.pullAllErrors = (stats.pullAllErrors || 0) + 1
  origError.apply(console, args)
}

const cloud = require('../utils/cloud')
const out = []
const rec = (name, pass, detail) => out.push({ name, pass: !!pass, detail })

cloud.init()

;(async () => {
  // 先给本地缓存塞一条数据，验证失败时不清空
  store['table_buddy'] = [{ id: 'local-1', category: 'buddy', name: '本地搭子', cloudSynced: false }]

  await cloud.forceFullReload()
  const state1 = cloud.getReadQuotaState()
  rec('首次配额超限即进入熔断', state1.blocked === true, state1)
  rec('只打一条配额提示，不逐集合 console.error', stats.quotaWarns === 1 && !stats.pullAllErrors,
    { quotaWarns: stats.quotaWarns, pullAllErrors: stats.pullAllErrors || 0 })
  rec('首轮并发最多 4 次探测读（4 个集合各 1 次）', stats.reads <= 4 && stats.quotaErrors >= 1,
    { reads: stats.reads, quotaErrors: stats.quotaErrors, byCollection: Object.assign({}, stats.readsByCollection) })
  rec('诊断带冷却剩余时间', state1.remainingMs > 0 && state1.until > 0, state1)
  rec('拉取失败留下可读诊断', /配额用尽/.test(String(cloud.getLastPullError() || '')), cloud.getLastPullError())
  rec('拉取失败不清空本地缓存', (store['table_buddy'] || []).length === 1,
    { count: (store['table_buddy'] || []).length })

  // 熔断期内：全量同步 / 轮询都不再发读请求
  const before = stats.reads
  await cloud.syncAll({ forceFull: true })
  await cloud.syncAll()
  rec('熔断期内不再发任何读请求', stats.reads === before, { before, after: stats.reads })
  rec('导出 getReadQuotaState 可用', typeof cloud.getReadQuotaState === 'function' && cloud.getReadQuotaState().blocked === true,
    'checked')

  // 冷却结束 + 配额恢复 → 自动继续同步
  clockOffset += 31 * 60 * 1000
  quotaExceeded = false
  const state2 = cloud.getReadQuotaState()
  rec('冷却结束自动解除熔断', state2.blocked === false, state2)
  await cloud.forceFullReload()
  const buddies = store['table_buddy'] || []
  rec('配额恢复后云端搭子写入本地', buddies.some((r) => r.id === 'q-0') && buddies.some((r) => r.id === 'q-2'),
    { count: buddies.length, ids: buddies.map((r) => r.id) })
  rec('恢复后无拉取错误', !cloud.getLastPullError(), cloud.getLastPullError())

  console.warn = origWarn
  console.error = origError
  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
  process.exit(out.every((x) => x.pass) ? 0 : 1)
})()
