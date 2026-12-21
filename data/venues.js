/**
 * 示例数据：免费球场 / 运动场馆 / 附近搭子
 *
 * media: 轮播图列表；url 可以为空（为空时显示渐变占位卡片）。
 *        接入真实素材后，把 url 换成你的图片地址
 *        （需在小程序后台配置 downloadFile 合法域名，或使用本地 / 临时路径）。
 * video: 视频（url 为空时展示封面 + 提示）。
 */
const { metersBetween } = require('../utils/geo')

/**
 * 城市索引表（data/city.json，小程序端使用同内容的 data/city.js）：83 个城市，code 为三位数序号（001~083），
 * 城市相关云端集合名 = 基础表名 + code，如 fit001 / freeTables001 / paidTables001。
 */
const CITY_INDEX = require('./city.js')

const DEFAULT_CITY_NAME = '北京'
const DEFAULT_CITY_CODE = '001'

function padCode(v) {
  const s = String(v == null ? '' : v).trim()
  if (/^\d{1,3}$/.test(s)) return ('000' + s).slice(-3)
  return ''
}

/** 城市中心点：用于判断“同城”（按最近城市中心匹配） */
const CITIES = CITY_INDEX.map((c) => ({
  code: padCode(c.code) || '000',
  name: String(c.name || '').trim(),
  latitude: Number(c.latitude),
  longitude: Number(c.longitude)
})).filter((c) => c.name && isFinite(c.latitude) && isFinite(c.longitude))

const CITY = Object.assign(
  { code: DEFAULT_CITY_CODE, name: DEFAULT_CITY_NAME, latitude: 39.9042, longitude: 116.4074 },
  CITIES.find((c) => c.name === DEFAULT_CITY_NAME) || {}
)

/** 城市名称列表（与 CITIES 同步，云端 city.json 下载后原地更新） */
const CITY_NAMES = CITIES.map((c) => c.name)

/** 按城市名取三位序号；未知城市回退默认城市（北京 001） */
function cityCode(name) {
  const key = String(name == null ? '' : name).trim() || DEFAULT_CITY_NAME
  const hit = CITIES.find((c) => c.name === key)
  return hit && hit.code ? hit.code : DEFAULT_CITY_CODE
}

/** 城市相关云端集合名：基础表名 + 三位城市序号，如 freeTables + 001 → freeTables001、fit + 001 → fit001 */
function cityTable(base, city) {
  return String(base || '') + cityCode(city)
}

/** 按序号查城市对象 */
function cityByCode(code) {
  const want = padCode(code)
  if (!want) return null
  return CITIES.find((c) => c.code === want) || null
}

/** 距最近城市中心超过该距离，视为未识别城市 */
const CITY_RADIUS = 80000

/** 用云端城市列表替换内置列表（保证默认城市北京仍在列表中，code 缺省按顺序 001 起补） */
function setCities(list) {
  if (!Array.isArray(list) || !list.length) return
  const normalized = []
  const usedCodes = {}
  list.forEach((item, idx) => {
    if (!item) return
    const name = String(item.name || '').trim()
    const lat = Number(item.latitude)
    const lng = Number(item.longitude)
    if (!name || !isFinite(lat) || !isFinite(lng)) return
    if (lat < 3 || lat > 60 || lng < 70 || lng > 140) return
    if (normalized.some((c) => c.name === name)) return
    let code = padCode(item.code)
    if (!code || usedCodes[code]) code = padCode(normalized.length + 1)
    usedCodes[code] = true
    normalized.push({ code, name, latitude: lat, longitude: lng })
  })
  if (!normalized.length) return
  if (!normalized.some((c) => c.name === CITY.name)) {
    let code = CITY.code || DEFAULT_CITY_CODE
    if (usedCodes[code]) {
      let n = normalized.length + 1
      while (usedCodes[padCode(n)]) n++
      code = padCode(n)
    }
    normalized.push({ code, name: CITY.name, latitude: CITY.latitude, longitude: CITY.longitude })
  }
  // 不使用展开运算符，避免小程序 SWC 编译生成缺失的 @swc/runtime 辅助模块
  CITIES.length = 0
  for (let i = 0; i < normalized.length; i++) CITIES.push(normalized[i])
  CITY_NAMES.length = 0
  for (let i = 0; i < CITIES.length; i++) CITY_NAMES.push(CITIES[i].name)
  const base = CITIES.find((c) => c.name === CITY.name)
  if (base) {
    CITY.latitude = base.latitude
    CITY.longitude = base.longitude
    CITY.code = base.code
  }
}

/** 按坐标匹配最近的城市，未命中返回 null */
function matchCity(point) {
  if (!point) return null
  let best = null
  let bestD = Infinity
  CITIES.forEach((c) => {
    const d = metersBetween(point, c)
    if (d < bestD) {
      bestD = d
      best = c
    }
  })
  return bestD <= CITY_RADIUS ? best : null
}

const VENUES = [
  /* ------------------------- 免费球场 ------------------------- */
  {
    id: 'free-1',
    category: 'free',
    name: '锦江公园·河畔篮球场',
    subtitle: '紧邻锦江，傍晚打球吹风两不误',
    address: '锦江区滨江东路 88 号（锦江公园东门内）',
    latitude: 30.6489,
    longitude: 104.0805,
    badge: '全天免费',
    badgeColor: '#16a34a',
    bg: 'linear-gradient(135deg, #34d399 0%, #059669 100%)',
    tags: ['塑胶场地', '夜间照明', '有饮水点', '免费停车'],
    desc: '4 片标准半场，塑胶地面弹性好，晚上 10 点前有照明，周末人多建议早去。',
    meta: [
      { label: '开放时间', value: '06:00 - 22:00' },
      { label: '场地情况', value: '4 片标准半场 · 塑胶地面' },
      { label: '费用', value: '免费 · 无需预约' },
      { label: '咨询电话', value: '028-8888 6666' }
    ],
    media: [
      { type: 'image', url: '', title: '河畔场地全景', bg: 'linear-gradient(135deg,#34d399,#059669)' },
      { type: 'image', url: '', title: '夜间灯光效果', bg: 'linear-gradient(135deg,#0ea5e9,#1d4ed8)' },
      { type: 'image', url: '', title: '休息区 & 饮水点', bg: 'linear-gradient(135deg,#fbbf24,#d97706)' }
    ],
    video: { title: '夜场实拍 · 15 秒', url: '', poster: '', bg: 'linear-gradient(135deg,#111827,#065f46)' }
  },
  {
    id: 'free-2',
    category: 'free',
    name: '人民公园·露天球场',
    subtitle: '市中心的老年人也爱来的老牌场地',
    address: '青羊区少城路 12 号（人民公园西北角）',
    latitude: 30.6586,
    longitude: 104.0556,
    badge: '免费',
    badgeColor: '#16a34a',
    bg: 'linear-gradient(135deg,#4ade80,#15803d)',
    tags: ['水泥地面', '树荫多', '地铁路边'],
    desc: '2 片全场 + 1 片儿童篮架，水泥地面偏硬，注意护膝。地铁 2 号线人民公园站 D 口步行 5 分钟。',
    meta: [
      { label: '开放时间', value: '全天开放' },
      { label: '场地情况', value: '2 全场 + 1 半场 · 水泥地面' },
      { label: '费用', value: '免费 · 先到先得' }
    ],
    media: [
      { type: 'image', url: '', title: '老场地一角', bg: 'linear-gradient(135deg,#4ade80,#15803d)' },
      { type: 'image', url: '', title: '树荫休息区', bg: 'linear-gradient(135deg,#a7f3d0,#047857)' }
    ]
  },
  {
    id: 'free-3',
    category: 'free',
    name: '望江楼公园·竹林半场',
    subtitle: '竹影婆娑的小众安静场地',
    address: '武侯区望江路 30 号（望江楼公园北门）',
    latitude: 30.635,
    longitude: 104.09,
    badge: '免费',
    badgeColor: '#16a34a',
    bg: 'linear-gradient(135deg,#86efac,#065f46)',
    tags: ['安静', '有洗手间', '塑胶地面'],
    desc: '1 片半场藏在竹林边，白天人少，适合一个人练球。离川大望江校区 10 分钟步程。',
    meta: [
      { label: '开放时间', value: '07:00 - 21:00' },
      { label: '场地情况', value: '1 片半场 · 塑胶地面' },
      { label: '费用', value: '免费' }
    ],
    media: [{ type: 'image', url: '', title: '竹林边的半场', bg: 'linear-gradient(135deg,#86efac,#065f46)' }]
  },
  {
    id: 'free-4',
    category: 'free',
    name: '东郊记忆·旧厂房球场',
    subtitle: '工业风涂鸦墙，拍照打球都出片',
    address: '成华区建设南支路 4 号（东郊记忆园区内）',
    latitude: 30.662,
    longitude: 104.128,
    badge: '免费 · 夜场亮灯',
    badgeColor: '#16a34a',
    bg: 'linear-gradient(135deg,#f97316,#b91c1c)',
    tags: ['涂鸦墙', '夜间照明', '适合约拍'],
    desc: '园区改造的 3 片全场，地面新铺硅 PU，周末常有街球局，欢迎围观加入。',
    meta: [
      { label: '开放时间', value: '08:00 - 22:30' },
      { label: '场地情况', value: '3 片全场 · 硅 PU' },
      { label: '费用', value: '免费 · 大型活动除外' }
    ],
    media: [
      { type: 'image', url: '', title: '涂鸦墙主场', bg: 'linear-gradient(135deg,#f97316,#b91c1c)' },
      { type: 'image', url: '', title: '周末街球局', bg: 'linear-gradient(135deg,#38bdf8,#0369a1)' }
    ],
    video: { title: '周末 3V3 实录', url: '', poster: '', bg: 'linear-gradient(135deg,#1f2937,#7c2d12)' }
  },
  {
    id: 'free-5',
    category: 'free',
    name: '建设路社区球场',
    subtitle: '社区新翻新，灯很亮适合下班后',
    address: '成华区建设路 105 号（社区文化广场）',
    latitude: 30.672,
    longitude: 104.106,
    badge: '免费',
    badgeColor: '#16a34a',
    bg: 'linear-gradient(135deg,#5eead4,#0f766e)',
    tags: ['新翻新', '夜间照明', '器材区'],
    desc: '去年翻新的 2 片半场，附赠简单的拉伸器材区，晚上 9 点关灯。',
    meta: [
      { label: '开放时间', value: '06:30 - 21:00' },
      { label: '场地情况', value: '2 片半场 · 新塑胶' },
      { label: '费用', value: '免费' }
    ],
    media: [{ type: 'image', url: '', title: '夜间的社区球场', bg: 'linear-gradient(135deg,#5eead4,#0f766e)' }]
  },
  {
    id: 'free-6',
    category: 'free',
    name: '交大东门·校园开放场',
    subtitle: '学校对外开放，氛围好水平高',
    address: '金牛区二环路北一段 111 号（西南交大东门）',
    latitude: 30.704,
    longitude: 104.065,
    badge: '免费 · 凭身份证进入',
    badgeColor: '#16a34a',
    bg: 'linear-gradient(135deg,#a3e635,#3f6212)',
    tags: ['室内外都有', '氛围好', '可刷校园卡'],
    desc: '东门侧的室外 4 片全场免费开放，寒暑假照常，进校登记身份证即可。',
    meta: [
      { label: '开放时间', value: '07:00 - 21:30' },
      { label: '场地情况', value: '4 片全场 · 水泥+塑胶' },
      { label: '费用', value: '免费 · 校外人员登记入校' }
    ],
    media: [
      { type: 'image', url: '', title: '交大室外场', bg: 'linear-gradient(135deg,#a3e635,#3f6212)' },
      { type: 'image', url: '', title: '周末对抗赛', bg: 'linear-gradient(135deg,#facc15,#a16207)' }
    ]
  },

  /* ------------------------- 运动场馆 ------------------------- */
  {
    id: 'train-1',
    category: 'training',
    name: '燃点篮球训练馆·春熙店',
    subtitle: '恒温木地板，可约一对一私教',
    address: '锦江区大慈寺路 56 号 3 层',
    latitude: 30.6545,
    longitude: 104.081,
    badge: '¥45/人 起',
    badgeColor: '#2563eb',
    bg: 'linear-gradient(135deg,#60a5fa,#1d4ed8)',
    tags: ['室内恒温', '木地板', '可约私教', '淋浴间'],
    desc: '1200㎡ 室内馆，8 片标准半场，提供成人训练营与青少年班，扫码约课。',
    meta: [
      { label: '开放时间', value: '09:00 - 22:00' },
      { label: '散客价格', value: '45 元/人 · 3 小时' },
      { label: '私教', value: '280 元/节 起' },
      { label: '电话', value: '028-6666 1234' }
    ],
    media: [
      { type: 'image', url: '', title: '室内主场', bg: 'linear-gradient(135deg,#60a5fa,#1d4ed8)' },
      { type: 'image', url: '', title: '力量训练区', bg: 'linear-gradient(135deg,#818cf8,#3730a3)' }
    ],
    video: { title: '场馆环境 · 30 秒', url: '', poster: '', bg: 'linear-gradient(135deg,#0f172a,#1e3a8a)' }
  },
  {
    id: 'train-2',
    category: 'training',
    name: '天际 3V3 球馆·高新店',
    subtitle: '写字楼里的高空球场，午休也能打',
    address: '高新区天府三街 199 号 A 座 5 层',
    latitude: 30.547,
    longitude: 104.066,
    badge: '¥39/人 起',
    badgeColor: '#2563eb',
    bg: 'linear-gradient(135deg,#38bdf8,#0e7490)',
    tags: ['午间特惠', '组织散场', '更衣室'],
    desc: '工作日 12:00-14:00 半价，每天都有固定散场局，适合下班后约战。',
    meta: [
      { label: '开放时间', value: '10:00 - 23:00' },
      { label: '散客价格', value: '39 元/人 · 不限时' },
      { label: '散场时间', value: '每天 19:30 / 21:00 两场' }
    ],
    media: [{ type: 'image', url: '', title: '高空球场', bg: 'linear-gradient(135deg,#38bdf8,#0e7490)' }]
  },
  {
    id: 'train-3',
    category: 'training',
    name: '川大望江·综合训练中心',
    subtitle: '高校场馆对外开放，性价比高',
    address: '武侯区一环路南一段 24 号（川大体育馆）',
    latitude: 30.63,
    longitude: 104.084,
    badge: '¥30/人',
    badgeColor: '#2563eb',
    bg: 'linear-gradient(135deg,#93c5fd,#1e40af)',
    tags: ['室内木地板', '学生价', '有看台'],
    desc: '室内 6 片全场，对校外人员开放时段 14:00-21:00，学生凭学生证 15 元。',
    meta: [
      { label: '开放时间', value: '14:00 - 21:00（工作日）' },
      { label: '价格', value: '30 元/人 · 学生 15 元' },
      { label: '预约方式', value: '川大体育中心公众号' }
    ],
    media: [{ type: 'image', url: '', title: '川大体育馆', bg: 'linear-gradient(135deg,#93c5fd,#1e40af)' }]
  },
  {
    id: 'train-4',
    category: 'training',
    name: '环球中心·空中球场',
    subtitle: '超大室内综合体，下雨天首选',
    address: '武侯区天府大道北段 1700 号（环球中心 4 层）',
    latitude: 30.575,
    longitude: 104.063,
    badge: '¥68/人 起',
    badgeColor: '#2563eb',
    bg: 'linear-gradient(135deg,#c4b5fd,#5b21b6)',
    tags: ['超大空间', '空调足', '停车方便', '可聚餐'],
    desc: '12 片全场，配套健身房与游泳池，打完球可直接在中心里吃饭。',
    meta: [
      { label: '开放时间', value: '09:00 - 22:00' },
      { label: '价格', value: '68 元/人 · 会员 48' },
      { label: '停车', value: '免费 3 小时' }
    ],
    media: [
      { type: 'image', url: '', title: '空中球场全景', bg: 'linear-gradient(135deg,#c4b5fd,#5b21b6)' },
      { type: 'image', url: '', title: '配套健身房', bg: 'linear-gradient(135deg,#f0abfc,#86198f)' }
    ]
  },
  {
    id: 'train-5',
    category: 'training',
    name: '武侯·青训基地',
    subtitle: '青少年培训为主，成人班也开放',
    address: '武侯区永顺路 88 号',
    latitude: 30.647,
    longitude: 104.048,
    badge: '¥50/节',
    badgeColor: '#2563eb',
    bg: 'linear-gradient(135deg,#fda4af,#be123c)',
    tags: ['青训', '外教练', '小班教学'],
    desc: '小班制教学，每班 8 人以内，成人基础班周末开课，可免费体验 1 节。',
    meta: [
      { label: '课程时间', value: '周一至周日 16:00 / 19:00' },
      { label: '课程价格', value: '50 元/节 · 10 节卡 420' },
      { label: '电话', value: '028-8555 1122' }
    ],
    media: [{ type: 'image', url: '', title: '训练课现场', bg: 'linear-gradient(135deg,#fda4af,#be123c)' }]
  },

  /* ------------------------- 附近搭子 ------------------------- */
  {
    id: 'buddy-1',
    category: 'buddy',
    gender: 'male',
    name: '阿哲 · 控球后卫',
    subtitle: '每周三/六晚 固定约球',
    address: '常在 锦江公园·河畔篮球场',
    latitude: 30.66,
    longitude: 104.076,
    badge: '在线 · 找搭子',
    badgeColor: '#db2777',
    bg: 'linear-gradient(135deg,#f472b6,#9d174d)',
    tags: ['打球 5 年', '组织能力 ⭐', '性格好'],
    desc: '178cm，组织型后卫，打球 5 年。每周三、周六晚上固定组织 3V3，欢迎加入我们的群。',
    meta: [
      { label: '常去场地', value: '锦江公园·河畔篮球场' },
      { label: '常打球时间', value: '周三 / 周六 19:30' },
      { label: '球龄', value: '5 年' },
      { label: '球风', value: '组织 · 愿意带新手' }
    ],
    media: [
      { type: 'image', url: '', title: '上周六的合照', bg: 'linear-gradient(135deg,#f472b6,#9d174d)' },
      { type: 'image', url: '', title: '常用球鞋', bg: 'linear-gradient(135deg,#fb7185,#881337)' }
    ]
  },
  {
    id: 'buddy-2',
    category: 'buddy',
    gender: 'female',
    name: '小雨 · 小前锋',
    subtitle: '白天班，工作日中午可约',
    address: '常在 燃点篮球训练馆·春熙店',
    latitude: 30.652,
    longitude: 104.07,
    badge: '在线 · 找搭子',
    badgeColor: '#db2777',
    bg: 'linear-gradient(135deg,#fb7185,#831843)',
    tags: ['中投准', '午休局', '只约白天'],
    desc: '白天上班时间灵活，喜欢中午约一场 1 小时的单挑或 2V2，有点准头。',
    meta: [
      { label: '常去场地', value: '天际 3V3 球馆·高新店' },
      { label: '常打球时间', value: '工作日 12:00-14:00' },
      { label: '球龄', value: '3 年' },
      { label: '球风', value: '中投 · 不爱身体对抗' }
    ],
    media: [{ type: 'image', url: '', title: '训练打卡', bg: 'linear-gradient(135deg,#fb7185,#831843)' }]
  },
  {
    id: 'buddy-3',
    category: 'buddy',
    gender: 'male',
    name: '老 K · 中锋',
    subtitle: '周末全天有空，卡位一流',
    address: '常在 东郊记忆·旧厂房球场',
    latitude: 30.645,
    longitude: 104.062,
    badge: '在线 · 找搭子',
    badgeColor: '#db2777',
    bg: 'linear-gradient(135deg,#f9a8d4,#701a75)',
    tags: ['内线大闸', '带护膝', '爱喊战术'],
    desc: '188cm 中锋，篮板和卡位是强项，周末会去东郊记忆打球，缺内线可以喊我。',
    meta: [
      { label: '常去场地', value: '东郊记忆·旧厂房球场' },
      { label: '常打球时间', value: '周末 上午 / 下午' },
      { label: '球龄', value: '10 年' },
      { label: '球风', value: '硬朗 · 篮板狂魔' }
    ],
    media: [
      { type: 'image', url: '', title: '比赛日', bg: 'linear-gradient(135deg,#f9a8d4,#701a75)' }
    ],
    video: { title: '老 K 的篮板集锦', url: '', poster: '', bg: 'linear-gradient(135deg,#111827,#701a75)' }
  },
  {
    id: 'buddy-4',
    category: 'buddy',
    gender: 'female',
    name: 'Momo · 新手搭子',
    subtitle: '刚入门，想找不嫌弃的新手局',
    address: '常在 建设路社区球场',
    latitude: 30.668,
    longitude: 104.088,
    badge: '在线 · 新手',
    badgeColor: '#db2777',
    bg: 'linear-gradient(135deg,#fbcfe8,#9d174d)',
    tags: ['纯新手', '想学球', '心态好'],
    desc: '刚开始打球两个月，想找人一起练基础运球和投篮，不嫌弃我菜就行！',
    meta: [
      { label: '常去场地', value: '建设路社区球场' },
      { label: '常打球时间', value: '不定 · 周末为主' },
      { label: '球龄', value: '2 个月' },
      { label: '目标', value: '练基本功 · 顺便交朋友' }
    ],
    media: [{ type: 'image', url: '', title: '第一次上场', bg: 'linear-gradient(135deg,#fbcfe8,#9d174d)' }]
  },
  {
    id: 'buddy-5',
    category: 'buddy',
    gender: 'male',
    name: '大鹏 · 野球王',
    subtitle: '哪有局去哪，全能型',
    address: '常在 环球中心·空中球场',
    latitude: 30.64,
    longitude: 104.095,
    badge: '在线 · 找搭子',
    badgeColor: '#db2777',
    bg: 'linear-gradient(135deg,#fda4af,#881337)',
    tags: ['全能', '自带球', '场地活地图'],
    desc: '成都市内打了 8 年野球，各场地都熟，找场子、组局、约裁判都可以找我。',
    meta: [
      { label: '常去场地', value: '环球中心·空中球场 等' },
      { label: '常打球时间', value: '几乎每天都在' },
      { label: '球龄', value: '8 年' },
      { label: '球风', value: '全能 · 愿意当组织者' }
    ],
    media: [
      { type: 'image', url: '', title: '球场全记录', bg: 'linear-gradient(135deg,#fda4af,#881337)' }
    ]
  }
]

module.exports = {
  CITY,
  CITIES,
  CITY_NAMES,
  CITY_INDEX,
  cityCode,
  cityTable,
  cityByCode,
  setCities,
  matchCity,
  VENUES,
  TABS: [
    { key: 'buddy', label: '附近搭子', color: '#2563eb', icon: 'buddy' },
    { key: 'free', label: '免费球场', color: '#16a34a', icon: 'free' },
    { key: 'training', label: '运动场馆', color: '#db2777', icon: 'training' }
  ]
}
