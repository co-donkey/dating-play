/* 验证「云端 logo / 媒体文件不存在就不播，ID 也不留在名单里」的极简逻辑：
 * 1) 有文件 → 拿到临时地址（就播）；文件被删 → 返回空（不播）；
 * 2) 明确不存在的 fileID 直接从 sync_flags/backup 登记名单里删掉（客户端直写，无云函数）；
 * 3) 名单干净后重启不再对这些 ID 发任何 getTempFileURL；
 * 4) 网络失败不误删登记；媒体候选全部失效时 resolveRemoteVideo 返回 null（不播）。 */
const store = {}
const DATA = {}
const stats = { docGets: {}, updates: [] }
let nowOffset = 0
const realNow = Date.now
Date.now = () => realNow() + nowOffset

function clone(d) { return JSON.parse(JSON.stringify(d)) }
const dbObj = {
  command: { inc: (n) => ({ __inc: n }), neq: (v) => ({ __neq: v }), gt: (n) => ({ __gt: n }) },
  collection(name) {
    const q = {
      where() { return q }, orderBy() { return q }, skip() { return q }, limit() { return q },
      get: () => Promise.resolve({ data: [] })
    }
    return {
      where: () => q, orderBy: () => q, get: () => q.get(), add: () => Promise.resolve({}),
      doc(id) {
        return {
          get() {
            stats.docGets[name] = (stats.docGets[name] || 0) + 1
            const d = DATA[name] && DATA[name][id]
            if (!d) return Promise.reject(new Error('cannot find document with _id ' + id))
            return Promise.resolve({ data: clone(d) })
          },
          set({ data }) {
            if (!DATA[name]) DATA[name] = {}
            DATA[name][id] = clone(data)
            return Promise.resolve({})
          },
          update({ data }) {
            stats.updates.push(clone(data))
            if (!DATA[name]) DATA[name] = {}
            DATA[name][id] = Object.assign({}, DATA[name][id] || {}, clone(data))
            return Promise.resolve({})
          },
          remove: () => Promise.resolve({})
        }
      }
    }
  }
}

let mode = 'deleted' // deleted | empty | fail | ok
let tempCalls = 0
let requestedIds = []
global.wx = {
  getStorageSync: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : ''),
  setStorageSync: (k, v) => { store[k] = v },
  removeStorageSync: (k) => { delete store[k] },
  cloud: {
    init: () => {},
    database: () => dbObj,
    getTempFileURL: (opt) => {
      tempCalls++
      const list = (opt && opt.fileList) || []
      requestedIds = requestedIds.concat(list)
      const done = (res) => { if (opt && opt.success) opt.success(res) }
      if (mode === 'fail') {
        if (opt && opt.fail) opt.fail({ errMsg: 'network fail' })
        return
      }
      if (mode === 'empty') { done({ fileList: [] }); return }
      if (mode === 'ok') {
        done({ fileList: list.map((id) => ({ fileID: id, status: 0, tempFileURL: 'https://x/' + encodeURIComponent(id) })) })
        return
      }
      // 云端文件被删除：逐项返回非 0 状态、无临时地址
      done({ fileList: list.map((id) => ({ fileID: id, status: -1, tempFileURL: '' })) })
    }
  },
  getFileSystemManager: () => ({})
}
global.getApp = () => ({ globalData: {} })

const cloud = require('../utils/cloud')
const welcomeVideo = require('../utils/welcomeVideo')
const out = []
const rec = (name, pass, detail) => out.push({ name, pass: !!pass, detail })
const tick = () => new Promise((r) => setTimeout(r, 10))

cloud.init()
store['start_city'] = '北京'

const customIds = ['cloud://root/a.jpg', 'cloud://root/b.jpg', 'cloud://root/c.jpg']
const defaultIds = []
for (let i = 0; i < 20; i++) defaultIds.push('cloud://root/default/logo/' + i + '.png')

function setRegistry(defaults, customs) {
  const d = (defaults || defaultIds).slice()
  const c = customs === undefined ? customIds.slice() : customs.slice()
  DATA['sync_flags'] = {
    backup: {
      _id: 'backup', root: 'cloud://root/',
      logoFileIDs: c.slice(), defaultLogoFileIDs: d.slice()
    }
  }
  store['god_hot_backup_info'] = {
    _city: '北京', root: 'cloud://root/',
    logoFileIDs: c.slice(), defaultLogoFileIDs: d.slice()
  }
}

;(async () => {
  // ① 文件全被删：不播，且失效 ID 从登记名单里删掉
  setRegistry()
  const u1 = await welcomeVideo.resolveLogos()
  await tick() // prune 是后台异步写云端，等它落盘
  rec('没有有效 logo 就不播（返回空）', u1.length === 0, { urls: u1 })
  rec('首次只发两批临时地址请求', tempCalls === 2, { tempCalls })
  rec('云端登记名单清空失效 ID',
    DATA['sync_flags'].backup.logoFileIDs.length === 0 &&
    DATA['sync_flags'].backup.defaultLogoFileIDs.length === 0,
    { backup: DATA['sync_flags'].backup })
  rec('本地缓存同步清空失效 ID',
    store['god_hot_backup_info'].logoFileIDs.length === 0 &&
    store['god_hot_backup_info'].defaultLogoFileIDs.length === 0,
    { cached: store['god_hot_backup_info'] })
  rec('清理走客户端直写数据库（无云函数）', stats.updates.length >= 1, { updates: stats.updates.length })

  // ② 名单干净后「重启」：零请求，也不读云端配置文档
  welcomeVideo.clearLogoCache()
  tempCalls = 0
  requestedIds = []
  stats.docGets = {}
  const u2 = await welcomeVideo.resolveLogos()
  rec('名单干净后重启零临时地址请求', tempCalls === 0 && u2.length === 0, { tempCalls, urls: u2 })
  rec('名单干净后不读云端配置文档', (stats.docGets['sync_flags'] || 0) === 0,
    { docGets: Object.assign({}, stats.docGets) })

  // ③ 有文件就播：名单里只剩一个真实文件
  setRegistry(['cloud://root/new.png'], [])
  mode = 'ok'
  welcomeVideo.clearLogoCache()
  requestedIds = []
  const u3 = await welcomeVideo.resolveLogos()
  rec('有 logo 文件就拿到地址', u3.length === 1, { urls: u3 })
  rec('只请求名单里的 ID', requestedIds.length === 1 && requestedIds[0] === 'cloud://root/new.png',
    { requestedIds })

  // ④ 网络失败不能误删登记
  mode = 'fail'
  welcomeVideo.clearLogoCache()
  const updatesBase = stats.updates.length
  await welcomeVideo.resolveLogos()
  await tick()
  rec('网络失败不动登记名单',
    DATA['sync_flags'].backup.defaultLogoFileIDs.length === 1 && stats.updates.length === updatesBase,
    { ids: DATA['sync_flags'].backup.defaultLogoFileIDs, updates: stats.updates.length })

  // ⑤ 媒体文件同理：候选全部不存在就不播
  mode = 'deleted'
  const mediaNone = await welcomeVideo.resolveRemoteVideo()
  rec('媒体文件不存在返回 null（不播）', mediaNone === null, { mediaNone })
  mode = 'ok'
  const mediaOk = await welcomeVideo.resolveRemoteVideo()
  rec('媒体文件存在返回地址（就播）', !!(mediaOk && mediaOk.url), { mediaOk })

  // ⑥ 结果缓存：成功 10 分钟复用、失败 10 分钟冷却（防 onLoad/onShow 刷屏）
  mode = 'ok'
  welcomeVideo.clearLogoCache()
  const c1 = await welcomeVideo.resolveLogos()
  const before = tempCalls
  const c2 = await welcomeVideo.resolveLogos()
  rec('成功结果缓存复用零请求', c1.length === 1 && c2.length === 1 && tempCalls === before,
    { before, tempCalls })
  nowOffset += 11 * 60 * 1000
  await welcomeVideo.resolveLogos()
  rec('超过 10 分钟才重新解析', tempCalls === before + 1, { tempCalls })

  Date.now = realNow
  out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
  console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
  process.exit(out.every((x) => x.pass) ? 0 : 1)
})()
