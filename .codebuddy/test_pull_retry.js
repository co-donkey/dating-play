/* 验证云端全量拉取的健壮性：
 * 1) 低并发（<=3）分页，轮间有间隔，不再 8 并发触发 -405015；
 * 2) 单页限流失败会退避重试，整次同步不再因一页失败而放弃全部合并；
 * 3) 重试后云端搭子确实写入本地 table_buddy；
 * 4) 拉取彻底失败时留下可查诊断。 */
const store = {}
const DATA = {}
const stats = { inFlight: 0, maxInFlight: 0, maxPerCollection: 0, requests: 0, rateErrors: 0 }
const byCollection = {}
let failOnce = true
let failAll = false

const buddyDocs = []
for (let i = 0; i < 45; i++) {
  buddyDocs.push({
    _id: 'b-' + i, category: 'buddy', sport: '乒乓球', locId: 'court-1',
    name: '搭子' + i, city: '北京', meetTs: Date.now() + 3600000,
    expireAt: Date.now() + 7200000, cloudSynced: true
  })
}
DATA['buddy_records001'] = buddyDocs

function queryGet(name, skip, limit) {
  stats.requests++
  stats.inFlight++
  byCollection[name] = (byCollection[name] || 0) + 1
  stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight)
  stats.maxPerCollection = Math.max(stats.maxPerCollection, byCollection[name])
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      stats.inFlight--
      byCollection[name]--
      if (failAll) return reject(new Error('cloud.database:fail -405015 request limit'))
      if (failOnce && name === 'buddy_records001' && skip === 20) {
        failOnce = false
        stats.rateErrors++
        return reject(new Error('cloud.database:fail -405015 request limit'))
      }
      const rows = DATA[name] || []
      resolve({ data: rows.slice(skip, skip + limit).map((d) => Object.assign({}, d)) })
    }, 2)
  })
}

const dbObj = {
  command: { inc: (n) => ({ __inc: n }), push: (a) => ({ __push: a }) },
  collection(name) {
    return {
      orderBy() {
        return { skip(s) { return { limit(n) { return { get: () => queryGet(name, s, n) } } } } }
      },
      where() { return { get: () => Promise.resolve({ data: [] }), update: () => Promise.resolve({}) } },
      doc() {
        return {
          get: () => Promise.resolve({ data: { city: '北京', rev: 1, at: Date.now() } }),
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
const cloud = require('../utils/cloud')
const out = []
const rec = (name, pass, detail) => out.push({ name, pass: !!pass, detail })

cloud.init()

;(async () => {
  await cloud.forceFullReload()
  const buddies = store['table_buddy'] || []
  rec('单集合分页并发不超过 3', stats.maxPerCollection <= 3,
    { maxPerCollection: stats.maxPerCollection, maxTotal: stats.maxInFlight })
  rec('单页限流被重试而不是放弃整次同步', stats.rateErrors === 1 && !cloud.getLastPullError(),
    { rateErrors: stats.rateErrors, lastPullError: cloud.getLastPullError() })
  rec('云端 45 条搭子全量写入本地', buddies.length === 45, { count: buddies.length })
  rec('写入的搭子带展示必需字段',
    buddies.length > 0 && buddies.every((r) => r && r.id && r.meetTs && r.locId),
    'checked')
  const diag = cloud.getStorageDiagnostics()
  rec('诊断包含 table_buddy 条数', diag.keys.table_buddy.count === 45, diag.keys.table_buddy)

  // 全部拉取失败：留下诊断且不误删本地已有缓存
  failAll = true
  const before = (store['table_buddy'] || []).length
  await cloud.forceFullReload()
  rec('拉取彻底失败留下诊断', !!cloud.getLastPullError(), cloud.getLastPullError())
  rec('拉取失败不清空本地缓存', (store['table_buddy'] || []).length === before,
    { before, after: (store['table_buddy'] || []).length })

  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
  process.exit(out.every((x) => x.pass) ? 0 : 1)
})()
