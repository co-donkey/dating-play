/* 验证「零云函数」改造：DISABLE_CLOUD_FUNCTIONS 开关下客户端一次 callFunction 都不发，
 * 管理功能走本地兜底；默认 logo 通过云端 _index.json 清单文件引进电脑端上传的图片 */
const store = {}
let callFnCount = 0
let callFnActions = []
let denyClientWrite = false
let neverCallback = false
let backupDoc = { defaultLogoFileIDs: ['cloud://env.bucket/default/logo/a.png'] }
let docGetFail = false
let logoIndexText = JSON.stringify({ files: ['a.png', 'pc-only.png'] })
let logoIndexFail = false
let downloadedFileIDs = []
const updatedDocs = []
const whereUpdates = []

function makeDb() {
  return {
    collection(col) {
      return {
        doc(id) {
          return {
            get() {
              if (docGetFail) return Promise.reject(new Error('cloud:fail -502005 permission denied'))
              if (col === 'sync_flags') {
                if (!backupDoc) return Promise.reject(new Error('document does not exist'))
                return Promise.resolve({ data: Object.assign({}, backupDoc) })
              }
              return Promise.resolve({ data: { _id: id } })
            },
            update({ data }) {
              if (denyClientWrite) return Promise.reject(new Error('cloud:fail -502005 permission denied'))
              updatedDocs.push({ col, id, data })
              return Promise.resolve()
            }
          }
        },
        where(q) {
          return {
            update({ data }) {
              if (denyClientWrite) return Promise.reject(new Error('cloud:fail -502005 permission denied'))
              whereUpdates.push({ col, q, data })
              return Promise.resolve()
            }
          }
        }
      }
    },
    command: { inc: () => 1 }
  }
}

global.wx = {
  getStorageSync(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : '' },
  setStorageSync(k, v) { store[k] = v },
  removeStorageSync(k) { delete store[k] },
  getStorageInfoSync() { return { keys: Object.keys(store), currentSize: 1, limitSize: 10240 } },
  cloud: {
    init() {},
    database: makeDb,
    callFunction({ name, data, success, fail }) {
      callFnCount++
      callFnActions.push(data && data.action)
      if (neverCallback) return // 模拟云函数挂起
      if (success) success({ result: { ok: true, mode: 'cloud' } })
    },
    downloadFile({ fileID, success, fail }) {
      downloadedFileIDs.push(fileID)
      if (logoIndexFail) { if (fail) fail(new Error('file not exist')); return }
      if (success) success({ tempFilePath: '/tmp/_index.json' })
    }
  },
  getFileSystemManager() { return { readFileSync: () => logoIndexText } }
}
// 压缩 12s 超时计时器（不影响其它短延时）
const realSetTimeout = global.setTimeout
global.setTimeout = function (fn, ms) { return realSetTimeout(fn, ms >= 1000 ? 5 : ms) }

const C = require('../utils/cloud')
C.init()

function reset() {
  callFnCount = 0
  callFnActions = []
  denyClientWrite = false
  neverCallback = false
  backupDoc = { defaultLogoFileIDs: ['cloud://env.bucket/default/logo/a.png'] }
  docGetFail = false
  logoIndexText = JSON.stringify({ files: ['a.png', 'pc-only.png'] })
  logoIndexFail = false
  downloadedFileIDs = []
  updatedDocs.length = 0
  whereUpdates.length = 0
}

async function main() {
  const out = []

  // 场景 1：客户端有写权限 → adminMarkVenueInvalid 直写，不触发云函数
  reset()
  let r = await C.adminMarkVenueInvalid('free_001_abc', 'free')
  out.push({
    name: '标记记录无效走客户端直写',
    pass: r.ok && r.mode === 'local' && callFnCount === 0 &&
      updatedDocs.some((d) => d.col === 'poi001' && d.id === 'freeTables_free_001_abc' && d.data.isHistory === true),
    detail: { r, callFnCount, updatedDocs: updatedDocs.length }
  })

  // 场景 2：客户端无写权限 → 云函数已禁用，返回 disabled 兜底，一次云函数都不发
  reset()
  denyClientWrite = true
  r = await C.adminMarkVenueInvalid('free_001_abc', 'free')
  out.push({
    name: '无权限时也不回退云函数',
    pass: !r.ok && r.disabled === true && r.mode === 'local' && callFnCount === 0,
    detail: { r, callFnCount, callFnActions }
  })

  // 场景 3：留言标记 + 按搭子批量标记留言都走客户端
  reset()
  r = await C.adminMarkMsgInvalid('msg_1')
  const r2 = await C.adminMarkMsgsInvalidByBuddy('buddy_1')
  out.push({
    name: '留言标记系列走客户端直写',
    pass: r.ok && r.mode === 'local' && r2.ok && r2.mode === 'local' && callFnCount === 0 &&
      updatedDocs.some((d) => d.id === 'msg_1') &&
      whereUpdates.some((w) => w.q.buddyId === 'buddy_1'),
    detail: { r, r2, callFnCount, updatedDocs: updatedDocs.length, whereUpdates: whereUpdates.length }
  })

  // 场景 4：adminMarkBuddyInvalid 两步都走本地，且以记录结果为准
  reset()
  r = await C.adminMarkBuddyInvalid('buddy_9')
  out.push({
    name: '搭子含留言整体标记走客户端',
    pass: r.ok && r.msgs.mode === 'local' && r.record.mode === 'local' && callFnCount === 0,
    detail: { r, callFnCount }
  })

  // 场景 5：listDefaultLogoKeys 默认直读登记清单，不调云函数
  reset()
  let listed = await C.listDefaultLogoKeys()
  out.push({
    name: '默认logo清单直读云端登记',
    pass: listed.fileIDs.length === 1 && listed.fileIDs[0] === 'cloud://env.bucket/default/logo/a.png' &&
      listed.enumerated === false && callFnCount === 0 && downloadedFileIDs.length === 0,
    detail: { listed, callFnCount, downloadedFileIDs }
  })

  // 场景 6：无通用清单时回退城市级 logoFileIDs
  reset()
  backupDoc = { cities: { 北京: { logoFileIDs: ['cloud://env.bucket/logo/city.png'] } } }
  listed = await C.listDefaultLogoKeys()
  out.push({
    name: '默认logo清单兼容城市级旧数据',
    pass: listed.fileIDs.length === 1 && listed.fileIDs[0] === 'cloud://env.bucket/logo/city.png' &&
      callFnCount === 0,
    detail: { listed, callFnCount }
  })

  // 场景 6b：enumerate=true 时读 default/logo/_index.json，把电脑端直接放入、无上传记录的文件读进来
  reset()
  listed = await C.listDefaultLogoKeys({ enumerate: true })
  out.push({
    name: '云端清单文件引进无上传记录的图片',
    pass: listed.enumerated === true && listed.cloudCount === 2 && callFnCount === 0 &&
      downloadedFileIDs.length === 1 &&
      downloadedFileIDs[0] === 'cloud://env.bucket/default/logo/_index.json' &&
      listed.fileIDs.length === 2 &&
      listed.fileIDs.indexOf('cloud://env.bucket/default/logo/a.png') >= 0 &&
      listed.fileIDs.indexOf('cloud://env.bucket/default/logo/pc-only.png') >= 0,
    detail: { listed, callFnCount, downloadedFileIDs }
  })

  // 场景 6c：清单文件缺失时静默降级，登记清单照常返回
  reset()
  logoIndexFail = true
  listed = await C.listDefaultLogoKeys({ enumerate: true })
  out.push({
    name: '云端清单缺失静默降级',
    pass: listed.enumerated === false && !!listed.msg && listed.fileIDs.length === 1 &&
      listed.fileIDs[0] === 'cloud://env.bucket/default/logo/a.png' && callFnCount === 0,
    detail: { listed, callFnCount }
  })

  // 场景 6d：纯文本清单 + 子目录相对路径也能换算
  reset()
  logoIndexText = '# 电脑端上传的图片\nsub/b.jpg\n\nc.png\n'
  listed = await C.listDefaultLogoKeys({ enumerate: true })
  out.push({
    name: '纯文本清单与子目录路径解析',
    pass: listed.enumerated === true && listed.cloudCount === 2 && callFnCount === 0 &&
      listed.fileIDs.indexOf('cloud://env.bucket/default/logo/sub/b.jpg') >= 0 &&
      listed.fileIDs.indexOf('cloud://env.bucket/default/logo/c.png') >= 0,
    detail: { listed, callFnCount }
  })

  // 场景 7：pingAdmin 走客户端数据库探针，不调云函数
  reset()
  r = await C.pingAdmin()
  out.push({
    name: '连通性诊断不调云函数',
    pass: r.ok && r.mode === 'client' && callFnCount === 0,
    detail: { r, callFnCount }
  })

  // 场景 8：管理员登录本地模式返回 ok，不阻断登录流程
  reset()
  r = await C.adminLogin('123', 'admin')
  out.push({
    name: '管理员登录本地模式不调云函数',
    pass: r.ok && r.mode === 'local' && callFnCount === 0,
    detail: { r, callFnCount }
  })

  // 场景 9：管理端 action 一次云函数都不发。
  // 归档改造后部分 action 已改为本地实现 / 超管守卫，不再一律返回 disabled:true，
  // 因此这里校验「零云函数调用 + 结构化结果」，而不是写死 disabled 标记。
  reset()
  neverCallback = true // 若真的发起调用会挂起，验证没有走到这一步
  const rs = await Promise.all([
    C.adminHistoryStats(), C.dailyStatsReport(), C.adminMarkExpired(),
    C.exportDataBackup({ keys: [] }), C.resetCityCollections({ info: true }),
    C.setCollectionAcl({ plan: true }), C.setStorageAcl({ prefix: 'x' }),
    C.adminSetPassword('456'), C.adminAddAccount('n', 'p', ['北京']),
    C.adminDeleteAccount('n'), C.updateVenueRecord('v1', 'free', {})
  ])
  out.push({
    name: '全部管理端action零云函数',
    pass: callFnCount === 0 && rs.every((x) => x && typeof x === 'object' &&
      (x.disabled === true || x.mode === 'local' || typeof x.ok === 'boolean')),
    detail: { count: rs.length, callFnCount, first: rs[0] }
  })

  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
  process.exit(out.every((x) => x.pass) ? 0 : 1)
}
main().catch((e) => { console.error('TEST ERROR', e); console.log('RESULT FAIL'); process.exit(1) })
