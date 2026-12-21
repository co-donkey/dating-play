/* 验证云端拉回的搭子合并写本地表时，单 key 超 1MB 不再静默丢数据 */
const LIMIT = 1000000 // 模拟 wx.setStorageSync 单 key 1MB 上限
const store = {}
let lastErr = ''
global.wx = {
  getStorageSync: (k) => store[k],
  setStorageSync: (k, v) => {
    const size = JSON.stringify(v).length
    if (size > LIMIT) {
      lastErr = 'setStorageSync:fail exceed max storage size ' + size
      throw new Error(lastErr)
    }
    store[k] = v
  },
  removeStorageSync: (k) => { delete store[k] },
  cloud: { init: () => {}, database: () => ({}) }
}
global.getApp = () => ({ globalData: {} })
const C = require('../utils/cloud')

const out = []
const rec = (name, pass, detail) => out.push({ name, pass: !!pass, detail })

const hotRow = (i) => ({
  id: 'u-hot-' + i, category: 'buddy', fromHot: true, cloudSynced: true,
  name: '暖场搭子' + i, sport: '乒乓球', locId: 'court-' + (i % 30),
  latitude: 39.9, longitude: 116.4, city: '北京', meetTs: 1800000000000,
  meetAt: '2026-12-21 10:00', expireAt: 1800007200000,
  // 大字段：让完整整包必然超过 1MB
  desc: '详细描述'.repeat(60), images: ['cloud://a.png', 'cloud://b.png'],
  video: 'cloud://v.mp4', voice: 'cloud://voice.mp3'
})
const userRow = () => ({
  id: 'u-mine-1', category: 'buddy', fromHot: false, cloudSynced: false,
  name: '我', sport: '乒乓球', locId: 'court-1', latitude: 39.9, longitude: 116.4,
  city: '北京', meetTs: 1800000000000, desc: '我自己发布的搭子', images: ['cloud://mine.png']
})

// 场景 1：3396 条暖场 + 1 条用户记录，完整写入失败后精简成功
const rows = [userRow()]
for (let i = 0; i < 3396; i++) rows.push(hotRow(i))
const fullSize = JSON.stringify(rows).length
const r1 = C.writeTableStorage('table_buddy', rows)
const kept1 = store['table_buddy'] || []
rec('完整整包确实超过 1MB 上限', fullSize > LIMIT, { bytes: fullSize })
rec('超大表仍成功落到本地缓存', r1.ok && kept1.length > 0 && r1.mode !== 'full',
  { mode: r1.mode, kept: r1.kept, total: r1.total })
rec('暖场记录精简后保留展示必需字段',
  kept1.length > 1 && kept1.some((x) => x && x.fromHot === true && x.id && x.name && x.meetTs && x.locId) &&
  kept1.filter((x) => x && x.fromHot === true).every((x) => !x.desc && !x.images && !x.video),
  { firstHot: kept1.find((x) => x && x.fromHot === true) })
rec('用户自己的记录完整保留（含媒体字段）',
  kept1.some((x) => x && x.id === 'u-mine-1' && x.images && x.images.length === 1 && x.desc),
  'checked')

// 场景 2：精简仍超限（字段本身就多）→ 二分截断，普通记录一条不少
const bigHot = []
for (let i = 0; i < 5000; i++) {
  bigHot.push(Object.assign(hotRow(i), { subtitle: '超长副标题'.repeat(30), hotSource: 's'.repeat(200) }))
}
const r2 = C.writeTableStorage('table_buddy', [userRow()].concat(bigHot))
const kept2 = store['table_buddy'] || []
rec('精简仍超限时二分截断而非全丢',
  r2.ok && r2.mode === 'truncated' && kept2.length > 0 && kept2.length < 5001,
  { mode: r2.mode, kept: r2.kept, total: r2.total })
rec('截断时普通记录优先保留',
  kept2.some((x) => x && x.id === 'u-mine-1'), 'checked')
rec('写入失败留下可查诊断', typeof C.getLastStorageError() === 'string' && C.getLastStorageError().length > 0,
  C.getLastStorageError())

// 场景 3：小表正常走完整写入
delete store['table_free']
const r3 = C.writeTableStorage('table_free', [{ id: 'f1', category: 'free', name: '场地A' }])
rec('小表仍完整写入不降级', r3.ok && r3.mode === 'full' && store['table_free'].length === 1, r3)

// 场景 4：精简后的缓存能被 table.allVenues() 正常读成搭子列表（即"数据真的加载出来"）
const tableMod = require('../utils/table')
C.writeTableStorage('table_buddy', rows)
tableMod.invalidateCache()
const all = tableMod.allVenues()
const buddies = all.filter((v) => v && v.category === 'buddy')
rec('本地缓存可被列表层读出全部搭子',
  buddies.length === 3397 && buddies.some((v) => v.id === 'u-hot-0' && v.name && v.locId && v.meetTs),
  { total: all.length, buddies: buddies.length })

out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
process.exit(out.every((x) => x.pass) ? 0 : 1)
