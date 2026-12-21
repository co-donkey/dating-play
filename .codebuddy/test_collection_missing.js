/* 验证「所有场馆数据统一进 poi<code>」后的同步模型：
 * 1) 不再请求已废弃的 freeTables<code> / Tablse<code> 分表；
 * 2) 次要集合不存在（COLLECTION_NOT_EXIST）按 0 条处理，不重试、不记为拉取错误；
 * 3) 搭子集合 buddy_records001 的 45 条记录仍全量写入本地 table_buddy，首次同步完成；
 * 4) free / training 运行期记录写入 poi001，docId 为 "<基表>_<本地id>" 且带 collection 标记；
 * 5) 部分集合真失败时本地缓存不被误删，诊断能列出集合名与缺失集合。 */
const store = {}
const DATA = {}
const requests = {}
const writes = []
let failBuddy = false

const buddyDocs = []
for (let i = 0; i < 45; i++) {
  buddyDocs.push({
    _id: 'b-' + i, category: 'buddy', sport: '乒乓球', locId: 'court-1',
    name: '搭子' + i, city: '北京', meetTs: Date.now() + 3600000,
    expireAt: Date.now() + 7200000, cloudSynced: true
  })
}
DATA['buddy_records001'] = buddyDocs

// 真实环境：这些次要集合可能尚未创建，get() 报 COLLECTION_NOT_EXIST
const MISSING = {
  venue_supplements001: true,
  venue_details001: true,
  messages001: true
}
const missErr = (name) => new Error(
  'cloud.database:fail [ResourceNotFound] Db or Table not exist: ' + name +
  '. Please check your request ... DATABASE_COLLECTION_NOT_EXIST'
)

function queryGet(name, skip, limit) {
  requests[name] = (requests[name] || 0) + 1
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      if (MISSING[name]) return reject(missErr(name))
      if (failBuddy && name === 'buddy_records001') {
        return reject(new Error('cloud.database:fail -405015 request limit'))
      }
      const rows = DATA[name] || []
      resolve({ data: rows.slice(skip, skip + limit).map((d) => Object.assign({}, d)) })
    }, 1)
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
      doc(id) {
        return {
          get: () => Promise.resolve({ data: { city: '北京', rev: 1, at: Date.now() } }),
          set: ({ data }) => { writes.push({ col: name, id, data }); return Promise.resolve({}) },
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
  const diag = cloud.getStorageDiagnostics()

  rec('不再请求废弃的 freeTables / Tablse 分表',
    !requests['freeTables001'] && !requests['Tablse001'],
    { free: requests['freeTables001'] || 0, tablse: requests['Tablse001'] || 0 })
  rec('缺失集合只请求 1 次（不重试 3 次）', requests['messages001'] === 1,
    { messagesRequests: requests['messages001'] })
  rec('缺失集合不计入最近拉取错误', !cloud.getLastPullError(),
    { lastPullError: cloud.getLastPullError() })
  rec('云端 45 条搭子全量写入本地', buddies.length === 45,
    { count: buddies.length, buddyRequests: requests['buddy_records001'] })
  rec('首次同步完成标志已置位', diag.firstSync === false, { firstSync: diag.firstSync })
  rec('诊断列出搭子 / 场馆统一集合',
    diag.collections && diag.collections.buddy === 'buddy_records001' &&
    diag.collections.poi === 'poi001',
    diag.collections)
  rec('诊断列出缺失集合',
    Array.isArray(diag.missingCollections) &&
    diag.missingCollections.indexOf('venue_supplements001') >= 0,
    diag.missingCollections)

  // 用户新增的球场 / 场馆必须写进 poi001，且带 collection 标记与带前缀的 docId
  const w1 = await cloud.pushRecordDiag({
    id: 'u-free-1', category: 'free', name: '测试乒乓球场',
    city: '北京', latitude: 39.9, longitude: 116.4
  })
  const freeWrite = writes.find((w) => w.col === 'poi001' && w.id === 'freeTables_u-free-1')
  rec('新增球场写入 poi001 且带 collection 标记',
    w1.ok && w1.collection === 'poi001' && !!freeWrite &&
    freeWrite.data.collection === 'freeTables' && freeWrite.data.id === 'u-free-1',
    { diag: w1, write: freeWrite && { col: freeWrite.col, id: freeWrite.id, collection: freeWrite.data.collection } })
  const w2 = await cloud.pushRecordDiag({
    id: 'u-training-1', category: 'training', name: '测试乒乓球馆',
    city: '北京', latitude: 39.91, longitude: 116.41
  })
  const trainWrite = writes.find((w) => w.col === 'poi001' && w.id === 'Tablse_u-training-1')
  rec('新增场馆写入 poi001 且基表为 Tablse',
    w2.ok && !!trainWrite && trainWrite.data.collection === 'Tablse',
    { diag: w2, write: trainWrite && { col: trainWrite.col, id: trainWrite.id, collection: trainWrite.data.collection } })

  // 搭子集合真失败（限流），其余仍缺失：本地缓存必须保留
  failBuddy = true
  const before = (store['table_buddy'] || []).length
  await cloud.forceFullReload()
  rec('部分集合失败不清空本地搭子缓存', (store['table_buddy'] || []).length === before,
    { before, after: (store['table_buddy'] || []).length })
  rec('部分集合失败留下可查的拉取错误', !!cloud.getLastPullError(), cloud.getLastPullError())

  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
  process.exit(out.every((x) => x.pass) ? 0 : 1)
})()
