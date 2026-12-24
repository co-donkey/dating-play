const { CITY, CITIES, CITY_NAMES, VENUES, TABS, matchCity, cityCode } = require('../../data/venues')
const { metersBetween, estimateTexts, directionText } = require('../../utils/geo')
const table = require('../../utils/table')
/** 场馆描述 / 音视频：管理员直接覆盖 + 普通用户待审核补充（与添加表单 form 隔离） */
const venueInfo = require('../../utils/venueInfo')
/** 云开发数据层：搭子 / 留言 / 媒体 / 场馆地址回填的远端存储与同步 */
const cloudSync = require('../../utils/cloud')
/** 通用关键词 POI 检索：登录后台无头同步使用，不需要打开 POI 地图页 */
const poi = require('../../utils/poi')
/** 云端封面 / 欢迎视频 / 轮播 logo 的备份信息（sync_flags/backup） */
const backupInfo = require('../../utils/backupInfo')
/** 欢迎页启动视频 welcome.mp4：本地缓存直接播放，否则云端边下边播并保存到本地 */
const welcomeVideo = require('../../utils/welcomeVideo')
/** 新手引导「下一次不再提示」标记 key（与引导组件共用） */
const GUIDE_NO_MORE_KEY = require('../../utils/guideConfig').NO_MORE_KEY
/** 暖场搭子：本地生成 + 暂存 + 异步上传（不经过云函数，避免 3 秒超时） */
const warmBuddyLocal = require('../../utils/warmBuddyLocal')

/** marker 图标（tools/gen-icons.js 生成） */
const ICON = {
  free: '/assets/pin-free.png',
  training: '/assets/pin-training.png',
  buddy: '/assets/pin-buddy.png',
  buddyMale: '/assets/pin-buddy-male.png',
  buddyFemale: '/assets/pin-buddy-female.png',
  paid: '/assets/pin-paid.png',
  point: '/assets/pin-point.png',
  start: '/assets/pin-start.png',
  me: '/assets/pin-me.png'
}

const DEST_MARKER_ID = 9999
const START_MARKER_ID = 9998
const ME_MARKER_ID = 9997
/** 双击/长按地图选点的定位图标 */
const PICK_MARKER_ID = 9996
/** 管理员数据审核：点击审核列表项时在地图上显示的定位 logo */
const REVIEW_MARKER_ID = 9994
/** 添加表单打开期间，选点位置显示的对应分类 logo */
const FORM_MARKER_ID = 9995
/** 定位成功后以当前位置为中心显示的缩放级别 */
const LOCATED_SCALE = 16
/** 列表为空时地图自动缩放参考的距离（仅用于比例尺，不再限制显示范围） */
const FREE_RADIUS = 10000
//me adjust
/** 从附近搭子页「+」进入邀请表单时，地图只显示当前位置周边 5 公里 */
//const NEARBY_FORM_RADIUS = 5000
/** 三个菜单首次进入时统一的地图缩放级别：先给一个较远视野，之后再按实际数据计算 */
const FIRST_TAB_SCALE = 11
/** 选中场地 / 搭子后地图放大的目标比例 */
const DETAIL_SCALE = 18
/** 首屏与地图同时加载的中心附近场馆 / 搭子数量 */
const INITIAL_LOAD = 50
/** 后续每批渐进补齐的数量 */
const LOAD_STEP = 50
/** 每批之间的间隔（ms）：给地图渲染留时间，避免一次性 setData 大量 marker 卡顿 */
const LOAD_INTERVAL = 120
/** 列表 / 地图标记最多渲染数量：场馆与搭子记录可达数千条，全量 setData 会超过 1MB 导致页面与地图渲染失败 */
const MAX_LIST_ITEMS = 300
const MAX_MARKERS = 200
/** 「附近搭子」概览模式：搭子分组 marker 的 id 起始值（只渲染搭子，不再渲染场馆地标） */
const BUDDY_MARKER_BASE = 40000
/** 附近搭子表格首屏渲染行数 / 触底每次追加行数：
 * 表格每行有 6~8 个节点，几千条搭子一次全量渲染会让切页卡死，只提交可视需要的切片 */
const BUDDY_TABLE_INITIAL = 60
const BUDDY_TABLE_STEP = 60
/** 定制关键词本地检索同城场地的最大数量（仅本地展示，不上传云端） */
const CUSTOM_POI_LIMIT = 50
/** 单击/双击判定间隔（ms） */
const TAP_INTERVAL = 300
/** 详情页选中 logo 渐隐渐现：一个完整周期（ms）、刷新间隔（ms）与最低透明度 */
const LOGO_PULSE_CYCLE = 7200
const LOGO_PULSE_STEP = 800
const LOGO_PULSE_MIN_ALPHA = 0.25
/** 三个菜单对应的添加入口文案 */
const ADD_LABEL = {
  free: '添加球场',
  training: '添加场馆',
  buddy: '添加搭子'
}

/** 开发者工具：需要单独调用的操作集中在这里，逐项选择处理。
 *  电脑端项由 tools/dev-console.js 执行（读本地目录 + 直传云存储 + 自动生成 _index.json，不调用云函数）；
 *  小程序内项直接调用本页已有方法。 */
const DEV_TOOLS = [
  {
    id: '1', icon: '🖼️', name: '上传 Logo 并自动生成清单', where: '电脑端',
    desc: '输入电脑上的本地图片目录，上传到云存储 default/logo/，并自动生成 _index.json 清单文件。',
    cmd: 'node tools/dev-console.js 1', run: ''
  },
  {
    id: '2', icon: '📋', name: '仅刷新云端清单', where: '电脑端',
    desc: '不上传图片，按云端 default/logo/ 现有文件重新生成 _index.json（清单与目录不一致时用）。',
    cmd: 'node tools/dev-console.js 2', run: ''
  },
  {
    id: '3', icon: '🔍', name: '校验云端清单', where: '电脑端',
    desc: '对比 _index.json 与云端实际目录，列出漏登记 / 多登记的条目。',
    cmd: 'node tools/dev-console.js 3', run: ''
  },
  {
    id: '4', icon: '📦', name: '通用本地目录上传', where: '电脑端',
    desc: '任意本地目录上传到指定云存储前缀，同样自动生成该前缀下的 _index.json。',
    cmd: 'node tools/dev-console.js 4', run: ''
  },
  {
    id: 'sync', icon: '🔄', name: '同步云端清单（引进图片）', where: '小程序内',
    desc: '读取 _index.json，把清单里没有客户端上传记录的图片登记进小程序并刷新轮播。',
    cmd: '', run: 'sync'
  },
  {
    id: 'clear', icon: '🗑️', name: '清空 logo', where: '小程序内',
    desc: '清空已登记的默认 logo 清单并删除云存储文件。',
    cmd: '', run: 'clear'
  },
  {
    id: 'diag', icon: '🩺', name: '搭子数据诊断', where: '小程序内',
    desc: '列出三张本地表的条数、缓存字节、云端状态与搭子被过滤的原因，定位「没有搭子数据」。',
    cmd: '', run: 'diag'
  },
  {
    id: 'refull', icon: '♻️', name: '强制全量同步', where: '小程序内',
    desc: '明确的提取要求：以云端为准只重建「当前城市」的本地基线缓存；本地缓存写满 / 被误删时用。常规冷启动与切城市按同步标志的 id 索引增量更新，不会全量拉取。',
    cmd: '', run: 'refull'
  }
]
/** 长按判定时间（ms） */
const LONG_PRESS_MS = 600
/** 欢迎封面淡出时间（ms），与 wxss 中 .splash 的 transition 保持一致 */
const SPLASH_FADE = 700
/** 启动默认城市（上次定位到的城市）缓存 key */
const START_CITY_KEY = 'start_city'
/** 上次实际定位到的城市缓存 key（只由定位写入，手动选城市不记录，供下次启动默认城市） */
const LOCATED_CITY_KEY = 'located_city'
/** 注册资料（昵称 / 头像 / 性别 / 个人简介）缓存 key */
const PROFILE_KEY = 'user_profile'
/** 本机注册过的全部用户列表（欢迎页「切换用户」用）缓存 key */
const USER_LIST_KEY = 'user_profiles'
/** 注册成功标记（register 页写入）：读到后直接进入地图 */
const REGISTER_ENTER_MAP_KEY = 'register_enter_map'
/** 搭子留言（本机多用户模拟收发）：收件人 = 搭子昵称 */
const MSG_KEY = 'buddy_messages'
/** 广播播放状态（按昵称）：{date, count, lastAt, index, planStartAt} —— 控制每天次数 / 间隔 / 轮播 */
const BC_PLAY_STATE_KEY = 'broadcast_play_state'
/** 广播计划本地缓存（跨城市全局），用于离线快速判断 */
const BC_PLAN_CACHE_KEY = 'broadcast_plan_cache'
/** 广播信息弹窗：无操作自动销毁时长（毫秒），1 分钟 */
const BC_POPUP_AUTO_CLOSE_MS = 60 * 1000
/** 留言已读游标（peer → 最后读到的 sentAt 时间戳）：本机渲染源，云端备份在用户登录文档 msgRead */
const MSG_READ_KEY = 'buddy_read_cursors'
/** 聊天会话置顶标记（peer → true）：本机偏好 */
const CHAT_PIN_KEY = 'buddy_chat_pinned'
/** 聊天会话隐藏标记（peer → true，即「不显示该聊天」）：本机偏好；该 peer 有新未读时自动恢复显示 */
const CHAT_HIDE_KEY = 'buddy_chat_hidden'
/** 内置示例数据被拖动后的位置覆盖缓存 key */
const VENUE_MOVES_KEY = 'venue_moves'
/** 昵称最少字符数（输入框最多 6 个字符） */
const NICK_MIN = 2
/** 搭子有效期：约定时间 + 2 小时自动清除 */
const BUDDY_TTL = 2 * 60 * 60 * 1000
/** 被「取消搭子」隐藏的内置示例数据 id（包内文件不可写，存 storage） */
const VENUE_HIDDEN_KEY = 'venue_hidden'
/** 被标注过期的搭子 id → 过期时间戳（静态搭子包内数据不可写，存 storage 覆盖过期时间） */
const BUDDY_EXPIRED_KEY = 'buddy_expired'
/** 给静态搭子发送信息后：自动回复延迟（ms） */
const STATIC_REPLY_DELAY = 60 * 1000
/** 静态搭子自动回复文案（随机三选一） */
const STATIC_REPLY_TEXTS = [
  '对不起，我换场地了',
  '对不起，临时有事，改天再约',
  '对不起，路上有点堵，不能按时到'
]
/** 待触发的静态搭子自动回复队列（storage，页面重进 / 切后台后按剩余时间触发） */
const STATIC_REPLY_PENDING_KEY = 'static_buddy_reply_pending'
/** 腾讯位置服务 Key（逆地理编码用，统一在 utils/lbsConfig.js 配置） */
const { LBS_KEY } = require('../../utils/lbsConfig')
/** 场馆联系电话：手机号（含 +86）/ 座机（含区号、可选分机） */
const VENUE_PHONE_RE = /^(?:(?:\+?86[\s-]?)?1[3-9]\d{9}|0\d{2,3}[\s-]?\d{7,8}(?:[\s-]?\d{1,6})?)$/
/** 管理员登录会话标记（storage） */
const ADMIN_KEY = 'admin_session'
/** 超级管理员登录标记（仅超级管理员账号 admin 登录后为 true） */
const SUPER_ADMIN_KEY = 'super_admin_session'
/** 管理员密码（密码管理中可修改），缺省 123 */
const ADMIN_PWD_KEY = 'admin_password'
/** 全库清空进度（中断续跑）：{ phase, round, index, pending, failed, deletedTotal, ... } */
const WIPE_PROGRESS_KEY = 'reset_wipe_progress'
/** 管理员开关设置（城市 / 欢迎词）缓存 key */
const ADMIN_SWITCH_KEY = 'admin_switch_settings'
/** 超级管理员 reset：欢迎词默认内容与场馆数据重置范围（按 venue.json 自动区分免费球场 / 运动场馆） */
const RESET_DEFAULT_WELCOME = '有场地，有时间 就差一个搭子'
const RESET_VENUE_BASES = ['freeTables', 'Tablse']
/** 管理员名单（本地，默认 admin；用于城市设置里的管理员校验） */
const ADMIN_NAMES_KEY = 'admin_names'
/** 普通管理员账号列表：[{ name, pwd, createdAt }]（初始密码由超级管理员添加时设置） */
const ADMIN_ACCOUNTS_KEY = 'admin_accounts'
/** 云端登录返回的可管理城市（以服务端绑定为准，避免本地缓存被篡改） */
const ADMIN_CITY_BIND_KEY = 'admin_managed_city'
/**
 * 管理员子页标识：adminSub === '' 表示后台管理主页（父页面，图标网格）；
 * 其余值为在父页面上打开的子页面。所有子页面的关闭都回到父页面。
 */
const ADMIN_SUB = {
  REVIEW: 'review',
  USER_MGR: 'userMgr',
  SWITCHES: 'switches',
  POI_UPDATE: 'poiUpdate',
  DATA_BACKUP: 'dataBackup',
  HISTORY: 'history',
  SUPER_ADMIN: 'superAdmin',
  BROADCAST: 'broadcast'
}
/** 每日统计日志最后记录日期（本地去重：每日最多运行一次） */
const DATING_LOG_LAST_DATE_KEY = 'dating_log_last_date'
/** 管理员账号 */
const ADMIN_NAME = 'admin'
/** 超级管理员账号名（仅该账号登录后显示超级管理员入口） */
const SUPER_ADMIN_NAME = 'admin'
const ADMIN_PWD = '123'
/** 以当前位置为默认城市时的初始缩放级别（城市视野） */
const CITY_SCALE = 13
/** 描述页面（标注免费 / 标注收费 / 添加搭子）的字段文案 */
const FORM_LABEL = {
  free: {
    title: '添加免费球场',
    name: '球场名称',
    subtitle: '备注',
    desc: '补充说明',
    address: '地址',
    namePh: '例：滨江公园乒乓球球场（东区）',
    descPh: '请上传场地图片或者视频，文字描述或者语音说明交通、周边设施等（选填）'
  },
  paid: {
    title: '添加运动场馆',
    name: '场馆名称',
    subtitle: '备注',
    desc: '补充说明',
    address: '地址',
    namePh: '例：滨江公园乒乓球馆（东区）',
    descPh: '请上传场地图片或者视频，文字描述或者语音说明价格、收费方式、交通、周边设施等（选填））'
  },
  buddy: {
    title: '邀请搭子',
    name: '昵称',
    subtitle: '简介',
    desc: '搭子期望',
    address: '常去位置',
    locationLabel: '约定位置',
    timeLabel: '约定时间',
    namePh: '如：小雨 · 小前锋',
    descPh: '想找什么样的搭子，如：年龄、性别、水平等'
  },
  companion: {
    title: '结伴运动',
    name: '昵称',
    subtitle: '简介',
    desc: '搭子期望',
    address: '出发地点',
    locationLabel: '出发地点',
    timeLabel: '出发时间',
    namePh: '如：小雨 · 小前锋',
    descPh: '想找什么样的搭子，如：年龄、性别、水平等'
  }
}

/**
 * 欢迎页运动搭子卡片：logo 使用系统 emoji 图标（不依赖本地图片），
 * label 为展示名称（缺省用 name），name 作为内部运动标识；
 * custom 为「其他」定制入口（内部仍用「定制」以兼容已有数据与逻辑）
 */
const SPORT_CARDS = [
  { name: '乒乓球', logo: '🏓' },
  { name: '羽毛球', logo: '🏸' },
  { name: '网球', logo: '🎾' },
  { name: '高尔夫球', logo: '⛳' },
  { name: '桌球', logo: '🎱' },
  { name: '游泳', logo: '🏊' },
  { name: '撸铁', logo: '🏋️' },
  { name: '养生', logo: '🧘' },
  { name: 'K歌', logo: '🎤' },
  { name: '酒吧', logo: '🍻' },
  { name: '咖啡馆', logo: '☕' },
  { name: '茶室', logo: '🍵' },
  { name: '跳舞', label: '舞蹈', logo: '💃' },
  { name: '骑行', logo: '🚴' },
  { name: '郊游', logo: '🏕️' },
  { name: '棋牌室', logo: '🎴' },
  { name: '麻将馆', logo: '🀄' },
  { name: '图书馆', logo: '📚' },
  { name: '博物馆', logo: '🏛️' },
  { name: '定制', label: '其他', logo: '✨', custom: true }
]

/**
 * 运动卡片 → 腾讯位置服务关键词 / 云数据库集合 / 地图标题
 * 每种运动使用独立集合；training_records 现为乒乓球专用，其余运动不再共用。
 */
const SPORT_POI_CONFIG = {
  乒乓球: { keyword: '乒乓球馆', collection: 'Tablse', label: '乒乓球馆' },
  free: { keyword: '乒乓球场', collection: 'freeTables', label: '乒乓球场' },
  羽毛球: { keyword: '羽毛球', collection: 'badminton', label: '羽毛球馆' },
  网球: { keyword: '网球', collection: 'tennis', label: '网球馆' },
  高尔夫球: { keyword: '高尔夫', collection: 'golf', label: '高尔夫球场' },
  桌球: { keyword: '台球', collection: 'billiards', label: '桌球馆' },
  游泳: { keyword: '游泳', collection: 'swim', label: '游泳馆' },
  撸铁: { keyword: '健身', collection: 'fit', label: '健身馆' },
  养生: { keyword: '养生', collection: 'health', label: '养生馆' },
  K歌: { keyword: 'KTV', collection: 'KTV', label: 'KTV' },
  酒吧: { keyword: '酒吧', collection: 'bar', label: '酒吧' },
  咖啡馆: { keyword: '咖啡馆', collection: 'cafe', label: '咖啡馆' },
  茶室: { keyword: '茶室', collection: 'tea', label: '茶室' },
  棋牌室: { keyword: '棋牌室', collection: 'puke', label: '棋牌室' },
  麻将馆: { keyword: '麻将馆', collection: 'mahjong', label: '麻将馆' },
  图书馆: { keyword: '图书馆', collection: 'library', label: '图书馆' },
  博物馆: { keyword: '博物馆', collection: 'museum', label: '博物馆' },
  骑行: { keyword: '骑行', collection: 'custom', label: '骑行' },
  郊游: { keyword: '郊游', collection: 'custom', label: '郊游' },
  跳舞: { keyword: '公园', collection: 'park', label: '舞蹈' }
}

/** 附近搭子页顶部统计的固定附加数：展示数 = 实际搭子数 + 当前运动附加数 */
const BUDDY_COUNT_OFFSET = {
  乒乓球: 247,
  羽毛球: 229,
  网球: 186,
  高尔夫球: 42,
  桌球: 154,
  游泳: 123,
  撸铁: 148,
  养生: 337,
  K歌: 259,
  酒吧: 376,
  咖啡馆: 208,
  茶室: 97,
  棋牌室: 132,
  麻将馆: 176,
  图书馆: 64,
  博物馆: 58,
  骑行: 123,
  郊游: 88,
  跳舞: 66
}

function buddyCountOffset(name) {
  const key = String(name || '').trim()
  if (key.toLowerCase() === 'k歌') return BUDDY_COUNT_OFFSET['K歌']
  return BUDDY_COUNT_OFFSET[key] || 0
}

/** 兼容大小写：k歌 / K歌 都命中同一份配置 */
function poiConfigOf(name) {
  const key = String(name || '').trim()
  if (key.indexOf('定制:') === 0) {
    const kw = key.slice(3).trim()
    return kw ? { keyword: kw, collection: 'custom', label: kw } : null
  }
  if (SPORT_POI_CONFIG[key]) return SPORT_POI_CONFIG[key]
  const lower = key.toLowerCase()
  if (lower === 'k歌') return SPORT_POI_CONFIG['K歌']
  if (lower === 'free') return SPORT_POI_CONFIG.free
  return null
}

/** 检索结果与云端 POI 是否有业务字段变化（忽略每次检索都会变的抓取时间） */
function poiRecordChanged(poi, cloudRow) {
  if (!cloudRow) return true
  const text = (v) => String(v == null ? '' : v).trim()
  const num = (v) => {
    const n = Number(v)
    return isFinite(n) ? Math.round(n * 1000000) / 1000000 : 0
  }
  return text(poi.name) !== text(cloudRow.name) ||
    text(poi.address) !== text(cloudRow.address) ||
    num(poi.latitude) !== num(cloudRow.latitude) ||
    num(poi.longitude) !== num(cloudRow.longitude) ||
    text(poi.phone) !== text(cloudRow.phone) ||
    text(poi.businessHours) !== text(cloudRow.businessHours) ||
    text(poi.recordCategory) !== text(cloudRow.category) ||
    text(poi.category) !== text(cloudRow.poiCategory) ||
    text(poi.keyword) !== text(cloudRow.keyword)
}

/**
 * 免费乒乓球场（freeTables）是否与乒乓球馆（Tablse）数据重合：
 * 同 id、同名同址、或同名且相距 200 米内视为同一个场地，重合的记录直接丢弃。
 */
function poiOverlapsTablse(row, tablseRows) {
  if (!row || !Array.isArray(tablseRows) || !tablseRows.length) return false
  const norm = (v) => String(v == null ? '' : v).trim().toLowerCase().replace(/\s+/g, '')
  const id = String(row.id || '').trim()
  const name = norm(row.name)
  const addr = norm(row.address)
  const lat = Number(row.latitude)
  const lng = Number(row.longitude)
  return tablseRows.some((t) => {
    if (!t) return false
    if (id && String(t.id || '').trim() === id) return true
    if (!name || norm(t.name) !== name) return false
    if (addr && norm(t.address) === addr) return true
    const tlat = Number(t.latitude)
    const tlng = Number(t.longitude)
    if (![lat, lng, tlat, tlng].every((n) => isFinite(n))) return false
    return metersBetween({ latitude: lat, longitude: lng }, { latitude: tlat, longitude: tlng }) <= 200
  })
}

/** 乒乓球场检索结果：名称含「园 / 球场 / 运动中心」归免费球场，其余归乒乓球馆 */
function isTablseVenueByName(row) {
  const name = String((row && row.name) || '').trim()
  return !/乐园|球场|活动中心/.test(name)
}

/** 这些卡片点击后直接进入「附近搭子」列表，不打开独立 POI 地图页 */
function isBuddySport(name) {
  return String(name || '').trim() === '乒乓球'
}

/** 顶部城市选择条：城市顺序沿用数据层（云端 city.json 下载后会原地更新），默认北京 */
const DEFAULT_CITY_INDEX = Math.max(0, CITY_NAMES.indexOf(CITY.name))

/** 分类 → 标记类型（免费 free / 收费 paid） */
function priceOfCategory(category) {
  if (category === 'free') return 'free'
  if (category === 'training') return 'paid'
  return ''
}

function labelOfForm(category, price, companion) {
  if (companion && category === 'buddy') return FORM_LABEL.companion
  return FORM_LABEL[price === 'paid' ? 'paid' : category] || FORM_LABEL.free
}

/** 郊游 / 骑行：沿用搭子表单，但首页直接进入「结伴运动」变体 */
function isCompanionSport(name) {
  const key = String(name || '').trim()
  return key === '郊游' || key === '骑行'
}

Page({
  data: {
    // 底部菜单：附近搭子 / 免费球场 / 运动场馆 / 我（me 非数据分类，单独处理）
    tabs: TABS.concat([{ key: 'me', label: '我的', color: '#0f172a', icon: 'me' }]),
    activeTab: 'buddy',
    activeLabel: '附近搭子',
    // 列表底部胶囊按钮文字：随当前 tab / 运动项目变化
    fabLabel: '我找搭子',
    // 开发者工具：需要单独调用的操作清单，逐项选择处理
    devTools: DEV_TOOLS,
    devToolSelected: '',
    devToolResult: '',
    // 非乒乓运动卡片入口：隐藏免费球场相关入口（底部 tab、已选位置菜单）
    sportMode: false,
    cityName: CITY.name,
    // 当前所选城市是否只读（非本人城市且非超级管理员 / 该城市管理员）
    cityReadOnly: false,
    addLabel: '添加球场',
    // 欢迎封面：顶部城市选择条 + 运动搭子卡片
    showSplash: true,
    splashHide: false,
    // 新手引导浮层：启动视频结束后自动播放，关闭后不再显示
    showGuide: false,
    // 欢迎页封面（cover）：支持图片或视频（本地文件路径或云端临时 URL）
    splashCoverSrc: '',
    splashCoverType: '',
    // 启动最上层 welcome 视频播放窗口
    // welcomeGate：欢迎视频阶段开关。冷启动直接露出欢迎页（不再先黑屏等待视频解析）；
    // 解析到欢迎视频后再覆盖播放，视频结束 / 跳过 / 无视频时保持 false
    welcomeGate: false,
    showWelcomeOverlay: false,
    welcomeOverlaySrc: '',
    // 欢迎页底部轮播 logo 地址（云端临时地址）与单个卡片宽度（rpx）、是否铺满模式
    splashLogos: [],
    splashLogoSlot: 0,
    splashLogoFill: false,
    splashTip: '正在定位所在城市…',
    sportCards: SPORT_CARDS,
    // 点选的卡片（渐隐前先给出按压 / 选中反馈）
    pickedSport: '',
    // 顶部「运动种类」当前焦点运动：默认乒乓球
    activeSportName: '乒乓球',
    // 城市选择条：默认北京，可切换同城数据
    cityNames: CITY_NAMES,
  sportLogoMap: (SPORT_CARDS || []).reduce((map, item) => {
    if (item && item.name) map[item.name] = item.logo || '🏅'
    return map
  }, {}),
  showGlobalCityPicker: false,
    cityIndex: DEFAULT_CITY_INDEX,
    hasProfile: false,
    profileName: '',
    profileAvatar: '',
    // 切换用户下拉
    switching: false,
    userList: [],
    // 欢迎页右上角导航菜单
    showNavMenu: false,
    // 进入主程序后右上角三道杠：切换欢迎页运动卡片对应页面
    showAppNavMenu: false,
    // 点击底部菜单项后展示的分类列表（由近到远）
    showList: false,
    // 「我」详情页：昵称 / 头像 / 简介 / 退出
    showProfile: false,
    // 管理员子页：'' 为后台管理主页（父页面），其余值为在其上打开的子页面（见 ADMIN_SUB）
    adminSub: '',
    myProfile: { nickname: '', avatar: '', intro: '', contact: '' },
    // 游客点「附近搭子 +」时的注册提示页
    showGuestTip: false,
    // 收件箱「回复」信息面板：收件人 / 内容 / 语音 / 媒体附件
    showMsgPanel: false,
    // 路线面板打开时：详情面板置灰、按钮禁用
    detailDimmed: false,
    // 异地城市场馆详情只读（非超管 / 本地管理员浏览非本人城市场馆）：整页透明遮罩挡住功能按钮
    detailReadOnly: false,
    msgTarget: '',
    msgText: '',
    msgVoice: '',
    msgVoiceDuration: 0,
    msgImages: [],
    msgVideo: '',
    msgVideoThumb: '',
    msgVoiceTip: false,
    // 收到的信息展示面板
    showInbox: false,
    inboxMsgs: [],
    // 新信息提示条（popup）：显示「昵称 + 回复内容」，点击打开聊天信息对话框
    inboxPopup: null,
    // 联系信息（微信风格）：会话列表 + 聊天详情
    showChatList: false,
    chatSessions: [],
    chatTotalUnread: 0,
    chatSearchText: '',
    chatSearchContact: [],
    chatSearchNew: [],
    showChatRoom: false,
    chatPeer: '',
    showPeerMenu: false,
    peerMenuPeer: '',
    peerMenuX: 0,
    peerMenuY: 0,
    chatPinned: false,
    chatMsgs: [],
    showMsgMenu: false,
    msgMenuId: '',
    msgMenuCanCopy: false,
    chatText: '',
    chatImages: [],
    chatVideo: '',
    chatVideoThumb: '',
    chatVoice: '',
    chatVoiceDuration: 0,
    chatPlusOpen: false,
    chatEmojiOpen: false,
    chatScrollTo: '',
    // 「我」详情页：我发布的搭子（勾选删除）与我发出的留言
    myBuddyList: [],
    myBuddySel: {},
    // 两个二级表单：我找搭子 / 联系搭子（已改为弹窗统计列表，字段保留兼容）
    showMyBuddy: false,
    showContact: false,
    mySentMsgs: [],
    // 「我」页选项卡：我找搭子 / 联系搭子（统计卡片与列表内联在选项卡页内）
    myProfileTab: 'buddy',
    myStatType: '',
    myStatTitle: '',
    myStatItems: [],
    myStatSummary: null,
    // 管理员：历史数据管理（云端过期数据标记 / 按分类一键删除）
    historyStats: null,
    historySel: {},
    historySelCount: 0,
    // 待归档累计提醒：只做提示，不触发归档；超管面板「过期归档」手动执行一次后复位
    archivePending: 0,
    archivePendingText: '',
    archivePendingTip: '',
    archiveRunning: false,
    // 管理员备份：下载完成后暂存本地路径，下一次点击由用户手势触发转发/保存
    backupFilePath: '',
    // 超级管理员：一键清空数据表 —— 城市选择弹窗（单选 / 多选）
    showResetCityPicker: false,
    resetCityOptions: [],
    resetCitySelected: [],
    resetCityLastText: '',
    // 超级管理员：重建数据页 —— 并列 Tab + 共用城市选择
    rebuildSubTab: 'reset',
    rebuildCities: [],
    rebuildCityOptions: [],
    // 超级管理员：reset —— 两栏面板（城市多选 / 欢迎词 + 场馆数据）
    showResetOptPanel: false,
    resetOptCityOptions: [],
    resetOptCities: [],
    resetOptWelcome: false,
    resetOptVenueAll: false,
    resetOptRunning: false,
    resetDefaultWelcome: RESET_DEFAULT_WELCOME,
    // 管理员：更新场馆 POI（城市多选 / 关键词选择 / 自定义关键词 / 结果提示）
    poiUpdateNames: Object.keys(SPORT_POI_CONFIG).concat(['自定义关键词']),
    poiUpdateSelected: {},
    poiUpdateCustomOn: false,
    poiUpdateKeyword: '',
    poiUpdateResult: '',
    poiUpdating: false,
    poiUpdateCities: [],
    poiUpdateCityOptions: [],
    poiUpdateCitySelectable: false,
    // 管理员：数据备份（分类选择弹窗 / 多选状态 / 结果提示）
    backupOptions: [],
    backupSelected: {},
    backupRunning: false,
    backupResult: '',
    // 附近搭子统计表单：欢迎页卡片 / 注册返回后首次进入搭子页时打开
    showBuddyStat: false,
    buddyStat: null,
    // 欢迎页登录弹窗：当前是游客但本地有历史注册用户时浮出
    showLoginModal: false,
    loginUsers: [],
    loginSelectedIndex: 0,
    loginNickname: '',
    loginRememberMe: true,
    loginShowUsers: false,
    // 管理员页「用户管理」：用户列表数据与勾选集合
    mgrUsers: [],
    mgrSel: {},
    mgrSelCount: 0,
    // 欢迎页「注销用户」弹层：展开态与待注销昵称
    showDeregister: false,
    deregNick: '',
    // 管理员场馆详情：标题区直接以添加场馆表单展示，便于管理场馆与搭子
    adminDetailForm: false,
    // 场馆列表顶部搜索：按名称 / 地址 / 备注筛选并定位到匹配场馆
    listSearchText: '',
    // 附近搭子表格：三个月内的搭子记录，按日期分组（日期由近到远）+ 管理员勾选集合
    // 只提交首屏切片，触底再追加，避免几千行一次渲染造成切页卡顿
    buddySections: [],
    buddyTableShown: 0,
    buddyTableTotal: 0,
    buddyTableMore: false,
    btSel: {},
    // 语音录制中
    recording: false,
    // 单击「语音留言」按钮后的半透明提示框（长按录音）
    voiceTip: false,
    // 照片 / 视频缩略图预览层（可删除）
    mediaReview: false,
    // 搭子「约定位置」下拉可选项（免费球场 / 运动场馆，按距离由近到远）
    locOptions: [],
    locIndex: -1,
    // 长按地图空白处选点后的下拉菜单（失去焦点自动关闭）
    showMenu: false,
    menuPoint: null,
    // 管理员：登录态（storage 持久）+ 登录框 + 勾选集合
    isAdmin: false,
    isSuperAdmin: false,
    showAdminLogin: false,
    adminName: '',
    adminPwd: '',
    // 输入用户名为管理员账号时的登录身份选择框
    showAdminChoice: false,
    adminChoiceNickname: '',
    adminSel: {},
    // 手指按住图标拖动调整位置
    dragMode: false,
    dragName: '',
    // 地图选点添加
    pickMode: false,
    pickTip: '',
    // 选点模式下单击地图选中的位置（显示定位图标，长按才打开表单）
    pickPoint: null,
    showForm: false,
    // 表单内容是否有改动（无改动时「确定」置灰，有改动激活）
    formDirty: false,
    // 约定位置二级列表表单（免费球场=绿 / 运动场馆=红；无添加入口，仅选择）
    showLocSheet: false,
    locSheetTitle: '',
    locSheetTone: 'court',
    locOptions: [],
    locIndex: -1,
    // 应用内地图选点：附近 POI 地址选择列表
    showPoiSheet: false,
    poiOptions: [],
    poiPickPoint: null,
    form: {
      category: 'free',
      categoryLabel: TABS[0].label,
      price: 'free',
      title: FORM_LABEL.free.title,
      labels: FORM_LABEL.free,
      name: '',
      subtitle: '',
      desc: '',
      address: '',
      images: [],
      locked: false,
      latitude: CITY.latitude,
      longitude: CITY.longitude
    },
    // 详情「补充资料」打开的添加表单：名称锁定，保存进入待审核表
    supplementMode: false,
    // 场馆描述 / 音视频独立编辑表单（不复用添加场地的 form）
    showInfoEdit: false,
    infoForm: null,
    // 非管理员详情标题栏资料缺失提示（无图片 / 视频）
    showAddressSupplement: false,
    // 管理员：数据审核（客户端上传的场馆数据）列表 / 定位标记 / 详情
    reviewList: [],
    reviewFocus: null,
    reviewDetail: null,
    reviewDetailKind: 'supplement',
    reviewDetailMarks: {},
    reviewDetailConditionText: '',
    reviewDetailMedia: [],
    reviewDetailIndex: 0,
    showReviewUserDetail: false,
    reviewUserDetail: null,
    reviewUserLoading: false,
    reviewUserTab: 'login',
    // 管理员：超级管理员子页（添加管理员 / 管理员密码 / 管理城市）
    newAdminName: '',
    newAdminPwd: '',
    newAdminCities: [],
    newAdminCityOptions: [],
    newAdminCityText: '',
    showNewAdminCityList: false,
    adminNameList: [],
    adminDeleteList: [],
    adminDeleteSelected: '',
    showAdminDeleteList: false,
    // 超级管理员页面：暖场搭子子页（添加/删除两种模式：城市单选 + 运动类别多选）/ 全局logo
    showSuperHotPanel: false,
    superHotMode: 'add',
    superHotSports: [],
    superHotSportOptions: [],
    superHotCity: '',
    superHotCityOptions: [],
    superHotAssigning: false,
    superHotDeleting: false,
    superAclRunning: false,
    superStorageDir: 'default/logo/',
    superStorageAclRunning: false,
    superDefaultLogos: [],
    superDefaultLogoBusy: false,
    // 超级管理员子页当前功能选项：reset 重建数据 / warmBuddy 暖场搭子 / globalLogo 全局logo / adminAuth 管理授权 / acl 集合权限 / devTools 开发者工具
    superTab: 'reset',
    // 管理授权子 tab：add 添加授权 / delete 删除授权
    adminAuthSubTab: 'add',
    // 管理员：广播计划（按城市隔离，多条信息统一轮播；弹窗公告 + 会话消息）
    bcCity: '',           // 载入 / 编辑来源城市（多城市发布时以此城市的计划为模板）
    bcCityOptions: [],    // 可选城市：普通管理员为授权城市，超级管理员为全部城市
    bcCities: [],         // 已勾选的发布目标城市（支持多选批量发布）
    bcCityCells: [],      // 城市选择框渲染项：{name, on}
    bcShowCityPicker: false, // 可选城市多于 1 个时显示城市选择框
    bcCanBatch: false,    // 超级管理员：显示全选 / 反选
    bcSaveLabel: '开始广播',
    bcAllItems: [],       // 超级管理员：所有城市广播信息汇总（只读）
    bcAllCount: 0,
    bcItems: [],          // 广播信息列表：{key, id, city, cityLabel, from, text, images, ...}
    bcEditIndex: -1,      // 正在编辑的信息索引，-1=新增
    bcShowEditor: false,  // 是否展开新增 / 修改广播信息窗口
    bcEditFrom: 'city',   // 当前编辑条目的来源：city 所选城市 / global 全局信息（仅超管）
    bcEditCityLabel: '',  // 详情窗口显示的所属范围（城市名 / 全局信息）
    bcEditReadonly: false, // 详情窗口是否只读（普通管理员查看超管发布的信息）
    bcText: '',
    bcImages: [],
    bcVideo: '',
    bcVideoThumb: '',
    bcVoice: '',
    bcVoiceDuration: 0,
    bcMode: 'popup',      // 当前编辑信息的播放形式：popup 弹窗公告 / message 会话消息
    bcPerDay: 2,          // 每天轮播轮数
    bcIntervalMin: 5,     // 前后两次弹窗的间隔分钟
    bcPopupAutoCloseSec: 60, // 弹窗无操作自动销毁秒数（0 = 不自动销毁）
    bcPressing: false,    // 广播录音：已按下但还没达到长按时长
    bcSaving: false,
    // 用户端：广播弹窗
    showBcPopup: false,
    bcPopupItem: null,
    // 管理员：开关设置子页（欢迎词）
    adminCityOn: false,
    adminCity: '',
    adminCityAdmin: '',
    adminCityAdminOk: false,
    adminCityAdminMsg: '',
    adminWelcomeOn: false,
    adminWelcomeText: '',
    welcomeCustomText: '',
    // 开关设置子页：程序封面 / 欢迎视频 / 商业logo 的开关与暂存文件（点「确定」统一上传；欢迎词复用 adminWelcomeOn/adminWelcomeText）
    switchCoverOn: false,
    switchCoverPath: '',
    switchCoverType: '',
    switchVideoOn: false,
    switchVideoPath: '',
    switchLogoOn: false,
    switchLogoList: [],
    list: [],
    // 渐进加载：已显示数量 / 目标总数 / 是否仍在补齐
    loadedCount: 0,
    loadTarget: 0,
    totalCount: 0,
    // 顶部展示数：搭子页 = 实际搭子数 + 固定附加数，其他列表保持真实数量
    displayCount: 0,
    loadingMore: false,
    markers: [],
    polyline: [],
    mapCenter: { latitude: CITY.latitude, longitude: CITY.longitude },
    mapScale: 13,
    locating: false,
    locationState: 'none', // none | ok | fail
    // 详情面板
    selected: null,
    mediaIndex: 0,
    showVideo: false,
    // 路线面板
    route: null
  },


  onLoad() {
    this.mapCtx = wx.createMapContext('mainMap', this)
    this.userLocation = null
    this.meOverride = null // 长按/单击选点后「当前位置」图标的覆盖位置（选点即更新）
    this.viewCenter = null // 地图当前中心（拖动后更新，用于筛选）
    this.routeStart = null // 自定义出发点（wx.chooseLocation 选择）
    this.routeDest = null // 当前路线终点
    this.selectedVenue = null // 当前详情面板的场地
    this._venueDetailScale = null // 点击场馆名称打开详情时，地图实际显示的缩放比例
    this._landmarkPickMode = false // 搭子表单内的自定义地图选点模式（原生 wx.chooseLocation 不支持 scale）
    this._venueAddressCache = {} // 场馆地址缺失时按坐标反查的 POI 地址缓存
    this._venueAddressPending = {} // 正在反查的场馆，避免重复请求
    this._venueAddressLocked = {} // 已有有效地址的场馆，禁止再次置空 / 写回占位文案
    this._venueAddressSynced = {} // 已同步到云端的场馆地址，避免重复写入
    this._splashHidden = false
    this._entrySport = '乒乓球'
    this._welcomeOverlayDone = false
    this._startupMediaResolved = false
    this._startupMediaLoading = false
    // 启动第一时间准备 welcome 视频（最上层播放）与 cover 封面（欢迎页背景），
    // 与后续数据同步 / 地图渲染并行执行
    this._prepareStartupMedia()
    this._prepareSplashLogos()
    // 渐进加载运行时状态（首屏 50 条，随后分批补齐）
    this._fullList = [] // 当前分类 / 城市 / 中心点下的全量有序数据
    this._buddyMarkerGroups = [] // 搭子页地图上的搭子分组（marker id 40000+i → 该组搭子）
    this._loadCursor = 0 // 全量列表中已写入 data.list 的位置
    this._shownCount = 0 // 已显示数量（列表 + 地图标记共用）
    this._loadTimer = null
    // 地图中心刷新防闭环：避免 setData(mapCenter) 触发 regionchange 后重复重建列表
    this._centerRefreshKey = ''
    this._centerRefreshPending = false
    // 三个菜单是否已被点击过：首次统一用 FIRST_TAB_SCALE，之后按数据计算
    this._tabVisited = {}
    // 从详情页打开下一级页面时保存父详情，取消后返回
    this._parentDetail = null
    // 初次进入小程序：先把管理员状态置空（管理员需每次重新登录）；
    // 上次以管理员身份退出时残留的 admin 登录资料一并清除
    try {
      wx.removeStorageSync(ADMIN_KEY)
      wx.removeStorageSync(SUPER_ADMIN_KEY)
      wx.removeStorageSync(ADMIN_CITY_BIND_KEY)
    } catch (e) {
      /* 忽略 */
    }
    const bootProfile = this._readProfile()
    if (bootProfile && this._isAdminNick(bootProfile.nickname)) {
      try {
        wx.removeStorageSync(PROFILE_KEY)
      } catch (e) {
        /* 忽略 */
      }
    }
    // 管理员态已置空：第四项标签恢复「我」，欢迎页按未登录/普通用户展示
    const isAdmin = !!wx.getStorageSync(ADMIN_KEY)
    this.setData({ isAdmin, tabs: this._tabsData(isAdmin) })
    // 启动默认城市：上次实际定位到的城市 → 内置默认城市（北京）
    // 手动选过的城市不持久化：这里用定位城市重置运行城市，等实时定位再次校准
    this.startCity = this._savedCity() || CITY
    this._loginCity = this.startCity.name
    this._saveCity(this.startCity.name)
    // [loc] 启动城市来源诊断：缓存 + 城市表坐标，便于定位「北京却被显示上海」的串台来源
    try {
      const bj = CITIES.find((c) => c.name === '北京')
      const sh = CITIES.find((c) => c.name === '上海')
      console.log('[loc][onLoad] located_city=', wx.getStorageSync(LOCATED_CITY_KEY),
        'start_city=', wx.getStorageSync(START_CITY_KEY),
        'savedCity=', (this._savedCity() || {}).name,
        'startCity=', this.startCity.name,
        'CITY=', CITY.name + '@' + CITY.latitude + ',' + CITY.longitude,
        '北京=', bj ? bj.latitude + ',' + bj.longitude : '无',
        '上海=', sh ? sh.latitude + ',' + sh.longitude : '无')
    } catch (e) { /* 忽略 */ }
    // 用户是否在城市选择条里手动选过城市（选过后进入地图不再被实时定位覆盖）
    this._cityPicked = false
    this._adminActualLocation = null
    this.setData({
      mapCenter: { latitude: this.startCity.latitude, longitude: this.startCity.longitude },
      cityName: this.startCity.name,
      // 欢迎页城市选择条：先显示上次/默认城市，定位成功后更新为当前位置所在城市
      splashCity: this.startCity.name,
      splashCityLocated: false,
      cityIndex: Math.max(0, CITY_NAMES.indexOf(this.startCity.name))
    })
    // 导入场馆统一以正式记录为准：清掉早期写入的详情覆盖，避免旧说明/媒体挡住云端数据
    if (venueInfo.purgeImportedDetails) venueInfo.purgeImportedDetails()
    // 管理员开关设置（城市 / 欢迎词）：所有用户启动时生效
    this._loadAdminSwitchSettings()
    // 欢迎词云端优先：启动时异步读取云端（按城市 + 通用回退），本地缓存作为即时显示兜底
    this._applyCloudWelcome()
    // 欢迎页阶段只在后台定位城市，不构建列表 / marker，避免进入主界面前多余渲染
    this._locateStartCity()
    this._refreshSplashUser()
    // 清除超过 2 小时的搭子，之后每分钟检查一次
    this._purgeBuddies()
    this._expireTimer = setInterval(() => this._purgeBuddies(), 60000)
    // 静态搭子自动回复：恢复待触发队列（页面重进 / 切后台后按剩余时间触发）
    this._staticReplyTimers = {}
    this._armAllStaticReplies()
    // 多客户端数据一致性：云端有拉取 / 删除变化时自动刷新列表与地图（含 30 秒监测触发）
    if (cloudSync.onSynced) {
      cloudSync.onSynced((res) => {
        if (res && (res.pulled || res.msgsPulled || res.venueInfoPulled || res.removed)) {
          // 同步后重新打印一次训练列表诊断，避免第一轮诊断发生在云端合并之前
          this._trainingDiagDone = false
          this._freeTargetDiagDone = false
          // 云端数据已合并到本地表：清掉搭子表格构造缓存，避免刷新时命中旧（空）表格
          this._buddyTableCache = null
          // 欢迎页阶段只同步数据，不重建列表 / marker；进入主程序后再统一渲染
          if (this._splashHidden) this._refreshList()
          if (this.data.isAdmin) this._refreshReviewList()
          if (this.data.selected && this.selectedVenue) this.openDetail(this.selectedVenue, true)
          // 其他端删除了留言：清理「我找搭子 / 联系搭子」与收件箱中已失效的留言
          if (res.removed) this._refreshSyncedMsgs()
        }
      })
    }
    // 免费球场 / 乒乓球馆 tab 的云端 POI 场馆：启动即加载，列表渲染时直接可用
    this._loadTabPoiVenues()
    // 首次启动：延后一帧执行云端同步，避免阻塞欢迎页和点击运动卡片进入
    setTimeout(() => {
      cloudSync.syncAll().catch(() => {})
    }, 0)
    // 欢迎封面停留 2 秒，期间后台定位所在城市
   // this._startSplash()
  },

  /** 第三项 tab 的运动标题：乒乓等搭子入口也要改；郊游 / 骑行无场馆数据，保持「运动场馆」 */
  _sportTabLabel() {
    const name = String(this._entrySport || '').trim()
    if (!name || isCompanionSport(name)) return ''
    const cfg = poiConfigOf(name)
    return cfg ? String(cfg.label || '').trim() : ''
  },

  /** 列表底部胶囊按钮文字：
   *  附近搭子 → 我找搭子；免费球场 → 添加乒乓球场；
   *  运动场馆 → 添加 + 当前运动项目的场馆标签（乒乓球馆 / 羽毛球馆 / 健身馆…），与 tab 标签一致 */
  _fabLabel(tab) {
    const key = tab && tab.key
    if (key === 'buddy') return '我找搭子'
    if (key === 'free') return '添加' + (String((tab && tab.label) || '').trim() || '乒乓球场')
    const label = this._sportTabLabel() || String((tab && tab.label) || '').trim() || '运动场馆'
    return '添加' + label
  },

  /** 底部菜单数据：非乒乓运动卡片入口隐藏「免费球场」，第三项按运动关键词显示，第四项标签随管理员态变化 */
  _tabsData(isAdmin) {
    const admin = typeof isAdmin === 'boolean' ? isAdmin : !!(this.data && this.data.isAdmin)
    const sportName = String(this._entrySport || '').trim()
    const customAll = sportName === '定制'
    const custom = sportName.indexOf('定制:') === 0
    const companion = isCompanionSport(sportName)
    const sportLabel = this._sportTabLabel()
    let base
    if (companion || customAll) {
      // 骑行 / 郊游 / 定制总入口（未选关键词）：底部只保留「附近搭子」
      base = TABS.filter((t) => t.key === 'buddy')
    } else if (custom) {
      // 定制关键词：附近搭子 + 场馆（场馆页展示该关键词搜索到的场地结果），不显示免费球场
      base = TABS.filter((t) => t.key === 'buddy' || t.key === 'training').map((t) =>
        t.key === 'training' ? Object.assign({}, t, { label: sportLabel || '运动场馆' }) : t
      )
    } else {
      base = (this._sportPoiCfg ? TABS.filter((t) => t.key !== 'free') : TABS).map((t) => {
        if (t.key === 'training' && sportLabel) return Object.assign({}, t, { label: sportLabel })
        // 乒乓球入口：免费球场 tab 显示为「乒乓球场」
        if (t.key === 'free' && isBuddySport(sportName)) {
          return Object.assign({}, t, { label: SPORT_POI_CONFIG.free.label || '乒乓球场' })
        }
        return t
      })
    }
    return base.concat([
      { key: 'me', label: admin ? '管理员' : '我的', color: '#0f172a', icon: 'me' }
    ])
  },

  /** 管理员密码：优先取「密码管理」中修改的密码，缺省 123 */
  _adminPwd() {
    try {
      return wx.getStorageSync(ADMIN_PWD_KEY) || ADMIN_PWD
    } catch (e) {
      return ADMIN_PWD
    }
  },

  onHide() {
    this._stopKickCheck()
    if (this._bcTickTimer) {
      clearInterval(this._bcTickTimer)
      this._bcTickTimer = null
    }
    this._clearBcPopupAutoClose()
    this._bcTouchStart = null
    this._bcTouchMoved = true
    this._bcLongPressed = false
    if (this.data.bcPressing) this.setData({ bcPressing: false })
    if (this.data.recording && this._recTarget === 'broadcast') {
      try { this._recorder().stop() } catch (e) { /* 忽略 */ }
    }
  },

  onUnload() {
    // 退出前把启动城市缓存复位为本机真实定位城市，避免下次启动沿用旧城市数据
    this._stopKickCheck()
    this._resetCityCacheOnExit()
    if (this._bcTickTimer) {
      clearInterval(this._bcTickTimer)
      this._bcTickTimer = null
    }
    this._clearBcPopupAutoClose()
    this._bcTouchStart = null
    this._bcTouchMoved = true
    this._bcLongPressed = false
    if (this.data.recording && this._recTarget === 'broadcast') {
      try { this._recorder().stop() } catch (e) { /* 忽略 */ }
    }
    // 页面卸载（退出小程序）：补记本次登录会话的退出时间到云端 user 表
    if (typeof cloudSync.userLogout === 'function') cloudSync.userLogout().catch(() => {})
    this._clearLoadTimer()
    if (this._expireTimer) clearInterval(this._expireTimer)
    this._expireTimer = null
    this._stopMeetTimer()
    if (this._tapTimer) clearTimeout(this._tapTimer)
    this._tapTimer = null
    if (this._regionTimer) clearTimeout(this._regionTimer)
    this._regionTimer = null
    if (this._splashTimer) clearTimeout(this._splashTimer)
    this._splashTimer = null
    if (this._themeResumeTimer) clearTimeout(this._themeResumeTimer)
    this._themeResumeTimer = null
    if (this._fadeTimer) clearTimeout(this._fadeTimer)
    this._fadeTimer = null
    if (this._voiceTipTimer) clearTimeout(this._voiceTipTimer)
    this._voiceTipTimer = null
    this._stopLogoPulse()
    this._clearStaticReplyTimers()
    this._lastTap = null
    if (this.data.recording && this.recorder) this.recorder.stop()
    if (this.audio) {
      this.audio.destroy()
      this.audio = null
    }
  },

  /* ---------------- 欢迎封面 & 启动定位 ---------------- */

  /** 云端城市列表更新后刷新下拉选项与当前城市索引 */
  _refreshCityList() {
    const names = (CITY_NAMES || []).slice()
    if (!names.length) return
    if (names.join('|') === (this.data.cityNames || []).join('|')) return
    this.setData({
      cityNames: names,
      cityIndex: Math.max(0, names.indexOf(this._currentCity()))
    })
  },

  onShow() {
    // 地图页「联系信息」返回：打开信息页
    try {
      if (wx.getStorageSync('gymmap_open_inbox')) {
        wx.removeStorageSync('gymmap_open_inbox')
        this.onToolbarInfoTap()
      }
    } catch (e) { /* 忽略 */ }
    // 上次上传未完成（如触发云开发限流保留的队列）时，后台静默续传，幂等不重复、不弹窗
    setTimeout(() => {
      if (warmBuddyLocal && typeof warmBuddyLocal.autoResumeUpload === 'function') {
        warmBuddyLocal.autoResumeUpload()
      }
    }, 2000)
    // 云端城市列表可能在首次启动后异步下载完成：刷新下拉列表与当前城市索引
    this._refreshCityList()
    // 回到前台：重启踢下线轮询（含立即校验一次），保证退后台后仍能识别被异地登录踢下线
    this._startKickCheck()
    // 广播：延迟检查是否到达播放时机（缓存队列 / 弹窗间隔 / 每天轮数）
    setTimeout(() => this._checkBroadcastPlay(), 1500)
    // 前台期间每 20 秒轮询一次，间隔时间到了就能播放缓存里的下一条
    if (!this._bcTickTimer) {
      this._bcTickTimer = setInterval(() => this._checkBroadcastPlay(), 20000)
    }
    // 从注册页返回：点「完成注册」保存成功 → 直接进入地图；
    // 点左上角返回 → 回到调用的上一级表单（欢迎页进入则停留欢迎页）
    if (this._fromRegister) {
      this._fromRegister = false
      // 注册成功标记（register 页保存成功时写入）
      let enterMap = false
      try {
        enterMap = !!wx.getStorageSync(REGISTER_ENTER_MAP_KEY)
        if (enterMap) wx.removeStorageSync(REGISTER_ENTER_MAP_KEY)
      } catch (e) {
        enterMap = false
      }
      // 欢迎页进入注册：完成注册保存 → 直接进入地图；未保存返回 → 停留欢迎页
      const fromSplash = !!this._registerFromSplash && !enterMap
      this._registerFromSplash = false
      const profile = this._readProfile()
      // 用户名可能已更改：作废上一用户的表单草稿
      this._draft = null
      this._lastFormUser = ''
      if (fromSplash) {
        // 从欢迎页去注册但未保存就返回：恢复欢迎页（进入注册前已淡出）
        this._sportLocked = false
        this._registerSport = ''
        this._registerTargetTab = ''
        this._registerOpenBuddyStat = false
        this._registerShowMain = false
        this.setData({
          hasProfile: !!profile,
          profileName: profile ? profile.nickname : '',
          profileAvatar: profile ? profile.avatar || '' : '',
          splashTip: profile ? '' : this.data.splashTip,
          userList: this._registeredUsers(),
          splashHide: false,
          pickedSport: ''
        }, () => this._prepareStartupMedia())
        return
      }
      if (profile) {
        this.setData({
          hasProfile: true,
          profileName: profile.nickname,
          profileAvatar: profile.avatar || ''
        })
      }
      // 同步管理员登录态与第四项标签（注册返回）
      const regIsAdmin = !!wx.getStorageSync(ADMIN_KEY)
      this.setData({ isAdmin: regIsAdmin, tabs: this._tabsData(regIsAdmin) })
      // 用户管理打开时：注册返回刷新用户列表并清空勾选
      if (this.data.adminSub === ADMIN_SUB.USER_MGR) this.setData({ mgrUsers: this._mgrUsersSorted(), mgrSel: {} })
      // 欢迎页卡片带来目标页签：注册 / 游客进入后切到对应主程序页面
      this._finishEntryAfterAuth()
    }
    // 游客提示页「注册账号」→ 注册完成返回：直接打开邀请搭子表单
    if (this._afterRegisterPick) {
      this._afterRegisterPick = false
      const profile = this._readProfile()
      if (profile && !this._isGuestNick(profile.nickname)) {
        this._startBuddyAdd()
      }
    }
    // 回到页面时刷新管理员待审核数量并检查搭子是否超过 2 小时
    if (this.data.isAdmin) this._refreshReviewList()
    this._purgeBuddies()
    // 切回前台：重新对齐静态搭子自动回复的定时器（后台期间到点的会立即触发）
    this._armAllStaticReplies()
    // 欢迎页可见时确保封面就绪并继续播放
    if (this.data.showSplash) this._prepareStartupMedia()
    if (this.data.showSplash) this._prepareSplashLogos()
    if (this.data.showWelcomeOverlay) this._playWelcomeOverlay()
    },

  /**
   * 准备欢迎页底部轮播 logo：解析云端 logo 临时地址（force=true 时追加时间戳强制刷新图片缓存）
   * 排布规则：logo 默认零间隙相邻滚动；若数量少、总宽度不足以铺满一屏（750rpx），
   * 则均分屏宽调整间距使其满屏无缝循环。
   */
  _prepareSplashLogos(force) {
    welcomeVideo
      .resolveLogos()
      .then((urls) => {
        let list = Array.isArray(urls) ? urls : []
        if (force && list.length) {
          const stamp = Date.now()
          list = list.map((u) => u + (u.indexOf('?') >= 0 ? '&' : '?') + 't=' + stamp)
        }
        const cur = this.data.splashLogos || []
        if (!force && list.length === cur.length && list.every((u, i) => u === cur[i])) return
        const count = list.length
        const MIN_SLOT = 160 // 单个 logo 卡片基准宽度（rpx）
        // 默认零间隙：图片按高度 80rpx 自适应宽度（heightFix），相邻图片紧贴滚动；
        // 只有数量少、总宽度不足以铺满一屏时才均分屏宽增加间隙
        const fill = count > 1 && count * MIN_SLOT < 750
        const slot = fill ? Math.floor((750 / count) * 100) / 100 : 0
        this.setData({ splashLogos: list, splashLogoSlot: slot, splashLogoFill: fill })
      })
      .catch(() => {})
  },

  /** 播放欢迎页封面视频（页面切回前台 / 从注册页返回时恢复播放） */
  _playSplashVideo() {
    if (!this.data.splashCoverSrc || this.data.splashCoverType !== 'video') return
    try {
      const ctx = wx.createVideoContext('splashVideo', this)
      if (ctx && ctx.play) ctx.play()
    } catch (e) {
      /* 忽略播放失败 */
    }
  },

  /** 播放最上层 welcome 视频 */
  _playWelcomeOverlay() {
    if (!this.data.showWelcomeOverlay || !this.data.welcomeOverlaySrc) return
    try {
      const ctx = wx.createVideoContext('welcomeOverlayVideo', this)
      if (ctx && ctx.play) ctx.play()
    } catch (e) {
      /* 忽略播放失败 */
    }
  },

  /**
   * 准备启动媒体：
   * - welcome 视频：最上层播放，播完自动关闭进入小程序；
   * - cover 封面：欢迎页背景，支持图片或视频；
   * - cover 视频与 welcome 视频缺一时互相替代；都没有则 welcome 不播放，使用默认欢迎页。
   */
  _prepareStartupMedia(forceRemote) {
    if (!forceRemote && this.data.splashCoverSrc) {
      if (this.data.splashCoverType === 'video') this._playSplashVideo()
      return
    }
    if (this._startupMediaLoading) return
    this._startupMediaLoading = true
    const firstResolve = !this._startupMediaResolved
    welcomeVideo
      .resolveStartupMedia()
      .then((media) => {
        this._startupMediaLoading = false
        this._startupMediaResolved = true
        const cover = media && media.cover
        const welcome = media && media.welcome
        const patch = {
          splashCoverSrc: cover && cover.url ? cover.url : '',
          splashCoverType: cover && cover.type ? cover.type : ''
        }
        if (firstResolve) {
          if (welcome && welcome.url && !this._welcomeOverlayDone) {
            // 有欢迎视频：保持欢迎视频阶段（先播视频），欢迎页继续隐藏
            patch.welcomeGate = true
            patch.showWelcomeOverlay = true
            patch.welcomeOverlaySrc = welcome.url
          } else {
            // 无欢迎视频：直接露出欢迎页
            patch.welcomeGate = false
            patch.showWelcomeOverlay = false
            patch.welcomeOverlaySrc = ''
            if (!welcome || !welcome.url) this._welcomeOverlayDone = true
          }
        }
        this.setData(patch, () => {
          // 无欢迎视频时首帧直接进入欢迎页，此时触发新手引导
          if (firstResolve && !this.data.welcomeGate) this._maybeShowGuide()
          if (cover && cover.url && !cover.local && !cover.substituted) {
            welcomeVideo.cacheMedia('cover', cover)
          }
          if (welcome && welcome.url && !welcome.local && !welcome.substituted) {
            welcomeVideo.cacheMedia('welcome', welcome)
          }
          // cover 与 welcome 同时出现：封面视频先静音起播，启动视频再起播，
          // 两者同帧开始缓冲，welcome 结束后欢迎页封面已就绪、无卡顿
          wx.nextTick(() => {
            if (cover && cover.url && cover.type === 'video') this._playSplashVideo()
            if (firstResolve && this.data.showWelcomeOverlay && this.data.welcomeOverlaySrc) {
              this._playWelcomeOverlay()
            }
          })
        })
      })
      .catch(() => {
        this._startupMediaLoading = false
      })
  },

  /** welcome 视频播放结束 / 失败：自动关闭播放窗口，进入小程序欢迎页 */
  onWelcomeOverlayEnded() {
    this._closeWelcomeOverlay()
  },

  onWelcomeOverlayError() {
    this._closeWelcomeOverlay()
  },

  onWelcomeOverlayStop() {
    this._closeWelcomeOverlay()
  },

  _closeWelcomeOverlay() {
    if (this._welcomeOverlayDone && !this.data.welcomeGate) return
    this._welcomeOverlayDone = true
    this.setData({ welcomeGate: false, showWelcomeOverlay: false, welcomeOverlaySrc: '' }, () => {
      // 欢迎视频结束 / 跳过后，自动播放四页新手引导
      this._maybeShowGuide()
    })
  },

  /** 启动后展示新手引导：每次冷启动只展示一次，勾选「下一次不再提示」后永久跳过 */
  _maybeShowGuide() {
    if (this._guideShownThisLaunch) return
    this._guideShownThisLaunch = true
    let disabled = false
    try {
      disabled = wx.getStorageSync(GUIDE_NO_MORE_KEY) === true
    } catch (e) {
      /* 忽略存储失败 */
    }
    if (!disabled) this.setData({ showGuide: true })
  },

  /** 引导层关闭（跳过 / 开始体验） */
  onGuideClose() {
    this.setData({ showGuide: false })
  },

  /** 封面视频播放失败：本地缓存损坏则删除并重试远端；远端链接失败则清空避免卡在错误画面 */
  onSplashVideoError() {
    const src = this.data.splashCoverSrc
    if (!src) return
    const local = welcomeVideo.coverLocalPath()
    if (local && src === local) {
      welcomeVideo.removeCoverLocal()
      welcomeVideo.clearCoverCache()
      this.setData({ splashCoverSrc: '', splashCoverType: '' })
      if (!this._splashCoverRetry) {
        this._splashCoverRetry = true
        this._prepareStartupMedia(true)
      }
      return
    }
    this.setData({ splashCoverSrc: '', splashCoverType: '' })
  },

  _startSplash() {
    // 有注册用户时，欢迎页展示最近一次注册的用户（昵称 + 头像）
    const profile = this._latestProfile()
    if (profile) {
      // 最近注册的用户即本次进入的当前用户
      try {
        wx.setStorageSync(PROFILE_KEY, profile)
      } catch (e) {
        /* 忽略存储失败 */
      }
    }
    this.setData({
      showSplash: true,
      splashHide: false,
      hasProfile: !!profile,
      profileName: profile ? profile.nickname : '',
      profileAvatar: profile ? profile.avatar || '' : '',
      switching: false,
      showNavMenu: false,
      userList: this._registeredUsers(),
      splashTip: profile ? '' : '正在定位所在城市…'
    })
    this._locateStartCity()
    // 不再自动进入：必须点头像 / 欢迎语昵称 / 「进入」按钮
    this._splashTimer = setTimeout(() => this._hideSplash(), 2000)
  },

  /**
   * 最近一次注册的用户：
   * 优先取本机用户列表里 updatedAt 最新（时间相同取列表靠后）的注册用户，
   * 没有注册用户时返回当前登录的游客资料
   */
  _latestProfile() {
    const list = this._readUserList().filter((u) => u && u.nickname && !this._isGuestNick(u.nickname))
    let latest = null
    list.forEach((u) => {
      if (!latest) {
        latest = u
        return
      }
      const a = Number(u.updatedAt) || 0
      const b = Number(latest.updatedAt) || 0
      if (a >= b) 
      latest = u
    })
    return latest || this._readProfile()
  },

  /** 欢迎页初始化：按当前登录资料判断是否已注册，不自动进入主界面 */
  _refreshSplashUser() {
    const profile = this._readProfile()
    const registered =
      !!profile && !this._isGuestNick(profile.nickname) && !this._isAdminNick(profile.nickname)
    this.setData({
      hasProfile: registered,
      profileName: registered ? profile.nickname : '',
      profileAvatar: registered ? profile.avatar || '' : '',
      userList: this._registeredUsers()
    })
  },

  /** 当前是否为注册用户：只看当前登录资料，游客 / 未登录视为非注册用户 */
  _hasUserLoginRecord() {
    const profile = this._readProfile()
    return !!profile && !this._isGuestNick(profile.nickname) && !this._isAdminNick(profile.nickname)
  },

  /** 欢迎页非注册用户入口：有历史用户在欢迎页浮出登录框，否则打开注册页。
   *  forceLogin：强制打开登录框（「用户登录」导航入口始终弹登录框，不再直接跳注册页） */
  _openEntryPage(sport, forceLogin) {
    // 有历史注册用户（或强制登录入口）即浮出登录框，否则打开注册页
    const useLogin = forceLogin || this._registeredUsers().length > 0
    this._fromRegister = true
    this._registerFromSplash = true
    this._registerSport = sport || ''
    const companion = isCompanionSport(sport)
    const buddyHome = isBuddySport(sport) || companion
    const isPoi = !buddyHome && !!poiConfigOf(sport)
    this._registerShowMain = false
    this._registerTargetTab = buddyHome ? 'buddy' : (isPoi ? 'training' : 'buddy')
    this._registerOpenBuddyStat = !buddyHome && !isPoi
    if (useLogin) {
      this.openLoginModal()
      return
    }
    wx.navigateTo({
      url: '/pages/register/register' + (sport ? '?sport=' + encodeURIComponent(sport) : '')
    })
  },

  /** 欢迎页上浮出登录框：昵称默认最近使用的历史用户 */
  openLoginModal() {
    const users = this._registeredUsers()
      .slice()
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
    const first = users[0] || null
    this.setData({
      showLoginModal: true,
      loginUsers: users,
      loginSelectedIndex: 0,
      loginNickname: first ? first.nickname : '',
      loginRememberMe: true,
      loginShowUsers: false
    })
  },

  closeLoginModal() {
    this._sportLocked = false
    this._fromRegister = false
    this._registerFromSplash = false
    this._clearSportMode()
    this._registerSport = ''
    this._registerTargetTab = ''
    this._registerOpenBuddyStat = false
    this._registerShowMain = false
    this.setData({
      showLoginModal: false,
      loginShowUsers: false,
      splashHide: false,
      pickedSport: ''
    })
  },

  /** 弹窗内部点击不冒泡到遮罩 */
  onLoginModalStop() {},

  toggleLoginUsers() {
    this.setData({ loginShowUsers: !this.data.loginShowUsers })
  },

  onLoginUserPick(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const user = this.data.loginUsers[idx]
    if (!user) return
    this.setData({
      loginSelectedIndex: idx,
      loginNickname: user.nickname,
      loginShowUsers: false
    })
  },

  onLoginNickInput(e) {
    this.setData({ loginNickname: e.detail.value || '', loginShowUsers: false })
  },

  onLoginRememberChange(e) {
    this.setData({ loginRememberMe: !!e.detail.value })
  },

  /** 登录框：确认身份并进入主程序（管理员走身份选择，普通用户走云端用户名校验） */
  doLoginFromModal() {
    const nickname = (this.data.loginNickname || '').trim()
    if (!nickname) {
      wx.showToast({ title: '请选择或输入用户昵称', icon: 'none' })
      return
    }
    // 1) 先本地校验是否管理员：命中则弹出登录身份选择框
    if (this._isAdminNick(nickname)) {
      this.setData({ showAdminChoice: true, adminChoiceNickname: nickname })
      return
    }
    // 2) 本地没有 → 读云端管理员名单校验（不调用云函数，直接读云存储）
    this._verifyAdminNameAndLogin(nickname)
  },

  /** 本地非管理员时：读云端管理员名单，命中管理员走管理员流程；否则再校验是否已注册用户 */
  _verifyAdminNameAndLogin(nickname) {
    if (typeof cloudSync.checkAdminName !== 'function') {
      this._verifyCloudUserAndLogin(nickname)
      return
    }
    wx.showLoading({ title: '验证中...', mask: true })
    cloudSync
      .checkAdminName(nickname)
      .then((res) => {
        wx.hideLoading()
        if (res && res.ok && res.isAdmin) {
          this.setData({ showAdminChoice: true, adminChoiceNickname: nickname })
          return
        }
        // 云端管理员名单也不包含 → 再校验是否已注册用户（内部自行展示 loading）
        this._verifyCloudUserAndLogin(nickname)
      })
      .catch(() => {
        wx.hideLoading()
        this._verifyCloudUserAndLogin(nickname)
      })
  },

  /** 检查云端用户名并登录：云端有该用户名则登录，无则提示注册 */
  _verifyCloudUserAndLogin(nickname) {
    wx.showLoading({ title: '验证中...', mask: true })
    cloudSync
      .checkUserExists(nickname)
      .then((res) => {
        wx.hideLoading()
        if (res && res.ok) {
          if (!res.exists) {
            wx.showToast({ title: '该用户名未注册，请先注册', icon: 'none' })
            return
          }
          // 云端存在该用户：优先本地历史资料，缺失字段用云端账号资料补齐（换设备登录也能带回资料）
          const idx = this.data.loginUsers.findIndex((u) => u.nickname === nickname)
          const local = idx >= 0 ? this.data.loginUsers[idx] : {}
          const account = res.account || {}
          const user = {
            nickname,
            avatar: local.avatar || account.avatar || '',
            gender: local.gender || account.gender || '',
            intro: local.intro || account.intro || '',
            contact: local.contact || account.contact || ''
          }
          this._loginWithUser(user)
          return
        }
        // 云端不可用：回退到本地历史用户，避免离线时无法登录本机用户
        const idx = this.data.loginUsers.findIndex((u) => u.nickname === nickname)
        if (idx < 0) {
          wx.showToast({ title: '云端暂不可用，请从历史用户中选择', icon: 'none' })
          return
        }
        this._loginWithUser(this.data.loginUsers[idx])
      })
      .catch(() => {
        wx.hideLoading()
        wx.showToast({ title: '验证失败，请重试', icon: 'none' })
      })
  },

  /** 以指定用户登录：写登录态 / 记住我 / 进入主程序 */
  _loginWithUser(user) {
    const nickname = String((user && user.nickname) || '').trim()
    if (!nickname) return
    const profile = Object.assign({}, user, {
      contact: user.contact || '',
      guest: false,
      updatedAt: this.data.loginRememberMe ? Date.now() : (user.updatedAt || 0)
    })
    wx.setStorageSync(PROFILE_KEY, profile)
    if (this.data.loginRememberMe) {
      let list = []
      try {
        list = wx.getStorageSync(USER_LIST_KEY) || []
      } catch (e) {
        list = []
      }
      if (!Array.isArray(list)) list = []
      const realIdx = list.findIndex((u) => u && u.nickname === nickname)
      if (realIdx >= 0) list[realIdx] = profile
      else list.push(profile)
      wx.setStorageSync(USER_LIST_KEY, list)
    }
    this.setData({ showLoginModal: false, loginShowUsers: false })
    wx.showToast({ title: '登录成功', icon: 'success' })
    this._finishEntryAfterAuth()
  },

  /** 登录框：去注册页 */
  goRegisterFromLogin() {
    this.setData({ showLoginModal: false, loginShowUsers: false })
    const sport = this._registerSport || ''
    wx.navigateTo({
      url: '/pages/register/register' + (sport ? '?sport=' + encodeURIComponent(sport) : '')
    })
  },

  /** 登录框：以游客身份进入（不打开注册窗口） */
  guestEnterFromLogin() {
    this.setData({ showLoginModal: false, loginShowUsers: false })
    this._enterAsGuest(this._registerSport)
  },

  /** 管理员账号登录身份选择：取消返回登录框 */
  cancelAdminChoice() {
    this.setData({ showAdminChoice: false, adminChoiceNickname: '' })
  },

  /** 管理员账号：以普通用户身份直接进入（不校验密码，不写管理员态） */
  doNormalLoginChoice() {
    const nickname = String(this.data.adminChoiceNickname || '').trim()
    this._loginAsNormalUser(nickname)
  },

  /** 管理员账号：走管理员登录校验（打开管理员登录框并预填账号） */
  doAdminLoginChoice() {
    const nickname = String(this.data.adminChoiceNickname || '').trim()
    this.setData({
      showAdminChoice: false,
      adminChoiceNickname: '',
      showLoginModal: false,
      loginShowUsers: false,
      showAdminLogin: true,
      adminName: nickname,
      adminPwd: ''
    })
  },

  /** 以普通用户身份登录（管理员账号选择普通用户进入时也走此路径，不入管理员态） */
  _loginAsNormalUser(nickname) {
    if (!nickname) return
    const profile = {
      nickname,
      avatar: (this._readProfile() || {}).avatar || '',
      gender: '',
      intro: '',
      contact: '',
      guest: false,
      updatedAt: Date.now()
    }
    try {
      wx.setStorageSync(PROFILE_KEY, profile)
    } catch (e) {
      /* 忽略存储失败 */
    }
    this._adminLogout()
    this.setData({
      showLoginModal: false,
      loginShowUsers: false,
      showAdminChoice: false,
      adminChoiceNickname: ''
    })
    wx.showToast({ title: '登录成功', icon: 'success' })
    this._finishEntryAfterAuth()
  },

  /** 游客进入统一处理：提示游客发布限制 → 按来源进入对应地图 / 统计页 */
  _enterAsGuest(sport) {
    const suffix = Math.random().toString(36).slice(2, 10).toUpperCase()
    const profile = {
      nickname: '游客' + suffix,
      avatar: '/assets/avatar-secret.png',
      gender: '',
      intro: '',
      contact: '',
      guest: true,
      updatedAt: Date.now()
    }
    wx.setStorageSync(PROFILE_KEY, profile)
    const companion = isCompanionSport(sport)
    const custom = this._isCustomSport(sport)
    const buddyHome = isBuddySport(sport) || companion || custom
    const isPoi = !buddyHome && !!poiConfigOf(sport)
    this._registerShowMain = false
    // 郊游 / 骑行 / 定制保留项目名，供搭子记录分类使用
    this._registerSport = (isPoi || companion || custom) ? sport : ''
    this._registerTargetTab = buddyHome ? 'buddy' : (isPoi ? 'training' : 'buddy')
    this._registerOpenBuddyStat = !buddyHome && !isPoi
    wx.showModal({
      title: '游客模式',
      content: '游客只能发布当天找搭子信息',
      showCancel: false,
      confirmText: '我知道了',
      success: () => this._finishEntryAfterAuth(),
      fail: () => this._finishEntryAfterAuth()
    })
  },

  /**
   * 非乒乓运动卡片入口：隐藏免费球场 tab；运动场馆 tab 展示该运动云端 POI。
   * POI 记录只作为展示 / 详情数据源，不写回本地三张表。
   */
  _setSportMode(name, deferPatch) {
    const cfg = poiConfigOf(name)
    this._sportPoiCfg = cfg || null
    this._sportPoiVenues = []
    table.setSportVenues([])
    const patch = { tabs: this._tabsData(this.data.isAdmin), sportMode: !!cfg }
    if (cfg && this.data.activeTab === 'training') patch.activeLabel = cfg.label
    Object.assign(this.data, patch)
    // deferPatch：合并进调用方的一次 setData，避免切换运动时出现中间态
    if (deferPatch) Object.assign(deferPatch, patch)
    else this.setData(patch)
    // 定制关键词的场地只用本地检索结果，不读取云端 custom 集合（避免覆盖 / 混入）
    if (cfg && cfg.collection !== 'custom') this._loadSportPoiVenues()
  },

  /** 退出运动卡片模式：恢复全部底部 tab 与默认场馆列表 */
  _clearSportMode(deferPatch) {
    if (!this._sportPoiCfg && !(this._sportPoiVenues || []).length) return
    this._sportPoiCfg = null
    this._sportPoiVenues = []
    table.setSportVenues([])
    const patch = { tabs: this._tabsData(this.data.isAdmin), sportMode: false }
    Object.assign(this.data, patch)
    if (deferPatch) Object.assign(deferPatch, patch)
    else this.setData(patch)
  },

  /**
   * 当前入口运动类别：欢迎页非乒乓卡片 → 卡片名（含「定制:关键词」）；
   * 乒乓 / 普通入口 → 乒乓球。新增搭子记录据此分类别保存。
   */
  _currentSport() {
    const name = String(this._entrySport || '').trim()
    return name || '乒乓球'
  },

  /** 搭子记录是否属于当前入口运动；历史记录（无 sport 字段）按乒乓球处理 */
  _sameSport(v) {
    if (!v || v.category !== 'buddy') return true
    const s = String(v.sport || '乒乓球').trim()
    return s === this._currentSport()
  },

  /** 当前入口是否为定制活动（含「定制」总入口与「定制:关键词」） */
  _isCustomSport(sport) {
    const s = String(sport == null ? this._currentSport() : sport).trim()
    return s === '定制' || s.indexOf('定制:') === 0
  },

  /** 当前入口的定制关键词（定制总入口 / 非定制入口返回空字符串） */
  _customKeyword(sport) {
    const s = String(sport == null ? this._currentSport() : sport).trim()
    return s.indexOf('定制:') === 0 ? s.slice(3).trim() : ''
  },

  /** 是否为定制搭子（按定制关键词发布，或记录带有关键词） */
  _isCustomBuddy(v) {
    if (!v || v.category !== 'buddy') return false
    const s = String(v.sport || '').trim()
    if (s.indexOf('定制:') === 0) return true
    return !!String(v.keyword || '').trim()
  },

  /**
   * 定制关键词模糊匹配系统已定义的活动类别：
   * 命中卡片名 / 关键词 / 别名 / 包含关系时返回对应卡片名，否则返回空字符串。
   */
  _matchDefinedSport(kw) {
    const q = String(kw || '').trim().toLowerCase()
    if (!q) return ''
    const aliases = {
      健身: '撸铁',
      健身房: '撸铁',
      撸铁: '撸铁',
      ktv: 'K歌',
      唱歌: 'K歌',
      公园: '跳舞',
      广场舞: '跳舞',
      舞蹈: '跳舞',
      台球: '桌球',
      咖啡: '咖啡馆',
      棋牌: '棋牌室',
      麻将: '麻将馆'
    }
    if (aliases[q]) return aliases[q]
    const names = (card) => {
      const cfg = SPORT_POI_CONFIG[card.name] || {}
      return [card.name, cfg.keyword, cfg.label]
        .map((s) => String(s || '').trim().toLowerCase())
        .filter(Boolean)
    }
    const cards = SPORT_CARDS.filter((c) => !c.custom)
    // 1) 精确匹配：卡片名 / 配置关键词 / 标签
    for (const card of cards) {
      if (names(card).indexOf(q) >= 0) return card.name
    }
    // 2) 模糊包含：关键词包含类别名或类别名包含关键词（至少 2 个字，避免单字误判）
    for (const card of cards) {
      if (names(card).some((n) => n.length >= 2 && (q.indexOf(n) >= 0 || n.indexOf(q) >= 0))) {
        return card.name
      }
    }
    return ''
  },

  /** 搭子是否与定制关键词相关：同关键词发布 / 记录带同关键词 / 内容命中关键词 */
  _buddyMatchesCustomKeyword(v, kw, venue) {
    if (!v || v.category !== 'buddy') return false
    const q = String(kw || '').trim().toLowerCase()
    if (!q) return false
    const sport = String(v.sport || '').trim().toLowerCase()
    if (sport === '定制:' + q) return true
    if (String(v.keyword || '').trim().toLowerCase() === q) return true
    return this._buddyMatchesQuery(v, q, venue)
  },

  /** 搭子是否属于当前入口：定制总入口显示所有定制搭子；定制关键词按相关匹配；其余按运动项目 */
  _buddyInCurrentSport(v, venue) {
    if (!v || v.category !== 'buddy') return true
    if (String(this._currentSport()).trim() === '定制') return this._isCustomBuddy(v)
    const kw = this._customKeyword()
    if (kw) return this._buddyMatchesCustomKeyword(v, kw, venue)
    return this._sameSport(v)
  },

  /** 读取当前运动关键词对应的云端 POI，格式化成主列表可直接使用的场馆行；返回加载完成的 Promise */
  _loadSportPoiVenues() {
    const cfg = this._sportPoiCfg
    if (!cfg) return Promise.resolve()
    const token = (this._poiLoadToken || 0) + 1
    this._poiLoadToken = token
    const applyRows = (rows) => {
      const venues = (rows || [])
        .filter((row) => this._poiRowMatchesSport(row, cfg))
        .map((row) => this._poiRowToVenue(row, cfg))
        .filter(Boolean)
      this._sportPoiVenues = venues
      table.setSportVenues(venues)
      // 运动切换过程中：列表 / 标记由 applyTab 一次性刷新，避免旧页面闪现
      if (this._suppressPoiRefresh) return
      this._refreshList()
      // 数据异步到达后：原生地图可能仍保留上一分类的图层，下一帧整数组重设
      setTimeout(() => this._syncMarkers(), 80)
    }
    return cloudSync.listPois(cfg.collection)
      .then((res) => {
        if (token !== this._poiLoadToken || this._sportPoiCfg !== cfg) return
        const ok = !!(res && res.ok)
        const rows = ok && Array.isArray(res.list) ? res.list : []
        // 云端读取失败：保留当前已加载的场馆，不清空
        if (!ok) {
          console.log('[POI] 云端读取失败', (res && res.msg) || res)
          if ((this._sportPoiVenues || []).length) return
          applyRows([])
          return
        }
        applyRows(rows)
      })
      .catch((err) => { console.log('[POI] 云端读取异常', err) })
  },

  /**
   * 读取「免费球场 / 运动场馆（乒乓球馆）」两个底部 tab 的云端 POI 数据：
   * 云数据库 poi<code> 按行内 collection 字段区分（freeTables → 免费球场，Tablse → 乒乓球馆）。
   * 同一城市已加载时不重复请求；force 强制刷新（切换城市 / 管理员更新 POI 后）。
   */
  _loadTabPoiVenues(force) {
    const city = this._currentCity()
    console.log('[loc][loadTabPoiVenues] city=', city, 'force=', !!force, 'prevCity=', this._tabPoiCity)
    if (!force && this._tabPoiCity === city) {
      // 只有两个集合都读取成功才视为已加载；部分失败（如免费球场为空）下次进入 tab 会重试
      if (this._tabPoiVenues && this._tabPoiLoaded) return Promise.resolve()
      // 同一城市请求进行中：复用进行中的 Promise，避免重复请求
      if (this._tabPoiPromise) return this._tabPoiPromise
    }
    const cityChanged = this._tabPoiCity !== city
    this._tabPoiCity = city
    const token = (this._poiTabLoadToken || 0) + 1
    this._poiTabLoadToken = token
    if (cityChanged) {
      // 切换城市：先清空旧城市的 POI 场馆，避免旧城市数据串台
      this._tabPoiVenues = { free: [], training: [] }
      this._tabPoiLoaded = false
      table.setPoiVenues([])
      table.invalidateCache()
    }
    const specs = [
      { key: 'free', cfg: SPORT_POI_CONFIG.free, category: 'free' },
      { key: 'training', cfg: SPORT_POI_CONFIG['乒乓球'], category: 'training' }
    ]
    // 启动先同步引入本地缓存（poi_rows_<城市>_<集合>）：不依赖网络，列表立即有数据
    const cacheMap = { free: [], training: [] }
    let hasCache = false
    specs.forEach((spec) => {
      try {
        const rows = wx.getStorageSync('poi_rows_' + city + '_' + spec.cfg.collection)
        if (Array.isArray(rows) && rows.length) {
          hasCache = true
          cacheMap[spec.key] = rows
            .map((row) => this._poiRowToVenue(row, spec.cfg, spec.category))
            .filter(Boolean)
        }
      } catch (e) { /* 忽略 */ }
    })
    if (hasCache) {
      this._tabPoiVenues = cacheMap
      table.setPoiVenues(cacheMap.free.concat(cacheMap.training))
      table.invalidateCache()
    }
    const loadOne = (spec) => {
      // 开发者工具热重载可能让旧页面实例拿到不完整的 cloud 模块：缺失导出时静默降级，
      // 不抛 TypeError 刷屏、也不因此触发额外云端读取
      if (typeof cloudSync.listPois !== 'function') {
        return Promise.resolve({ key: spec.key, venues: [], ok: false, rows: [], collection: spec.cfg.collection })
      }
      return cloudSync.listPois(spec.cfg.collection, city)
        .then((res) => {
          const ok = !!(res && res.ok)
          // 即使 ok=false，只要返回了本地缓存数据也照常展示
          const rows = Array.isArray(res.list) ? res.list : []
          if (!ok) console.log('[POI] 读取失败', spec.cfg.collection, (res && res.msg) || res)
          const venues = rows
            .map((row) => this._poiRowToVenue(row, spec.cfg, spec.category))
            .filter(Boolean)
          return { key: spec.key, venues, ok: ok || venues.length > 0, rows, collection: spec.cfg.collection }
        })
        .catch((err) => {
          console.log('[POI] 读取异常', spec.cfg.collection, err)
          return { key: spec.key, venues: [], ok: false, rows: [], collection: spec.cfg.collection }
        })
    }
    const promise = Promise.all(specs.map(loadOne)).then((results) => {
      if (this._tabPoiPromise === promise) this._tabPoiPromise = null
      if (token !== this._poiTabLoadToken) return
      const map = { free: [], training: [] }
      let anyOk = false
      results.forEach((r) => {
        if (r.ok) anyOk = true
        if (r.key) {
          const cachedVenues = (hasCache && cacheMap[r.key]) || []
          // 该集合读取失败但本地有缓存：保留缓存，避免把已有数据清空
          const useCached = !r.ok && cachedVenues.length > 0
          map[r.key] = useCached ? cachedVenues : r.venues
          if (useCached) anyOk = true
        }
        // 本地持久缓存：暖场搭子生成直接读缓存，不再走云函数分页读取
        if (r.ok && r.collection && Array.isArray(r.rows) && r.rows.length) {
          try { wx.setStorageSync('poi_rows_' + city + '_' + r.collection, r.rows) } catch (e) { /* 忽略 */ }
        }
      })
      // 全部读取失败：不标记为已加载，下次进入 tab 时重试
      const allOk = results.length > 0 && results.every((r) => r.ok)
      this._tabPoiVenues = anyOk ? map : null
      this._tabPoiLoaded = allOk
      table.setPoiVenues(anyOk ? map.free.concat(map.training) : [])
      table.invalidateCache()
      // 欢迎页阶段 / 运动切换过程中只更新数据，列表与标记由后续渲染统一刷新
      if (!this._splashHidden || this._suppressPoiRefresh) return
      this._refreshList()
      setTimeout(() => this._syncMarkers(), 80)
    })
    this._tabPoiPromise = promise
    return promise
  },

  /** 云端 POI 是否属于当前卡片：每类运动独立集合；仅兼容旧混入数据和 custom 自定义关键词 */
  _poiRowMatchesSport(row, cfg) {
    if (!row || !cfg) return false
    const collection = String(cfg.collection || '').trim()
    const keyword = String(cfg.keyword || '').trim().toLowerCase()
    if (!keyword) return true
    const rowKeyword = String(row.keyword || row.sportKeyword || '').trim().toLowerCase()
    // 同步写入的 POI 带明确关键词：允许「高尔夫」与「高尔夫球」这类包含关系
    if (rowKeyword) {
      return rowKeyword === keyword || rowKeyword.indexOf(keyword) >= 0 || keyword.indexOf(rowKeyword) >= 0
    }
    const hitKeyword = [row.name, row.address, row.poiCategory, row.category, row.recordCategory, cfg.label]
      .some((field) => String(field || '').trim().toLowerCase().indexOf(keyword) >= 0)
    // custom 仍是多个自定义关键词共用，必须靠关键词区分
    if (collection === 'custom') return hitKeyword
    // Tablse（乒乓球馆）/ freeTables（乒乓球场）为乒乓球专用集合，无明确关键词时信任集合归属，
    // 避免场馆名称里没写「乒乓球」就被过滤掉
    if (collection === 'Tablse' || collection === 'freeTables') return true
    // 其余独立集合直接信任集合归属
    return true
  },

  /** 云端 POI → 场馆行：字段沿用主流程，空媒体避免误报；category 默认 training（免费球场传 free） */
  _poiRowToVenue(row, cfg, category) {
    const loc = row.location || {}
    const lat = Number(row.latitude != null ? row.latitude : (row.lat != null ? row.lat : loc.lat))
    const lng = Number(row.longitude != null ? row.longitude : (row.lng != null ? row.lng : (row.long != null ? row.long : loc.lng)))
    const name = String(row.name || row.title || '').trim()
    if (!name || !isFinite(lat) || !isFinite(lng)) return null
    const address = String(row.address || row.addr || '').trim()
    const hours = String(row.businessHours || '').trim()
    const phone = String(row.phone || '').trim()
    const meta = []
    if (hours) meta.push({ label: '营业时间', value: hours })
    if (phone) meta.push({ label: '联系电话', value: phone })
    if (row.poiCategory) meta.push({ label: '类别', value: row.poiCategory })
    const id = String(row.id || row._id || '')
    const cat = category === 'free' ? 'free' : 'training'
    return {
      id,
      category: cat,
      price: cat === 'free' ? 'free' : 'paid',
      name,
      // 列表不展示数据来源标记；POI 来源仍由 source 字段保留
      subtitle: '',
      desc: '',
      address: address || '暂无地址',
      phone: phone,
      latitude: lat,
      longitude: lng,
      city: String(row.city || '').trim() || this._currentCity(),
      badge: cat === 'free' ? '免费球场' : (cfg.label || '运动场馆'),
      badgeColor: cat === 'free' ? '#16a34a' : '#dc2626',
      bg: cat === 'free'
        ? 'linear-gradient(135deg, #34d399 0%, #059669 100%)'
        : 'linear-gradient(135deg, #f87171 0%, #b91c1c 100%)',
      tags: [],
      meta,
      media: [],
      images: [],
      video: null,
      voice: '',
      voiceDuration: 0,
      poiCategory: row.poiCategory || '',
      poiCollection: cfg.collection,
      sportKeyword: cfg.keyword,
      source: 'tencent_poi',
      userAdded: false
    }
  },

  /** 登录 / 注册成功后：按欢迎页入口目标进入对应主程序页面 */
  _finishEntryAfterAuth() {
    const targetTab = this._registerTargetTab || ''
    const openBuddyStat = !!this._registerOpenBuddyStat
    const registerSport = this._registerSport || ''
    this._registerTargetTab = ''
    this._registerOpenBuddyStat = false
    this._registerSport = ''
    this._registerShowMain = false
    this._fromRegister = false
    this._registerFromSplash = false
    this._sportLocked = false
    // 欢迎卡片带来运动项目：统一走入口渲染（附近搭子首屏 + 固定 11 比例尺）
    if (registerSport) {
      this._enterSportTarget(registerSport)
      return
    }
    this.applyTab(targetTab || 'buddy', { fit: true, scale: FIRST_TAB_SCALE })
    this.setData({ showList: true })
    this._hideSplash()
    if (openBuddyStat) setTimeout(() => this.openBuddyStat(), 350)
  },

  /** 欢迎页卡片进入主程序：乒乓进入搭子页，郊游 / 骑行进入结伴运动，其他运动进入运动场馆 tab */
  /** 运动卡片进入主程序：所有项目第一活动页都是附近搭子；入口计算中心并固定 11 比例尺 */
  _enterSportTarget(name, opts) {
    opts = opts || {}
    const fit = opts.fit !== false
    this._sportLocked = false
    this._entrySport = name
    const buddy = isBuddySport(name)
    const companion = isCompanionSport(name)
    console.log('_enterSportTarget', name, opts)
    // 切换运动 / 底部 tab / 列表 / 标记 / 标题提示合并为同一次 setData，
    // 关闭旧页面与打开目标项目附近搭子页在同一帧完成，避免中间态闪现旧页面
    const extra = Object.assign({}, opts.extraPatch || {}, {
      activeSportName: this._navActiveSport()
    })
    // 定制关键词入口：清空搜索框，避免沿用上一个分类的搜索词
    const customKw = this._customKeyword(name)
    if (customKw) extra.listSearchText = ''
    // POI 运动只预加载云端场地数据（本地缓存先同步预填，不在这里刷新列表）
    const prevSuppress = this._suppressPoiRefresh
    this._suppressPoiRefresh = true
    if (!buddy && !companion && poiConfigOf(name)) this._setSportMode(name, extra)
    else {
      this._clearSportMode(extra)
      // 定制总入口：底部 tab 只保留「附近搭子」+「我」，确保 tabs 同步刷新
      if (this._isCustomSport(name)) {
        const patch = { tabs: this._tabsData(this.data.isAdmin), sportMode: false }
        Object.assign(this.data, patch)
        Object.assign(extra, patch)
      }
    }
    this._suppressPoiRefresh = prevSuppress
    // 入口运动变化后同步刷新底部 tab 名称（乒乓球入口：运动场馆 → 乒乓球馆、免费球场 → 乒乓球场）
    const tabPatch = { tabs: this._tabsData(this.data.isAdmin) }
    Object.assign(this.data, tabPatch)
    Object.assign(extra, tabPatch)
    // 逻辑状态先行（供 _applyList / _syncMarkers 判定）
    Object.assign(this.data, extra)
    // 顶部切换运动时：附近搭子仍是附近搭子；乒乓球场切到新运动后进入运动场馆
    const prevTab = String(this.data.activeTab || '')
    const targetTab = opts.keepTab
      ? (prevTab === 'free' || prevTab === 'training' ? 'training' : 'buddy')
      : 'buddy'
    this.applyTab(targetTab, { fit: fit, scale: FIRST_TAB_SCALE, showList: true, extra: extra })
    this._hideSplash()

    if (customKw) this._enterCustomKeyword(customKw)

    if (companion) {
      const start = this._centerPoint()
      this._openAddForm({
        latitude: start.latitude,
        longitude: start.longitude
      })
    }
  },

  /**
   * 定制关键词入口：
   * 1) 先模糊匹配系统已定义的活动类别，命中则弹确认框，确认后按既有类别显示；
   * 2) 未命中（或用户选择仍按定制显示）则按关键词匹配搭子数据作为搭子列表，
   *    并调用 poi.searchPois 检索同城场地取前 50 条作为本地场地数据（不上传云端），
   *    最后弹出搜索信息框。
   */
  _enterCustomKeyword(kw) {
    const matched = this._matchDefinedSport(kw)
    if (!matched) {
      this._applyCustomKeyword(kw)
      return
    }
    wx.showModal({
      title: '确认类别',
      content: '「' + kw + '」匹配到已有类别「' + matched + '」，是否按「' + matched + '」显示？',
      confirmText: '确定',
      cancelText: '仍按定制显示',
      success: (res) => {
        if (res && res.confirm) {
          this._switchSportFromNav(matched)
          return
        }
        this._applyCustomKeyword(kw)
      },
      fail: () => this._applyCustomKeyword(kw)
    })
  },

  /** 定制关键词本地检索：同城场地取前 50 条仅在本地展示，不上传云端；完成后执行 onDone */
  _applyCustomKeyword(kw, onDone) {
    const token = (this._customKwToken || 0) + 1
    this._customKwToken = token
    // 使上一轮云端场地读取失效，避免覆盖本地检索结果
    this._poiLoadToken = (this._poiLoadToken || 0) + 1
    const city = this.data.cityName || this._resolveCity() || CITY.name
    const loc = this._centerPoint() || {}
    const cfg = this._sportPoiCfg || poiConfigOf('定制:' + kw)
    const alive = () => token === this._customKwToken && this._customKeyword() === kw
    const applyLocalVenues = (rows) => {
      const venues = (rows || [])
        .filter((row) => this._poiRowMatchesSport(row, cfg))
        .slice(0, CUSTOM_POI_LIMIT)
        .map((row) => this._poiRowToVenue(row, cfg))
        .filter(Boolean)
      this._sportPoiVenues = venues
      table.setSportVenues(venues)
      this._refreshList()
      setTimeout(() => this._syncMarkers(), 80)
      this._showCustomKeywordSummary(kw, onDone)
    }
    poi.searchPois(kw, city, {
      collection: 'custom',
      latitude: Number(loc.latitude) || 0,
      longitude: Number(loc.longitude) || 0
    })
      .then((list) => {
        if (!alive() || !cfg) return
        applyLocalVenues(Array.isArray(list) ? list : [])
      })
      .catch((err) => {
        console.log('[custom] POI 检索失败', err)
        if (!alive()) return
        applyLocalVenues([])
      })
  },

  /** 定制关键词搜索信息框：与关键词相关的搭子信息 N 条，场地 M 条；关闭后执行 onDone */
  _showCustomKeywordSummary(kw, onDone) {
    const query = String(kw || '').trim()
    if (!query) {
      if (typeof onDone === 'function') onDone()
      return
    }
    const stat = this.data.buddyStat
    const buddyCount =
      stat && typeof stat.total === 'number'
        ? stat.total
        : this._buildList('buddy', this._resolveCity()).length
    const venueCount = (this._sportPoiVenues || []).length
    wx.showModal({
      title: '搜索信息',
      content: '与「' + query + '」相关的搭子信息 ' + buddyCount + ' 条，场地 ' + venueCount + ' 条',
      showCancel: false,
      confirmText: '知道了',
      complete: () => {
        if (typeof onDone === 'function') onDone()
      }
    })
  },

  /**
   * 定制总入口点击「+」打开邀请搭子页前：先弹出关键词输入窗，
   * 输入后走之前设定的关键词逻辑（模糊匹配已有类别 / 本地检索场地 / 渲染场馆 logo），
   * 处理完成后再打开邀请搭子表单。
   */
  _startBuddyAdd() {
    if (this._isCustomSport(this._currentSport()) && !this._customKeyword()) {
      this._promptCustomKeywordForAdd()
      return
    }
    const start = this._centerPoint()
    this._openAddForm({ latitude: start.latitude, longitude: start.longitude }, { fromList: true })
  },

  /** 定制总入口「+」：关键词输入窗 */
  _promptCustomKeywordForAdd() {
    if (this._sportLocked) return
    this._sportLocked = true
    wx.showModal({
      title: '定制关键词',
      editable: true,
      placeholderText: '请输入搜索关键词，如：瑜伽',
      confirmText: '确定',
      cancelText: '取消',
      success: (res) => {
        this._sportLocked = false
        const kw = res && res.confirm && String(res.content || '').trim()
        if (!kw) return
        this._handleCustomKeywordForAdd(kw)
      },
      fail: () => { this._sportLocked = false }
    })
  },

  /** 「+」关键词处理：先模糊匹配已定义类别，否则按定制关键词检索并渲染场地 */
  _handleCustomKeywordForAdd(kw) {
    const matched = this._matchDefinedSport(kw)
    if (!matched) {
      this._enterCustomKeywordAndAdd(kw)
      return
    }
    wx.showModal({
      title: '确认类别',
      content: '「' + kw + '」匹配到已有类别「' + matched + '」，是否按「' + matched + '」显示？',
      confirmText: '确定',
      cancelText: '仍按定制显示',
      success: (res) => {
        if (res && res.confirm) {
          this._switchSportFromNav(matched)
          const start = this._centerPoint()
          this._openAddForm({ latitude: start.latitude, longitude: start.longitude }, { fromList: true })
          return
        }
        this._enterCustomKeywordAndAdd(kw)
      },
      fail: () => this._enterCustomKeywordAndAdd(kw)
    })
  },

  /** 切到「定制:关键词」分类 → 检索本地场地并渲染场馆 logo → 关闭统计框后打开邀请搭子表单 */
  _enterCustomKeywordAndAdd(kw) {
    const name = '定制:' + kw
    this._entrySport = name
    this._sportLocked = false
    const extra = { activeSportName: this._navActiveSport() }
    const prevSuppress = this._suppressPoiRefresh
    this._suppressPoiRefresh = true
    this._setSportMode(name, extra)
    this._suppressPoiRefresh = prevSuppress
    Object.assign(this.data, extra)
    this.applyTab('buddy', { fit: false, showList: true, extra })
    const start = this._centerPoint()
    this._applyCustomKeyword(kw, () => {
      this._openAddForm({ latitude: start.latitude, longitude: start.longitude }, { fromList: true })
    })
  },

  /** 打开附近搭子统计表单 */
  openBuddyStat() {
    if (!this.data.buddyStat) this._buildBuddyTable()
    this.setData({ showBuddyStat: true })
  },

  /** 关闭统计表单，回到附近搭子列表 */
  closeBuddyStat() {
    this.setData({ showBuddyStat: false })
  },

  /** 统计面板内部点击不冒泡到遮罩 */
  onBuddyStatStop() {},

  /** 本机注册过的用户列表（旧版本只存过单用户时自动补进列表） */
  /** 切换用户下拉列表：只显示注册用户（游客不入列） */
  _registeredUsers() {
    return this._readUserList().filter(
      (u) => u && u.nickname && !this._isGuestNick(u.nickname)
      
    )
  },

  _readUserList() {
    const profile = this._readProfile()
    let list = []
    try {
      list = wx.getStorageSync(USER_LIST_KEY) || []
    } catch (e) {
      list = []
    }
    if (!Array.isArray(list)) list = []
    // 游客 / 管理员资料不加入本机用户列表（退出后不出现在最近登录用户中）
    if (
      profile &&
      !this._isGuestNick(profile.nickname) &&
      !this._isAdminNick(profile.nickname) &&
      !list.some((u) => u && u.nickname === profile.nickname)
    ) {
      list.push(profile)
    }
    return list
  },

  /** 用户管理列表：在线用户在前、离线在后，组内按昵称字母顺序（中文按拼音）。
   * 在线状态取 _presenceCache（打开用户管理时批量拉取填充），无记录按离线处理 */
  _mgrUsersSorted() {
    const cache = this._presenceCache || {}
    const onlineOf = (u) => {
      const p = cache[String((u && u.nickname) || '').trim()]
      return !!(p && p.online)
    }
    const byName = (a, b) => {
      const na = String((a && a.nickname) || '')
      const nb = String((b && b.nickname) || '')
      if (na && !nb) return -1
      if (!na && nb) return 1
      return na.localeCompare(nb, 'zh-Hans-CN')
    }
    const rows = this._readUserList().slice()
    // 超级管理员：把普通管理员账号也并入用户列表展示（管理员账号存独立 storage，不在 USER_LIST_KEY）
    if (this.data.isSuperAdmin || !!wx.getStorageSync(SUPER_ADMIN_KEY)) {
      this._adminAccounts().forEach((a) => {
        const name = String((a && a.name) || '').trim()
        if (name && !rows.some((u) => u && u.nickname === name)) {
          rows.push({
            nickname: name,
            avatar: '',
            gender: '',
            intro: '管理员',
            contact: '',
            admin: true
          })
        }
      })
    }
    return rows
      .sort((a, b) => {
        const oa = onlineOf(a) ? 0 : 1
        const ob = onlineOf(b) ? 0 : 1
        if (oa !== ob) return oa - ob
        return byName(a, b)
      })
      .map((u) => Object.assign({}, u, {
        online: onlineOf(u),
        initial: String((u && u.nickname) || '').charAt(0) || '·'
      }))
  },

  /** 用户管理列表里某行是否为管理员账号（管理员账号走账号管理，不走用户删除/群发/详情） */
  _isMgrAdminRow(name) {
    return (this.data.mgrUsers || []).some((u) => u && u.nickname === name && u.admin)
  },

  /** 欢迎页右上角导航菜单 */
  toggleSplashNav() {
    this.setData({ showNavMenu: !this.data.showNavMenu, switching: false })
  },

  /** 点欢迎封面其他区域：导航菜单失去焦点自动关闭 */
  onSplashOutsideTap() {
    if (this.data.showNavMenu || this.data.switching) {
      this.setData({ showNavMenu: false, switching: false })
    }
  },

  /** 阻止导航菜单内部点击冒泡到封面根节点（避免误关） */
  onMenuStop() {},

  /** 导航菜单里的「切换用户」：展开本机用户下拉（单项选择） */
  onSwitchUserTap() {
    const switching = !this.data.switching
    this.setData({ switching, userList: switching ? this._registeredUsers() : this.data.userList })
  },

  /** 单项选择：切换到选中的用户（更新当前用户与本机列表） */
  onSwitchUser(e) {
    const name = e.currentTarget.dataset.name
    const target = this._readUserList().find((u) => u && u.nickname === name)
    if (!target) return
    try {
      wx.setStorageSync(PROFILE_KEY, target)
    } catch (err) {
      /* 忽略存储失败 */
    }
    this.setData({
      profileName: target.nickname,
      profileAvatar: target.avatar || '',
      hasProfile: true,
      switching: false,
      showNavMenu: false,
      // 换人后上一用户的信息提示条 / 对话框内容作废
      inboxPopup: null,
      inboxMsgs: []
    })
    // 换人登录：上一用户的表单草稿作废；列表 / 搭子表格按新用户名重建「我」标记
    this._draft = null
    this._lastFormUser = ''
    if (this._splashHidden) this._applyList(this.data.activeTab)
    // 切换到普通用户：退出管理员（删除按钮 / 复选框随之隐藏）
    this._adminLogout()
    // 新登录用户有未读留言 → 弹出收到的信息面板
    this._checkInbox()
  },

  /** 退出管理员登录态：清除 storage 标记与勾选集合，第四项标签恢复「我」 */
  _adminLogout() {
    try {
      wx.removeStorageSync(ADMIN_KEY)
      wx.removeStorageSync(SUPER_ADMIN_KEY)
      wx.removeStorageSync(ADMIN_CITY_BIND_KEY)
    } catch (e) {
      /* 忽略 */
    }
    this._adminOwnLoginCity = ''
    // 管理员昵称不列入本机用户列表（最近登录用户）
    try {
      const list = (wx.getStorageSync(USER_LIST_KEY) || []).filter(
        (u) => u && String(u.nickname || '').trim().toLowerCase() !== ADMIN_NAME
      )
      wx.setStorageSync(USER_LIST_KEY, list)
    } catch (e) {
      /* 忽略 */
    }
    this.setData({
      isAdmin: false,
      isSuperAdmin: false,
      adminSel: {},
      adminSub: '',
      reviewList: [],
      reviewFocus: null,
      reviewDetail: null,
      reviewDetailMedia: [],
      reviewDetailIndex: 0,
      showReviewUserDetail: false,
      reviewUserDetail: null,
      reviewUserLoading: false,
      tabs: this._tabsData(false),
      userList: []
    })
  },

  /** 点封面头像：注册用户 → 进入地图；游客 / 未注册 → 提示注册，打开注册页 */
  onAvatarTap() {
    if (this.data.hasProfile) {
      // 游客身份登录：点头像提示注册，打开注册页
      if (this._isGuest()) {
        this.onEditProfile()
        return
      }
      this._clearSportMode()
      this._hideSplash()
      return
    }
    this.onEditProfile()
  },

  /**
   * 点运动卡片：先确定关键词（定制卡由用户输入）→
   * 已注册直接进入对应关键词地图；非注册保持欢迎页并浮出登录框 / 打开注册页
   */
  onSportTap(e) {
    if (this._sportLocked) return
    const name = e.currentTarget.dataset.name
    const card = this.data.sportCards.find((item) => item.name === name)
    if (!card) return
    this._sportLocked = true
    this.setData({ pickedSport: name })
console.log('onSportTap', name, card)
    const proceed = (sportName) => {
      const hasRecord = this._hasUserLoginRecord()
      setTimeout(() => {
        if (hasRecord) {
          this._enterSportTarget(sportName)
          return
        }
        this._openEntryPage(sportName)
        this._sportLocked = false
      }, 160)
    }

    proceed(name)
  },

  /** 导航菜单当前焦点：与已选择的卡片运动保持一致；定制入口高亮「定制」卡 */
  _navActiveSport() {
    const name = String(this._entrySport || '').trim()
    if (!name) return ''
    if (name.indexOf('定制:') === 0) return '定制'
    const matched = SPORT_CARDS.find((item) => item.name === name)
    return matched ? name : ''
  },

  /** 主程序右上角三道杠：展开运动卡片快捷导航 */
  toggleAppNavMenu() {
    const opening = !this.data.showAppNavMenu
    const patch = { showAppNavMenu: opening }
    if (opening) patch.activeSportName = this._navActiveSport()
    this.setData(patch)
  },

  closeAppNavMenu() {
    if (!this.data.showAppNavMenu) return
    this.setData({ showAppNavMenu: false })
  },

  /** 菜单内部点击不触发遮罩关闭 */
  onAppNavStop() {},

  /** 快捷导航选择运动卡片：直接进入对应页面，不再走欢迎页注册 / 登录流程 */
  onAppNavSportTap(e) {
    if (this._sportLocked) return
    const name = e.currentTarget.dataset.name
    const card = this.data.sportCards.find((item) => item.name === name)
    if (!card) return
    this._sportLocked = true
    // 与点击运动导航选择页外部响应一致：先收起运动导航页
    if (this.data.showAppNavMenu) this.setData({ showAppNavMenu: false })
    const proceed = (sportName) => {
      // 选择的运动项目与当前相同：只收起运动导航页，不做任何改变
      if (sportName === this._currentSport()) {
        this._sportLocked = false
        return
      }
      this._switchSportFromNav(sportName)
    }

    proceed(name)
  },

  /** 从运动导航切换运动项目：一次提交关闭当前 tab 页面 / 表单 / 详情，打开目标项目的附近搭子页 */
  _switchSportFromNav(sportName) {
    this.selectedVenue = null
    this.routeDest = null
    this._parentDetail = null
    this._peekRestore = null
    this._stopDetailMedia()
    this._stopRecording()
    this._stopMeetTimer()
    this._enterSportTarget(sportName, {
      fit: false,
      // 顶部切换运动：保留当前活动页类型（附近搭子 / 运动场馆），不强制回到附近搭子
      keepTab: true,
      extraPatch: {
        pickedSport: sportName,
        // 关闭当前 tab 页面（附近搭子列表 / 场馆列表 / 我的详情页及其二级页面）
        showProfile: false,
        showList: true,
        showBuddyStat: false,
        showMenu: false,
        showForm: false,
        pickMode: false,
        showLocSheet: false,
        showPoiSheet: false,
        showInfoEdit: false,
        infoForm: null,
        adminSub: '',
        reviewFocus: null,
        reviewDetail: null,
        reviewDetailMedia: [],
        reviewDetailIndex: 0,
        showReviewUserDetail: false,
        reviewUserDetail: null,
        reviewUserLoading: false,
        showMyBuddy: false,
        showContact: false,
        myProfileTab: 'buddy',
        showMsgPanel: false,
        showInbox: false,
        mediaReview: false,
        detailDimmed: false,
        buddyPeek: null,
        selected: null,
        route: null,
        polyline: [],
        showVideo: false,
        listSearchText: ''
      }
    })
    this._sportLocked = false
  },

  /** 主程序顶部：打开城市选择弹窗（所有人可用，不区分管理员） */
  onToolbarCityTap() {
    this.setData({ showGlobalCityPicker: true })
  },

  /** 主程序顶部：关闭城市选择弹窗 */
  onGlobalCityCancel() {
    this.setData({ showGlobalCityPicker: false })
  },

  /** 主程序顶部：选择城市后按通用切换城市流程处理 */
  onGlobalCityPick(e) {
    const name = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.city) || '').trim()
    const idx = CITY_NAMES.indexOf(name)
    if (idx < 0) return
    this.setData({ showGlobalCityPicker: false })
    this.onCityPick({ detail: { value: idx } })
  },

  /** 主程序顶部：信息按钮打开联系信息（微信风格会话列表） */
  onToolbarInfoTap() {
    this._openChatList({ quiet: true })
  },

  onCityPick(e) {
    const idx = Number(e.detail.value)
    const city = CITIES[idx]
    if (!city) return
    this.startCity = city
    this._cityPicked = true
    this._saveCity(city.name)
    // 切换城市：显示 / 搜索中心回到新选择的城市中心
    this.viewCenter = { latitude: city.latitude, longitude: city.longitude }
    this.setData({
      cityIndex: idx,
      splashCity: city.name,
      splashCityLocated: false,
      cityName: city.name,
      mapCenter: { latitude: city.latitude, longitude: city.longitude }
    }, () => {
      this._refreshCityReadOnly()
    })
    this._syncCityWelcomeFromStorage(city.name)
    this._afterCitySwitched()
  },

  /** 按运动卡片关键词打开同城 POI 地图（云数据库优先 + 腾讯位置服务补充） */
  _openPoiMap(sport) {
    const cfg = poiConfigOf(sport)
    if (!cfg) return
    if (this._themeResumeTimer) {
      clearTimeout(this._themeResumeTimer)
      this._themeResumeTimer = null
    }
    this._hideSplash()
    const city = this.data.cityName || this.data.splashCity || '北京'
    const loc = this._centerPoint() || {}
    const query = [
      'city=' + encodeURIComponent(city),
      'keyword=' + encodeURIComponent(cfg.keyword),
      'collection=' + encodeURIComponent(cfg.collection),
      'label=' + encodeURIComponent(cfg.label),
      'sport=' + encodeURIComponent(sport),
      'lat=' + encodeURIComponent(loc.latitude || ''),
      'lng=' + encodeURIComponent(loc.longitude || '')
    ].join('&')
    wx.navigateTo({ url: '/pages/gymmap/gymmap?' + query })
  },

  /** 进入注册 / 登录页（欢迎页头像 / 欢迎语 / 导航菜单「用户注册」）：返回时仍回到欢迎页 */
  onEditProfile() {
    // 「用户登录」：始终打开登录框（登录框内含「立即注册」「游客进入」入口），不再直接跳注册页
    this._openEntryPage('', true)
  },

  /** 欢迎页导航「注销用户」：打开用户注销页（仅注册用户可注销；游客 / 管理员无需注销） */
  onDeregisterTap() {
    const profile = this._readProfile() || {}
    if (!profile.nickname || this._isGuest() || this._isAdminNick(profile.nickname)) {
      wx.showToast({ title: '当前未注册，无需注销', icon: 'none' })
      return
    }
    this.setData({ showDeregister: true, deregNick: profile.nickname })
  },

  /** 用户注销页：取消 */
  cancelDeregister() {
    this.setData({ showDeregister: false, deregNick: '' })
  },

  /** 用户注销页：确认注销 —— 本地资料删除 + 云端账号及其记录/留言标记历史数据 */
  doDeregister() {
    const nick = String(this.data.deregNick || '').trim()
    if (!nick) return
    wx.showModal({
      title: '确认注销',
      content:
        '将注销用户「' + nick + '」：本地注册资料删除，云端账号及其发布的搭子 / 场地、发送的留言标记为历史数据，不可恢复',
      confirmText: '注销',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        // 1) 云端 user 表：只在本次登录的那条登录文档上追加注销标记与注销时间（不新建文档）
        cloudSync.markDeregister()
        // 2) 云端级联：该用户发布的搭子 / 球场 / 场馆记录标记历史（自己创建的有写权限）；
        //    未同步过的记录先入待归档队列，syncAll 推送后迁入历史表并从云端主表清除
        table.allVenues().forEach((v) => {
          if (String(v.loginNick || '').trim() === nick) {
            cloudSync.markRecordInvalid(v.id, v.category)
          }
        })
        // 3) 云端级联：该用户发送的留言标记历史
        const msgs = wx.getStorageSync(MSG_KEY) || []
        if (Array.isArray(msgs)) {
          msgs.forEach((m) => {
            if (m && String(m.fromNick || '').trim() === nick) {
              cloudSync.markMsgInvalid(m.id)
            }
          })
        }
        // 4) 本地：注册用户列表移除 + 清空当前登录资料（回到未注册状态）+ 退出管理员态
        try {
          wx.setStorageSync(
            USER_LIST_KEY,
            this._readUserList().filter((u) => u && u.nickname !== nick)
          )
          wx.removeStorageSync(PROFILE_KEY)
        } catch (e) {
          /* 忽略存储失败 */
        }
        this._adminLogout()
        this.setData({
          showDeregister: false,
          deregNick: '',
          hasProfile: false,
          profileName: '',
          profileAvatar: '',
          userList: this._registeredUsers()
        })
        // 立即同步一次：推送未同步记录 → 待归档队列全部落到云端历史表
        cloudSync.syncAll().catch(() => {})
        // 程序内部信息更改 → 标志位置 true，30 秒监测各端重新加载
        if (cloudSync.markDirty) cloudSync.markDirty()
        wx.showToast({ title: '用户已注销', icon: 'none' })
      }
    })
  },

  onGuestTap() {
    this.setData({ showNavMenu: false, switching: false })
    // 游客直接进入小程序：提示发布限制，不弹出登录 / 注册窗口
    this._adminLogout()
    this._enterAsGuest()
  },

  /** 游客昵称：游客 + 8 位随机数字（与已有昵称重复则重新生成） */
  _guestNickname() {
    const used = {}
    this._readUserList().forEach((u) => {
      if (u && u.nickname) used[String(u.nickname).trim()] = true
    })
    for (let i = 0; i < 20; i++) {
      const nick = '游客' + this._randomDigits(8)
      if (!used[nick]) return nick
    }
    return '游客' + String(Date.now()).slice(-8)
  },

  _randomDigits(len) {
    let s = ''
    for (let i = 0; i < len; i++) s += Math.floor(Math.random() * 10)
    return s
  },

  /** 是否管理员昵称（忽略大小写） */
  _isAdminNick(nick) {
    const n = String(nick || '').trim().toLowerCase()
    if (!n) return false
    return this._adminNameList().some((x) => String(x || '').trim().toLowerCase() === n)
  },

  /** 写入当前用户资料并同步本机用户列表（游客 / 管理员不入用户列表） */
  _saveProfile(profile) {
    try {
      wx.setStorageSync(PROFILE_KEY, profile)
    } catch (err) {
      /* 忽略存储失败 */
    }
    let list = []
    try {
      list = wx.getStorageSync(USER_LIST_KEY) || []
    } catch (err) {
      list = []
    }
    if (!Array.isArray(list)) list = []
    const isGuest = this._isGuestNick(profile.nickname)
    const isAdmin = this._isAdminNick(profile.nickname)
    if (isGuest || isAdmin) {
      // 游客 / 管理员：只更新当前登录资料，不写入本机用户列表；
      // 并把历史遗留的游客 / 管理员条目清出列表
      list = list.filter(
        (u) =>
          u &&
          u.nickname &&
          !this._isGuestNick(u.nickname) &&
          !this._isAdminNick(u.nickname)
      )
    } else {
      const idx = list.findIndex((u) => u && u.nickname === profile.nickname)
      if (idx >= 0) list[idx] = profile
      else list.push(profile)
    }
    try {
      wx.setStorageSync(USER_LIST_KEY, list)
    } catch (err) {
      /* 忽略存储失败 */
    }
    this.setData({
      hasProfile: true,
      profileName: isAdmin ? '' : profile.nickname,
      profileAvatar: isAdmin? '' : profile.avatar || '',
      userList: this._registeredUsers()
    })
    // 程序内部信息（用户名 / 资料）有更改 → 数据库更改标志位置 true，30 秒监测重新加载
    if (cloudSync.markDirty) cloudSync.markDirty()
  },

  /** 读取注册资料（昵称 / 头像 / 性别 / 个人简介） */
  _readProfile() {
    try {
      const p = wx.getStorageSync(PROFILE_KEY)
      return p && p.nickname ? p : null
    } catch (e) {
      return null
    }
  },

  /**
   * 登录后台 POI 同步：先 checkPoiSync 判断是否需要更新；
   * 仅在超过 30km / 3 个月（或首次）时才检索腾讯 POI 并回写云端，不打开 POI 地图页。
   */
  _backgroundSyncPoiForEntry(loc) {
    this._poiBgStartedForEntry = true
    // 只有管理员维持云端 POI；普通用户只读取云端已有数据，不做检索与同步
    const isAdmin = !!this.data.isAdmin || !!wx.getStorageSync(ADMIN_KEY)
    if (!isAdmin)   return
    // 定制关键词的场地检索只在本地使用，不上传云端
    if (this._customKeyword(this._entrySport || this._registerSport || '')) return
    
    const sport = this._entrySport || this._registerSport || ''
    // 没有明确卡片关键词时默认同步运动场馆：管理员从主界面登录也要修正/补齐 training_records
    const cfg = poiConfigOf(sport) || SPORT_POI_CONFIG['乒乓球']
    const point = loc || this.userLocation || this._centerPoint() || {}
    const city = this._resolveCity() || this.data.cityName || CITY.name
    // 普通管理员只能同步其绑定城市的 POI，避免后台流程绕过城市守卫
    if (!this._adminCityMatch(city)) return

    const fetchAndSync = () => poi.searchPois(cfg.keyword, city, {
      collection: cfg.collection,
      latitude: Number(point.latitude) || 0,
      longitude: Number(point.longitude) || 0
    }).then((list) => {
      if (!list.length) return null
      // 显式传 city：检索城市与写入的城市分表保持一致（不能只依赖 storage 的 start_city）
      return cloudSync.upsertPois(cfg.collection, list, city)
    })

    cloudSync.checkPoiSync(cfg.collection, point, city)
      .then((res) => {
        if (!res || !res.ok)           // 云端校验失败不阻断：仍尝试检索，同时把错误打到控制台便于定位
          return fetchAndSync()
        
        if (!res.needSync) 
          return null
        return fetchAndSync()
      })
      .then((res) => {
        // 运动卡片模式：后台同步完成后重新读取该关键词云端数据并刷新列表 / 地图
        if (res && this._sportPoiCfg && this._sportPoiCfg.collection === cfg.collection) {
          this._loadSportPoiVenues()
        }
      })
      .catch((err) => {
        console.log('[poi bg] 同步异常', err)
      })
  },

  /** 封面逐步透明消失，露出主界面；进入后地图以当前位置为显示中心 */
  _hideSplash() {
    if (this._splashHidden) return
    this._splashHidden = true
    // 进入主界面时兜底关闭 welcome 浮层，避免遮挡地图
    if (this.data.showWelcomeOverlay) this._closeWelcomeOverlay()
    this.setData({ splashHide: true })
    // 用户进入主界面第一时间：本地缓存与云端比对（云端为准），过期缓存立即清理；
    // 延后到下一帧异步执行，避免点击卡片进入时同步占用主线程
    setTimeout(() => {
      cloudSync.syncAll().catch(() => {})
    }, 0)
    // 入口渲染已由 applyTab 完成：这里只清理草稿，不再重复重建列表 / marker
    this._draft = null
    this._fadeTimer = setTimeout(
      () => this.setData({ showSplash: false, pickedSport: '' }),
      SPLASH_FADE
    )
    // 登录用户（含游客）：登录时间 + 登录位置经纬度写入云端 user 表
    const enterProfile = this._readProfile()
    const recordLogin = (loc) => {
      const login = enterProfile && enterProfile.nickname
        ? cloudSync.userLogin(enterProfile, loc || null).catch(() => null)
        : Promise.resolve(null)
      // 登录文档建立后拉取云端已读游标（跨端已读状态）；本机游标在渲染时已生效，这里只做增量补齐
      login.then((info) => {
        this._syncReadCursorsFromCloud()
        // 同名异地登录：前次登录会话已被强制下线，提示本次登录者
        if (info && info.kicked) {
          wx.showToast({ title: '同名账号已在异地登录，前次登录已下线', icon: 'none', duration: 2500 })
        }
        // 开始周期校验本机会话是否被后续登录强制下线
        if (enterProfile && enterProfile.nickname) this._startKickCheck()
      })
      // 后台无头同步：先检查时间地点戳，需要时再取 POI
      this._backgroundSyncPoiForEntry(loc)
    }
    // POI 后台同步兜底：定位接口若长期不回调，1.2 秒后用当前中心触发一次
    this._poiBgStartedForEntry = false
    // 登录进入地图：取一次最新定位，以当前位置为地图显示中心
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        const loc = { latitude: res.latitude, longitude: res.longitude }
        this.userLocation = loc
        this.meOverride = null
        console.log('[loc][hideSplash] raw=', res.latitude, res.longitude, 'matchCity=', (matchCity(loc) || {}).name, 'startCity=', (this.startCity && this.startCity.name), 'cityName=', this.data.cityName)
        recordLogin(loc)
        // 真实定位在所选城市内（如定位在北京）：默认显示 / 搜索中心用真实定位；
        // 异地定位（城市入口为北京）保持北京中心不变
        if (
          this._pointInSelectedCity(loc) &&
          !this.data.showMenu &&
          !this.data.showForm &&
          !this.data.selected &&
          !this.data.route &&
          !this.data.dragMode &&
          this._centerKey(this._centerPoint() || {}) !== this._centerKey(loc)
        ) {
          this.viewCenter = loc
          this._ignoreRegion()
          this.setData({ mapCenter: loc })
          this._refreshList()
          setTimeout(() => this._syncMarkers(), 80)
        }
      },
      fail: () => {
        recordLogin(null)
        // 定位失败：沿用启动城市中心，不打断进入
      }
    })
    setTimeout(() => {
      if (!this._poiBgStartedForEntry) 
        this._backgroundSyncPoiForEntry(this.userLocation || this._centerPoint())
    }, 1200)
    // 进入主界面：当前登录用户有新留言 → 弹出收到的信息面板
    this._checkInbox()
  },

  /** 后台定位：把当前位置所在城市作为小程序启动的默认城市 */
  _locateStartCity() {
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        const loc = { latitude: res.latitude, longitude: res.longitude }
        this.userLocation = loc
        // 启动城市始终由使用者实时定位决定（不再使用固定城市设置）
        const city = matchCity(loc)
        console.log('[loc][locateStartCity] raw=', res.latitude, res.longitude, 'matchCity=', city ? city.name : null, 'prevStartCity=', (this.startCity && this.startCity.name))
        const prevCityName = String((this.startCity && this.startCity.name) || this.data.cityName || '').trim()
        // 用户手动选过城市（_cityPicked）：定位只更新「登录者自身城市 / 记录定位城市」，
        // 不再覆盖浏览城市与地图中心，避免切城后又被启动定位悄悄拉回旧城市
        if (city) {
          // 登录者自身城市以实时定位为准，不随手动切换城市改变
          this._loginCity = city.name
          // 记录实际定位城市，作为下次启动默认城市（手动选的城市不记录）
          this._saveLocatedCity(city.name)
          if (!this._cityPicked) {
            this.startCity = city
            this._saveCity(city.name)
            // 欢迎页城市显示框：更新为当前位置所在城市（已定位标记）
            this.setData({ splashCity: city.name, splashCityLocated: true, cityName: city.name }, () => {
              this._refreshCityReadOnly()
            })
            this._syncCityWelcomeFromStorage(city.name)
          }
        }
        // 真实定位在所选城市内（如定位在北京）→ 默认显示 / 搜索中心用真实定位；
        // 异地登录且城市入口为北京 → 用北京系统中心坐标，不被真实定位覆盖
        const center = city
          ? { latitude: loc.latitude, longitude: loc.longitude }
          : this._cityCenter()
        if (!this._cityPicked) this.viewCenter = center
        const patch = {
          locating: false,
          locationState: 'ok'
        }
        if (!this._cityPicked) patch.mapCenter = center
        // 欢迎页阶段才把地图比例设为城市级别；进入主界面后比例已由入口 applyTab
        // 按 FIRST_TAB_SCALE 设置，不再被定位回调覆盖，避免比例来回跳变造成闪烁
        if (!this._splashHidden) patch.mapScale = CITY_SCALE
        // 已收录城市显示定位结果；未收录时不显示任何提示
        if (city) patch.splashTip = '已定位到 ' + city.name
        else patch.splashTip = ''
        this.setData(patch)
        // 定位城市与启动时加载数据的城市不一致：清空旧城市缓存并按新城市重新加载 zip / 云端数据
        if (!this._cityPicked && city && prevCityName && prevCityName !== city.name) {
          this._afterCitySwitched()
        }
        // 欢迎页阶段不构建列表 / 标记，避免定位回调触发全量数据构建造成启动卡顿
        if (this._splashHidden) this._refreshList()
      },
      fail: () => {
        console.log('[loc][locateStartCity] fail, startCity=', (this.startCity && this.startCity.name))
        this.setData({
          locating: false,
          locationState: 'fail',
          splashTip: '未获取定位，已使用默认城市 ' + this.startCity.name
        })
      }
    })
  },

  /** 上次实际定位到的城市（下次启动先用它，避免闪一下默认城市；手动选择不记录） */
  _savedCity() {
    try {
      const name = wx.getStorageSync(LOCATED_CITY_KEY)
      if (!name) return null
      return CITIES.find((c) => c.name === name) || null
    } catch (e) {
      return null
    }
  },

  _saveCity(name) {
    try {
      wx.setStorageSync(START_CITY_KEY, name)
    } catch (e) {
      /* 忽略存储失败 */
    }
  },

  _saveLocatedCity(name) {
    try {
      wx.setStorageSync(LOCATED_CITY_KEY, name)
    } catch (e) {
      /* 忽略存储失败 */
    }
  },

  /**
   * 退出（卸载 / 切后台）前：把启动城市缓存复位为本机真实定位城市。
   * 否则下次启动会沿用上一次的城市缓存（例如上次在上海），即使本次已定位到北京，
   * 启动瞬间列表 / 云端数据仍按旧城市（上海）加载，出现「定位是北京却显示上海数据」的串台。
   */
  _resetCityCacheOnExit() {
    // 只把缓存复位为「本机真实定位城市」（由定位坐标反查得到）。
    // 定位失败 / 未识别城市时不动缓存，避免把「当前浏览 / 手动选中的城市」误写成定位城市，
    // 否则下次启动会被误判在异地（如北京登录、浏览上海后退出，再登录被判在上海）。
    let name = ''
    if (
      this.userLocation &&
      this.userLocation.latitude != null &&
      this.userLocation.longitude != null
    ) {
      const m = matchCity(this.userLocation)
      name = m ? m.name : ''
    }
    console.log('[loc][exit] userLocation=', this.userLocation, 'matchCity=', name, 'startCity=', (this.startCity && this.startCity.name), '_loginCity=', this._loginCity)
    if (!name) return
    this._saveCity(name)
    this._saveLocatedCity(name)
  },

  /**
   * 复位为「本机定位城市」：手动选择城市只是临时浏览，退出登录 / 重新进入时都应回到定位城市，
   * 避免「北京登录 → 选上海 → 退出 → 再登录仍是上海」。
   */
  _resetToLocatedCity() {
    const located = this._savedCity() || (this.userLocation ? matchCity(this.userLocation) : null)
    if (!located) return
    const prev = String((this.startCity && this.startCity.name) || this.data.cityName || '').trim()
    console.log('[loc][resetToLocated] located=', located.name, 'prev=', prev, 'startCity=', (this.startCity && this.startCity.name), 'cityName=', this.data.cityName)
    this.startCity = located
    this._loginCity = located.name
    this._cityPicked = false
    this._saveCity(located.name)
    this._saveLocatedCity(located.name)
    this.viewCenter = { latitude: located.latitude, longitude: located.longitude }
    this.setData({
      cityName: located.name,
      splashCity: located.name,
      splashCityLocated: true,
      cityIndex: Math.max(0, CITY_NAMES.indexOf(located.name)),
      mapCenter: { latitude: located.latitude, longitude: located.longitude }
    }, () => this._refreshCityReadOnly())
    if (prev && prev !== located.name) this._afterCitySwitched()
  },

  /* ---------------- 数据 & 标记 ---------------- */

  applyTab(key, opt) {
    const tabs = this._tabsData(this.data.isAdmin)
    const tab = tabs.find((t) => t.key === key) || tabs[0]

    this.selectedVenue = null
    this.routeDest = null
    this._parentDetail = null
    const extra = Object.assign({}, (opt && opt.extra) || {}, {
      activeTab: tab.key,
      activeLabel: tab.label,
      fabLabel: this._fabLabel(tab),
      selected: null,
      showVideo: false,
      mediaIndex: 0,
      route: null,
      polyline: [],
      adminSub: '',
      reviewFocus: null,
      reviewDetail: null,
      reviewDetailMedia: [],
      reviewDetailIndex: 0,
      showReviewUserDetail: false,
      reviewUserDetail: null,
      reviewUserLoading: false
    })
    // 切换分类 tab 时清空搜索框，避免沿用上一个分类的搜索词
    if (tab.key !== this.data.activeTab) extra.listSearchText = ''
    // 通过底部 tab 打开列表页：同一次提交里关闭其他页面（我的 / 表单），
    // 避免先隐藏提示行再显示造成闪烁
    if (opt && opt.showList) {
      extra.showList = true
      extra.showProfile = false
      extra.showForm = false
    }
    // 逻辑状态先行（供 _syncMarkers 判定），视觉状态随列表 / 标记一起提交
    Object.assign(this.data, extra)
    // 免费球场 / 乒乓球馆 tab：确保云端 POI 场馆已加载（已加载则直接返回）
    if (tab.key === 'free' || tab.key === 'training') this._loadTabPoiVenues()
    this._applyList(tab.key, !opt || opt.fit !== false, extra, opt && opt.scale)
  },

  /** 当前选择城市的系统中心坐标（默认北京中心），作为默认显示 / 搜索中心 */
  _cityCenter() {
    const name = String((this.startCity && this.startCity.name) || this.data.cityName || CITY.name).trim()
    const city = CITIES.find((c) => c.name === name) || (this.startCity && this.startCity.name === name ? this.startCity : null)
    const src = city || CITY
    return { latitude: src.latitude, longitude: src.longitude }
  },

  /** 距离计算基准点：地图当前中心（长按选点 / 拖动后）→ 地图显示中心 → 所选城市中心（默认北京） */
  _centerPoint() {
    return this.viewCenter || this.data.mapCenter || this._cityCenter() || this.userLocation
  },

  /** 坐标是否属于当前选择的城市（按最近城市中心 80km 半径判定） */
  _pointInSelectedCity(point) {
    if (!point || point.latitude == null || point.longitude == null) return false
    const selected = String((this.startCity && this.startCity.name) || this.data.cityName || CITY.name).trim()
    const city = matchCity(point)
    return !!city && city.name === selected
  },

  /** 长按地图选点城市校验：不在所选城市时提示「您的城市选择是X，请在X选择位置」并返回 false */
  _checkLongPressCity(point) {
    if (this._pointInSelectedCity(point)) return true
    const cityName = String((this.startCity && this.startCity.name) || this.data.cityName || CITY.name).trim()
    wx.showToast({
      title: '您的城市选择是' + cityName + '，请在' + cityName + '选择位置',
      icon: 'none'
    })
    return false
  },

  /** 地图中心去重 key：约 0.1 米精度，避免同一中心重复刷新 */
  _centerKey(p) {
    const point = p || {}
    return Math.round(Number(point.latitude) * 1e6) + ',' + Math.round(Number(point.longitude) * 1e6)
  },

  /**
   * 地图选点（当前中心）所属城市，未识别返回 null
   * 不回落默认城市，避免把异地场馆当成同城展示
   */
  _resolveCity() {
    const city = matchCity(this._centerPoint())
    return city ? city.name : null
  },

  /** 列表搜索（场馆列表 / 附近搭子列表通用）：实时筛选列表，并把地图定位到第一个匹配项 */
  onListSearchInput(e) {
    const text = String(e.detail && e.detail.value != null ? e.detail.value : '').trim()
    this.setData({ listSearchText: text })
    this._refreshList()
    if (!text) return
    // _fullList 已按搜索词过滤并排序，第一项即第一个匹配项
    const match = (this._fullList || [])[0]
    if (!match) return
    const point = {
      latitude: Number(match.latitude),
      longitude: Number(match.longitude)
    }
    if (!isFinite(point.latitude) || !isFinite(point.longitude)) return
    this._ignoreRegion()
    this.setData({ mapCenter: point })
    if (this.mapCtx && this.mapCtx.moveToLocation) this.mapCtx.moveToLocation(point)
    this._syncMarkers()
  },

  /**
   * 构建列表 + 空态文案，并刷新标记。
   * 附近搭子页：列表由 buddySections 表格渲染、地图只画所选运动类别的搭子，
   * 一次 setData 提交（列表 + 表格 + 标记），不再分批补齐、不再重绘全部场馆地标；
   * 球场 / 场馆页仍按 INITIAL_LOAD + LOAD_STEP 渐进补齐，避免一次性 setData 大量 marker 卡顿。
   */
  _applyList(key, fit, extraPatch, fixedScale) {
    const cityName = this._resolveCity()
    const full = this._buildList(key, cityName)
    const isBuddy = key === 'buddy'
    const fullCount = full.length
    const target = Math.min(fullCount, MAX_LIST_ITEMS)
    // 搭子页一次提交上限内的全部搭子；场馆页首屏只放 INITIAL_LOAD 条
    const first = isBuddy ? full.slice(0, target) : full.slice(0, Math.min(INITIAL_LOAD, target))
    const shown = first.length
    // 数据变更 / 切分类 / 地图移动：取消上一轮补齐，从新数据重新开始
    this._clearLoadTimer()
    this._fullList = full
    // 地址缺失的场馆：异步按坐标取最近 POI，回填后自动刷新列表（搭子页不需要）
    if (!isBuddy) this._ensureListVenueAddresses(first)
    this._loadCursor = first.length
    this._shownCount = shown
    // 附近搭子页展示数 = 实际搭子条数 + 当前运动固定附加数；场馆列表仍用真实总数
    const buddyActual = isBuddy ? full.filter((v) => v && v.category === 'buddy').length : 0
    const displayCount = isBuddy
      ? buddyActual + buddyCountOffset(this._currentSport())
      : fullCount
    const patch = Object.assign({}, extraPatch || {}, {
      // 列表项用轻量副本，详情需要的大字段（图片 / 描述等）由 _fullVenue 按 id 回填
      list: first.map((v) => this._toLightVenue(v)),
      loadedCount: shown,
      loadTarget: target,
      // 顶部标题总数固定为本次匹配总量，不随渐进加载的 list.length 变化
      totalCount: fullCount,
      displayCount,
      loadingMore: !isBuddy && shown < target,
      cityName: cityName || '',
      addLabel: ADD_LABEL[key] || '添加',
    })
    // 附近搭子：表格只提交首屏切片，与列表 / 地图标记合并进同一次 setData，
    // 避免把几千行表格一次性序列化到视图层造成切 tab 卡顿
    if (isBuddy) {
      const t = this._buddyTableCached()
      this._buddySectionsAll = t.sections
      this._buddyTableTotalRows = t.stat.total
      Object.assign(patch, this._buddyTablePatch(BUDDY_TABLE_INITIAL), {
        btSel: {},
        buddyStat: t.stat
      })
    }
    let center = null
    if (fit) {
      center = this._centerPoint()
      const firstVisit = !this._tabVisited[key]
      const max = first.reduce((m, v) => Math.max(m, metersBetween(center, v)), 0)
      patch.mapCenter = { latitude: center.latitude, longitude: center.longitude }
      // 入口统一固定 11；其他 fit 场景仍按首次 / 数据距离计算
      patch.mapScale = fixedScale || (firstVisit
        ? FIRST_TAB_SCALE
        : (first.length ? this._scaleFor(max) : this._scaleFor(FREE_RADIUS)))
      if (firstVisit) this._tabVisited[key] = true
      this._ignoreRegion()
    }
    // 列表、视野、标记合并为同一次 setData：点击菜单当帧即可看到地标
    this._syncMarkers(patch, first)
    if (fit && center && this.mapCtx && !fixedScale) {
      setTimeout(() => {
        this.mapCtx.moveToLocation(center)
        // 原生地图改变视野会重建标记图层：移动后必须整数组重设一次，
        // 否则标记数据虽在 this.data.markers 里，地图上却看不到。
        this._syncMarkers()
      }, 60)
    }
    // 以云端为准：立即发起首次/增量同步（不能延后，否则冷启动看不到云端搭子），
    // 但只有本地数据真的变化才重建视图：refreshBuddies 只要不抛错就返回 true，
    // 无条件刷新会在切页当帧追加一次全量 setData。
    if (isBuddy && typeof cloudSync.refreshBuddies === 'function') {
      // 地图拖动 / 切 tab / 页面刷新会高频走到 _applyList：30 秒内只发起一次云端轮询，
      // 且数据层 pollRemoteChanges 还有统一闸门，避免反复读 sync_flags 刷爆读配额
      const now = Date.now()
      if (now - (this._buddyPollAt || 0) >= 30000) {
        this._buddyPollAt = now
        const snap = table.allVenues()
        this._buddyRefreshGuard = { ref: snap, len: snap.length }
        cloudSync.refreshBuddies()
          .then((ok) => {
            if (!ok) return
            // 云端合并写表后缓存必失效：强制下次表格构造重算，避免 60s 内命中旧空表格
            this._buddyTableCache = null
            if (this.data.activeTab !== 'buddy') return
            const cur = table.allVenues()
            const g = this._buddyRefreshGuard
            // table.allVenues() 带缓存，写操作才会换引用；引用与长度都没变 = 云端没写入本地数据
            if (g && g.ref === cur && g.len === cur.length) return
            this._refreshBuddyView()
          })
          .catch(() => {})
      }
    }
    // 场馆页首屏渲染完成后再分批补齐剩余数据
    if (!isBuddy && shown < target) this._scheduleNextBatch()
  },

  /** 云端搭子同步到达后：重建表格 / 列表 / 标记（不再触发新一轮云端拉取） */
  _refreshBuddyView() {
    const full = this._buildList('buddy', this._resolveCity())
    const target = Math.min(full.length, MAX_LIST_ITEMS)
    const first = full.slice(0, target)
    this._fullList = full
    this._loadCursor = first.length
    this._shownCount = first.length
    const t = this._buddyTableCached()
    this._buddySectionsAll = t.sections
    this._buddyTableTotalRows = t.stat.total
    this._syncMarkers(Object.assign({
      list: first.map((v) => this._toLightVenue(v)),
      loadedCount: first.length,
      loadTarget: target,
      totalCount: full.length,
      displayCount: full.filter((v) => v && v.category === 'buddy').length + buddyCountOffset(this._currentSport()),
      btSel: {},
      buddyStat: t.stat
    }, this._buddyTablePatch(BUDDY_TABLE_INITIAL)), first)
  },

  /**
   * 按"行"截断完整表格数据，返回可提交给视图层的浅拷贝。
   * 完整 sections 只留在 JS 内存（this._buddySectionsAll），不跨线程序列化。
   */
  _buddyTableSlice(sections, limit) {
    const out = []
    let used = 0
    for (let i = 0; i < sections.length && used < limit; i++) {
      const sec = sections[i]
      const groups = []
      let secRows = 0
      for (let j = 0; j < sec.groups.length && used + secRows < limit; j++) {
        const g = sec.groups[j]
        const take = Math.min(g.buddies.length, limit - used - secRows)
        if (take <= 0) break
        // buddies 里的 first / stripe / meetText 已在全量构造时算好，直接切片即可
        groups.push(Object.assign({}, g, { buddies: g.buddies.slice(0, take) }))
        secRows += take
      }
      if (groups.length) out.push(Object.assign({}, sec, { groups }))
      used += secRows
    }
    return out
  },

  /**
   * 表格全量构造结果缓存：反复切换 tab / 搜索时不必每次重算几千条。
   * 失效指纹覆盖数据源引用、运动、城市、搜索词、中心点、隐藏/过期标注数量，
   * 并设 60s 上限兜住"时间推移导致搭子过期"这类无引用变化的场景。
   */
  _buddyTableCached() {
    const tbl = table.allVenues()
    const hiddenCount = Object.keys(this._venueHidden()).length
    const expiredCount = Object.keys(this._venueExpired()).length
    const center = this._centerPoint() || {}
    const query = String(this.data.listSearchText || '').trim().toLowerCase()
    const city = this._resolveCity()
    const c = this._buddyTableCache
    if (c && c.data &&
      c.tbl === tbl && c.cfg === this._sportPoiCfg && c.sport === this._entrySport &&
      c.query === query && c.city === city &&
      c.hiddenCount === hiddenCount && c.expiredCount === expiredCount &&
      c.lat === center.latitude && c.lng === center.longitude &&
      Date.now() - c.at < 60000) return c.data
    const data = this._buddyTableData()
    this._buddyTableCache = {
      data, tbl, cfg: this._sportPoiCfg, sport: this._entrySport, query, city,
      hiddenCount, expiredCount, lat: center.latitude, lng: center.longitude, at: Date.now()
    }
    return data
  },

  /** 生成表格切片相关的 setData 片段（保证一次提交里表格状态与切片一致） */
  _buddyTablePatch(limit) {
    const total = this._buddyTableTotalRows || 0
    const cap = Math.max(0, Math.min(limit || BUDDY_TABLE_INITIAL, total))
    const sections = this._buddySectionsAll || []
    // total 即 stats.shown（已含搜索过滤），等于完整表格行数，无需再遍历一次
    this._buddyTableShown = Math.min(cap, total)
    return {
      buddySections: this._buddyTableSlice(sections, cap),
      buddyTableShown: this._buddyTableShown,
      buddyTableTotal: total,
      buddyTableMore: this._buddyTableShown < total
    }
  },

  /** 附近搭子表格滚动触底 / 点「加载更多」：追加一批行，不整表重算、不重设 markers */
  onBuddyTableMore() {
    if (this.data.activeTab !== 'buddy' || !this.data.buddyTableMore) return
    const now = Date.now()
    // 快速滚动会连续触发 scrolltolower，限一次/120ms 避免同一帧里多次 setData
    if (this._buddyTableMoreAt && now - this._buddyTableMoreAt < 120) return
    this._buddyTableMoreAt = now
    const next = (this._buddyTableShown || 0) + BUDDY_TABLE_STEP
    this.setData(this._buddyTablePatch(next))
  },

  /** 取消尚未完成的渐进加载 */
  _clearLoadTimer() {
    if (this._loadTimer) {
      clearTimeout(this._loadTimer)
      this._loadTimer = null
    }
  },

  /**
   * 「所选运动类别的搭子」的场馆归属范围（只用于筛选，不再渲染场馆地标）：
   * 乒乓球 / 普通入口 → 乒乓球场(free) + 乒乓球馆(training) 两个地方；
   * 其他运动入口 → 只有该运动对应的云端 POI 场馆；
   * 结伴（郊游 / 骑行）与定制关键词入口 → 不按场馆限定，仍按运动 / 关键词匹配。
   */
  _buddyScopeSport() {
    const s = this._currentSport()
    if (isCompanionSport(s) || this._isCustomSport(s)) return ''
    return s
  },

  /** 场馆是否落在当前运动的搭子范围内；indexSize=0 表示场馆数据尚未就绪（此时不按场馆过滤） */
  _buddyVenueAllowed(venue, indexSize) {
    if (!this._buddyScopeSport()) return true
    const size = indexSize === undefined ? this._buddyVenueIndexSize : indexSize
    // 明确知道场馆索引为空（冷启动 / POI 缓存未就绪）时不把全部搭子过滤掉：
    // 先按运动类别显示，等场馆索引到达后自然回到严格范围
    if (size === 0) return true
    if (!venue) return false
    const cfg = this._sportPoiCfg
    // 乒乓球：free / training 两类场馆（含云端 POI）都算
    if (!cfg) return venue.category === 'free' || venue.category === 'training'
    // 其他运动：只认该运动 POI 集合的场馆
    const collection = String(cfg.collection || '').trim()
    const rowCollection = String(venue.poiCollection || '').trim()
    if (!rowCollection) return false
    return !collection || rowCollection === collection
  },

  /**
   * 搭子是否属于当前入口且落在允许的场馆范围。
   * 有场馆概念的运动（乒乓球 / 羽毛球 / 网球 …）严格要求挂在允许的场馆上：
   * 自定位置（无 locId）、关联场馆丢失、挂在其他运动场馆上的搭子一律不显示。
   * 郊游 / 骑行 / 定制关键词没有场馆概念，仍按运动 / 关键词匹配显示自定位置搭子。
   */
  _buddyInBuddyScope(v, venue, indexSize) {
    if (!this._buddyInCurrentSport(v, venue)) return false
    if (!this._buddyScopeSport()) return true
    const locId = v && v.locId ? String(v.locId).trim() : ''
    if (!locId) return false
    return this._buddyVenueAllowed(venue, indexSize)
  },

  /** 场馆 id → 场馆（只用非搭子记录）；按 table.allVenues() 缓存引用失效，避免切 tab 重建全量数组 */
  _buddyVenueIndex() {
    const tbl = table.allVenues()
    const cached = this._buddyVenueIndexCache
    if (cached && cached.tbl === tbl && cached.cfg === this._sportPoiCfg) return cached.map
    const map = {}
    VENUES.concat(tbl).forEach((v) => {
      if (v && v.id && v.category !== 'buddy') map[v.id] = v
    })
    this._buddyVenueIndexSize = Object.keys(map).length
    this._buddyVenueIndexCache = { tbl, cfg: this._sportPoiCfg, map }
    return map
  },

  /**
   * 分批补齐剩余场馆 / 搭子。
   * 列表可按路径追加；原生 map 组件只认完整 markers 数组，按 markers[N] 追加
   * 不会触发地图重绘（表现为「数据已加载但地图没有地标」），必须整数组重设。
   */
  _appendBatchToView(next, more) {
    const listStart = this.data.list.length
    const patch = { loadedCount: this._shownCount, loadingMore: more }
    next.forEach((v, i) => {
      patch['list[' + (listStart + i) + ']'] = this._toLightVenue(v)
    })
    this.setData(patch)
    // 标记层只取前 MAX_MARKERS 条：列表已越过该上限后 markers 不会再变化，
    // 避免后面每一批都整数组重设一次造成切页卡顿
    if (listStart < MAX_MARKERS) this._syncMarkers()
  },

  /** 列表渲染用轻量副本：去掉仅详情使用的大字段，避免 setData 超限导致页面 / 地图渲染失败 */
  _toLightVenue(v) {
    if (!v || typeof v !== 'object') return v
    const out = Object.assign({}, v)
    delete out.media
    delete out.images
    delete out.video
    delete out.videoThumb
    delete out.voice
    delete out.desc
    return out
  },

  /** 列表项为轻量副本，打开详情前按 id 回填完整场馆对象 */
  _fullVenue(v) {
    if (!v || !v.id) return v
    const find = (arr) => (arr || []).find((x) => x && x.id === v.id)
    const hit = find(this._fullList) || find(VENUES) || find(table.allVenues())
    if (!hit) return this._withExpiredOverride(v)
    return this._withExpiredOverride(Object.assign({}, hit, v))
  },

  /** 分批补齐剩余场馆 / 搭子 */
  _scheduleNextBatch() {
    if (this._loadTimer) return
    const full = this._fullList || []
    const target = Math.min(full.length, MAX_LIST_ITEMS)
    if (this._shownCount >= target) {
      this.setData({ loadingMore: false })
      return
    }
    this._loadTimer = setTimeout(() => {
      this._loadTimer = null
      this._shownCount = Math.min(this._shownCount + LOAD_STEP, target)
      const next = full.slice(this._loadCursor, this._loadCursor + LOAD_STEP)
      this._loadCursor += next.length
      this._appendBatchToView(next, this._shownCount < target)
      if (this._shownCount < target) this._scheduleNextBatch()
    }, LOAD_INTERVAL)
  },

  /** 日期 → YYYY-MM-DD */
  _ymd(d) {
    const p = (n) => (n < 10 ? '0' + n : '' + n)
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
  },

  /**
   * 附近搭子表格：三个月内的有效搭子按约定日期分组（日期由近到远）
   * 同一天内按场地分组（到当前位置距离由近到远），组内按约定时间先后排列
   */
  /** 附近搭子搜索匹配：昵称 / 约定地点 / 简介 / 备注 / 约定时间 / 关联场馆名称地址 */
  _buddyMatchesQuery(v, query, venue) {
    const q = String(query || '').trim().toLowerCase()
    if (!q) return true
    if (!v) return false
    const meetText = v.meetTs ? table.formatTime(v.meetTs) : v.meetAt || ''
    return [
      v.name,
      v.address,
      v.addressText,
      v.subtitle,
      v.desc,
      v.remark,
      v.keyword,
      v.sport,
      meetText,
      venue && venue.name,
      venue && venue.address
    ].some((field) => String(field || '').toLowerCase().indexOf(q) >= 0)
  },

  /** 只重建附近搭子表格（云端同步 / 搜索等单处刷新入口），同样只提交首屏切片 */
  _buildBuddyTable() {
    const t = this._buddyTableCached()
    this._buddySectionsAll = t.sections
    this._buddyTableTotalRows = t.stat.total
    this.setData(Object.assign({ btSel: {}, buddyStat: t.stat }, this._buddyTablePatch(BUDDY_TABLE_INITIAL)))
  },

  /** 构造附近搭子表格数据（纯计算，不 setData，便于与列表 / 标记合并为一次提交） */
  _buddyTableData() {
    const center = this._centerPoint()
    const now = Date.now()
    const query = String(this.data.listSearchText || '').trim().toLowerCase()
    // 登录昵称：与搭子昵称一致 → 该条为自己的搭子（昵称栏显示「我」+ 红色「撤销」）
    const profile = this._readProfile()
    const nick = profile && profile.nickname ? String(profile.nickname).trim() : ''
    // 只展示三个月内（含今天）的搭子
    const limitD = new Date(now)
    limitD.setMonth(limitD.getMonth() + 3)
    const limit = limitD.getTime()
    const pad2 = (n) => (n < 10 ? '0' + n : '' + n)
    const all = VENUES.concat(table.allVenues())
    // 有效场馆集合：搭子关联的场馆记录丢失（不在本地列表）→ 该条搭子等同无效记录
    // （本地已同步场馆被标记历史 / 物理删除后即从列表移除，故"找不到"涵盖两种情况；
    //   内置场地 id 非 u- 前缀，始终有效；自定义选点无 locId 已由 _buddyInBuddyScope 排除）
    // id → 场馆：复用带缓存的索引，避免每次重建全量数组 / 对每条搭子做 all.find() 的 O(n²) 扫描
    const venueById = this._buddyVenueIndex()
    const locValid = (locId) => {
      // 场馆索引为空时不做「关联场馆丢失」判定，避免冷启动把所有搭子判为无效
      if (!this._buddyVenueIndexSize) return true
      if (!locId || String(locId).indexOf('u-') !== 0) return true
      return !!venueById[locId]
    }
    const sections = []
    const dateMap = {}
    // 排除原因统计（表格无数据时打日志，便于定位是云端没拉到还是被过滤）
    const stats = {
      buddy: 0, sport: 0, noLoc: 0, scope: 0, expired: 0,
      otherCity: 0, badTime: 0, lostVenue: 0, shown: 0
    }
    all.forEach((raw) => {
      if (!raw || raw.category !== 'buddy') return
      const v = this._withExpiredOverride(raw)
      stats.buddy++
      // 只展示当前入口运动类别、且落在允许场馆范围的搭子（历史无分类记录按乒乓球处理）
      const locId = v && v.locId ? String(v.locId).trim() : ''
      const scopeVenue = locId ? venueById[locId] : null
      if (!this._buddyInBuddyScope(v, scopeVenue, this._buddyVenueIndexSize)) {
        if (!this._buddyInCurrentSport(v, scopeVenue)) stats.sport++
        else if (this._buddyScopeSport() && !locId) stats.noLoc++
        else stats.scope++
        return
      }
      // 关联场馆丢失 / 已被标记历史 → 搭子等同无效记录，不显示
      if (!locValid(v.locId)) {
        stats.lostVenue++
        return
      }
      // 只统计仍有效（未过期）的搭子
      if (v.expireAt && v.expireAt < now) {
        stats.expired++
        return
      }
      // 约定地点在登录者同城才显示（v.city 为空视为默认城市）
      if (!this._sameCityBuddy(v)) {
        stats.otherCity++
        return
      }
      const ts = Number(v.meetTs) || 0
      if (!ts || ts > limit) {
        stats.badTime++
        return
      }
      // 有关联场地（locId）→ 归入该场地；否则按自定位置坐标归组
      const venue = v.locId ? venueById[v.locId] || null : null
      // 搜索框实时筛选搭子表格（与场馆列表搜索逻辑一致）
      if (query && !this._buddyMatchesQuery(v, query, venue)) return
      stats.shown++
      // 按约定日期分组
      const dateKey = this._ymd(new Date(ts))
      let sec = dateMap[dateKey]
      if (!sec) {
        sec = {
          key: dateKey,
          dateText: this._meetTexts(dateKey, '00:00').date,
          groups: [],
          map: {}
        }
        dateMap[dateKey] = sec
        sections.push(sec)
      }
      const gKey = venue
        ? venue.id
        : 'addr-' + Math.round((v.latitude || 0) * 1000) + ',' + Math.round((v.longitude || 0) * 1000)
      let g = sec.map[gKey]
      if (!g) {
        const d = Math.round(metersBetween(center, venue || v))
        g = {
          key: gKey,
          // 关联场地的记录 id（点场地名称打开该场地详情）；自定位置为空
          venueId: venue ? venue.id : '',
          name: venue ? venue.name : v.address || '自定位置',
          distance: d,
          distanceText: this._formatDistance(d),
          // 表格填充色：免费球场 → 绿；运动场馆 → 粉红；自定位置 → 浅紫
          tone: venue ? (venue.category === 'training' ? 'training' : 'free') : 'custom',
          buddies: []
        }
        sec.map[gKey] = g
        sec.groups.push(g)
      }
      const t = new Date(ts)
      const mine = !!nick && String(v.name || '').trim() === nick
      g.buddies.push({
        id: v.id,
        // 自己的搭子昵称栏显示「我」
        name: mine ? '我' : v.name,
        mine,
        meetText: pad2(t.getHours()) + ':' + pad2(t.getMinutes()),
        meetTs: ts,
        first: false
      })
    })
    // 日期由近到远；同一天内场地按距离由近到远，组内按时间先后。
    // 排序、条纹、统计合并为一趟遍历，避免对几千行表格再全量扫一遍
    sections.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    const todayKey = this._ymd(new Date(now))
    let rowIndex = 0
    let venueCount = 0
    let mineCount = 0
    let todayCount = 0
    sections.forEach((sec) => {
      sec.groups.sort((a, b) => a.distance - b.distance)
      venueCount += sec.groups.length
      if (sec.key === todayKey) todayCount += sec.groups.reduce((n, g) => n + g.buddies.length, 0)
      sec.groups.forEach((g) => {
        g.buddies.sort((a, b) => a.meetTs - b.meetTs)
        if (g.buddies.length) g.buddies[0].first = true
        g.buddies.forEach((buddy) => {
          buddy.stripe = rowIndex % 2 === 0
          if (buddy.mine) mineCount++
          rowIndex++
        })
      })
      delete sec.map
    })
    return {
      sections,
      stat: {
        total: stats.shown,
        raw: stats.buddy,
        dates: sections.length,
        venues: venueCount,
        mine: mineCount,
        today: todayCount,
        expired: stats.expired,
        otherCity: stats.otherCity,
        badTime: stats.badTime,
        lostVenue: stats.lostVenue,
        sport: stats.sport,
        noLoc: stats.noLoc,
        scope: stats.scope,
        venueIndex: this._buddyVenueIndexSize || 0
      }
    }
  },

  /** 附近搭子表格：点场地名称打开该场地详情页，并把地图移动该地点 */
  onBtVenueTap(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    const venue =
      VENUES.concat(table.allVenues()).find((v) => v.id === id) ||
      this.data.list.find((v) => v.id === id)
    if (!venue) return
    this.openDetail(venue)
  },

  /** 管理列表双击检测：600ms 内两次点击同一项 → 执行回调（打开详情页） */
  _adminDblTap(key, fn) {
    const now = Date.now()
    const last = this._adminLastTap
    if (last && last.key === key && now - last.time < 600) {
      this._adminLastTap = null
      fn()
      return
    }
    this._adminLastTap = { key: key, time: now }
  },

  /** 搭子管理页：双击搭子昵称 → 打开该搭子详情页 */
  onBtBuddyNameTap(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    this._adminDblTap('btbuddy-' + id, () => {
      const v = table.allVenues().find((x) => x.id === id)
      if (v) this.openDetail(v)
    })
  },

  /** 球场 / 场馆管理页：双击场地名称 → 打开该场地详情页 */
  onAdminVenueNameTap(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    this._adminDblTap('admven-' + id, () => {
      const v = VENUES.concat(table.allVenues()).find((x) => x.id === id)
      if (v) this.openDetail(v)
    })
  },

  /** 附近搭子表格：管理员勾选 / 取消勾选一条搭子 */
  onBtCheck(e) {
    if (!this.data.isAdmin) return
    const id = e.currentTarget.dataset.id
    if (!id) return
    const sel = Object.assign({}, this.data.btSel)
    if (sel[id]) delete sel[id]
    else sel[id] = true
    this.setData({ btSel: sel })
  },

  /** 附近搭子表格：点表头「删除」删除勾选的搭子（先弹确认模态窗） */
  onBtDeleteChecked() {
    if (!this.data.isAdmin) return
    if (!this._guardAdminCity()) return
    const sel = this.data.btSel || {}
    const ids = Object.keys(sel)
    if (!ids.length) {
      wx.showToast({ title: '请先勾选要删除的搭子', icon: 'none' })
      return
    }
    wx.showModal({
      title: '批量删除',
      content: '将删除勾选的 ' + ids.length + ' 条搭子记录',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        let removed = 0
        ids.forEach((id) => {
          const v =
            table.allVenues().find((x) => x.id === id) ||
            VENUES.find((x) => x.id === id)
          if (v && this._adminCityMatch(this._recordCity(v))) {
            // 管理员删除：本地移除 + 云端标记历史（含关联留言，不硬删除）
            this._adminRemoveVenue(v, true)
            removed++
          }
        })
        this.setData({ btSel: {} })
        this._refreshList()
        this._syncMarkers()
        wx.showToast({ title: '已删除 ' + removed + ' 条搭子', icon: 'none' })
      }
    })
  },

  /** 附近搭子表格：自己的搭子点「不找了」删除前弹窗确认，再删除这一条记录 */
  onBtRemoveMine(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    const venue = table.allVenues().find((x) => x.id === id) || VENUES.find((x) => x.id === id)
    if (!venue) return
    wx.showModal({
      title: '撤销搭子信息？',
      content: '确定删除「' + (venue.name || '') + '」这条搭子信息吗？删除后不可恢复。',
      confirmText: '撤销',
      confirmColor: '#dc2626',
      cancelText: '再想想',
      success: (res) => {
        if (!res.confirm) return
        if (table.removeById('buddy', id)) {
          // 删除搭子信息：与其关联的留言随之删除；云端记录一并删除
          this._deleteMsgsByBuddy(id)
          cloudSync.markRecordInvalid(id, 'buddy')
          cloudSync.syncAll().catch(() => {})
          this._refreshList()
          this._syncMarkers()
          wx.showToast({ title: '已删除搭子', icon: 'none' })
        }
      }
    })
  },

  /** 附近搭子表格：点「详细信息」打开该搭子的详情页 */
  onBtDetail(e) {
    const id = e.currentTarget.dataset.id
    const venue =
      this.data.list.find((v) => v.id === id) ||
      VENUES.concat(table.allVenues()).find((v) => v.id === id)
    if (venue) this.openDetail(venue)
  },

  /** 场地所属城市：优先 city 字段；云端批量导入无 city 时按坐标匹配最近收录城市 */
  _venueCity(v) {
    if (!v) return ''
    if (v.city !== undefined && v.city !== null && String(v.city).trim()) return v.city
    if (v.latitude && v.longitude) {
      const m = matchCity({ latitude: Number(v.latitude), longitude: Number(v.longitude) })
      if (m) return m.name
    }
    return v.city === undefined ? CITY.name : ''
  },

  /** 场馆列表地址：原始地址缺失时优先使用已反查到的 POI 地址 */
  _venueAddressForDisplay(v) {
    if (!v || !v.id) return ''
    if (this._venueAddressLocked[v.id] && this._venueAddressCache[v.id]) {
      return this._venueAddressCache[v.id]
    }
    const raw = String(v.address || '').trim()
    if (!this._isVenueAddressMissing(raw)) {
      // 已观察到有效地址：锁定，后续不允许再回退为空 / 占位文案
      this._venueAddressLocked[v.id] = true
      this._venueAddressCache[v.id] = raw
      return raw
    }
    return String(this._venueAddressCache[v.id] || '').trim()
  },

  /** 地址从无到有：先锁定本地值；deferCloud=true 时云端写入不阻塞页面返回 */
  async _persistVenueAddress(venue, address, deferCloud) {
    if (!venue || !venue.id) return false
    const text = String(address || '').trim()
    if (this._isVenueAddressMissing(text)) return false
    const id = venue.id
    // 一旦有值就不允许回退为占位文案
    this._venueAddressLocked[id] = true
    this._venueAddressCache[id] = text
    if (String(id).indexOf('u-') === 0) {
      table.updateById(venue.category, id, { address: text })
    }
    if (this._venueAddressSynced[id]) return true
    this._venueAddressSynced[id] = true

    const push = async () => {
      const res = await cloudSync.updateVenueAddress(id, venue.category, text)
      if (!res || !res.ok) {
        delete this._venueAddressSynced[id]
        return false
      }
      if (this.selectedVenue && this.selectedVenue.id === id) {
        this.selectedVenue.address = text
        this.setData({ 'selected.addressText': text })
      }
      if (this.data.form && this.data.form.supplementVenueId === id) {
        const split = this._splitVenueAddressForForm({ address: text })
        this.setData({
          'form.locationText': split.locationText,
          'form.address': split.address
        })
      }
      this._refreshList()
      return true
    }

    if (deferCloud) {
      Promise.resolve().then(push).catch(() => {
        delete this._venueAddressSynced[id]
        cloudSync.markDirty()
      })
      return true
    }
    return push()
  },

  /** 场馆列表地址缺失时按坐标反查最近 POI，回填后刷新列表 */
  async _ensureListVenueAddresses(list) {
    if (!Array.isArray(list) || !list.length) return
    const targets = []
    list.forEach((v) => {
      if (!v || v.category === 'buddy' || !v.id) return
      if (this._venueAddressForDisplay(v)) return
      if (this._venueAddressPending[v.id] || this._venueAddressCache[v.id] != null) return
      targets.push(v)
    })
    if (!targets.length) return
    targets.forEach((v) => {
      this._venueAddressPending[v.id] = true
    })
    for (let i = 0; i < targets.length; i += 10) {
      await Promise.all(
        targets.slice(i, i + 10).map(
          (v) =>
            new Promise((resolve) => {
              this._landmarkText(
                { latitude: v.latitude, longitude: v.longitude },
                (text) => {
                  const address = String(text || '').trim()
                  this._venueAddressCache[v.id] = address
                  const done = () => {
                    delete this._venueAddressPending[v.id]
                    resolve()
                  }
                  this._persistVenueAddress(v, address).then(done, done)
                }
              )
            })
        )
      )
    }
    this._refreshList()
    this._syncMarkers()
  },

  /** 距离文案：100 米以内显示米数，其余统一用 km */
  _formatDistance(m) {
    if (m == null || !isFinite(m)) return ''
    if (m < 100) return Math.round(m) + 'm'
    return (m / 1000).toFixed(1) + 'km'
  },

  /**
   * 按分类构建列表：
   * 免费球场 / 运动场馆 / 附近搭子 → 均只显示与地图选点同城的数据
   * 按距离由近到远排序
   */
  _buildList(key, cityName) {
    // 距离基准点：球场 / 场馆列表用地地图选点（无选点用地地图中心点）；
    // 搭子列表同样跟随地图显示中心（拖动地图后按新中心重排）
    const center =
      key === 'buddy'
        ? this._centerPoint()
        : (this.data.pickPoint && this.data.pickPoint.latitude
            ? this.data.pickPoint
            : this._centerPoint())
    const city = cityName || ''
    const moves = this._venueMoves()
    const hidden = this._venueHidden()
    // 与详情页统一：已审核的场馆资料覆盖地址优先于原始记录
    const detailAddresses = key === 'buddy' ? null : venueInfo.detailAddressMap()
    // 本机登录昵称：搭子列表置顶「我找搭子」；球场/场馆列表判断标注者是否本人
    const profile = this._readProfile()
    const nick = profile && profile.nickname ? String(profile.nickname).trim() : ''
    // 球场 / 场馆：每个场地关联的搭子数量（按 locId 统计，过期不计）
    const buddyCounts = key === 'buddy' ? null : this._buddyCountMap()
    // 搭子：接收到的信息数量（有效留言按 buddyId 关联）；
    // 有登录者发送的信息 → 数字 logo 闪烁提示
    let msgMap = null
    if (key === 'buddy') {
      const nowMs = Date.now()
      msgMap = {}
      this._readMsgs().forEach((m) => {
        if (!m || !m.buddyId) return
        if (m.expireAt && m.expireAt <= nowMs) return // 过期留言不计
        const e = msgMap[m.buddyId] || (msgMap[m.buddyId] = { count: 0, mine: false })
        e.count++
        if (nick && m.fromNick === nick) e.mine = true
      })
    }
    // 非乒乓运动入口：运动场馆 tab 只展示当前关键词对应的云端 POI 数据
    const allForList = (this._sportPoiCfg && key === 'training')
      ? (this._sportPoiVenues || [])
      : VENUES.concat(table.allVenues())
    // 搭子搜索：关联场馆名称 / 地址也参与匹配（与附近搭子表格搜索保持一致）
    const buddyVenueMap = {}
    if (key === 'buddy') {
      allForList.forEach((v) => {
        if (v && v.category !== 'buddy') buddyVenueMap[v.id] = v
      })
    }
    const freeTargetId = 'imp-free-39.714420%2C116.066823'
    if (key === 'free' && !this._freeTargetDiagDone) {
      this._freeTargetDiagDone = true
      const hit = allForList.find((v) => v.id === freeTargetId)
      const raw = table.rows('free').find((r) => r.id === freeTargetId)
    }
    if (key === 'training' && !this._trainingDiagDone) {
      this._trainingDiagDone = true
      const train = allForList.filter((v) => v.category === 'training')
      const visibleCity = train.filter((v) =>
        !hidden[v.id] && (city !== '' ? this._venueCity(v) === city : this._venueCity(v) === '')
      ).length
    }
    return allForList
      .filter((v) => v.category === key)
      .filter((v) => key !== 'buddy' || this._buddyInBuddyScope(v, v.locId ? buddyVenueMap[v.locId] : null, Object.keys(buddyVenueMap).length)) // 只取所选运动类别、且落在允许场馆范围的搭子
      .filter((v) => !hidden[v.id]) // 已取消的搭子不再显示
      .filter((v) => {
        // 云端 POI 场地（运动卡片 / 免费球场 / 乒乓球馆）：不受地图中心所在城市过滤
        if (v.source === 'tencent_poi') {
          if (this._sportPoiCfg && key === 'training') {
            const collection = String(this._sportPoiCfg.collection || '').trim()
            const rowCollection = String(v.poiCollection || '').trim()
            return !collection || !rowCollection || rowCollection === collection
          }
          // 免费球场 / 乒乓球馆 tab：POI 按当前城市加载，地图中心未匹配到已收录城市时也保留展示
          return city === '' || this._venueCity(v) === city
        }
        const vCity = this._venueCity(v)
        // 已收录城市：只显示同城；未收录城市：只显示在该区域添加的记录
        return city !== '' ? vCity === city : vCity === ''
      })
      .map((v) => {
        // 内置示例数据被拖动过：应用 storage 里的位置覆盖
        let base = moves[v.id] ? Object.assign({}, v, moves[v.id]) : v
        // 详情页已审核覆盖的地址同步到列表，避免两处显示不一致
        if (detailAddresses && Object.prototype.hasOwnProperty.call(detailAddresses, v.id)) {
          base = Object.assign({}, base, { address: detailAddresses[v.id] })
        }
        // 被标注过期的搭子：过期时间覆盖为标注时间
        base = this._withExpiredOverride(base)
        const d = metersBetween(center, base)
        // 静态搭子不视为当前用户发布，避免出现「我找搭子 / 撤销」等云端记录操作
        const mine = !base.fromHot && !!nick && String(base.name || '').trim() === nick
        // 球场 / 场馆：备注「昵称添加于时间」中「添加于」之前的昵称与登录昵称一致
        // → 「我添加于 + 时间」；否则原样显示
        let remark = String(base.subtitle || '').trim()
        // 批量导入只是数据来源标记，不在场馆列表信息行展示
        if (key !== 'buddy' && remark === '批量导入') remark = ''
        const sepIdx = remark.indexOf('添加于')
        const remarkOwner = sepIdx >= 0 ? remark.slice(0, sepIdx).trim() : ''
        const remarkMine = key !== 'buddy' && !!nick && !!remarkOwner && remarkOwner === nick
        if (remarkMine) remark = '我' + remark.slice(sepIdx)
        // 球场 / 场馆：原始地址缺失时用按坐标反查到的 POI 地址显示
        const addressText =
          key === 'buddy' ? String(base.address || '').trim() : this._venueAddressForDisplay(base)
        return Object.assign({}, base, {
          address: key === 'buddy' ? base.address : addressText || '暂无地址',
          addressText,
          distance: d,
          distanceText: this._formatDistance(d),
          initial: base.name[0],
          mine,
          remarkMine,
          // 该场地关联的搭子数量（球场 / 场馆行标题后显示「N个搭子」）
          buddyCount: buddyCounts ? buddyCounts[base.id] || 0 : 0,
          // 搭子：接收到的信息数量（数字 logo）；含登录者发送的信息 → 闪烁
          msgCount: msgMap ? (msgMap[base.id] ? msgMap[base.id].count : 0) : 0,
          msgMine: msgMap ? !!(msgMap[base.id] && msgMap[base.id].mine) : false,
          // 第三行备注内容（匹配时昵称替换为「我」）
          remark,
          // 当前登录昵称（列表展示备用）
          loginNick: nick || '游客',
          // 自己的搭子在列表中显示为「我找搭子」，不显示昵称；简介行显示搭子的约定位置
          displayName: mine ? '我找搭子' : base.name,
          // subtitle: mine
          //   ? (base.address && base.address !== '未填写地址' ? base.address : '未设置约定位置')
          //   : base.subtitle
          subtitle: base.subtitle||''
        })
      })
      // 搭子：已过期（含被标注过期）的不再展示在地图 / 列表数据中
      .filter((v) => key !== 'buddy' || !v.expireAt || v.expireAt > Date.now())
      .filter((v) => {
        const query = String(this.data.listSearchText || '').trim().toLowerCase()
        if (!query) return true
        if (key === 'buddy') {
          return this._buddyMatchesQuery(v, query, v.locId ? buddyVenueMap[v.locId] : null)
        }
        return [v.name, v.displayName, v.addressText, v.address, v.desc, v.remark]
          .some((field) => String(field || '').toLowerCase().indexOf(query) >= 0)
      })
      // 排序：自己的搭子第一；球场/场馆备注匹配（我）的排前；组内按距离由近到远
      .sort(
        (a, b) =>
          (b.mine ? 1 : 0) - (a.mine ? 1 : 0) ||
          (b.remarkMine ? 1 : 0) - (a.remarkMine ? 1 : 0) ||
          a.distance - b.distance
      )
  },

  /** 只按新中心点刷新列表与标记，不移动地图 */
  _refreshList() {
    this._applyList(this.data.activeTab)
  },

  /** 根据离中心点最远的点选择地图比例 */
  _scaleFor(meters) {
    if (meters <= 300) return 16
    if (meters <= 700) return 15
    if (meters <= 1500) return 14
    if (meters <= 3000) return 13
    if (meters <= 7000) return 12
    if (meters <= 15000) return 11
    if (meters <= 30000) return 10
    return 9
  },

  /** 程序触发的视野变化，短时间内忽略 regionchange，避免反复重算 */
  _ignoreRegion() {
    this._ignoreRegionUntil = Date.now() + 1200
  },

  /**
   * 选中球场 / 场馆或地图选点后：地图快速居中到该点并放到指定显示比例。
   * 原生地图改变视野会重建标记图层，移动后需整数组重设一次。
   */
  _focusOnPoint(point, scale, onScale) {
    if (!point || point.latitude == null || point.longitude == null) return
    const target = { latitude: Number(point.latitude), longitude: Number(point.longitude) }
    if (!target.latitude || !target.longitude) return
    const targetScale = Number(scale) || DETAIL_SCALE
    const token = (this._focusToken || 0) + 1
    this._focusToken = token
    const alive = () => token === this._focusToken
    this._ignoreRegion()
    // 连续聚焦时只保留最后一次的异步回读，避免旧回调把比例写成 11
    const reportScale = () => {
      if (typeof onScale !== 'function' || !alive()) return
      if (!this.mapCtx || typeof this.mapCtx.getScale !== 'function') {
        onScale(targetScale)
        return
      }
      setTimeout(() => {
        if (!alive()) return
        this.mapCtx.getScale({
          success: (res) => {
            if (!alive()) return
            const actual = res && res.scale != null ? res.scale : targetScale
            onScale(actual)
          },
          fail: () => {
            if (alive()) onScale(targetScale)
          }
        })
      }, 60)
    }
    const apply = () => {
      if (!alive()) return
      this.setData({
        mapCenter: target,
        mapScale: targetScale
      })
      this._syncMarkers()
      reportScale()
    }
    // data.mapScale 可能与地图组件的实际比例不同（如选点地图返回后），
    // 先把 data 对齐到当前实际比例，再写入目标比例，保证地图组件重新应用。
    if (!this.mapCtx || typeof this.mapCtx.getScale !== 'function') {
      apply()
      return
    }
    this.mapCtx.getScale({
      success: (res) => {
        if (!alive()) return
        const current = res && res.scale
        // 只有当 data.mapScale 已经等于目标比例、而地图实际比例与目标不同时才需要
        // 「先对齐再写目标」来强制重绘；其余情况直接写目标，避免多一次缩放，
        // 让地图在聚焦时出现 logo「先大后小又变大」的闪烁。
        const dataScale = Number(this.data.mapScale)
        const needRealign =
          current != null &&
          Math.abs(current - targetScale) > 0.01 &&
          Math.abs(dataScale - targetScale) < 0.01
        if (needRealign) {
          this.setData({ mapScale: current }, apply)
          return
        }
        apply()
      },
      fail: () => {
        if (alive()) apply()
      }
    })
  },

  /** 标记图标：收费（红）/ 免费（绿）/ 搭子人物（男蓝 / 女粉 / 未知黑），其余按分类 */
  _markerIcon(v) {
    if (v.category === 'buddy') {
      if (v.gender === 'male') return ICON.buddyMale
      if (v.gender === 'female') return ICON.buddyFemale
      return ICON.buddy
    }
    if (v.price === 'paid') return ICON.paid
    if (v.price === 'free') return ICON.free
    return ICON[v.category] || ICON.free
  },

  /**
   * 「附近搭子」焦点模式的地图标注：只画所选运动类别的搭子，不再渲染任何场馆地标。
   * 同一场馆（无场馆限定模式下还有同一自定位置）的搭子合成一个「搭子数量 logo」，
   * 避免同坐标 marker 重叠、也避免为每个场馆都提交一次地标；
   * 点击时由 _buddyMarkerGroups 还原该组搭子。
   */
  _appendBuddyMarkers(markers, listOverride) {
    const list = listOverride || this.data.list || []
    const now = Date.now()
    const venueById = this._buddyVenueIndex()
    const groups = []
    const groupMap = {}
    list.forEach((v) => {
      if (!v || v.category !== 'buddy') return
      if (v.expireAt && v.expireAt < now) return
      const locId = v.locId ? String(v.locId).trim() : ''
      const venue = locId ? venueById[locId] : null
      const lat = Number(venue && venue.latitude != null ? venue.latitude : v.latitude)
      const lng = Number(venue && venue.longitude != null ? venue.longitude : v.longitude)
      if (!isFinite(lat) || !isFinite(lng)) return
      // 挂在场馆上的搭子用场馆坐标分组；自定位置按约 100 米精度分组
      const key = locId ? 'v:' + locId : 'p:' + Math.round(lat * 1000) + ',' + Math.round(lng * 1000)
      let g = groupMap[key]
      if (!g) {
        g = { key, latitude: lat, longitude: lng, buddies: [] }
        groupMap[key] = g
        groups.push(g)
      }
      g.buddies.push(v)
    })
    this._buddyMarkerGroups = groups.slice(0, MAX_MARKERS)
    this._buddyMarkerGroups.forEach((g, i) => {
      const count = g.buddies.length
      const marker = {
        id: BUDDY_MARKER_BASE + i,
        latitude: g.latitude,
        longitude: g.longitude,
        iconPath: count > 1 ? ICON.buddy : this._markerIcon(g.buddies[0]),
        width: 30,
        height: 30,
        anchor: { x: 0.5, y: 1 },
        alpha: 1,
        zIndex: 12
      }
      if (count > 1) {
        marker.label = {
          content: String(count),
          color: '#ffffff',
          bgColor: '#ec4899',
          borderRadius: 10,
          padding: 4,
          fontSize: 11,
          anchorX: -8,
          anchorY: -36
        }
      }
      markers.push(marker)
    })
  },

  /**
   * 重建 markers（含路线的起点/终点标记）。
   * basePatch / listOverride：菜单点击时把列表、视野和标记合并为同一次 setData，
   * 保证点击当帧就出地标，而不是分多次提交造成延迟。
   */
  _syncMarkers(basePatch, listOverride) {
    const list = listOverride || this.data.list
    const selId = this.selectedVenue && this.selectedVenue.id
    const hasPanel = !!(this.data.selected || this.data.route)
    const companion = isCompanionSport(this._entrySport)
    const markers = []
    // 详情页打开时选中的地标 id（用于 logo 渐隐渐现动画）
    let selectedMarkerId = null
    // 当前位置图标（启动定位成功后显示；长按选点后移动到点按位置）
    const meAt = this.meOverride || this.userLocation
    if (meAt) {
      markers.push({
        id: ME_MARKER_ID,
        latitude: meAt.latitude,
        longitude: meAt.longitude,
        iconPath: ICON.me,
        width: 36,
        height: 36,
        anchor: { x: 0.5, y: 0.5 },
        zIndex: 95
      })
    }
    // 菜单「附近搭子」获取焦点：只标注所选运动类别的搭子（按场馆 / 位置聚合成数量 logo）；
    // 其余分类按列表逐条标注地标
    const buddyOverview =
      this.data.activeTab === 'buddy' &&
      !this.data.showForm &&
      !this.data.showMenu &&
      !this.data.showProfile &&
      !this.data.pickMode &&
      !this.data.dragMode &&
      !this.data.selected &&
      !this.data.route
    if (!buddyOverview) {
      const renderList = (companion ? list.filter((v) => v && v.category === 'buddy') : list).slice(0, MAX_MARKERS)
      renderList.forEach((v, i) => {
        const sel = !!selId && v.id === selId
        if (sel) selectedMarkerId = i + 1
        const dragging = this.data.dragMode && i + 1 === this._dragMarkerId
        markers.push({
          id: i + 1,
          latitude: v.latitude,
          longitude: v.longitude,
          iconPath: this._markerIcon(v),
          width: dragging ? 46 : sel ? 42 : 30,
          height: dragging ? 46 : sel ? 42 : 30,
          anchor: { x: 0.5, y: 1 },
          alpha: this.data.dragMode ? (dragging ? 1 : 0.3) : hasPanel && !sel ? 0.8 : 1,
          zIndex: dragging ? 120 : sel ? 100 : 10
        })
      })
    } else {
      // 附近搭子概览：不再渲染所有场馆 logo，只渲染所选运动类别的搭子
      this._appendBuddyMarkers(markers, list)
    }
    // 添加表单打开期间：在选点位置显示对应分类的 logo（搭子为男/女/神秘人物图标）
    if (this.data.showForm && this.data.form && this.data.form.latitude) {
      markers.push({
        id: FORM_MARKER_ID,
        latitude: Number(this.data.form.latitude),
        longitude: Number(this.data.form.longitude),
        iconPath: this._markerIcon(this.data.form),
        width: 42,
        height: 42,
        anchor: { x: 0.5, y: 1 },
        zIndex: 102
      })
    }
    // 管理员数据审核：点击列表项后在地图上显示该场馆的定位 logo
    const reviewAt = this.data.reviewFocus
    if (reviewAt && reviewAt.latitude && reviewAt.longitude) {
      markers.push({
        id: REVIEW_MARKER_ID,
        latitude: Number(reviewAt.latitude),
        longitude: Number(reviewAt.longitude),
        iconPath: reviewAt.iconPath || ICON.point,
        width: 46,
        height: 46,
        anchor: { x: 0.5, y: 1 },
        alpha: 1,
        zIndex: 105
      })
    }
    // 选点位置：下拉菜单打开时用 menuPoint，选点模式单击后用 pickPoint
    const pickAt =
      (this.data.showMenu && this.data.menuPoint) ||
      (this.data.pickMode && this.data.pickPoint) ||
      null
    if (pickAt) {
      markers.push({
        id: PICK_MARKER_ID,
        latitude: pickAt.latitude,
        longitude: pickAt.longitude,
        iconPath: ICON.point,
        width: 40,
        height: 40,
        anchor: { x: 0.5, y: 1 },
        zIndex: 102
      })
    }
    if (this.routeDest) {
      if (this.routeStart) {
        markers.push({
          id: START_MARKER_ID,
          latitude: this.routeStart.latitude,
          longitude: this.routeStart.longitude,
          iconPath: ICON.start,
          width: 26,
          height: 26,
          anchor: { x: 0.5, y: 0.5 },
          zIndex: 98
        })
      }
      markers.push({
        id: DEST_MARKER_ID,
        latitude: this.routeDest.latitude,
        longitude: this.routeDest.longitude,
        iconPath: ICON.point,
        width: 40,
        height: 40,
        anchor: { x: 0.5, y: 1 },
        zIndex: 101
      })
    }
    this._selectedMarkerId = selectedMarkerId
    this.setData(Object.assign({}, basePatch || {}, { markers }))
    this._syncLogoPulse(markers)
  },

  /** 选中地标（详情页中间固定显示的 logo）渐隐渐现：有选中地标时启动，失去选中时停止 */
  _syncLogoPulse(markers) {
    const selId = this._selectedMarkerId
    const list = markers || this.data.markers || []
    const idx =
      this.data.selected && selId != null
        ? list.findIndex((m) => m && m.id === selId)
        : -1
    if (idx < 0) {
      this._stopLogoPulse()
      return
    }
    this._logoPulseIndex = idx
    if (this._pulseTimer) return
    this._pulseStart = Date.now()
    this._pulseTimer = setInterval(() => this._tickLogoPulse(), LOGO_PULSE_STEP)
  },

  /** 逐帧调整选中地标透明度：1 → 最小透明度 → 1 余弦缓动，形成渐隐渐现 */
  _tickLogoPulse() {
    if (!this.data.selected) {
      this._stopLogoPulse()
      return
    }
    const markers = this.data.markers || []
    const selId = this._selectedMarkerId
    const idx = selId != null ? markers.findIndex((m) => m && m.id === selId) : -1
    if (idx < 0) {
      this._stopLogoPulse()
      return
    }
    const phase = ((Date.now() - this._pulseStart) % LOGO_PULSE_CYCLE) / LOGO_PULSE_CYCLE
    const wave = 0.5 + 0.5 * Math.cos(phase * Math.PI * 2)
    const alpha = Number(
      (LOGO_PULSE_MIN_ALPHA + (1 - LOGO_PULSE_MIN_ALPHA) * wave).toFixed(2)
    )
    if (markers[idx] && markers[idx].alpha === alpha) return
    const patch = {}
    patch['markers[' + idx + '].alpha'] = alpha
    this.setData(patch)
  },

  _stopLogoPulse() {
    if (this._pulseTimer) clearInterval(this._pulseTimer)
    this._pulseTimer = null
    this._logoPulseIndex = -1
  },

  _fitRoute() {
    if (!this.mapCtx) return
    const start = this._activeStart()
    this.mapCtx.includePoints({
      points: [
        { latitude: start.latitude, longitude: start.longitude },
        { latitude: this.routeDest.latitude, longitude: this.routeDest.longitude }
      ],
      padding: [90, 60, 320, 60]
    })
  },

  /* ---------------- 定位 ---------------- */

  locateMe() {
    if (this.data.locating) return
    // 添加菜单失去焦点 → 自动关闭
    if (this.data.showMenu) this.closeMenu()
    this.setData({ locating: true })
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        // 打印定位坐标：模拟器为「模拟位置」，真机为真实 GPS，便于对比排查
        const loc = { latitude: res.latitude, longitude: res.longitude }
        this.userLocation = loc
        // 重新定位：始终回到本机真实定位城市，不再因为正在浏览异地城市而停留在该城市中心
        const city = matchCity(loc)
        console.log('[loc][locateMe] raw=', res.latitude, res.longitude, 'matchCity=', city ? city.name : null, 'prevStartCity=', (this.startCity && this.startCity.name))
        if (city) {
          const prevCityName = String((this.startCity && this.startCity.name) || this.data.cityName || '').trim()
          this.startCity = city
          this._loginCity = city.name
          this._cityPicked = false
          this._saveCity(city.name)
          this._saveLocatedCity(city.name)
          this.setData({
            cityName: city.name,
            splashCity: city.name,
            splashCityLocated: true,
            cityIndex: Math.max(0, CITY_NAMES.indexOf(city.name))
          }, () => {
            this._refreshCityReadOnly()
          })
          if (prevCityName && prevCityName !== city.name) this._afterCitySwitched()
        }
        this.viewCenter = { latitude: loc.latitude, longitude: loc.longitude }
        // 重新定位成功：当前位置图标恢复真实定位
        this.meOverride = null
        this.setData({
          locating: false,
          locationState: 'ok',
          mapCenter: { latitude: loc.latitude, longitude: loc.longitude }
        })
        // 以城市中心为中心，按列表内最远的点自动调整比例
        this.applyTab(this.data.activeTab, { fit: true })
      },
      fail: () => {
        this.userLocation = null
        const center = this._cityCenter()
        this.viewCenter = center
        this.setData({
          locating: false,
          locationState: 'fail',
          mapCenter: center
        })
        this.applyTab(this.data.activeTab, { fit: true })
        wx.showToast({ title: '未授权定位，已显示默认城市', icon: 'none' })
      }
    })
  },

  /** 回到当前位置：居中 + 指定比例，并刷新距离排序 */
  _centerOnUser(scale) {
    const loc = this.userLocation
    if (!loc) return
    const targetScale = scale || LOCATED_SCALE
    this.viewCenter = { latitude: loc.latitude, longitude: loc.longitude }
    this._ignoreRegion()
    this.setData({
      mapCenter: { latitude: loc.latitude, longitude: loc.longitude },
      mapScale: targetScale
    })
    if (!this.data.selected && !this.data.route) this._refreshList()
    if (!this.mapCtx) return
    setTimeout(() => {
      this.mapCtx.moveToLocation({ latitude: loc.latitude, longitude: loc.longitude })
      this._syncMarkers()
    }, 80)
  },

  /* ---------------- tab 切换 ---------------- */

  onTabTap(e) {
    const key = e.currentTarget.dataset.key
    if (!key) return
    // 主动点击菜单：清除「管理表单 → 下级列表」来源标记
    this._adminFromMenu = false
    // 添加菜单失去焦点 → 自动关闭
    if (this.data.showMenu) this.closeMenu()
    const tabs = this._tabsData(this.data.isAdmin)
    const curTab = tabs.find((t) => t.key === this.data.activeTab)
    // 表单页打开时切换 tab：失去活动的表单页自动关闭（选点标记由目标页面按需刷新）
    const hadForm = !!this.data.showForm
    if (hadForm) this._closeFormForTabSwitch()
    const fromProfile = !!this.data.showProfile
    // 「我」/「管理员」：关闭当前列表 / 表单页，再打开我的详情页（不重绘地图、不重算中心）
    if (key === 'me') {
      const meTab = tabs.find((t) => t.key === 'me')
      if (fromProfile) {
        // 关闭「我」面板：地图未操作，提示保持不变，只恢复底部菜单对应标题
        const hadReviewFocus = !!this.data.reviewFocus
        const patch = this._adminSubPatch({
          showProfile: false,
          activeLabel: curTab ? curTab.label : this.data.activeLabel
        })
        if (hadForm && this._hasFormMarker()) this._syncMarkers(patch)
        else if (hadReviewFocus) this.setData(patch, () => this._syncMarkers())
        else this.setData(patch)
        return
      }
      const hadDetail = !!(this.data.selected || this.data.route)
      if (hadDetail) {
        this.selectedVenue = null
        this.routeDest = null
        this._stopDetailMedia()
      }
      const profile = this._readProfile() || {}
      // 我发布的搭子列表 / 我发出的留言（打开面板时重建）
      const mine = this._buildMyBuddyData()
      const tabType = this.data.myProfileTab === 'contact' ? 'contact' : 'buddy'
      const tabList = tabType === 'contact' ? mine.mySentMsgs : mine.myBuddyList
      const tabStat = this._buildMyStatSummary(tabType, tabList)
      const patch = this._adminSubPatch({
        showList: false,
        // 标题随底部菜单切到「我 / 管理员」；地图未操作，提示保持原样
        activeLabel: meTab ? meTab.label : '我的',
        // 二级详情页 / 路线 / 视频一并关闭
        selected: null,
        route: null,
        polyline: [],
        showVideo: false,
        // 我找搭子 / 联系搭子选项卡
        myBuddyList: mine.myBuddyList,
        mySentMsgs: mine.mySentMsgs,
        myBuddySel: {},
        showMyBuddy: false,
        showContact: false,
        myStatType: tabType,
        myStatTitle: tabStat.title,
        myStatItems: tabStat.items,
        myStatSummary: tabStat.summary,
        myProfile: {
          nickname: profile.nickname || '游客',
          avatar: profile.avatar || '',
          intro: profile.intro || '这个人很懒，什么都没写~',
          contact: profile.contact || '',
          gender: profile.gender || ''
        }
      })
      if (hadForm && this._hasFormMarker()) this._syncMarkers(patch)
      else this.setData(patch)
      return
    }
    // 再点当前菜单：展开 / 收起该分类的数据列表；地图中心和比例尺保持不变
    if (key === this.data.activeTab) {
      const tab = tabs.find((t) => t.key === key)
      const label = tab ? tab.label : this.data.activeLabel
      // 从「我」面板切回原分类：关闭我的详情页并恢复列表页，地图不重绘、不重算中心
      if (fromProfile) {
        const hadReviewFocus = !!this.data.reviewFocus
        const patch = this._adminSubPatch({
          showProfile: false,
          showList: true,
          activeLabel: label,
        })
        if (hadForm && this._hasFormMarker()) this._syncMarkers(patch)
        else if (hadReviewFocus) this.setData(patch, () => this._syncMarkers())
        else this.setData(patch)
        return
      }
      const showList = hadForm ? true : !this.data.showList
      // 展开 / 收起列表只切换面板显隐：地图不重绘、不重算中心；
      // 关闭列表时标题与提示行内容保持不变，不隐藏提示
      const patch = {
        showList,
        activeLabel: label,
      }
      if (hadForm && this._hasFormMarker()) this._syncMarkers(patch)
      else this.setData(patch)
      return
    }
    // 切换其他分类 tab：失去活动的页面（我的 / 列表 / 表单）自动关闭，打开目标分类列表；
    // 地图中心 / 缩放不变，标题与提示随目标 tab 一次性更新，不会隐藏
    this.applyTab(key, { fit: false, showList: true })
  },

  /** 切换 tab 时关闭表单页：只清理表单自身状态，不改动标题 / 提示（选点标记由调用方刷新） */
  _closeFormForTabSwitch() {
    this._landmarkPickMode = false
    this._formFromList = false
    this._parentDetail = null
    this._draft = null
    this._stopRecording()
    this._stopMeetTimer()
    if (this._voiceTipTimer) {
      clearTimeout(this._voiceTipTimer)
      this._voiceTipTimer = null
    }
    this._formSnapshot = null
    this._adminFormSnapshot = null
    this.setData({
      showForm: false,
      showLocSheet: false,
      showPoiSheet: false,
      voiceTip: false,
      mediaReview: false
    })
  },

  /** 地图标记中是否还残留表单选点 logo（关闭表单后需要移除） */
  _hasFormMarker() {
    return (this.data.markers || []).some((m) => m && m.id === FORM_MARKER_ID)
  },

  closeList() {
    // 关闭列表页：没有改动地图数据，不重绘标记 / 不重算中心；标题与提示行内容保持不变，不隐藏
    this.setData({ showList: false })
    // 从管理菜单进入的下一级列表：关闭时返回管理员主页
    if (this._adminFromMenu) {
      this._adminFromMenu = false
      const profile = this._readProfile() || {}
      const meTab = this._tabsData(this.data.isAdmin).find((t) => t.key === 'me')
      this.setData(this._adminSubPatch({
        showList: false,
        activeLabel: meTab ? meTab.label : this.data.activeLabel,
        myProfile: {
          nickname: profile.nickname || '游客',
          avatar: profile.avatar || '',
          intro: profile.intro || '这个人很懒，什么都没写~',
          contact: profile.contact || '',
          gender: profile.gender || ''
        }
      }))
    }
  },

  /** 关闭「我」详情页 */
  closeProfile() {
    // 管理员子页内点右上角 ×：关闭当前子页返回后台管理主页，而不是关闭整个面板
    if (this.data.isAdmin && this.data.adminSub) {
      this._closeAdminSub()
      return
    }
    const tab = this._tabsData(this.data.isAdmin).find((t) => t.key === this.data.activeTab)
    const hadReviewFocus = !!this.data.reviewFocus
    this.setData(
      this._adminSubPatch({
        showProfile: false,
        // 地图未操作：提示保持不变，只把标题恢复为当前底部菜单对应文案
        activeLabel: tab ? tab.label : this.data.activeLabel,
        // 我找搭子 / 联系搭子选项卡复位
        showMyBuddy: false,
        showContact: false,
        myProfileTab: 'buddy',
        myBuddySel: {}
      }),
      () => {
        if (hadReviewFocus) this._syncMarkers()
      }
    )
  },

  /**
   * 管理员子页统一状态模型：
   * - adminSub === ''：后台管理主页（父页面，图标网格）
   * - adminSub === ADMIN_SUB.xxx：在父页面上打开的子页面
   * 打开子页面统一走 _openAdminSub，关闭 / 取消 / 确定 / 返回 / × 统一走 _closeAdminSub，
   * 子页面关闭后自然回到父页面。
   */
  _adminSubPatch(extra) {
    return Object.assign({
      showProfile: true,
      adminSub: '',
      // 数据审核：定位标记 / 详情 / 用户数据详情
      reviewFocus: null,
      reviewDetail: null,
      reviewDetailMedia: [],
      reviewDetailIndex: 0,
      showReviewUserDetail: false,
      reviewUserDetail: null,
      reviewUserLoading: false,
      // 用户管理
      mgrUsers: [],
      mgrSel: {},
      mgrSelCount: 0,
      // 历史数据
      historySel: {},
      historySelCount: 0,
      // 超级管理员子页及其下拉 / 清空数据表弹窗
      showGlobalCityPicker: false,
      showResetOptPanel: false,
      rebuildSubTab: 'reset',
      rebuildCities: [],
      rebuildCityOptions: [],
      resetOptWelcome: false,
      resetOptVenueAll: false,
      resetOptRunning: false,
      resetDefaultWelcome: RESET_DEFAULT_WELCOME,
      showAdminDeleteList: false,
      showNewAdminCityList: false,
      superTab: 'reset',
      adminAuthSubTab: 'add',
      bcCity: '',
      bcCityOptions: [],
      bcCities: [],
      bcCityCells: [],
      bcShowCityPicker: false,
      bcCanBatch: false,
      bcSaveLabel: '开始广播',
      bcAllItems: [],
      bcAllCount: 0,
      bcItems: [],
      bcEditIndex: -1,
      bcShowEditor: false,
      bcEditFrom: 'city',
      bcEditCityLabel: '',
      bcEditReadonly: false,
      bcText: '',
      bcImages: [],
      bcVideo: '',
      bcVideoThumb: '',
      bcVoice: '',
      bcVoiceDuration: 0,
      bcMode: 'popup',
      bcPerDay: 2,
      bcIntervalMin: 5,
      bcPopupAutoCloseSec: 60,
      bcPressing: false,
      bcSaving: false,
      showSuperHotPanel: false,
      superHotSports: [],
      superHotSportOptions: [],
      superHotCity: '',
      superHotCityOptions: [],
      superHotAssigning: false,
      adminDeleteSelected: '',
      newAdminName: '',
      newAdminPwd: '',
      newAdminCities: [],
      newAdminCityOptions: [],
      newAdminCityText: '',
      adminNameList: []
    }, extra || {})
  },

  /** 在管理员父页面上打开子页面 */
  _openAdminSub(sub, extra, cb) {
    const patch = this._adminSubPatch(Object.assign({}, extra || {}, { adminSub: sub }))
    if (typeof cb === 'function') this.setData(patch, cb)
    else this.setData(patch)
  },

  /** 关闭当前管理员子页面，回到管理员父页面 */
  _closeAdminSub(extra, cb) {
    const patch = this._adminSubPatch(extra)
    if (typeof cb === 'function') this.setData(patch, cb)
    else this.setData(patch)
  },

  /* ---------------- 「我」详情页：我找搭子 / 联系搭子 ---------------- */

  /** 构建我发布的搭子列表（按发布时间由新到旧）与我发出的留言列表 */
  _buildMyBuddyData() {
    const profile = this._readProfile() || {}
    const nick = String(profile.nickname || '').trim()
    const now = Date.now()
    const all = VENUES.concat(table.allVenues())
    const msgs = this._readMsgs().filter((m) => !m.expireAt || m.expireAt > now)
    // 留言摘要：文字或媒体类型缩写
    const briefOf = (m) => {
      if (!m) return ''
      const media =
        (m.voice ? '[语音]' : '') +
        (m.images && m.images.length ? '[图片' + m.images.length + '张]' : '') +
        (m.video ? '[视频]' : '')
      return m.text || media || '[媒体]'
    }
    // 我发布的找搭子信息：昵称与当前登录昵称一致（静态搭子不算用户发布）
    const myBuddyList = all
      .filter((v) => v.category === 'buddy' && !v.fromHot && String(v.name || '').trim() === nick)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .map((v) => {
        const locVenue = v.locId
          ? all.find((x) => x.id === v.locId && x.category !== 'buddy')
          : null
        // 该搭子记录关联的留言（有留言则显示留言内容）
        const rel = msgs.filter((m) => m.buddyId === v.id)
        const last = rel.length ? rel[rel.length - 1] : null
        return {
          id: v.id,
          userAdded: !!v.userAdded,
          meetTs: v.meetTs || 0,
          meetText: v.meetTs ? table.formatTime(v.meetTs) : '时间未定',
          place: locVenue
            ? locVenue.name + (locVenue.address ? '（' + locVenue.address + '）' : '')
            : v.address || '自定位置',
          wish: v.desc || '暂未填写',
          msgText: last
            ? '留言 ' + rel.length + ' 条 · ' + last.fromNick + '：' + briefOf(last)
            : ''
        }
      })
    // 我给搭子发出的信息：发送者 = 当前登录昵称，按发送时间由新到旧
    const mySentMsgs = msgs
      .filter((m) => m.fromNick === nick)
      .sort((a, b) => (b.sentAt || 0) - (a.sentAt || 0))
      .map((m) => ({
        id: m.id,
        toNick: m.toNick,
        sentText: m.sentText || '',
        brief: briefOf(m)
      }))
    return { myBuddyList, mySentMsgs }
  },

  /** 我找搭子列表：勾选 / 取消勾选一条 */
  onMyBuddyCheck(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    const sel = Object.assign({}, this.data.myBuddySel)
    if (sel[id]) delete sel[id]
    else sel[id] = true
    this.setData({ myBuddySel: sel })
  },

  /** 我找搭子：删除勾选的记录（确认后删除，关联留言随之删除） */
  onMyBuddyDeleteChecked() {
    const ids = Object.keys(this.data.myBuddySel || {})
    if (!ids.length) {
      wx.showToast({ title: '请先勾选要删除的搭子', icon: 'none' })
      return
    }
    wx.showModal({
      title: '批量删除',
      content: '将删除勾选的 ' + ids.length + ' 条找搭子记录',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        let removed = 0
        ids.forEach((id) => {
          const v =
            table.allVenues().find((x) => x.id === id) || VENUES.find((x) => x.id === id)
          if (v && v.userAdded) {
            if (table.removeById('buddy', id)) {
              this._deleteMsgsByBuddy(id)
              // 本地移除后云端标记为无效（历史数据保留，仅管理员可最终处理）
              cloudSync.markRecordInvalid(id, 'buddy')
              removed++
            }
          } else {
            // 内置示例数据：包内文件不可写，标记隐藏
            this._hideVenue(id)
            removed++
          }
        })
        cloudSync.syncAll().catch(() => {})
        this._refreshList()
        this._syncMarkers()
        // 重建「我找搭子 / 联系搭子」列表并清空勾选，同时刷新当前选项卡统计
        const mine = this._buildMyBuddyData()
        const type = this.data.myProfileTab === 'contact' ? 'contact' : 'buddy'
        const list = type === 'contact' ? mine.mySentMsgs : mine.myBuddyList
        const stat = this._buildMyStatSummary(type, list)
        this.setData({
          myBuddySel: {},
          myBuddyList: mine.myBuddyList,
          mySentMsgs: mine.mySentMsgs,
          myStatItems: stat.items,
          myStatSummary: stat.summary
        })
        wx.showToast({ title: '已删除 ' + removed + ' 条搭子', icon: 'none' })
      }
    })
  },

  /** 点击「我的」页选项卡 */
  onMyProfileTab(e) {
    const tab = e.currentTarget.dataset.tab === 'contact' ? 'contact' : 'buddy'
    if (tab === this.data.myProfileTab) return
    this._setMyProfileTab(tab)
  },

  /** 构建指定选项卡的统计摘要与列表数据（不弹窗，直接内联展示） */
  _buildMyStatSummary(type, list) {
    const items = Array.isArray(list) ? list : []
    let title = ''
    let summary = {}
    if (type === 'buddy') {
      const today = this._ymd(new Date())
      title = '我找搭子'
      summary = {
        total: items.length,
        today: items.filter((i) => i.meetTs && this._ymd(new Date(i.meetTs)) === today).length,
        msg: items.filter((i) => i.msgText).length,
        places: new Set(items.map((i) => i.place).filter(Boolean)).size
      }
    } else {
      title = '联系搭子'
      summary = {
        total: items.length,
        people: new Set(items.map((i) => i.toNick).filter(Boolean)).size,
        media: items.filter((i) => /^\[/.test(i.brief || '')).length,
        text: items.filter((i) => i.brief && !/^\[/.test(i.brief)).length
      }
    }
    return { title, summary, items }
  },

  /** 切换到「我」页某个选项卡：重建数据并刷新统计卡片与列表 */
  _setMyProfileTab(type) {
    const mine = this._buildMyBuddyData()
    const list = type === 'contact' ? mine.mySentMsgs : mine.myBuddyList
    const stat = this._buildMyStatSummary(type, list)
    this.setData({
      myProfileTab: type,
      myStatType: type,
      myStatTitle: stat.title,
      myStatItems: stat.items,
      myStatSummary: stat.summary,
      myBuddyList: mine.myBuddyList,
      mySentMsgs: mine.mySentMsgs,
      myBuddySel: {}
    })
  },

  /** 同步删除其他端的留言后：刷新当前选项卡与收件箱数据 */
  _refreshSyncedMsgs() {
    const patch = {}
    const alive = {}
    this._readMsgs().forEach((m) => {
      if (m && m.id) alive[m.id] = true
    })
    const mine = this._buildMyBuddyData()
    if (Array.isArray(this.data.mySentMsgs) && this.data.mySentMsgs.length) {
      patch.mySentMsgs = mine.mySentMsgs
    }
    if (Array.isArray(this.data.myBuddyList) && this.data.myBuddyList.length) {
      patch.myBuddyList = mine.myBuddyList
    }
    // 同步当前选项卡的统计卡片与列表
    if (this.data.showProfile) {
      const type = this.data.myProfileTab === 'contact' ? 'contact' : 'buddy'
      const list = type === 'contact' ? mine.mySentMsgs : mine.myBuddyList
      const stat = this._buildMyStatSummary(type, list)
      patch.myStatItems = stat.items
      patch.myStatSummary = stat.summary
    }
    if (Array.isArray(this.data.inboxMsgs) && this.data.inboxMsgs.length) {
      const kept = this.data.inboxMsgs.filter((m) => m && alive[m.id])
      if (kept.length !== this.data.inboxMsgs.length) {
        patch.inboxMsgs = kept
        if (!kept.length) patch.showInbox = false
      }
    }
    if (this.data.inboxPopup && !alive[this.data.inboxPopup.id]) {
      patch.inboxPopup = null
    }
    if (Object.keys(patch).length) this.setData(patch)
  },

  /** 管理员页「用户管理」：在后台管理面板内展示注册用户列表（在线优先，组内按昵称字母序） */
  onAdminUserManage() {
    if (!this.data.isAdmin && !wx.getStorageSync(ADMIN_KEY)) {
      wx.showToast({ title: '仅管理员可查看用户列表', icon: 'none' })
      return
    }
    if (!this._guardAdminCity()) return
    // 超级管理员看全部城市；普通管理员只看其授权城市
    const isSuper = this.data.isSuperAdmin || !!wx.getStorageSync(SUPER_ADMIN_KEY)
    const cities = isSuper ? null : this._adminManagedCities()
    this._openAdminSub(ADMIN_SUB.USER_MGR, {
      mgrUsers: this._mgrUsersSorted(),
      mgrSel: {},
      mgrSelCount: 0
    })
    // 用户列表同步云端（云端为准）：本地新增补写云端、云端已删除的用户从本地移除
    cloudSync
      .refreshUsers(this._readUserList(), cities)
      .then((merged) => {
        if (!merged || this.data.adminSub !== ADMIN_SUB.USER_MGR) return
        try {
          wx.setStorageSync(USER_LIST_KEY, merged)
        } catch (e) {
          /* 忽略存储失败 */
        }
        this.setData({ mgrUsers: this._mgrUsersSorted(), mgrSel: {}, mgrSelCount: 0 })
        wx.showToast({ title: '用户列表已同步云端', icon: 'none' })
        // 云端同步后列表可能变化：重新拉取在线状态并按「在线优先」重排
        this._refreshMgrUsersPresence()
      })
      .catch(() => {})
    // 打开页面即拉取全部用户在线状态，用于「在线在前、离线在后」分组排序
    this._refreshMgrUsersPresence()
  },

  /** 用户管理：分批拉取全部注册用户的在线状态，回填 _presenceCache 后重排列表。
   * pullPeerPresences 单次 where in 查询有返回条数上限，按 50 个昵称一批、并发 2 批拉取 */
  _refreshMgrUsersPresence() {
    if (!cloudSync.pullPeerPresences) return
    const nicks = this._readUserList()
      .map((u) => String((u && u.nickname) || '').trim())
      .filter(Boolean)
    if (!nicks.length) return
    const batches = []
    for (let i = 0; i < nicks.length; i += 50) batches.push(nicks.slice(i, i + 50))
    const cache = this._presenceCache || (this._presenceCache = {})
    this._mapLimit(batches, 2, (batch) =>
      cloudSync.pullPeerPresences(batch).then((map) => {
        Object.keys(map || {}).forEach((n) => { cache[n] = map[n] || null })
        return null
      })
    ).then(() => {
      if (this.data.adminSub !== ADMIN_SUB.USER_MGR) return
      this.setData({ mgrUsers: this._mgrUsersSorted() })
    }).catch(() => {})
  },

  /** 用户管理：新增用户（昵称唯一，云端 user 表同步创建账号文档） */
  onUserMgrAdd() {
    if (!this._guardAdminCity()) return
    wx.showModal({
      title: '新增用户',
      editable: true,
      placeholderText: '请输入昵称（2-6 个字符）',
      confirmText: '创建',
      success: (res) => {
        if (!res.confirm) return
        const nick = String(res.content || '').trim()
        if (nick.length < 2 || nick.length > 6) {
          wx.showToast({ title: '昵称需 2-6 个字符', icon: 'none' })
          return
        }
        const list = this._readUserList()
        if (list.some((u) => u && u.nickname === nick)) {
          wx.showToast({ title: '该昵称已存在', icon: 'none' })
          return
        }
        const profile = {
          nickname: nick,
          avatar: '',
          gender: '',
          intro: '',
          createdAt: Date.now()
        }
        list.push(profile)
        try {
          wx.setStorageSync(USER_LIST_KEY, list)
        } catch (e) {
          /* 忽略存储失败 */
        }
        this.setData({ mgrUsers: this._mgrUsersSorted(), mgrSel: {}, mgrSelCount: 0 })
        // 云端 user 表同步创建账号文档（以云端为准的增删一致）
        cloudSync.pushUserAccount(profile)
        wx.showToast({ title: '用户已创建并同步云端', icon: 'none' })
      }
    })
  },

  /** 管理员页「历史数据」：打开历史数据管理面板并加载云端统计 */
  onHistoryOpen() {
    if (!this._guardAdminCity()) return
    this._openAdminSub(ADMIN_SUB.HISTORY, { historyStats: null })
    this._loadHistoryStats()
    this._loadArchivePending()
  },

  /** 历史数据：返回管理员菜单 */
  onHistoryBack() {
    this._closeAdminSub()
  },

  /** 历史数据：勾选 / 取消勾选要删除的分类 */
  onHistoryCheck(e) {
    const cat = e.currentTarget.dataset.cat
    if (!cat) return
    const sel = Object.assign({}, this.data.historySel || {})
    if (sel[cat]) delete sel[cat]
    else sel[cat] = true
    this.setData({ historySel: sel, historySelCount: Object.keys(sel).length })
  },

  /** 加载云端历史数据统计（free / training / buddy / message） */
  _loadHistoryStats() {
    cloudSync.adminHistoryStats().then((r) => {
      this.setData({
        historyStats: r && r.ok ? r.stats : { free: 0, training: 0, buddy: 0, message: 0 }
      })
      if (!r || !r.ok) {
        wx.showToast({ title: (r && r.msg) || '统计失败（需先登录后端）', icon: 'none' })
      }
    })
  },

  /** 待归档累计提醒：读全局 sync_flags/archive_pending，只做展示，不触发任何归档 */
  _loadArchivePending() {
    cloudSync.getArchivePending().then((r) => {
      const count = Math.max(0, Number(r && r.count) || 0)
      const last = Number(r && r.lastArchiveAt) || 0
      let lastText = ''
      if (last) {
        const d = new Date(last)
        const p = (v) => (v < 10 ? '0' + v : '' + v)
        lastText = p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
      }
      this.setData({
        archivePending: count,
        archivePendingText: count > 0 ? '归档过期数据 (' + count + ')' : '归档过期数据',
        archivePendingTip: count > 0
          ? '点下方按钮执行一次归档，成功后计数复位为 0'
          : (lastText ? '上次归档 ' + lastText : '暂无待归档数据')
      })
    }).catch(() => {})
  },

  /** 超管面板「过期归档」模块：仅超级管理员可触发归档云函数（云端服务端权限转移） */
  onArchiveRun() {
    if (!this.data.isSuperAdmin) {
      wx.showToast({ title: '仅超级管理员可执行归档', icon: 'none' })
      return
    }
    if (this.data.archiveRunning) return
    wx.showModal({
      title: '归档过期数据',
      content: '由云端把所有城市的过期 / 历史数据迁入 history 并从主表清除，成功后待归档计数复位',
      success: (res) => {
        if (!res.confirm) return
        this.setData({ archiveRunning: true })
        wx.showLoading({ title: '正在归档', mask: true })
        cloudSync.adminMarkExpired().then((r) => {
          wx.hideLoading()
          this.setData({ archiveRunning: false })
          wx.showToast({ title: (r && r.msg) || (r && r.ok ? '已归档' : '归档失败'), icon: 'none' })
          // 归档成功后云函数会把累计计数复位为 0，这里刷新提醒与统计
          if (r && r.ok) this._loadArchivePending()
          this._loadHistoryStats()
        }).catch(() => {
          wx.hideLoading()
          this.setData({ archiveRunning: false })
          wx.showToast({ title: '归档失败，请稍后重试', icon: 'none' })
        })
      }
    })
  },

  /** 历史数据：按分类一键删除（data-cat = free / training / buddy / message / all / selected） */
  onHistoryDelete(e) {
    if (!this._guardAdminCity()) return
    const cat = e.currentTarget.dataset.cat || 'all'
    const labels = { free: '历史球场', training: '历史场馆', buddy: '历史搭子', message: '历史留言', all: '全部分类' }
    let cats = [cat]
    let label = labels[cat] || '历史数据'
    if (cat === 'selected') {
      const sel = this.data.historySel || {}
      cats = Object.keys(sel).filter((k) => sel[k])
      if (!cats.length) {
        wx.showToast({ title: '请先勾选要删除的历史数据', icon: 'none' })
        return
      }
      label = cats.map((k) => labels[k] || k).join('、')
    }
    this._promptHistoryDelete(cats, label)
  },

  /** 删除前提示是否需要先备份再永久删除 */
  _promptHistoryDelete(cats, label) {
    wx.showModal({
      title: '删除' + label,
      content: '删除后不可恢复，是否需要先备份云端数据再永久删除？',
      confirmText: '先备份',
      cancelText: '不备份',
      success: (res) => {
        if (res.confirm) {
          this._backupHistoryData().then((ok) => {
            if (ok) this._confirmPermanentHistoryDelete(cats, label)
          })
        } else if (res.cancel) {
          this._confirmPermanentHistoryDelete(cats, label)
        }
      }
    })
  },

  /** 二次确认永久删除 */
  _confirmPermanentHistoryDelete(cats, label) {
    wx.showModal({
      title: '确认永久删除',
      content: '将永久删除' + label + '，删除后不可恢复',
      confirmText: '永久删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        this._runHistoryDelete(cats)
      }
    })
  },

  /** 执行删除所选历史分类 */
  async _runHistoryDelete(cats) {
    wx.showLoading({ title: '正在删除', mask: true })
    let lastMsg = ''
    try {
      for (const cat of cats) {
        const r = await cloudSync.adminDeleteHistory(cat)
        if (!r || !r.ok) throw new Error((r && r.msg) || '删除失败')
        lastMsg = r.msg || lastMsg
      }
      wx.hideLoading()
      wx.showToast({ title: lastMsg || '已删除', icon: 'none' })
      this.setData({ historySel: {}, historySelCount: 0 })
      this._loadHistoryStats()
    } catch (e) {
      wx.hideLoading()
      wx.showModal({
        title: '删除失败',
        content: (e && (e.message || e.errMsg)) || '请稍后重试',
        showCancel: false
      })
      this._loadHistoryStats()
    }
  },

  /** 历史数据：备份按钮（导出历史数据相关分类到云端 backup/ 并下载到本机） */
  onHistoryBackup() {
    if (!this._guardAdminCity()) return
    this._backupHistoryData().then((ok) => {
      if (!ok) return
      wx.showModal({
        title: '历史数据备份完成',
        content: '已备份到云端 backup/ 并下载到本机，可在「设置 - 数据备份」中转发保存',
        showCancel: false
      })
    })
  },

  /** 备份历史数据相关云端集合（球场 / 场馆 / 搭子 / 留言），成功返回 true */
  async _backupHistoryData() {
    wx.showLoading({ title: '正在备份历史数据', mask: true })
    try {
      const res = await cloudSync.exportDataBackup({
        keys: ['free', 'sport:Tablse', 'buddies', 'messages'],
        localUsers: []
      })
      if (!res || !res.ok) throw new Error((res && res.msg) || '备份失败')
      let filePath = ''
      if (res.fileID && wx.cloud && typeof wx.cloud.downloadFile === 'function') {
        try {
          const dl = await new Promise((resolve, reject) => {
            wx.cloud.downloadFile({
              fileID: res.fileID,
              success: resolve,
              fail: reject
            })
          })
          filePath = (dl && dl.tempFilePath) || ''
        } catch (e) {
          filePath = ''
        }
      }
      wx.hideLoading()
      if (filePath) this.setData({ backupFilePath: filePath })
      return true
    } catch (e) {
      wx.hideLoading()
      wx.showModal({
        title: '备份失败',
        content: (e && (e.message || e.errMsg)) || '请确认 cloudfunctions/admin 已部署',
        showCancel: false
      })
      return false
    }
  },

  /** 用户管理：返回管理员菜单 */
  onUserMgrBack() {
    this._closeAdminSub()
  },

  /** 用户管理：勾选 / 取消勾选一个用户（当前登录用户不可勾选） */
  onUserMgrCheck(e) {
    const name = e.currentTarget.dataset.name
    if (!name) return
    const profile = this._readProfile() || {}
    if (name === profile.nickname) {
      wx.showToast({ title: '当前登录用户不可勾选', icon: 'none' })
      return
    }
    if (this._isMgrAdminRow(name)) {
      wx.showToast({ title: '管理员账号请在账号管理中操作', icon: 'none' })
      return
    }
    const sel = Object.assign({}, this.data.mgrSel)
    if (sel[name]) delete sel[name]
    else sel[name] = true
    this.setData({ mgrSel: sel, mgrSelCount: Object.keys(sel).length })
  },

  /** 用户管理：全选（当前登录用户除外） */
  onUserMgrSelectAll() {
    const profile = this._readProfile() || {}
    const sel = {}
    ;(this.data.mgrUsers || []).forEach((u) => {
      if (u && u.nickname && u.nickname !== profile.nickname && !u.admin) sel[u.nickname] = true
    })
    this.setData({ mgrSel: sel, mgrSelCount: Object.keys(sel).length })
  },

  /** 用户管理：反选（当前登录用户除外） */
  onUserMgrInvert() {
    const profile = this._readProfile() || {}
    const old = this.data.mgrSel || {}
    const sel = {}
    ;(this.data.mgrUsers || []).forEach((u) => {
      if (!u || !u.nickname || u.nickname === profile.nickname || u.admin) return
      if (!old[u.nickname]) sel[u.nickname] = true
    })
    this.setData({ mgrSel: sel, mgrSelCount: Object.keys(sel).length })
  },

  /** 用户管理：点击用户行打开用户详情页（与审核数据打开的用户详情页相同） */
  onUserMgrOpenDetail(e) {
    if (!this._guardAdminCity()) return
    const nick = String((e && e.currentTarget && e.currentTarget.dataset.nick) || '').trim()
    if (!nick) return
    if (this._isMgrAdminRow(nick)) {
      wx.showToast({ title: '管理员账号请在账号管理中查看', icon: 'none' })
      return
    }
    this._openReviewUserDetail(nick)
  },

  /** 用户管理：群发信息给勾选的用户 */
  onUserMgrGroupMsg() {
    if (!this._guardAdminCity()) return
    const names = Object.keys(this.data.mgrSel || {})
    if (!names.length) {
      wx.showToast({ title: '请先勾选要发送的用户', icon: 'none' })
      return
    }
    wx.showModal({
      title: '群发信息（' + names.length + ' 人）',
      editable: true,
      placeholderText: '请输入要发送的信息内容',
      confirmText: '发送',
      success: (res) => {
        if (!res.confirm) return
        this._sendAdminMessage(names, res.content)
      }
    })
  },

  /** 用户管理：删除勾选的用户（当前登录用户自动跳过） */
  onUserMgrDeleteChecked() {
    if (!this._guardAdminCity()) return
    const sel = this.data.mgrSel || {}
    const names = Object.keys(sel)
    if (!names.length) {
      wx.showToast({ title: '请先勾选要删除的用户', icon: 'none' })
      return
    }
    const profile = this._readProfile() || {}
    const targets = names.filter((n) => n !== profile.nickname)
    if (!targets.length) {
      wx.showToast({ title: '没有可删除的用户', icon: 'none' })
      return
    }
    wx.showModal({
      title: '批量删除',
      content: '将从数据库删除勾选的 ' + targets.length + ' 个用户及其发布内容',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        this._deleteUsersByNames(targets)
      }
    })
  },

  /** 删除用户（本地用户列表 + 云端数据库），供批量删除与用户详情删除共用 */
  _deleteUsersByNames(names) {
    if (!this._guardAdminCity()) return
    const list0 = Array.isArray(names) ? names.filter(Boolean) : []
    if (!list0.length) return
    const profile = this._readProfile() || {}
    const targets = list0.filter((n) => n !== profile.nickname)
    if (!targets.length) {
      wx.showToast({ title: '当前登录用户不可删除', icon: 'none' })
      return
    }
    const delSet = {}
    targets.forEach((n) => { delSet[n] = true })
    try {
      const list = (wx.getStorageSync(USER_LIST_KEY) || []).filter(
        (u) => u && !(u.nickname && delSet[u.nickname])
      )
      wx.setStorageSync(USER_LIST_KEY, list)
    } catch (e) { /* 忽略存储失败 */ }
    // 云端：彻底删除 user 集合中的用户文档及其发布记录、留言
    targets.forEach((n) => {
      cloudSync.adminDeleteUserByNick(n).catch(() => {})
    })
    if (cloudSync.markDirty) cloudSync.markDirty()
    const patch = {
      mgrUsers: this._mgrUsersSorted(),
      mgrSel: {},
      mgrSelCount: 0
    }
    // 如果详情页打开的正是被删除用户，则关闭详情
    const curDetail = this.data.reviewUserDetail
    if (curDetail && curDetail.nickname && delSet[curDetail.nickname]) {
      patch.showReviewUserDetail = false
      patch.reviewUserDetail = null
      patch.reviewUserLoading = false
    }
    this.setData(patch)
    wx.showToast({ title: '已删除 ' + targets.length + ' 个用户', icon: 'none' })
  },

  /** 管理员向指定用户发送信息（单发 / 群发） */
  _sendAdminMessage(toNicks, text) {
    const content = String(text || '').trim()
    const targets = (Array.isArray(toNicks) ? toNicks : [toNicks]).filter(Boolean)
    if (!content) {
      wx.showToast({ title: '请输入信息内容', icon: 'none' })
      return
    }
    if (!targets.length) return
    const now = Date.now()
    const msgs = this._readMsgs()
    targets.forEach((nick, i) => {
      msgs.push({
        id: 'msg-admin-' + now + '-' + i,
        buddyId: '',
        toNick: nick,
        fromNick: '管理员',
        fromAvatar: '',
        fromIntro: '管理员信息',
        text: content,
        images: [],
        video: '',
        videoThumb: '',
        voice: '',
        voiceDuration: 0,
        sentAt: now + i,
        sentText: table.formatTime(now + i),
        expireAt: 0,
        seen: false,
        cloudSynced: false
      })
    })
    this._saveMsgs(msgs)
    cloudSync.markDirty()
    cloudSync.syncAll().catch(() => {})
    wx.showToast({
      title: targets.length > 1 ? '已向 ' + targets.length + ' 位用户发送信息' : '已发送给 ' + targets[0],
      icon: 'none'
    })
  },

  /* ---------------- 超级管理员：广播（向所有注册用户发送文字 / 图片 / 视频 / 语音） ---------------- */

  /** 广播：文字输入 */
  onBcTextInput(e) {
    if (!this._bcCanManage() || this.data.bcEditReadonly) return
    this.setData({ bcText: String((e && e.detail && e.detail.value) || '') })
    this._bcDirty = true
  },

  /** 广播：选择这条信息的播放形式（弹窗公告 / 会话消息，单选） */
  onBcModePick(e) {
    if (!this._bcCanManage() || this.data.bcEditReadonly) return
    const mode = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.mode) || '').trim()
    if (mode !== 'popup' && mode !== 'message') return
    this.setData({ bcMode: mode })
    this._bcDirty = true
  },

  /** 广播：新增时选择发布范围（仅超级管理员可新增「全局信息」） */
  onBcFromPick(e) {
    if (!this._bcCanManage() || this.data.bcEditReadonly) return
    const from = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.from) || '').trim()
    if (from !== 'city' && from !== 'global') return
    if (from === 'global' && !this.data.isSuperAdmin) return
    this.setData({ bcEditFrom: from })
  },

  /** 广播：选择图片 / 视频 */
  onBcChooseMedia() {
    if (!this._bcCanManage() || this.data.bcEditReadonly) return
    const rest = 6 - (this.data.bcImages || []).length
    const hasVideo = !!this.data.bcVideo
    if (rest <= 0 && hasVideo) {
      wx.showToast({ title: '图片最多 6 张，可先删除再上传', icon: 'none' })
      return
    }
    wx.chooseMedia({
      count: Math.max(rest, hasVideo ? 0 : 1),
      mediaType: ['mix'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      maxDuration: 30,
      success: (res) => {
        const MAX_IMG = 40 * 1024 * 1024
        const MAX_VIDEO = 40 * 1024 * 1024
        const files = (res && res.tempFiles) || []
        const ok = files.filter((f) => {
          if (!f) return false
          const isVideo = f.duration != null || !!f.thumbTempFilePath
          if (isVideo) return Number(f.duration) <= 30 && (!f.size || f.size <= MAX_VIDEO)
          return !f.size || f.size <= MAX_IMG
        })
        if (!ok.length) return
        const images = (this.data.bcImages || []).slice()
        const patch = {}
        ok.forEach((f, i) => {
          const isVideo = f.duration != null || !!f.thumbTempFilePath
          if (isVideo) {
            patch.bcVideo = this._persistImage(f.tempFilePath, 'bcv' + i)
            patch.bcVideoThumb = f.thumbTempFilePath
              ? this._persistImage(f.thumbTempFilePath, 'bcvt' + i)
              : ''
          } else if (images.length < 6) {
            images.push(this._persistImage(f.tempFilePath, 'bci' + images.length))
          }
        })
        patch.bcImages = images
        this.setData(patch)
        this._bcDirty = true
      }
    })
  },

  /** 广播：删除图片 */
  onBcRemoveImage(e) {
    if (!this._bcCanManage() || this.data.bcEditReadonly) return
    const idx = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.index)
    const images = (this.data.bcImages || []).slice()
    if (idx < 0 || idx >= images.length) return
    images.splice(idx, 1)
    this.setData({ bcImages: images })
    this._bcDirty = true
  },

  /** 广播：删除视频 */
  onBcRemoveVideo() {
    if (!this._bcCanManage() || this.data.bcEditReadonly) return
    this.setData({ bcVideo: '', bcVideoThumb: '' })
    this._bcDirty = true
  },

  /** 广播：删除语音 */
  onBcRemoveVoice() {
    if (!this._bcCanManage() || this.data.bcEditReadonly) return
    this.setData({ bcVoice: '', bcVoiceDuration: 0 })
    this._bcDirty = true
  },

  /** 广播：播放已录语音 */
  onBcPlayVoice() {
    if (!this.data.bcVoice) return
    const audio = this._audio()
    audio.stop()
    audio.loop = false
    audio.src = this.data.bcVoice
    audio.play()
  },

  /** 广播：按下录音按钮（只记录起点与视觉状态，是否录音交给系统长按判定） */
  onBcRecordTouchStart(e) {
    if (this.data.recording) return
    const t = (e && ((e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]))) || null
    this._bcTouchStart = t ? { x: Number(t.clientX) || 0, y: Number(t.clientY) || 0 } : null
    this._bcTouchMoved = false
    this._bcLongPressed = false
    this.setData({ bcPressing: true })
  },

  /** 广播：系统长按事件（手指移动时系统自动取消，不会误触发录音） */
  onBcRecordLongPress() {
    if (!this._bcCanManage()) return
    if (this.data.recording || this._bcTouchMoved || this._bcLongPressed || !this.data.bcPressing) return
    this._bcLongPressed = true
    this._recTarget = 'broadcast'
    this._recorder().start({ duration: 60000, format: 'mp3', sampleRate: 16000, numberOfChannels: 1 })
    this.setData({ recording: true, bcPressing: false })
  },

  /** 广播：手指移动超过阈值即取消本次长按（划过按钮 / 滚动页面都不录音） */
  onBcRecordTouchMove(e) {
    if (this._bcLongPressed || this._bcTouchMoved || !this._bcTouchStart) return
    const t = (e && ((e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]))) || null
    if (!t) return
    const dx = Math.abs((Number(t.clientX) || 0) - this._bcTouchStart.x)
    const dy = Math.abs((Number(t.clientY) || 0) - this._bcTouchStart.y)
    if (dx > 8 || dy > 8) {
      this._bcTouchMoved = true
      if (this.data.bcPressing) this.setData({ bcPressing: false })
    }
  },

  /** 广播：松手 —— 已录音则结束；单纯短按只作提示 */
  onBcRecordTouchEnd() {
    if (this.data.bcPressing) this.setData({ bcPressing: false })
    if (this._bcLongPressed && this.data.recording && this._recTarget === 'broadcast') {
      try { this._recorder().stop() } catch (e) { /* 忽略 */ }
    } else if (!this._bcTouchMoved && !this._bcLongPressed) {
      wx.showToast({ title: '请长按录音', icon: 'none' })
    }
    this._bcTouchStart = null
    this._bcLongPressed = false
    this._bcTouchMoved = false
  },

  /** 广播：触摸被系统打断（来电 / 切后台）时收尾 */
  onBcRecordTouchCancel() {
    if (this.data.bcPressing) this.setData({ bcPressing: false })
    if (this._bcLongPressed && this.data.recording && this._recTarget === 'broadcast') {
      try { this._recorder().stop() } catch (e) { /* 忽略 */ }
    }
    this._bcTouchStart = null
    this._bcLongPressed = false
    this._bcTouchMoved = false
  },

  /** 广播：规则 —— 每天轮播轮数（输入过程中只过滤非数字，不做下限纠正，避免首位被强制成 1） */
  onBcPerDayInput(e) {
    if (!this._bcCanManage()) return
    const raw = String((e && e.detail && e.detail.value) || '')
    this.setData({ bcPerDay: raw.replace(/[^\d]/g, '') })
    this._bcDirty = true
  },

  /** 广播：规则 —— 每天轮播轮数失焦后仅截断上限，0 与空值原样保留（0 表示不播放） */
  onBcPerDayBlur(e) {
    if (!this._bcCanManage()) return
    const raw = String((e && e.detail && e.detail.value) || '').replace(/[^\d]/g, '')
    if (!raw) return
    this.setData({ bcPerDay: Math.min(parseInt(raw, 10), 99) })
  },

  /** 广播：规则 —— 弹窗间隔分钟（输入过程中只过滤非数字，不做下限纠正） */
  onBcIntervalInput(e) {
    if (!this._bcCanManage()) return
    const raw = String((e && e.detail && e.detail.value) || '')
    this.setData({ bcIntervalMin: raw.replace(/[^\d]/g, '') })
    this._bcDirty = true
  },

  /** 广播：规则 —— 弹窗间隔失焦后仅截断上限，0 与空值原样保留（0 表示不播放） */
  onBcIntervalBlur(e) {
    if (!this._bcCanManage()) return
    const raw = String((e && e.detail && e.detail.value) || '').replace(/[^\d]/g, '')
    if (!raw) return
    this.setData({ bcIntervalMin: Math.min(parseInt(raw, 10), 1440) })
  },

  /** 广播：规则 —— 弹窗无操作自动销毁秒数（输入过程中只过滤非数字） */
  onBcPopupAutoCloseInput(e) {
    if (!this._bcCanManage()) return
    const raw = String((e && e.detail && e.detail.value) || '')
    this.setData({ bcPopupAutoCloseSec: raw.replace(/[^\d]/g, '') })
    this._bcDirty = true
  },

  /** 广播：规则 —— 弹窗自动销毁失焦后截断上限；空值回默认 60 秒，0 表示不自动销毁 */
  onBcPopupAutoCloseBlur(e) {
    if (!this._bcCanManage()) return
    const raw = String((e && e.detail && e.detail.value) || '').replace(/[^\d]/g, '')
    if (!raw) {
      this.setData({ bcPopupAutoCloseSec: 60 })
      return
    }
    this.setData({ bcPopupAutoCloseSec: Math.min(parseInt(raw, 10), 3600) })
  },

  /** 广播：组装当前计划（长期有效；bumpStart=true 表示内容有变，通知所有用户重新轮播） */
  _buildBcPlan(bumpStart) {
    if (bumpStart || !this._bcStartAt) this._bcStartAt = Date.now()
    const autoCloseSec = this.data.bcPopupAutoCloseSec === '' || this.data.bcPopupAutoCloseSec == null
      ? 60
      : Math.min(3600, Math.max(0, Number(this.data.bcPopupAutoCloseSec) || 0))
    return {
      // 全局信息单独保存，不写进任何城市的 byCity 计划
      items: (this.data.bcItems || []).filter((it) => it && it.from !== 'global').slice(),
      durationDays: 0,
      perDay: Math.min(99, Math.max(0, Number(this.data.bcPerDay) || 0)),
      intervalMin: Math.min(1440, Math.max(0, Number(this.data.bcIntervalMin) || 0)),
      popupAutoCloseSec: autoCloseSec,
      startAt: this._bcStartAt
    }
  },

  /** 广播：详情 / 新增窗口内阻止点击冒泡到遮罩 */
  onBcEditorNoop() {},

  /** 广播：点击列表标题右侧的 + —— 展开新增窗口；窗口已展开时再点则收起 */
  onBcOpenEditor() {
    if (!this._bcCanManage()) return
    // 无论展开还是收起，都清空编辑状态，避免残留上一条内容 / 修改状态
    const reset = {
      bcEditIndex: -1,
      bcEditFrom: 'city',
      bcEditCityLabel: '',
      bcEditReadonly: false,
      bcText: '',
      bcImages: [],
      bcVideo: '',
      bcVideoThumb: '',
      bcVoice: '',
      bcVoiceDuration: 0,
      bcMode: 'popup'
    }
    this.setData(Object.assign({ bcShowEditor: !this.data.bcShowEditor }, reset))
  },

  /** 广播：把当前编辑区内容加入 / 更新到信息列表 */
  onBcAddItem() {
    if (!this._bcCanManage()) return
    if (this.data.bcEditReadonly) return
    const text = String(this.data.bcText || '').trim()
    const images = (this.data.bcImages || []).slice()
    const video = this.data.bcVideo || ''
    const voice = this.data.bcVoice || ''
    if (!text && !images.length && !video && !voice) {
      wx.showToast({ title: '请输入内容或添加媒体', icon: 'none' })
      return
    }
    const owner = this._bcActor()
    const items = (this.data.bcItems || []).slice()
    const idx = Number(this.data.bcEditIndex)
    const editing = idx >= 0 && idx < items.length
    // 来源：修改时沿用原条目来源；新增时按发布范围（仅超管可选全局）
    const from = editing
      ? (items[idx].from === 'global' ? 'global' : 'city')
      : (this.data.isSuperAdmin && this.data.bcEditFrom === 'global' ? 'global' : 'city')
    // 新增「所选城市」信息时，每个勾选城市各生成一条，保证列表与云端各城市计划一致
    const options = this._bcCityOptions()
    const cityTargets = from === 'global' ? ['全局']
      : (this.data.bcCities || []).filter((c, i, arr) => {
          const k = String(c || '').trim()
          return k && options.indexOf(k) >= 0 && arr.indexOf(c) === i
        }).map((c) => String(c).trim())
    if (!editing && from === 'city' && !cityTargets.length) {
      wx.showToast({ title: '请先选择发布城市', icon: 'none' })
      return
    }
    const makeItem = (city) => {
      const o = {
        id: (from === 'global' ? 'global-' : 'bc-') + Date.now() + '-' +
          Math.floor(Math.random() * 1000) + '-' + Math.floor(Math.random() * 1000),
        city: city,
        cityLabel: from === 'global' ? '全局信息' : city,
        from,
        text,
        images,
        video,
        videoThumb: this.data.bcVideoThumb || '',
        voice,
        voiceDuration: Number(this.data.bcVoiceDuration) || 0,
        mode: this.data.bcMode === 'message' ? 'message' : 'popup',
        owner,
        bySuper: this._bcIsSuperItem({ owner })
      }
      o.key = o.city + '|' + o.id
      return o
    }
    if (editing) {
      // 普通管理员不能修改超级管理员发布的广播
      if (!this.data.isSuperAdmin && this._bcIsSuperItem(items[idx])) {
        wx.showToast({ title: '超级管理员发布的广播不可修改', icon: 'none' })
        return
      }
      // 修改沿用原条目归属城市 / 来源；生成新 id，编辑过的广播会作为新内容再次收到
      items[idx] = makeItem(items[idx].city || (from === 'global' ? '全局' : (this.data.bcCity || cityTargets[0] || '')))
    } else {
      cityTargets.forEach((c) => items.push(makeItem(c)))
    }
    this.setData({
      bcItems: items,
      bcShowEditor: false,
      bcEditIndex: -1,
      bcEditFrom: 'city',
      bcEditCityLabel: '',
      bcEditReadonly: false,
      bcText: '',
      bcImages: [],
      bcVideo: '',
      bcVideoThumb: '',
      bcVoice: '',
      bcVoiceDuration: 0,
      bcMode: 'popup'
    })
    // 仅加入本地列表，需点击下方「开始广播」才发布
    this._bcDirty = true
    if (!editing && from === 'city' && cityTargets.length > 1) {
      wx.showToast({ title: '已添加到 ' + cityTargets.length + ' 个城市', icon: 'none' })
    }
  },

  /** 广播：点击信息列表项 —— 弹出该条信息的详情窗口（超管可改 / 删，普通管理员对超管条目只读） */
  onBcEditItem(e) {
    if (!this._bcCanManage()) return
    const idx = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.index)
    const item = (this.data.bcItems || [])[idx]
    if (!item) return
    const clean = this._cleanBroadcastItemMedia(item)
    this.setData({
      bcShowEditor: true,
      bcEditIndex: idx,
      bcEditFrom: item.from === 'global' ? 'global' : 'city',
      bcEditCityLabel: item.cityLabel || (item.from === 'global' ? '全局信息' : (item.city || this.data.bcCity || '')),
      bcEditReadonly: !this.data.isSuperAdmin && this._bcIsSuperItem(item),
      bcText: item.text || '',
      bcImages: (clean.images || []).slice(),
      bcVideo: clean.video || '',
      bcVideoThumb: clean.videoThumb || '',
      bcVoice: clean.voice || '',
      bcVoiceDuration: Number(item.voiceDuration) || 0,
      bcMode: item.mode === 'message' ? 'message' : 'popup'
    })
  },

  /** 广播：取消编辑 / 关闭详情窗口 */
  onBcCancelEdit() {
    if (!this._bcCanManage()) return
    this.setData({
      bcShowEditor: false,
      bcEditIndex: -1,
      bcEditFrom: 'city',
      bcEditCityLabel: '',
      bcEditReadonly: false,
      bcText: '',
      bcImages: [],
      bcVideo: '',
      bcVideoThumb: '',
      bcVoice: '',
      bcVoiceDuration: 0,
      bcMode: 'popup'
    })
  },

  /** 广播：删除某条信息 */
  onBcDeleteItem(e) {
    if (!this._bcCanManage()) return
    const idx = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.index)
    const items = (this.data.bcItems || []).slice()
    if (idx < 0 || idx >= items.length) return
    if (!this.data.isSuperAdmin && this._bcIsSuperItem(items[idx])) {
      wx.showToast({ title: '超级管理员发布的广播不可删除', icon: 'none' })
      return
    }
    wx.showModal({
      title: '删除广播信息',
      content: '确认删除这条广播信息？删除后需点击「开始广播」才会同步到云端生效。',
      confirmText: '删除',
      confirmColor: '#cf443b',
      success: (res) => {
        if (!res.confirm) return
        items.splice(idx, 1)
        this.setData({
          bcItems: items,
          bcShowEditor: this.data.bcEditIndex === idx ? false : this.data.bcShowEditor,
          bcEditIndex: this.data.bcEditIndex === idx ? -1 : this.data.bcEditIndex
        })
        this._bcDirty = true
      }
    })
  },

  /** 广播：上移某条信息（调整轮播顺序） */
  onBcMoveUp(e) {
    if (!this._bcCanManage()) return
    const idx = Number(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.index)
    const items = (this.data.bcItems || []).slice()
    if (idx <= 0 || idx >= items.length) return
    if (!this.data.isSuperAdmin && (this._bcIsSuperItem(items[idx]) || this._bcIsSuperItem(items[idx - 1]))) {
      wx.showToast({ title: '超级管理员发布的广播顺序不可调整', icon: 'none' })
      return
    }
    // 轮播按城市独立：只允许同一城市、同一来源范围内调整顺序
    if (String(items[idx].from || '') !== String(items[idx - 1].from || '') ||
        String(items[idx].city || '') !== String(items[idx - 1].city || '')) {
      wx.showToast({ title: '仅可调整同一城市内的顺序', icon: 'none' })
      return
    }
    const tmp = items[idx - 1]
    items[idx - 1] = items[idx]
    items[idx] = tmp
    this.setData({ bcItems: items })
    this._bcDirty = true
  },

  /** 普通管理员发布前：以云端原值校正 / 补回超管条目，保证超级管理员发布的广播不被增删改 */
  _bcMergeSuperItems(city, items) {
    const local = Array.isArray(items) ? items : []
    if (this.data.isSuperAdmin || !cloudSync.pullBroadcastPlan) return Promise.resolve({ items: local, startAt: 0 })
    return cloudSync.pullBroadcastPlan(city).then((remote) => {
      const remoteItems = (remote && Array.isArray(remote.items)) ? remote.items : []
      const superMap = {}
      remoteItems.forEach((it) => {
        if (!it) return
        const owner = String(it.owner || 'super')
        if (this._bcIsSuperItem({ owner })) superMap[String(it.id || '')] = it
      })
      const seen = {}
      const merged = []
      local.forEach((it) => {
        if (!it) return
        const owner = String(it.owner || 'super')
        if (this._bcIsSuperItem({ owner })) {
          const id = String(it.id || '')
          const orig = superMap[id]
          if (!orig) return // 云端已删除或本地伪造的超管条目：不再发布
          merged.push(Object.assign({}, orig, { owner: 'super', bySuper: true }))
          seen[id] = true
        } else {
          merged.push(Object.assign({}, it, { bySuper: false }))
        }
      })
      // 云端存在但本地被删掉的超管条目：按云端顺序补回
      remoteItems.forEach((it) => {
        if (!it) return
        const id = String(it.id || '')
        if (seen[id] || !superMap[id]) return
        merged.push(Object.assign({}, it, { owner: 'super', bySuper: true }))
        seen[id] = true
      })
      // 沿用该城市原有的 startAt：普通管理员发布不改变超管广播的播放节奏
      return { items: merged, startAt: Number(remote && remote.startAt) || 0 }
    }).catch(() => ({ items: local, startAt: 0 }))
  },

  /** 广播：手动开始广播（先校验城市管理权限，再批量发布到所有勾选城市）；onSaved 在发布成功后回调 */
  onBcSavePlan(onSaved) {
    if (this.data.bcSaving) return
    if (!this._bcCanManage()) return
    const options = this._bcCityOptions()
    const cities = (this.data.bcCities || []).slice()
    // 发布前再次校验管理权限：勾选城市必须全部在可选范围（普通管理员只能在授权城市内）
    if (cities.some((c) => options.indexOf(c) < 0)) {
      wx.showToast({ title: '无权发布到该城市', icon: 'none' })
      return
    }
    // 普通管理员再按授权城市列表复核一次，防止越权数据被写进云端
    if (!this.data.isSuperAdmin && cities.some((c) => this._adminManagedCities().indexOf(c) < 0)) {
      wx.showToast({ title: '无权发布到该城市', icon: 'none' })
      return
    }
    if (!cities.length) {
      wx.showToast({ title: '请先选择发布城市', icon: 'none' })
      return
    }
    const allItems = (this.data.bcItems || []).slice()
    // 城市条目按「归属城市」分组，只写入各自城市计划；未勾选城市的残留条目一律不发布
    const cityMap = {}
    cities.forEach((c) => { cityMap[c] = [] })
    let stray = 0
    allItems.forEach((it) => {
      if (!it || it.from === 'global') return
      const c = String(it.city || '').trim()
      if (cityMap[c]) cityMap[c].push(this._bcCleanItem(it))
      else stray++
    })
    const globalItems = this.data.isSuperAdmin
      ? allItems.filter((it) => it && it.from === 'global').map((it) =>
          Object.assign(this._bcCleanItem(it), { id: String(it.id || '').replace(/^global-/, '') })
        )
      : []
    const cityItemCount = Object.keys(cityMap).reduce((n, c) => n + cityMap[c].length, 0)
    // 允许删到最后一条：数据为空时也保存（清空云端），不再拦截
    const isEmpty = !cityItemCount && !globalItems.length
    if (stray) wx.showToast({ title: stray + ' 条未勾选城市的信息已忽略', icon: 'none' })
    const plan = this._buildBcPlan(!!this.data.isSuperAdmin)
    const label = cities.length > 1
      ? cities.length + ' 个城市（' + cities.slice(0, 3).join('、') + (cities.length > 3 ? '…' : '') + '）'
      : cities[0]
    wx.showModal({
      title: isEmpty ? '清空广播' : '开始广播',
      content: isEmpty
        ? '所选城市当前没有广播信息，保存后将清空这些城市的广播，确认？'
        : '将保存 ' + cityItemCount + ' 条城市广播' +
          (globalItems.length ? '、' + globalItems.length + ' 条全局信息' : '') +
          '与播放规则，发布到「' + label + '」，重置这些城市用户的播放记录并立即重新轮播，确认？',
      confirmText: isEmpty ? '清空' : '开始广播',
      confirmColor: isEmpty ? '#cf443b' : '#e07b39',
      success: (res) => {
        if (!res.confirm) return
        this.setData({ bcSaving: true })
        wx.showLoading({ title: '保存中' })
        // 串行写入：先逐个城市、再全局信息。首次发布时文档由首个 set 创建，
        // 后续走字段级 update，避免并发 set 覆盖导致城市/全局广播丢失
        const runAll = async () => {
          const results = []
          for (let i = 0; i < cities.length; i++) {
            const c = cities[i]
            const mg = await this._bcMergeSuperItems(c, cityMap[c])
            const one = Object.assign({}, plan, { items: mg.items })
            if (!this.data.isSuperAdmin && mg.startAt) one.startAt = mg.startAt
            const r = await cloudSync.saveCityBroadcastPlan(c, one)
            results.push({ city: c, r: r, plan: one })
          }
          const gr = this.data.isSuperAdmin && cloudSync.saveGlobalBroadcastPlan
            ? await cloudSync.saveGlobalBroadcastPlan(globalItems)
            : { ok: true, items: 0 }
          return { results: results, gr: gr }
        }
        runAll().then((arg) => {
          const results = arg.results || []
          const gr = arg.gr
          // [BC诊断] 临时日志：定位广播发布/接收问题后移除
          console.log('[BC诊断] 发布结果 ' + JSON.stringify(results.map((x) => ({
            city: x.city, ok: !!(x.r && x.r.ok), msg: (x.r && x.r.msg) || '', items: (x.r && x.r.items) || 0
          }))) + ' 全局=' + JSON.stringify(gr))
          wx.hideLoading()
          this.setData({ bcSaving: false })
          const failed = results.filter((x) => !x.r || !x.r.ok)
          if (failed.length || !gr || !gr.ok) {
            wx.showToast({ title: failed.length ? failed.length + ' 个城市发布失败' : '全局信息保存失败', icon: 'none' })
            return
          }
          this._bcDirty = false
          results.forEach((x) => {
            try { wx.setStorageSync(this._bcCacheKey(x.city), x.plan || (x.r && x.r.plan) || plan) } catch (e) { /* 忽略 */ }
          })
          // 按全部所选城市重载：超管会把全局信息合并回同一列表
          this._loadBroadcastPlan(this.data.bcCities)
          wx.showToast({
            title: isEmpty
              ? '已清空所选城市的广播'
              : '已发布 ' + (cityItemCount ? cities.length + ' 个城市' : '') +
                (globalItems.length ? (cityItemCount ? ' + ' : '') + '全局信息' : ''),
            icon: 'none'
          })
          if (typeof onSaved === 'function') onSaved()
        }).catch(() => {
          wx.hideLoading()
          this.setData({ bcSaving: false })
          wx.showToast({ title: '开始广播失败', icon: 'none' })
        })
      }
    })
  },

  /** 管理员页「搭子 / 球场 / 场馆管理」：与底部 tab 切换一致，直接切到对应标签页，不重新适配地图视野 */
  onAdminManage(e) {
    if (!this._guardAdminCity()) return
    const key = e.currentTarget.dataset.key
    if (!key) return
    // 标记来源：管理表单 → 下级列表关闭时回管理表单
    this._adminFromMenu = true
    if (this.data.showMenu) this.closeMenu()
    const tabs = this._tabsData(this.data.isAdmin)
    const curTab = tabs.find((t) => t.key === this.data.activeTab)
    // 目标分类就是当前激活分类：只关闭管理面板并展开列表，不重建列表 / 不重绘地图
    if (key === this.data.activeTab) {
      const hadReviewFocus = !!this.data.reviewFocus
      const patch = this._adminSubPatch({
        showProfile: false,
        showList: true,
        activeLabel: curTab ? curTab.label : this.data.activeLabel,
      })
      if (hadReviewFocus) this.setData(patch, () => this._syncMarkers())
      else this.setData(patch)
      return
    }
    this.applyTab(key, { fit: false, showList: true })
  },

  /* ---------------- 超级管理员：reset（两栏：城市多选 / 欢迎词 + 场馆数据） ---------------- */

  /** 生成 reset 城市选项（带是否已选标记） */
  _buildResetOptCityOptions(names, selected) {
    const sel = selected || []
    return (names || []).map((name) => ({
      name,
      code: cityCode(name),
      on: sel.indexOf(name) >= 0
    }))
  },

  /** 初始化「重建数据」页：共用城市选择 + 数据重置（欢迎词 / 场馆数据）选项，返回 patch */
  _initResetOptData() {
    const names = (this.data.cityNames && this.data.cityNames.length ? this.data.cityNames : CITY_NAMES) || []
    return {
      rebuildSubTab: 'reset',
      rebuildCities: [],
      rebuildCityOptions: this._buildResetCityOptions(names, []),
      resetOptWelcome: false,
      resetOptVenueAll: false,
      resetOptRunning: false,
      resetDefaultWelcome: RESET_DEFAULT_WELCOME
    }
  },

  /** 重建数据页：切换并列 Tab（数据重置 / 一键清空） */
  onRebuildSubTab(e) {
    const sub = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.sub) || '').trim()
    if (!sub || sub === this.data.rebuildSubTab) return
    const patch = { rebuildSubTab: sub }
    this.setData(patch)
    // 切到「一键清空」时读取上次清空时间
    if (sub === 'clear') this._loadResetCityLastText()
  },

  /** 重建数据页：共用城市选择 —— 点击切换选中 */
  onRebuildCityToggle(e) {
    const city = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.city) || '').trim()
    if (!city) return
    const selected = (this.data.rebuildCities || []).slice()
    const idx = selected.indexOf(city)
    if (idx >= 0) selected.splice(idx, 1)
    else selected.push(city)
    const names = (this.data.cityNames && this.data.cityNames.length ? this.data.cityNames : CITY_NAMES) || []
    this.setData({
      rebuildCities: selected,
      rebuildCityOptions: this._buildResetCityOptions(names, selected)
    })
  },

  /** 重建数据页：共用城市选择 —— 全选 / 清空 */
  onRebuildCityAll() {
    const names = (this.data.cityNames && this.data.cityNames.length ? this.data.cityNames : CITY_NAMES) || []
    this.setData({
      rebuildCities: names.slice(),
      rebuildCityOptions: this._buildResetCityOptions(names, names)
    })
  },
  onRebuildCityNone() {
    const names = (this.data.cityNames && this.data.cityNames.length ? this.data.cityNames : CITY_NAMES) || []
    this.setData({ rebuildCities: [], rebuildCityOptions: this._buildResetCityOptions(names, []) })
  },

  /** 读取上次清空数据表时间（进入「一键清空」Tab 时） */
  _loadResetCityLastText() {
    this.setData({ resetCityLastText: '读取中...' })
    cloudSync.resetCityCollections({ info: true }).then((r) => {
      this.setData({ resetCityLastText: this._formatResetLastText(r) })
    }).catch(() => {
      this.setData({ resetCityLastText: '暂无清空记录' })
    })
  },

  /** 一键清空所选城市（共用城市选择） */
  async onRebuildClearConfirm() {
    if (!this._adminIsSuper()) {
      wx.showToast({ title: '仅超级管理员可操作', icon: 'none' })
      return
    }
    const selected = (this.data.rebuildCities || [])
      .map((c) => String(c || '').trim())
      .filter(Boolean)
    if (!selected.length) {
      wx.showToast({ title: '请选择要清空的城市', icon: 'none' })
      return
    }
    await this._resetCitiesData(selected)
    this._loadResetCityLastText()
  },

  /** reset 面板：切换欢迎词勾选（勾选后内容为默认值） */
  onResetOptWelcomeToggle() {
    this.setData({ resetOptWelcome: !this.data.resetOptWelcome })
  },

  /** reset 面板：切换场馆数据开关（底层按 venue.json 自动区分免费球场 / 运动场馆） */
  onResetOptVenueToggle() {
    this.setData({ resetOptVenueAll: !this.data.resetOptVenueAll })
  },

  /** 将所选城市的欢迎词设为默认值（写入本地欢迎词配置） */
  _applyResetWelcome(cities, text) {
    let prev = {}
    try {
      prev = wx.getStorageSync(ADMIN_SWITCH_KEY) || {}
    } catch (e) {
      prev = {}
    }
    const welcomeByCity = Object.assign({}, (prev && prev.welcomeByCity) || {})
    const value = String(text || RESET_DEFAULT_WELCOME).slice(0, 20)
    ;(cities || []).forEach((city) => {
      welcomeByCity[city] = { on: true, text: value }
    })
    try {
      wx.setStorageSync(ADMIN_SWITCH_KEY, Object.assign({}, prev, { welcomeByCity }))
    } catch (e) {
      /* 忽略存储失败 */
    }
    const cur = this._currentCity()
    if ((cities || []).indexOf(cur) >= 0) {
      this.setData({
        adminWelcomeOn: true,
        adminWelcomeText: value,
        welcomeCustomText: value
      })
    }
  },

  /** reset 面板：确定执行（欢迎词 / 场馆数据清空并回填） */
  async onResetOptConfirm() {
    if (this.data.resetOptRunning) return
    const cities = (this.data.rebuildCities || []).slice()
    const welcome = !!this.data.resetOptWelcome
    const resetVenue = !!this.data.resetOptVenueAll
    if (!cities.length) {
      wx.showToast({ title: '请选择城市', icon: 'none' })
      return
    }
    if (!welcome && !resetVenue) {
      wx.showToast({ title: '请开启欢迎词或场馆数据', icon: 'none' })
      return
    }
    this.setData({ resetOptRunning: true })
    let venueRes = null
    if (resetVenue) {
      try {
        venueRes = await cloudSync.resetCityPoiData({ cities, bases: RESET_VENUE_BASES.slice() })
      } catch (e) {
        venueRes = { ok: false, msg: (e && (e.message || e.errMsg)) || '重置失败' }
      }
      if (venueRes && venueRes.ok) {
        // 本地缓存已整表替换，云端由 poiLocal 异步直写；这里只刷新当前端展示
        const cur = this._currentCity()
        if (cities.indexOf(cur) >= 0) {
          try { table.invalidateCache() } catch (e) { /* 忽略 */ }
          this._tabPoiCity = ''
          this._tabPoiLoaded = false
          this._loadTabPoiVenues()
          if (this._sportPoiCfg) this._loadSportPoiVenues()
        }
      }
    }
    this.setData({ resetOptRunning: false })
    if (venueRes && !venueRes.ok) {
      wx.showModal({ title: '数据重置失败', content: venueRes.msg || '场馆数据重置失败', showCancel: false })
      return
    }
    if (welcome) this._applyResetWelcome(cities, RESET_DEFAULT_WELCOME)
    // 执行成功后复位选择项，回到初始状态（数据重置为内联表单，不再关闭弹窗）
    this.setData(this._initResetOptData())
    const lines = []
    if (welcome) lines.push('欢迎词已重置为：' + RESET_DEFAULT_WELCOME)
    if (venueRes) lines.push(venueRes.msg || '场馆数据已重置')
    wx.showModal({
      title: '数据重置完成',
      content: (cities.join('、') ? '城市：' + cities.join('、') + '\n' : '') + lines.join('\n'),
      showCancel: false
    })
  },

  /** 上次清空处理时间文本 */
  _formatResetLastText(r) {
    if (!r || !r.ok || !Number(r.lastAt)) return '暂无清空记录'
    const t = String(r.lastTimeText || '').trim()
    const city = String(r.lastCity || '').trim()
    const code = String(r.lastCode || '').trim()
    const who = city ? city + (code ? '(' + code + ')' : '') : ''
    const result = r.lastOk === false ? '失败' : '成功'
    return (t || '') + (who ? ' ' + who : '') + ' ' + result
  },

  /** 生成清空城市选项（带是否已选标记，WXML 不支持 indexOf） */
  _buildResetCityOptions(names, selected) {
    const sel = selected || []
    return (names || []).map((name) => ({
      name,
      code: cityCode(name),
      on: sel.indexOf(name) >= 0
    }))
  },

  /** 城市选择弹窗：确定后逐个城市清空分表 */
  async onResetCityConfirm() {
    const selected = (this.data.resetCitySelected || [])
      .map((c) => String(c || '').trim())
      .filter(Boolean)
    if (!selected.length) {
      wx.showToast({ title: '请选择要清空的城市', icon: 'none' })
      return
    }
    this.setData({ showResetCityPicker: false })
    await this._resetCitiesData(selected)
  },

  /** 城市选择弹窗底部：全库清空（保留管理员相关 / user / 场馆详情 / 搭子 / 搭子联系数据，其余场馆表清除并重建，并自动重建所有城市空表） */
  onResetAllCollections() {
    wx.showModal({
      title: '全库清空',
      content: '将清除并重建其余场馆数据表（poi / 场馆补充等），删除残留老表，并自动为所有城市重建数据空表；保留管理员相关表（含后加管理员）、user、场馆详情、搭子、搭子联系数据。数据不可恢复，确定继续？',
      confirmText: '确定清空',
      confirmColor: '#dc2626',
      success: (r) => {
        if (r && r.confirm) this._wipeAllCollections()
      }
    })
  },

  /** 读取全库清空进度（中断续跑） */
  _loadWipeProgress() {
    try {
      const p = wx.getStorageSync(WIPE_PROGRESS_KEY)
      if (p && typeof p === 'object' && (p.phase === 'wipe' || p.phase === 'init')) return p
    } catch (e) { /* 忽略 */ }
    return null
  },

  /** 保存全库清空进度（中断续跑） */
  _saveWipeProgress(p) {
    try {
      const data = Object.assign({}, p, { updatedAt: Date.now() })
      wx.setStorageSync(WIPE_PROGRESS_KEY, data)
      return data
    } catch (e) {
      return p
    }
  },

  /** 清理全库清空进度 */
  _clearWipeProgress() {
    try { wx.removeStorageSync(WIPE_PROGRESS_KEY) } catch (e) { /* 忽略 */ }
  },

  /** 合并失败记录：成功的移除，失败的记录索引 */
  _mergeWipeFailed(prev, okNames, failedList, phase) {
    const map = {}
    ;(prev || []).forEach((f) => { if (f && f.name) map[f.name] = f })
    ;(okNames || []).forEach((n) => { if (n) delete map[n] })
    ;(failedList || []).forEach((f) => {
      if (!f || !f.name) return
      const idx = Number(f.index)
      map[f.name] = {
        index: isNaN(idx) ? -1 : idx,
        name: f.name,
        msg: f.msg || '',
        phase: phase || 'wipe'
      }
    })
    return Object.keys(map).map((k) => map[k])
  },

  /** 全库清空：循环调用 admin 的 wipeAll（保留表不动，其余场馆表删后重建），再自动重建所有城市空表；支持断点续跑 */
  async _wipeAllCollections() {
    const saved = this._loadWipeProgress()
    const resumed = !!saved
    const progress = saved || {
      phase: 'wipe',
      index: 0,
      pending: [],
      failed: [],
      deletedTotal: 0,
      recreatedTotal: 0,
      createdTables: 0,
      tableTotal: 0,
      kept: []
    }
    progress.phase = progress.phase === 'init' ? 'init' : 'wipe'
    progress.pending = Array.isArray(progress.pending) ? progress.pending.map(String).filter(Boolean) : []
    progress.failed = Array.isArray(progress.failed) ? progress.failed : []
    progress.kept = Array.isArray(progress.kept) ? progress.kept : []
    progress.index = Number(progress.index) || 0
    progress.deletedTotal = Number(progress.deletedTotal) || 0
    progress.recreatedTotal = Number(progress.recreatedTotal) || 0
    progress.createdTables = Number(progress.createdTables) || 0
    progress.tableTotal = Number(progress.tableTotal) || 0

    wx.showLoading({ title: resumed ? '继续全库清空...' : '全库清空中...', mask: true })
    let errMsg = ''
    let remaining = progress.pending.slice()
    const save = () => {
      progress.pending = remaining.slice()
      this._saveWipeProgress(progress)
    }
    try {
      // 阶段一：清理并重建场馆表
      if (progress.phase === 'wipe') {
        for (let round = 0; round < 500; round++) {
          wx.showLoading({ title: (resumed ? '续跑清空 ' : '全库清空 ') + (round + 1) + '...', mask: true })
          const payload = { wipeAll: true, limit: 6 }
          if (remaining.length) payload.only = remaining.slice()
          const w = await cloudSync.resetCityCollections(payload)
          if (!w) {
            errMsg = '全库清空失败（无返回）'
            break
          }
          const deleted = Array.isArray(w.deleted) ? w.deleted : []
          const recreated = Array.isArray(w.recreated) ? w.recreated : []
          const failedList = Array.isArray(w.failed) ? w.failed : []
          const todo = Array.isArray(w.todo) ? w.todo : []
          const queue = remaining.length ? remaining.slice() : todo
          const failedMapped = failedList.map((f) => {
            const i = queue.indexOf(f.name)
            return {
              name: f.name,
              msg: f.msg || '',
              index: i >= 0 ? i : (isNaN(Number(f.index)) ? -1 : Number(f.index))
            }
          })
          progress.deletedTotal += Number(w.deletedCount) || 0
          progress.recreatedTotal += Number(w.recreatedCount) || 0
          if (Array.isArray(w.kept) && w.kept.length) progress.kept = w.kept
          const okNames = deleted.concat(recreated)
          progress.failed = this._mergeWipeFailed(progress.failed, okNames, failedMapped, 'wipe')
          progress.index += todo.length
            ? todo.filter((n) => okNames.indexOf(n) >= 0).length
            : okNames.length
          // 超时 / 异常返回时没有 remaining 字段：保留原待处理队列，下次续跑不丢项
          if (Array.isArray(w.remaining)) remaining = w.remaining.map(String)
          save()
          if (failedList.length || !w.ok) {
            errMsg = (w && w.msg) || '全库清空失败'
            break
          }
          if (!remaining.length) break
          if (!w.deletedCount && !w.recreatedCount) {
            errMsg = '仍有集合无法清理：' + remaining.join('、')
            progress.failed = this._mergeWipeFailed(
              progress.failed,
              [],
              remaining.map((n, i) => ({ name: n, index: i, msg: '无法清理' })),
              'wipe'
            )
            save()
            break
          }
        }
        if (!errMsg && remaining.length) {
          errMsg = '已达单次最大轮次，仍有 ' + remaining.length + ' 个集合待清理'
          save()
        }
        if (!errMsg && !remaining.length) {
          progress.phase = 'init'
          progress.pending = []
          progress.index = 0
          remaining = []
          save()
        }
      }
      // 阶段二：自动重建所有城市的数据空表（已存在的跳过，缺失的创建）
      if (!errMsg && progress.phase === 'init') {
        for (let round = 0; round < 500; round++) {
          wx.showLoading({ title: (resumed ? '续跑建表 ' : '重建城市分表 ') + (round + 1) + '...', mask: true })
          const payload = { initAll: true, limit: 30 }
          if (remaining.length) payload.only = remaining.slice()
          const r = await cloudSync.resetCityCollections(payload)
          if (!r) {
            errMsg = '重建城市分表失败（无返回）'
            break
          }
          const created = Array.isArray(r.created) ? r.created : []
          const failedList = Array.isArray(r.failed) ? r.failed : []
          const todo = Array.isArray(r.todo) ? r.todo : []
          const queue = remaining.length ? remaining.slice() : todo
          const failedMapped = failedList.map((f) => {
            const i = queue.indexOf(f.name)
            return {
              name: f.name,
              msg: f.msg || '',
              index: i >= 0 ? i : (isNaN(Number(f.index)) ? -1 : Number(f.index))
            }
          })
          progress.createdTables += Number(r.createdCount) || 0
          progress.tableTotal = Number(r.total) || progress.tableTotal
          progress.failed = this._mergeWipeFailed(progress.failed, created, failedMapped, 'init')
          progress.index += created.length || (Number(r.createdCount) || 0)
          // 超时 / 异常返回时没有 remaining 字段：保留原待处理队列，下次续跑不丢项
          if (Array.isArray(r.remaining)) remaining = r.remaining.map(String)
          save()
          if (failedList.length || !r.ok) {
            errMsg = (r && r.msg) || '重建城市分表失败'
            break
          }
          if (!remaining.length) break
          if (!r.createdCount) {
            errMsg = '仍有分表未能创建：' + remaining.slice(0, 10).join('、') +
              (remaining.length > 10 ? ' 等 ' + remaining.length + ' 张' : '')
            progress.failed = this._mergeWipeFailed(
              progress.failed,
              [],
              remaining.map((n, i) => ({ name: n, index: i, msg: '无法创建' })),
              'init'
            )
            save()
            break
          }
        }
        if (!errMsg && remaining.length) {
          errMsg = '已达单次最大轮次，仍有 ' + remaining.length + ' 张分表待创建'
          save()
        }
      }
    } catch (e) {
      errMsg = (e && (e.message || e.errMsg)) || '异常'
      save()
    }
    wx.hideLoading()
    if (errMsg) {
      const failedAll = progress.failed || []
      const failedText = failedAll.length
        ? failedAll.slice(0, 10).map((f) => f.name + '（索引 ' + f.index + '）').join('、') +
          (failedAll.length > 10 ? ' 等 ' + failedAll.length + ' 个' : '')
        : ''
      wx.showModal({
        title: '全库清空失败',
        content: errMsg + '\n' +
          (failedText ? '失败索引：' + failedText + '\n' : '') +
          '已删除 ' + progress.deletedTotal + ' 个、重建空表 ' + progress.recreatedTotal + ' 个、新建城市分表 ' + progress.createdTables + ' 张，待处理剩余 ' + remaining.length + ' 个' +
          (remaining.length ? '（' + remaining.slice(0, 10).join('、') + (remaining.length > 10 ? ' 等' : '') + '）' : '') +
          '\n进度已保存，再次运行「全库清空」将从中断处继续',
        showCancel: false
      })
      return
    }
    this._clearWipeProgress()
    const kept = progress.kept || []
    const keptText = kept.length > 10
      ? kept.slice(0, 10).join('、') + ' 等 ' + kept.length + ' 个'
      : (kept.join('、') || '无')
    wx.showModal({
      title: '全库清空完成',
      content: '已删除 ' + progress.deletedTotal + ' 个、重建空表 ' + progress.recreatedTotal + ' 个；' +
        '已自动重建所有城市空表：本轮新建 ' + progress.createdTables + ' 张（共 ' + progress.tableTotal + ' 张）。\n' +
        '保留 ' + kept.length + ' 个：' + keptText +
        '\n（管理员相关表、user、场馆详情、搭子、搭子联系数据已保留）',
      showCancel: false
    })
  },

  /** 逐城市逐表清空：删除后立即重建空表，最后逐表校验 */
  async _resetCitiesData(cities) {
    const list = (cities || []).map((c) => String(c || '').trim()).filter(Boolean)
    if (!list.length) return
    wx.showLoading({ title: '读取分表...', mask: true })
    let res = null
    const verifyByCity = []
    // 写入清空操作日志（失败不影响主流程）
    const writeLog = async (city, code, ok, detail) => {
      try {
        await cloudSync.resetCityCollections({ log: true, city, code, ok, detail })
      } catch (e) {
        /* 日志写入失败不影响清空结果 */
      }
    }
    try {
      let failedMsg = ''
      let doneCities = 0
      for (let ci = 0; ci < list.length && !failedMsg; ci++) {
        const city = list[ci]
        const code = cityCode(city)
        let cityErr = ''
        let detail = ''
        // 先取该城市分表清单，再逐表调用云函数（每次只处理一张表，避免单次执行超时）
        const plan = await cloudSync.resetCityCollections({ codes: [code], plan: true })
        if (!plan || !plan.ok) {
          cityErr = (plan && plan.msg) || '读取城市分表清单失败'
        } else {
          const tables = Array.isArray(plan.targets) ? plan.targets : []
          const legacy = Array.isArray(plan.legacyDrops) ? plan.legacyDrops : []
          const total = tables.length
          let done = 0
          for (let i = 0; i < total; i++) {
            wx.showLoading({
              title: (list.length > 1 ? city + ' ' : '清空 ') + (i + 1) + '/' + total,
              mask: true
            })
            const r = await cloudSync.resetCityCollections({ codes: [code], only: [tables[i]] })
            if (!r || !r.ok) {
              cityErr = (r && r.msg) || ('清空 ' + tables[i] + ' 失败')
              break
            }
            done++
          }
          if (cityErr) {
            cityErr += '（已完成 ' + done + '/' + total + ' 张分表）'
          } else if (legacy.length) {
            wx.showLoading({ title: '清理旧分表...', mask: true })
            const r = await cloudSync.resetCityCollections({ codes: [code], only: legacy })
            if (!r || !r.ok) cityErr = (r && r.msg) || '清理旧分表失败'
          }
          if (!cityErr) {
            // 逐表校验：确认每张分表存在且文档数为 0
            wx.showLoading({ title: '校验中...', mask: true })
            const v = await cloudSync.resetCityCollections({ codes: [code], verify: true })
            verifyByCity.push({
              city,
              code,
              ok: !!(v && v.ok),
              tables: (v && Array.isArray(v.tables)) ? v.tables : []
            })
            if (!v || !v.ok) {
              cityErr = (v && v.msg) || '清空校验失败'
            } else {
              detail = total + ' 张分表均已清空(0条)' +
                (legacy.length ? '，清理旧版分表 ' + legacy.length + ' 张' : '')
            }
          }
        }
        // 每个城市的删除操作记入日志（成功 / 失败都记）
        await writeLog(city, code, !cityErr, cityErr || detail)
        if (cityErr) {
          failedMsg = city + '：' + cityErr
          break
        }
        doneCities++
      }
      res = failedMsg
        ? { ok: false, msg: failedMsg }
        : { ok: true, msg: '已清空 ' + doneCities + ' 个城市的数据表' }
    } catch (e) {
      res = { ok: false, msg: (e && (e.message || e.errMsg)) || '异常' }
    }
    wx.hideLoading()
    // 校验结果文本：单城市逐表列出；多城市每城市一行汇总（有异常时列出具体表）
    const buildVerifyText = () => {
      const multi = verifyByCity.length > 1
      return verifyByCity.map((v) => {
        const tables = v.tables || []
        const bad = tables.filter((t) => !(t.exists && t.count === 0))
        if (!multi && tables.length) {
          const lines = tables.map((t) => (
            t.name + '：' + (t.exists ? (t.count === 0 ? '已清空(0条)' : t.count + '条') : '不存在')
          ))
          return v.city + '(' + v.code + ')\n' + lines.join('\n')
        }
        if (bad.length) {
          return v.city + '(' + v.code + ')：未清空 ' + bad.length + ' 张（' +
            bad.map((t) => t.name + (t.exists ? '(' + t.count + '条)' : '(不存在)')).join('、') + '）'
        }
        return v.city + '(' + v.code + ')：' + tables.length + ' 张分表均已清空(0条)'
      }).join('\n\n')
    }
    if (res && res.ok) {
      // 清空成功：本机立即清掉所选城市缓存并全量同步云端空表，避免超管端仍显示旧数据
      wx.showLoading({ title: '同步云端数据...', mask: true })
      try {
        cloudSync.clearLocalCityData(list)
        await cloudSync.syncAll({ forceFull: true })
        this._tabPoiCity = ''
        this._tabPoiLoaded = false
        this._loadTabPoiVenues()
        if (this._sportPoiCfg) this._loadSportPoiVenues()
        this._refreshList()
        setTimeout(() => this._syncMarkers && this._syncMarkers(), 80)
      } catch (e) {
        /* 同步失败不阻断清空结果提示 */
      }
      wx.hideLoading()
      // 清空成功：返回后台管理主页
      this._closeAdminSub()
      const text = buildVerifyText()
      if (text) {
        wx.showModal({
          title: '清空校验',
          content: text,
          showCancel: false
        })
      } else {
        wx.showToast({ title: res.msg || '已清空', icon: 'none' })
      }
    } else {
      const text = buildVerifyText()
      wx.showModal({
        title: '清空失败',
        content: ((res && res.msg) || '清空失败') + (text ? '\n\n' + text : ''),
        showCancel: false
      })
    }
  },

  /** 超级管理员入口：仅超级管理员账号登录后可见 */
  onSuperAdminOpen() {
    if (!this.data.isSuperAdmin) {
      wx.showToast({ title: '仅超级管理员可操作', icon: 'none' })
      return
    }
    const runCity = this._currentCity()
    this._openAdminSub(ADMIN_SUB.SUPER_ADMIN, Object.assign({
      newAdminCityOptions: this._buildNewAdminCityOptions([]),
      superHotSports: [],
      superHotCity: runCity || '',
      superHotSportOptions: this._buildSuperHotSportOptions([], runCity),
      superHotCityOptions: this._buildSuperHotCityOptions(runCity),
      adminNameList: this._adminNameTags()
    }, this._initResetOptData()), () => {
      this._refreshAdminDeleteList()
      // 进入超管面板即刷新待归档计数（「过期归档」tab 角标），只读取提示、不触发归档
      this._loadArchivePending()
      // 切换子页后滚回顶部
      try { wx.pageScrollTo({ scrollTop: 0, duration: 0 }) } catch (e) { /* 忽略 */ }
    })
  },

  /** 超级管理员子页：返回后台管理主页 */
  onSuperAdminBack() {
    this._closeAdminSub()
  },

  /** 超级管理员页面：切换顶部功能选项（重建数据 / 全局logo / 添加管理员 / 开发者工具 等） */
  onSuperTabTap(e) {
    const tab = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.tab) || '').trim()
    if (!tab || tab === this.data.superTab) return
    const patch = {
      superTab: tab,
      showNewAdminCityList: false,
      showAdminDeleteList: false,
      devToolSelected: '',
      devToolResult: ''
    }
    if (tab === 'adminAuth' || tab === 'deleteAdmin' || tab === 'addAdmin') {
      // 进入管理授权：默认添加授权子 tab，并刷新已授权管理员列表
      patch.adminAuthSubTab = 'add'
      patch.newAdminCityOptions = this._buildNewAdminCityOptions(this.data.newAdminCities || [])
      const list = this._adminAccounts().map((a) => {
        const name = String((a && a.name) || '').trim()
        const cities = this._accountCities(a)
        return { name, label: name + '（' + (cities.join('、') || '未授权城市') + '）' }
      })
      patch.adminDeleteList = list
      patch.adminDeleteSelected = list.some((x) => x.name === this.data.adminDeleteSelected) ? this.data.adminDeleteSelected : ''
      patch.adminNameList = this._adminNameTags()
    }
    if (tab === 'reset') {
      Object.assign(patch, this._initResetOptData())
    }
    if (tab === 'warmBuddy') {
      const city = this.data.superHotCity || ''
      patch.superHotMode = 'add'
      patch.superHotCityOptions = this._buildSuperHotCityOptions(city)
      patch.superHotSportOptions = this._buildSuperHotSportOptions(this.data.superHotSports || [], city)
    }
    if (tab === 'globalLogo') {
      this._loadSuperDefaultLogos()
    }
    if (tab === 'archive') {
      // 进入「过期归档」：刷新待归档累计提醒与历史表统计（只读，不触发任何归档）
      this._loadArchivePending()
      this._loadHistoryStats()
    }
    this.setData(patch)
  },

  /* ---------------- 管理员：广播（按城市发布 / 查看） ---------------- */

  /** 广播：增删改 / 发布的统一权限守卫（超管不限城市，普通管理员必须有授权城市） */
  _bcCanManage() {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '请先登录管理员', icon: 'none' })
      return false
    }
    if (!this.data.isSuperAdmin && !this._adminManagedCities().length) {
      wx.showToast({ title: '暂无城市管理授权', icon: 'none' })
      return false
    }
    return true
  },

  /** 广播发布者标识：超管固定 'super'，普通管理员用昵称区分 */
  _bcActor() {
    if (this.data.isSuperAdmin) return 'super'
    const nick = String((this._readProfile() || {}).nickname || '').trim()
    return 'admin:' + (nick || 'unknown')
  },

  /** 是否超级管理员发布的广播：无 owner 的历史数据一律按超管发布处理（保守只读） */
  _bcIsSuperItem(it) {
    const owner = String((it && it.owner) || 'super')
    return owner === 'super' || owner.indexOf('admin:') !== 0
  },

  /** 当前账号可选择发布广播的城市：超管为全部城市，普通管理员为授权城市 */
  _bcCityOptions() {
    const names = (this.data.cityNames && this.data.cityNames.length ? this.data.cityNames : CITY_NAMES) || []
    if (this.data.isSuperAdmin) return names.slice()
    return this._adminManagedCities().slice()
  },

  /** 用户端广播计划本地缓存 key：按城市分开，避免切换城市串计划 */
  _bcCacheKey(city) {
    return BC_PLAN_CACHE_KEY + '_' + String(city || this._currentCity()).trim()
  },

  /** 管理员主页面「广播」入口：先校验管理权限 */
  onAdminBroadcastOpen() {
    if (!this.data.isAdmin) {
      wx.showToast({ title: '请先登录管理员', icon: 'none' })
      return
    }
    const options = this._bcCityOptions()
    if (!options.length) {
      wx.showToast({ title: '暂无城市管理授权，无法发布广播', icon: 'none' })
      return
    }
    const cur = String(this._currentCity()).trim()
    const city = options.indexOf(cur) >= 0 ? cur : options[0]
    this._bcDirty = false
    this._bcStartAt = 0
    this._openAdminSub(ADMIN_SUB.BROADCAST, {
      bcCity: city,
      bcCityOptions: options,
      bcCities: [city],
      bcCityCells: options.map((name) => ({ name: name, on: name === city })),
      bcShowCityPicker: options.length > 1,
      bcCanBatch: !!this.data.isSuperAdmin,
      bcSaveLabel: '开始广播（' + city + '）'
    }, () => {
      // 一次载入所选城市计划（超管同时并入全局信息），避免两次载入互相覆盖
      this._loadBroadcastPlan([city])
      try { wx.pageScrollTo({ scrollTop: 0, duration: 0 }) } catch (e) { /* 忽略 */ }
    })
  },

  /** 广播子页返回后台管理主页；有未发布改动时先提示，避免删除/新增被静默丢弃 */
  onAdminBroadcastBack() {
    if (this._bcDirty) {
      wx.showModal({
        title: '有未发布的改动',
        content: '广播信息有未「开始广播」的增删改，直接返回将丢失。是否保存并返回？',
        confirmText: '保存并返回',
        cancelText: '放弃改动',
        success: (res) => {
          if (res.confirm) {
            // 走开始广播流程，发布成功后自动返回
            this.onBcSavePlan(() => this._closeAdminSub())
          } else {
            this._bcDirty = false
            this._closeAdminSub()
          }
        }
      })
      return
    }
    this._bcDirty = false
    this._closeAdminSub()
  },

  /** 广播：按已勾选城市刷新选择框与发布按钮文案；列表随勾选集合整体重载 */
  _bcSetCities(cities) {
    if (!this.data.isAdmin) return
    const options = this._bcCityOptions()
    const picked = (cities || []).filter((c, i, arr) => options.indexOf(c) >= 0 && arr.indexOf(c) === i)
    const prevKey = this._bcCitiesKey(this.data.bcCities)
    const nextKey = this._bcCitiesKey(picked)
    this.setData({
      bcCities: picked,
      bcCity: picked.length ? picked[0] : String(this.data.bcCity || '').trim(),
      bcCityCells: options.map((name) => ({ name: name, on: picked.indexOf(name) >= 0 })),
      bcSaveLabel: picked.length > 1
        ? '开始广播（' + picked.length + ' 个城市）'
        : (picked.length ? '开始广播（' + picked[0] + '）' : '开始广播')
    })
    // 只显示所选城市的信息：勾选集合任意变化都重新合并所有所选城市的条目
    if (nextKey !== prevKey) {
      if (this._bcDirty) wx.showToast({ title: '有未发布的改动，请先开始广播', icon: 'none' })
      else this._loadBroadcastPlan(picked)
    }
  },

  /** 广播：点击城市胶囊 —— 选中 / 再点取消 */
  onBcCityToggle(e) {
    if (!this._bcCanManage()) return
    const city = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.city) || '').trim()
    if (!city || this._bcCityOptions().indexOf(city) < 0) {
      wx.showToast({ title: '无权发布到该城市', icon: 'none' })
      return
    }
    const picked = (this.data.bcCities || []).slice()
    const i = picked.indexOf(city)
    if (i >= 0) picked.splice(i, 1)
    else picked.push(city)
    this._bcSetCities(picked)
  },

  /** 广播：全选所有可选城市（超级管理员） */
  onBcCityAll() {
    if (!this.data.isSuperAdmin || !this._bcCanManage()) return
    this._bcSetCities(this._bcCityOptions().slice())
  },

  /** 广播：反选（超级管理员） */
  onBcCityInvert() {
    if (!this.data.isSuperAdmin || !this._bcCanManage()) return
    const cur = this.data.bcCities || []
    this._bcSetCities(this._bcCityOptions().filter((c) => cur.indexOf(c) < 0))
  },

  /** 广播：当前勾选城市集合的签名，用于载入竞态校验 */
  _bcCitiesKey(arr) {
    const list = Array.isArray(arr) ? arr : (this.data.bcCities || [])
    return list.map((c) => String(c || '').trim()).filter(Boolean).join('|')
  },

  /** 广播：列表条目 → 写入云端的干净对象（去掉编辑区辅助字段） */
  _bcCleanItem(it) {
    const o = it || {}
    return {
      id: String(o.id || ''),
      text: String(o.text || ''),
      images: Array.isArray(o.images) ? o.images : [],
      video: o.video || '',
      videoThumb: o.videoThumb || '',
      voice: o.voice || '',
      voiceDuration: Number(o.voiceDuration) || 0,
      mode: o.mode === 'message' ? 'message' : 'popup',
      owner: String(o.owner || 'super')
    }
  },

  /** 广播：载入「所有已勾选城市」的广播信息（普通管理员仅授权城市），超管额外并入全局信息 */
  _loadBroadcastPlan(input) {
    if (!cloudSync.pullBroadcastPlan || !this.data.isAdmin) return
    const options = this._bcCityOptions()
    let picked = Array.isArray(input) ? input.slice()
      : (input === undefined || input === null || input === '')
        ? (this.data.bcCities || []).slice()
        : [input]
    picked = picked.map((c) => String(c || '').trim())
      .filter((c, i, arr) => c && options.indexOf(c) >= 0 && arr.indexOf(c) === i)
    // 未勾选任何城市：清空列表，避免残留其他城市的信息
    if (!picked.length) {
      if ((this.data.bcItems || []).length) this.setData({ bcItems: [] })
      return
    }
    // 本地有编辑但未点「开始广播」时，不用云端旧计划覆盖编辑区
    if (this._bcDirty) return
    const reqKey = this._bcCitiesKey(picked)
    const norm = (it, i, city, from) => {
      const o = it || {}
      const base = {
        text: String(o.text || ''),
        images: Array.isArray(o.images) ? o.images : [],
        video: o.video || '',
        videoThumb: o.videoThumb || '',
        voice: o.voice || '',
        voiceDuration: Number(o.voiceDuration) || 0,
        mode: o.mode === 'message' ? 'message' : 'popup',
        owner: String(o.owner || 'super'),
        bySuper: this._bcIsSuperItem(o),
        from: from
      }
      if (from === 'global') {
        base.id = 'global-' + String(o.id || ('bcg' + i)).replace(/^global-/, '')
        base.city = '全局'
        base.cityLabel = '全局信息'
      } else {
        base.id = String(o.id || ('bc' + i))
        base.city = city
        base.cityLabel = city
      }
      base.key = base.city + '|' + base.id
      return base
    }
    const apply = (map, globalRaw, firstPlan) => {
      if (this.data.adminSub !== ADMIN_SUB.BROADCAST) return
      // 勾选城市已变化：丢弃过期请求，避免旧结果覆盖新列表
      if (this._bcCitiesKey(this.data.bcCities) !== reqKey) return
      const list = []
      picked.forEach((c) => {
        const rows = map[c] || []
        rows.forEach((it, i) => list.push(norm(it, i, c, 'city')))
      })
      // 全局信息始终并入（不因 byCity 非空而丢失），带「全局」标志且超管可增删改
      if (this.data.isSuperAdmin && Array.isArray(globalRaw)) {
        globalRaw.forEach((it, i) => list.push(norm(it, i, '全局', 'global')))
      }
      this._bcStartAt = Number(firstPlan && firstPlan.startAt) || 0
      this.setData({
        bcItems: list,
        bcPerDay: !firstPlan || firstPlan.perDay === undefined || firstPlan.perDay === null || firstPlan.perDay === '' ? 2 : (Number(firstPlan.perDay) || 0),
        bcIntervalMin: !firstPlan || firstPlan.intervalMin === undefined || firstPlan.intervalMin === null || firstPlan.intervalMin === '' ? 5 : (Number(firstPlan.intervalMin) || 0),
        bcPopupAutoCloseSec: !firstPlan || firstPlan.popupAutoCloseSec === undefined || firstPlan.popupAutoCloseSec === null || firstPlan.popupAutoCloseSec === '' ? 60 : (Number(firstPlan.popupAutoCloseSec) || 0)
      })
    }
    if (this.data.isSuperAdmin) {
      // 超管可读整份文档：一次取出所有勾选城市的计划与全局信息
      cloudSync.pullBroadcastPlan().then((doc) => {
        const byCity = doc && doc.byCity && typeof doc.byCity === 'object' ? doc.byCity : {}
        const map = {}
        picked.forEach((c) => {
          const p = byCity[c]
          map[c] = p && Array.isArray(p.items) ? p.items : []
        })
        apply(map, doc && Array.isArray(doc.items) ? doc.items : [], byCity[picked[0]])
      }).catch(() => { /* 忽略 */ })
    } else {
      // 普通管理员：只逐个拉取已授权城市，绝不读取整份文档
      Promise.all(picked.map((c) => cloudSync.pullBroadcastPlan(c).catch(() => null))).then((plans) => {
        const map = {}
        plans.forEach((p, i) => {
          map[picked[i]] = p && Array.isArray(p.items) ? p.items : []
        })
        apply(map, [], plans[0])
      }).catch(() => { /* 忽略 */ })
    }
  },

  /* ---------------- 用户端：广播播放引擎（弹窗公告 + 会话消息，按规则轮播） ---------------- */

  /** 本地日期字符串（东八区 YYYY-MM-DD） */
  _bcToday() {
    const d = new Date(Date.now() + 8 * 3600 * 1000)
    return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2)
  },

  /** 读广播播放状态（按昵称） */
  _readBcPlayState(nick) {
    try {
      const all = wx.getStorageSync(BC_PLAY_STATE_KEY) || {}
      return all[nick] || { date: '', city: '', round: 0, queue: [], queued: {}, lastPopupAt: 0, planStartAt: 0, delivered: {} }
    } catch (e) {
      return { date: '', city: '', round: 0, queue: [], queued: {}, lastPopupAt: 0, planStartAt: 0, delivered: {} }
    }
  },

  /** 写广播播放状态（按昵称） */
  _writeBcPlayState(nick, state) {
    try {
      const all = wx.getStorageSync(BC_PLAY_STATE_KEY) || {}
      all[nick] = state
      wx.setStorageSync(BC_PLAY_STATE_KEY, all)
    } catch (e) { /* 忽略 */ }
  },

  /** 拉取当前城市的云端广播计划（按城市隔离），无计划时回退该城市本地缓存 */
  _checkBroadcastPlay() {
    const profile = this._readProfile() || {}
    const nick = String(profile.nickname || '').trim()
    if (!nick || this._isAdminNick(nick)) {
      // [BC诊断] 临时日志：定位广播发布/接收问题后移除
      console.log('[BC诊断] 跳过播放 nick=' + nick + ' 管理员=' + this._isAdminNick(nick))
      return
    }
    if (!cloudSync.pullBroadcastPlan) return
    const city = this._currentCity()
    const cacheKey = this._bcCacheKey(city)
    cloudSync.pullBroadcastPlan(city).then((plan) => {
      // [BC诊断] 临时日志：定位广播发布/接收问题后移除
      console.log('[BC诊断] 拉取 city=' + city + ' plan=' + (plan
        ? JSON.stringify({ items: (plan.items || []).length, global: (plan.globalItems || []).length, perDay: plan.perDay, intervalMin: plan.intervalMin, startAt: plan.startAt })
        : 'null'))
      if (!plan) {
        // 云端无计划：尝试本城市本地缓存（仍按规则，但不越权造数据）
        try {
          const cached = wx.getStorageSync(cacheKey)
          if (cached && Array.isArray(cached.items) && cached.items.length) this._decideBroadcastPlay(cached)
        } catch (e) { /* 忽略 */ }
        return
      }
      // 旧格式的「全局广播」（超管发布，所有城市登录者可见）合并进本城市播放队列：
      // 普通管理员按城市发布后 byCity 不再为空，全局广播也不能因此丢失或停播。
      // 独立 id 前缀避免与城市条目在去重 / 缓存队列里串台。
      const cityItems = Array.isArray(plan.items) ? plan.items : []
      const globalItems = (Array.isArray(plan.globalItems) ? plan.globalItems : []).map((it, i) =>
        Object.assign({}, it || {}, {
          id: 'global-' + String((it && it.id) || i),
          owner: 'super'
        })
      )
      const merged = Object.assign({}, plan, { items: cityItems.concat(globalItems) })
      if (merged.items.length) this._decideBroadcastPlay(merged)
      else {
        // 云端该城市已清空广播：同步清掉本城市缓存，避免继续播放旧内容
        try { wx.removeStorageSync(cacheKey) } catch (e) { /* 忽略 */ }
      }
    }).catch(() => { /* 忽略 */ })
  },

  /** 按计划投递：会话消息立即补齐全部；弹窗公告先入本地缓存队列，按间隔逐条播放 */
  _decideBroadcastPlay(plan) {
    const nick = String((this._readProfile() || {}).nickname || '').trim()
    if (!nick || this._isAdminNick(nick)) return
    if (!plan || !Array.isArray(plan.items) || !plan.items.length) return
    // 先过滤失效媒体，避免失效 fileID 进入缓存队列 / 会话消息 / 弹窗被反复加载
    plan = Object.assign({}, plan, {
      items: plan.items.map((it) => this._cleanBroadcastItemMedia(it))
    })
    // 缓存计划供离线使用（按城市分开）
    const city = this._currentCity()
    try { wx.setStorageSync(this._bcCacheKey(city), plan) } catch (e) { /* 忽略 */ }
    const now = Date.now()
    const startAt = Number(plan.startAt) || 0
    const durationDays = Number(plan.durationDays) || 0
    // 有效期：长期(0) 或 未超过 startAt + 天数
    if (durationDays > 0 && startAt > 0 && now > startAt + durationDays * 86400000) return
    // 城市没有自己的计划（perDay/intervalMin 字段缺失）时用默认规则 2 轮 / 5 分钟，
    // 与管理员端 _loadBroadcastPlan 的默认逻辑一致；只有显式设为 0 才整体停播。
    // 否则全局广播会因字段缺失被误判为停播，导致从未发布过城市计划的城市收不到任何广播。
    const perDay = plan.perDay === undefined || plan.perDay === null || plan.perDay === ''
      ? 2 : Math.max(0, Number(plan.perDay) || 0)
    const intervalMin = plan.intervalMin === undefined || plan.intervalMin === null || plan.intervalMin === ''
      ? 5 : Math.max(0, Number(plan.intervalMin) || 0)
    const state = this._readBcPlayState(nick)
    const today = this._bcToday()
    const popupItems = plan.items.filter((it) => it && it.mode !== 'message')
    const idOf = (it, i) => String((it && it.id) || ('bc' + i))

    // 计划更新（手动「开始广播」产生新 startAt）/ 跨天 / 切换城市：清空缓存队列，重新入队
    if (state.planStartAt !== startAt || state.date !== today || state.city !== city) {
      state.planStartAt = startAt
      state.date = today
      state.city = city
      state.round = 0
      state.queue = []
      state.queued = {}
      state.lastPopupAt = 0
      state.delivered = {}
    }
    const delivered = state.delivered && typeof state.delivered === 'object' ? state.delivered : {}
    const queue = Array.isArray(state.queue) ? state.queue.slice() : []
    const queued = state.queued && typeof state.queued === 'object' ? Object.assign({}, state.queued) : {}
    // 云端已删除的条目：从缓存队列里移除，不再播放
    const alive = {}
    popupItems.forEach((it, i) => { alive[idOf(it, i)] = true })
    for (let i = queue.length - 1; i >= 0; i--) {
      if (!alive[idOf(queue[i], i)]) queue.splice(i, 1)
    }
    // 新增加 / 修改的弹窗条目：先追加到缓存队列尾部，等间隔到了再播放
    popupItems.forEach((it, i) => {
      const id = idOf(it, i)
      if (queued[id]) return
      queued[id] = true
      queue.push(Object.assign({}, it, { id: id }))
    })

    const keep = Object.assign({}, state, { queue: queue, queued: queued, delivered: delivered })
    // [BC诊断] 临时日志：定位广播发布/接收问题后移除
    console.log('[BC诊断] 决策 city=' + city + ' popup=' + popupItems.length + ' msg=' + (plan.items.length - popupItems.length) +
      ' perDay=' + perDay + ' interval=' + intervalMin + ' startAt=' + startAt + ' 旧startAt=' + state.planStartAt +
      ' round=' + (Number(state.round) || 0) + ' queue=' + queue.length + ' lastPopupAt=' + (Number(state.lastPopupAt) || 0))
    // 每天轮播轮数或弹窗间隔为 0：整体停播（弹窗公告不播放，会话消息也不投递）
    if (perDay === 0 || intervalMin === 0) {
      this._writeBcPlayState(nick, keep)
      return
    }
    // 1) 会话消息形式：补齐全部未送达条目，不受弹窗状态影响
    this._pushBroadcastMsgs(plan.items, delivered)
    // 弹窗已打开：只把后续条目缓存起来，不叠加弹窗
    if (this.data.showBcPopup) {
      this._writeBcPlayState(nick, keep)
      return
    }
    // 本轮队列播完：记一轮，未达到每天轮数则把全部条目重新入队，开始新一轮
    const round = Number(state.round) || 0
    if (!queue.length) {
      if (round < perDay) {
        const next = round + 1
        keep.round = next
        if (next < perDay) {
          popupItems.forEach((it, i) => queue.push(Object.assign({}, it, { id: idOf(it, i) })))
          keep.queue = queue
        }
      }
      this._writeBcPlayState(nick, keep)
      return
    }
    if (round >= perDay) {
      this._writeBcPlayState(nick, keep)
      return
    }
    // 2) 前后两次弹窗之间必须间隔 intervalMin 分钟：未到时间只缓存，不播放
    const lastPopupAt = Number(state.lastPopupAt) || 0
    if (lastPopupAt && now - lastPopupAt < intervalMin * 60000) {
      this._writeBcPlayState(nick, keep)
      return
    }
    const item = queue.shift()
    keep.queue = queue
    keep.lastPopupAt = now
    this._showBroadcastPopup(item, this._bcPopupAutoCloseSecOf(plan.popupAutoCloseSec))
    this._writeBcPlayState(nick, keep)
  },

  /** 把「会话消息」形式且尚未送达的广播逐条写入会话（按 id 去重，客户端不会漏收） */
  _pushBroadcastMsgs(items, delivered) {
    const list = this._readMsgs()
    const now = Date.now()
    const nick = String((this._readProfile() || {}).nickname || '').trim()
    let added = 0
    ;(items || []).forEach((item, i) => {
      if (!item || item.mode !== 'message') return
      item = this._cleanBroadcastItemMedia(item)
      const id = String(item.id || ('bc' + i))
      if (delivered[id]) return
      const at = now + i
      list.push({
        id: 'msg-broadcast-' + at + '-' + i + '-' + Math.floor(Math.random() * 1000),
        buddyId: '',
        toNick: nick,
        fromNick: '管理员',
        fromAvatar: '',
        fromIntro: '广播通知',
        text: String(item.text || ''),
        images: Array.isArray(item.images) ? item.images.slice() : [],
        video: item.video || '',
        videoThumb: item.videoThumb || '',
        voice: item.voice || '',
        voiceDuration: Number(item.voiceDuration) || 0,
        sentAt: at,
        sentText: table.formatTime(at),
        expireAt: 0,
        broadcast: true,
        seen: false,
        popped: true
      })
      delivered[id] = true
      added++
    })
    if (added) {
      this._saveMsgs(list)
      this._refreshChatSessions()
    }
    return added
  },

  /** 清洗广播条目里的失效媒体：命中失效黑名单的 cloud:// fileID 一律剔除 / 置空，防止下次加载 */
  _cleanBroadcastItemMedia(item) {
    if (!item || typeof item !== 'object') return item
    const isBad = (u) => !!u && /^cloud:\/\//.test(u) && cloudSync.isInvalidMedia(u)
    const out = Object.assign({}, item)
    if (Array.isArray(out.images)) out.images = out.images.filter((u) => !isBad(u))
    if (isBad(out.video)) out.video = ''
    if (isBad(out.videoThumb)) out.videoThumb = ''
    if (isBad(out.voice)) out.voice = ''
    return out
  },

  /** 弹窗公告：按轮播顺序展示一条；autoCloseSec 由云端广播计划下发（秒） */
  _showBroadcastPopup(item, autoCloseSec) {
    this._bcPopupAutoCloseSec = this._bcPopupAutoCloseSecOf(autoCloseSec)
    this.setData({ showBcPopup: true, bcPopupItem: this._cleanBroadcastItemMedia(item) })
    this._resetBcPopupAutoClose()
  },

  /** 解析弹窗无操作自动销毁秒数：缺省 60 秒，0 表示不自动销毁，非法值回默认 */
  _bcPopupAutoCloseSecOf(value) {
    if (value === undefined || value === null || value === '') return BC_POPUP_AUTO_CLOSE_MS / 1000
    const n = Number(value)
    if (!isFinite(n) || n < 0) return BC_POPUP_AUTO_CLOSE_MS / 1000
    return n
  },

  /** 广播弹窗无操作自动关闭：重置 / 启动倒计时（时长由广播计划下发） */
  _resetBcPopupAutoClose() {
    this._clearBcPopupAutoClose()
    if (!this.data.showBcPopup) return
    const sec = this._bcPopupAutoCloseSecOf(this._bcPopupAutoCloseSec)
    // 0 表示管理员下发「不自动销毁」，不启动倒计时
    if (!(sec > 0)) return
    this._bcPopupAutoCloseTimer = setTimeout(() => {
      this._bcPopupAutoCloseTimer = null
      if (this.data.showBcPopup) this.closeBcPopup()
    }, sec * 1000)
  },

  /** 广播弹窗无操作自动关闭：清除倒计时 */
  _clearBcPopupAutoClose() {
    if (this._bcPopupAutoCloseTimer) {
      clearTimeout(this._bcPopupAutoCloseTimer)
      this._bcPopupAutoCloseTimer = null
    }
  },

  /** 关闭广播弹窗：先把后续条目缓存好，等间隔到了再由轮询播放下一条 */
  closeBcPopup() {
    this._clearBcPopupAutoClose()
    this.setData({ showBcPopup: false, bcPopupItem: null })
    try {
      const cached = wx.getStorageSync(this._bcCacheKey())
      if (cached && Array.isArray(cached.items) && cached.items.length) this._decideBroadcastPlay(cached)
    } catch (e) { /* 忽略 */ }
    setTimeout(() => this._checkBroadcastPlay(), 300)
  },

  /** 广播弹窗：阻止冒泡；同时视为一次操作，重置无操作自动关闭倒计时 */
  onBcPopupStop() {
    this._resetBcPopupAutoClose()
  },

  /** 广播弹窗：预览图片 */
  onBcPopupPreview(e) {
    const src = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.src) || '')
    const urls = ((this.data.bcPopupItem && this.data.bcPopupItem.images) || []).slice()
    if (src) wx.previewImage({ current: src, urls: urls.length ? urls : [src] })
  },

  /** 广播弹窗：播放语音 */
  onBcPopupPlayVoice() {
    const src = this.data.bcPopupItem && this.data.bcPopupItem.voice
    if (!src) return
    const audio = this._audio()
    audio.stop()
    audio.loop = false
    audio.src = src
    audio.play()
  },

  /** 从广播弹窗跳转到会话消息 */
  onBcPopupGoChat() {
    this._clearBcPopupAutoClose()
    this.setData({ showBcPopup: false, bcPopupItem: null })
    this._openChatList()
  },

  /* ---------------- 开发者工具：需要单独调用的操作，逐项选择处理 ---------------- */

  /** 选中 / 收起某一项 */
  onDevToolSelect(e) {
    const id = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '').trim()
    if (!id) return
    this.setData({
      devToolSelected: this.data.devToolSelected === id ? '' : id,
      devToolResult: ''
    })
  },

  /** 复制电脑端命令到剪贴板（在电脑上粘贴执行） */
  onDevToolCopy(e) {
    const id = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '').trim()
    const item = (this.data.devTools || []).find((t) => t && t.id === id)
    if (!item || !item.cmd) return
    if (typeof wx.setClipboardData !== 'function') {
      this.setData({ devToolResult: '当前环境不支持复制，请手动记录：' + item.cmd })
      return
    }
    wx.setClipboardData({
      data: item.cmd,
      success: () => this.setData({ devToolResult: '已复制命令：' + item.cmd }),
      fail: () => this.setData({ devToolResult: '复制失败，请手动记录：' + item.cmd })
    })
  },

  /** 小程序内可直接执行的项：复用全局 logo 面板的已有操作 */
  onDevToolRun(e) {
    const id = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '').trim()
    if (id === 'sync') {
      this.setData({ devToolResult: '正在同步云端清单…' })
      this.onSuperDefaultLogoSync()
      return
    }
    if (id === 'clear') {
      this.onSuperDefaultLogoClear()
      return
    }
    if (id === 'diag') {
      this.setData({ devToolResult: this._buddyDataDiag() })
      return
    }
    if (id === 'refull') {
      this.setData({ devToolResult: '正在强制全量同步…' })
      cloudSync.forceFullReload()
        .then(() => {
          table.invalidateCache()
          this._buddyTableCache = null
          this._buddyVenueIndexCache = null
          this._refreshList()
          this.setData({ devToolResult: '全量同步完成\n' + this._buddyDataDiag() })
        })
        .catch((e) => this.setData({ devToolResult: '全量同步失败：' + ((e && e.message) || e) }))
      return
    }
  },

  /** 搭子数据诊断文本：本地表条数 + 云端状态 + 表格过滤原因，便于一次定位「没数据」的环节 */
  _buddyDataDiag() {
    let d = {}
    try { d = cloudSync.getStorageDiagnostics() || {} } catch (e) { /* 忽略 */ }
    const k = d.keys || {}
    const line = (key) => {
      const x = k[key] || {}
      return key + '：' + (x.count || 0) + ' 条 / 暖场 ' + (x.hot || 0) +
        ' / 未推云 ' + (x.unsynced || 0) + ' / ' + Math.round((x.bytes || 0) / 1024) + ' KB'
    }
    const stat = this.data.buddyStat || {}
    const c = d.collections || {}
    const all = table.allVenues() || []
    const buddies = all.filter((v) => v && v.category === 'buddy')
    const venues = all.filter((v) => v && v.category !== 'buddy')
    const out = [
      '城市 ' + (d.city || this._resolveCity() || '?') + ' / 运动 ' + this._currentSport() +
        ' / 云开发 ' + (d.ready ? '就绪' : '未就绪'),
      '首次同步 ' + (d.firstSync ? '待完成' : '已完成') + ' / 本地待推 ' + (d.dirty ? '是' : '否'),
      line('table_buddy'),
      line('table_free'),
      line('table_training'),
      '内存列表：搭子 ' + buddies.length + ' / 场馆 ' + venues.length +
        ' / 场馆索引 ' + (this._buddyVenueIndexSize || 0),
      '表格：有效 ' + (stat.total || 0) + ' / 排除 运动不符 ' + (stat.sport || 0) +
        '、自定位置 ' + (stat.noLoc || 0) + '、场馆不符 ' + (stat.scope || 0) +
        '、场地丢失 ' + (stat.lostVenue || 0) + '、过期 ' + (stat.expired || 0) +
        '、异地 ' + (stat.otherCity || 0) + '、时间无效 ' + (stat.badTime || 0),
      '最近写入错误：' + (d.lastError || '无') +
        '\n最近拉取错误：' + (d.lastPullError || '无'),
      '云端集合：搭子 ' + (c.buddy || '?') + ' / 场馆 ' + (c.poi || '?') +
        (c.syncFlag ? '（标志 ' + c.syncFlag + '）' : ''),
      '缺失集合（按 0 条处理）：' + ((d.missingCollections || []).join('、') || '无')
    ]
    const text = out.join('\n')
    console.log('[搭子数据诊断]\n' + text)
    return text
  },

  /* ---------------- 超级管理员：暖场搭子 / 全局logo ---------------- */

  /** 读取云端登记的默认 logo 列表（sync_flags/backup.defaultLogoFileIDs） */
  _loadSuperDefaultLogos() {
    backupInfo
      .getBackupInfo()
      .then((info) => {
        const list = Array.isArray(info && info.defaultLogoFileIDs) ? info.defaultLogoFileIDs : []
        this.setData({ superDefaultLogos: list })
      })
      .catch(() => {})
  },

  /** 同步默认 logo 清单：合并「本次上传的 fileID + 已登记清单 + 本地缓存 + 云端清单文件」后重新登记。
   * options.enumerate = true 时额外读取 default/logo/_index.json（由电脑端操作台自动生成），
   * 把开发者从电脑端直接放进云存储、没有小程序上传记录的文件换算成 fileID 引进来；全程不调用云函数。 */
  async _syncSuperDefaultLogos(uploadedFileIDs, options) {
    const info = await backupInfo.getBackupInfo().catch(() => null)
    const uploaded = (Array.isArray(uploadedFileIDs) ? uploadedFileIDs : [])
      .map((v) => String(v || '').trim())
      .filter(Boolean)
    const listed = await cloudSync
      .listDefaultLogoKeys({ enumerate: !!(options && options.enumerate) })
      .catch(() => null)
    const registered = (listed && Array.isArray(listed.fileIDs)) ? listed.fileIDs : []
    const cached = info && Array.isArray(info.defaultLogoFileIDs) ? info.defaultLogoFileIDs : []
    const fileIDs = []
    const add = (id) => {
      const s = String(id || '').trim()
      if (s && fileIDs.indexOf(s) < 0) fileIDs.push(s)
    }
    uploaded.forEach(add)
    registered.forEach(add)
    cached.forEach(add)
    const diag = {
      enumerated: !!(listed && listed.enumerated),
      cloudCount: (listed && listed.cloudCount) || 0,
      enumMsg: (listed && listed.msg) || ''
    }
    if (!fileIDs.length) {
      return Object.assign({ ok: false, msg: diag.enumMsg || '暂无已登记的 logo，请先上传图片' }, diag)
    }
    const reg = await cloudSync.setDefaultLogos(fileIDs)
    if (reg && reg.ok) {
      backupInfo.mergeBackupInfo({ defaultLogoFileIDs: fileIDs })
      this.setData({ superDefaultLogos: fileIDs })
      // 清掉结果缓存后立即刷新欢迎页底部轮播
      welcomeVideo.clearLogoCache()
      this._prepareSplashLogos(true)
      return Object.assign({ ok: true, count: fileIDs.length, msg: diag.enumMsg }, diag)
    }
    return Object.assign({ ok: false, msg: (reg && reg.msg) || '同步失败' }, diag)
  },

  /** 全局logo：读取 default/logo/_index.json 清单，把开发者从电脑端直接放入、无上传记录的文件引进来 */
  onSuperDefaultLogoSync() {
    if (this.data.superDefaultLogoBusy) return
    this.setData({ superDefaultLogoBusy: true })
    wx.showLoading({ title: '读取云端清单', mask: true })
    this._syncSuperDefaultLogos([], { enumerate: true })
      .then((r) => {
        wx.hideLoading()
        this.setData({ superDefaultLogoBusy: false })
        if (r && r.ok) {
          const tip = r.enumerated
            ? '已同步 ' + r.count + ' 张（清单 ' + r.cloudCount + ' 张）'
            : '已同步 ' + r.count + ' 张，未读到云端清单'
          wx.showToast({ title: tip, icon: r.enumerated ? 'success' : 'none' })
        } else wx.showToast({ title: (r && r.msg) || '同步失败', icon: 'none' })
      })
      .catch(() => {
        wx.hideLoading()
        this.setData({ superDefaultLogoBusy: false })
        wx.showToast({ title: '同步失败', icon: 'none' })
      })
  },

  /** 全局logo：选择图片上传到 default/logo/ 目录，上传后读取云端清单合并同步 */
  onSuperDefaultLogoPick() {
    if (this.data.superDefaultLogoBusy) return
    wx.chooseMedia({
      count: 20,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: async (res) => {
        const files = (res.tempFiles || []).filter((f) => f && (f.tempFilePath || f.filePath))
        // 上传为空（未选图）：不报错，直接执行云端清单同步
        if (!files.length) {
          this.onSuperDefaultLogoSync()
          return
        }
        this.setData({ superDefaultLogoBusy: true })
        wx.showLoading({ title: '上传中', mask: true })
        let ok = 0
        const uploadedIds = []
        // 并发上传（每批 2 张，降低瞬时请求峰值触发 -405015 的概率）；cloudPath 带序号保证并发不重名
        const ids = await this._mapLimit(files, 2, (f, i) => {
          const path = f.tempFilePath || f.filePath
          const ext = this._fileExt(path, 'png')
          const cloudPath = 'default/logo/' + 'logo_' + Date.now() + '_' + i + '.' + ext
          return this._uploadCloudFile(cloudPath, path)
        })
        ids.forEach((fileID) => {
          if (fileID) {
            ok++
            uploadedIds.push(fileID)
          }
        })
        if (!ok) {
          wx.hideLoading()
          this.setData({ superDefaultLogoBusy: false })
          wx.showToast({ title: '上传失败', icon: 'none' })
          return
        }
        // 用上传返回的 fileID 直接登记，同时读取 default/logo/_index.json 清单合并去重，
        // 顺带把开发者从电脑端直接放入、无上传记录的文件一起引进小程序（不调用云函数）
        const r = await this._syncSuperDefaultLogos(uploadedIds, { enumerate: true }).catch(() => ({ ok: false }))
        wx.hideLoading()
        this.setData({ superDefaultLogoBusy: false })
        if (r && r.ok) wx.showToast({ title: '已上传 ' + ok + ' 张，共 ' + r.count + ' 张', icon: 'success' })
        else wx.showToast({ title: '已上传，但登记清单失败', icon: 'none' })
      },
      // 取消选择（上传为空）：不报错，直接执行云端清单同步
      fail: () => {
        this.onSuperDefaultLogoSync()
      }
    })
  },

  /** 全局logo：清空全部默认 logo（并删除云存储文件） */
  onSuperDefaultLogoClear() {
    const cur = this.data.superDefaultLogos || []
    wx.showModal({
      title: '清空logo',
      content: cur.length ? '确定清空全部 ' + cur.length + ' 张默认 logo 吗？' : '当前没有默认 logo',
      showCancel: !!cur.length,
      success: async (res) => {
        if (!res.confirm) return
        const reg = await cloudSync.setDefaultLogos([])
        if (reg && reg.ok) {
          if (cur.length && wx.cloud && typeof wx.cloud.deleteFile === 'function') {
            wx.cloud.deleteFile({ fileList: cur, success: () => {}, fail: () => {} })
          }
          backupInfo.mergeBackupInfo({ defaultLogoFileIDs: [] })
          this.setData({ superDefaultLogos: [] })
          // 清空后刷新轮播（wxml 对空列表已有 wx:if 兜底）
          welcomeVideo.clearLogoCache()
          this._prepareSplashLogos(true)
          wx.showToast({ title: '已清空', icon: 'success' })
        } else {
          wx.showToast({ title: (reg && reg.msg) || '清空失败', icon: 'none' })
        }
      }
    })
  },

  /** 暖场搭子子页：城市单选项（全部可选，深色显示） */
  _buildSuperHotCityOptions(selected) {
    const name = String(selected || '').trim()
    return (this.data.cityNames || []).map((city) => ({
      name: city,
      on: city === name,
      hasData: true
    }))
  },

  /** 暖场搭子子页：运动类别多选项；所选城市无该运动数据时置灰不可选 */
  _buildSuperHotSportOptions(selected, city) {
    const sel = selected || []
    const name = String(city || '').trim()
    return (SPORT_CARDS || [])
      .filter((c) => c && c.name && !c.custom)
      .map((c) => {
        const hasData = name ? warmBuddyLocal.hasVenueData([c.name], name) : false
        return {
          name: c.name,
          on: hasData && sel.indexOf(c.name) >= 0,
          hasData
        }
      })
  },

  /** 暖场搭子子页：选择城市（单选，再点已选城市则取消），并刷新运动类别可用状态 */
  onSuperHotCityPick(e) {
    const name = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.name) || '').trim()
    if (!name) return
    const current = String(this.data.superHotCity || '').trim()
    // 再点已选中的城市 → 取消选中，并清空运动类别（无城市依据）
    if (current === name) {
      this.setData({
        superHotCity: '',
        superHotSports: [],
        superHotCityOptions: this._buildSuperHotCityOptions(''),
        superHotSportOptions: this._buildSuperHotSportOptions([], '')
      })
      wx.showToast({ title: '已取消选择' + name, icon: 'none' })
      return
    }
    const selected = (this.data.superHotSports || []).filter((s) => warmBuddyLocal.hasVenueData([s], name))
    this.setData({
      superHotCity: name,
      superHotSports: selected,
      superHotCityOptions: this._buildSuperHotCityOptions(name),
      superHotSportOptions: this._buildSuperHotSportOptions(selected, name)
    })
  },

  /** 暖场搭子子页：点选 / 取消运动类别（无数据项不可选） */
  onSuperHotSportToggle(e) {
    const name = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.name) || '').trim()
    if (!name) return
    const opt = (this.data.superHotSportOptions || []).find((o) => o && o.name === name)
    if (!opt || !opt.hasData) return
    const selected = (this.data.superHotSports || []).slice()
    const idx = selected.indexOf(name)
    if (idx >= 0) selected.splice(idx, 1)
    else selected.push(name)
    this.setData({
      superHotSports: selected,
      superHotSportOptions: this._buildSuperHotSportOptions(selected, this.data.superHotCity)
    })
  },

  /** 超级管理员：暖场搭子（本地缓存生成，暂存后异步上传云端，不执行云函数） */
  async onSuperHotAssignConfirm() {
    if (!this.data.isSuperAdmin) {
      wx.showToast({ title: '仅超级管理员可操作', icon: 'none' })
      return
    }
    if (this.data.superHotAssigning) return
    const sports = (this.data.superHotSports || []).map((s) => String(s || '').trim()).filter(Boolean)
    if (!sports.length) {
      wx.showToast({ title: '请选择运动类别', icon: 'none' })
      return
    }
    const city = String(this.data.superHotCity || '').trim()
    if (!city) {
      wx.showToast({ title: '请选择城市', icon: 'none' })
      return
    }
    const cities = [city]
    this.setData({ superHotAssigning: true })
    let gen = null
    let results = []
    let keysText = ''
    let okCount = 0
    let failCount = 0
    try {
      wx.showLoading({ title: '本地生成中…', mask: true })
      // 本地无模板缓存时，先直连云存储拉取真实 hot.json（内置模板只有 12 个搭子）
      try { await warmBuddyLocal.ensureHotTemplate(city) } catch (e2) { /* 下载失败走本地缓存/内置模板 */ }
      gen = warmBuddyLocal.generateAndStage({ sports, cities })
      results = (gen && gen.results) || []
      wx.hideLoading()
      results.forEach((r) => {
        if (!r) return
        if (r.ok && r.records) {
          okCount++
          if (!keysText) keysText = warmBuddyLocal.WARM_KEYS.join('、')
          const range = r.startDate && r.endDate ? '（' + r.startDate + ' ~ ' + r.endDate + '）' : ''
          r.display = '【' + r.city + '】成功：本地生成 ' + (Number(r.records) || 0) + ' 条搭子记录' + range +
            '，场馆池 ' + (Number(r.pool) || 0) + ' 个（模板：' + (r.templateSource || 'local') + '）' +
            '，暂存写入=' + (r.writeOk ? '成功' : '失败') + '，回读=' + (r.verifyOk ? '有' : '空') +
            '，分片=' + (Number(r.chunks) || 0) +
            '，id清单=' + (r.idsOk ? '成功' : '失败（删除时回退查询）') +
            '，本地缓存=' + (r.localOk
              ? ('已存 ' + (Number(r.localKept) || 0) + ' 条' +
                  (r.localMode === 'truncated' ? '（受 storage 上限截断，完整数据以云端为准）' : ''))
              : '失败（以云端为准）')
        } else {
          failCount++
          r.display = '【' + r.city + '】失败：' + (r.msg || '生成失败')
        }
      })
      const lines = results.map((r) => r && r.display).filter(Boolean)
      const stageCodes = results.filter((r) => r && r.ok && r.code).map((r) => String(r.code))
      // 本地数据已写入 table_buddy storage：立即刷新当前端列表
      this._refreshList()
      setTimeout(() => this._syncMarkers && this._syncMarkers(), 80)
      const title = okCount && !failCount
        ? '暖场搭子已生成（本地）'
        : (okCount ? '部分城市生成失败' : '生成失败')
      wx.showModal({
        title,
        content: '运动类别：' + sports.join('、') + '\n' +
          (keysText ? '写入键：' + keysText + '\n' : '') +
          lines.join('\n') + '\n正在后台分批上传云端数据库（约 1~2 分钟，受微信云开发客户端请求频率限制），可继续使用小程序。\n上传结束后会弹出结果提示。',
        showCancel: false
      })
      // 后台异步上传：分批写云数据库，不阻塞界面；失败保留队列下次重试
      setTimeout(() => {
        warmBuddyLocal.uploadStaged((p) => {
          console.log('[暖场搭子] 后台上传 ' + p.city + ' ' + p.written + '/' + p.total)
        }, stageCodes).then((up) => {
          // 排查期：上传结果一律弹窗显示（成功/失败/原因 + 诊断），避免 toast 被遮挡看不到
          console.log('[暖场搭子] 上传结果', up)
          const diag = (up && up.diag) || {}
          wx.showModal({
            title: (up && up.ok) ? '云端上传完成' : '云端上传未完成',
            content: '成功 ' + ((up && up.uploaded) || 0) + ' 条，失败 ' + ((up && up.failed) || 0) + ' 条' +
              ((up && up.firstError) ? ('\n原因：' + up.firstError) : '') +
              ((up && !up.ok && diag.staged && diag.staged.length) ? '\n队列已保留，重新进入小程序会自动续传（幂等，不会重复写入）' : '') +
              '\n[诊断] ready=' + (diag.ready ? 'true' : 'false') +
              '，队列=' + ((diag.staged && diag.staged.length) || 0) +
              '，剩余pending键=' + JSON.stringify(diag.pendingKeys || []) +
              '，剩余分片键=' + ((diag.chunkKeys && diag.chunkKeys.length) || 0) +
              ((Number(diag.rateLimitHits) || 0) ? ('\n[限流] 自动冷却 ' + diag.rateLimitHits + ' 次（每次 ' + diag.rateLimitCooldownSec + 's）后继续上传') : ''),
            showCancel: false
          })
        }).catch((e) => {
          console.error('[暖场搭子] 上传异常', e)
          wx.showModal({
            title: '云端上传异常',
            content: String((e && (e.message || e.errMsg)) || e),
            showCancel: false
          })
        })
      }, 300)
    } catch (e) {
      wx.hideLoading()
      wx.showModal({
        title: '生成失败',
        content: (e && (e.message || e.errMsg)) || '异常',
        showCancel: false
      })
    } finally {
      wx.hideLoading()
      this.setData({ superHotAssigning: false })
    }
  },

  /** 暖场搭子：功能按钮统一入口（按 data-mode 直接执行添加 / 删除） */
  onSuperHotConfirm(e) {
    const mode = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.mode) || '').trim()
    if (mode === 'delete') {
      this.onSuperHotDeleteConfirm()
      return
    }
    // 添加搭子：自动续传正在跑时不能生成（generateAndStage 会清旧分片）
    if (warmBuddyLocal && typeof warmBuddyLocal.isUploading === 'function' && warmBuddyLocal.isUploading()) {
      wx.showToast({ title: '正在后台补传上次未完成的数据，请稍候', icon: 'none' })
      return
    }
    this.onSuperHotAssignConfirm()
  },

  /** 超级管理员：删除所选城市的暖场搭子（本地 + 云端 fromHot 记录） */
  async onSuperHotDeleteConfirm() {
    if (!this.data.isSuperAdmin) {
      wx.showToast({ title: '仅超级管理员可操作', icon: 'none' })
      return
    }
    if (this.data.superHotDeleting) return
    const city = String(this.data.superHotCity || '').trim()
    if (!city) {
      wx.showToast({ title: '请选择城市', icon: 'none' })
      return
    }
    const ok = await new Promise((resolve) => {
      wx.showModal({
        title: '删除暖场搭子',
        content: '确定删除「' + city + '」的全部暖场搭子数据吗？此操作会同时删除本地与云端记录。',
        confirmText: '删除',
        confirmColor: '#ef4444',
        success: (m) => resolve(!!(m && m.confirm)),
        fail: () => resolve(false)
      })
    })
    if (!ok) return
    this.setData({ superHotDeleting: true })
    try {
      wx.showLoading({ title: '正在删除…', mask: true })
      const reg = await warmBuddyLocal.deleteCityWarm(city)
      wx.hideLoading()
      this.setData({ superHotDeleting: false })
      // 本地列表立即刷新
      this._refreshList()
      setTimeout(() => this._syncMarkers && this._syncMarkers(), 80)
      if (reg && reg.ok) {
        wx.showModal({
          title: '删除完成',
          content: '城市：' + city + '\n' + (reg.msg || '已删除'),
          showCancel: false
        })
      } else {
        wx.showModal({
          title: '部分删除',
          content: (reg && reg.msg) || '云端删除未完成，可重试。',
          showCancel: false
        })
      }
    } catch (e) {
      wx.hideLoading()
      this.setData({ superHotDeleting: false })
      wx.showModal({
        title: '删除失败',
        content: (e && (e.message || e.errMsg)) || '异常',
        showCancel: false
      })
    }
  },

  /** 超级管理员：一键把全部业务集合权限设为「所有用户可读，仅创建者可读写」（分批调用云函数避免超时） */
  async onSuperSetCollectionAcl() {
    if (!this.data.isSuperAdmin) {
      wx.showToast({ title: '仅超级管理员可操作', icon: 'none' })
      return
    }
    if (this.data.superAclRunning) return
    this.setData({ superAclRunning: true })
    try {
      wx.showLoading({ title: '读取集合列表…', mask: true })
      const plan = await cloudSync.setCollectionAcl({ plan: true })
      if (!plan || !plan.ok) throw new Error((plan && plan.msg) || '读取集合列表失败')
      const items = Array.isArray(plan.items) ? plan.items : []
      if (!items.length) {
        wx.hideLoading()
        wx.showModal({ title: '没有可设置的集合', content: '未发现需要设置权限的业务集合。', showCancel: false })
        return
      }
      const BATCH = 10
      let processed = 0
      const failed = []
      for (let i = 0; i < items.length; i += BATCH) {
        const batch = items.slice(i, i + BATCH)
        wx.showLoading({ title: '设置权限 ' + Math.min(i + BATCH, items.length) + '/' + items.length, mask: true })
        const res = await cloudSync.setCollectionAcl({ only: batch })
        if (!res || !res.ok) {
          failed.push({ name: '第 ' + (i + 1) + '-' + (i + batch.length) + ' 批', msg: (res && res.msg) || '调用失败' })
          continue
        }
        processed += Number(res.processed) || 0
        if (Array.isArray(res.failed)) res.failed.forEach((f) => failed.push(f))
      }
      wx.hideLoading()
      const rwCount = items.filter((x) => x.acl === 'READWRITE').length
      const roCount = items.length - rwCount
      const lines = [
        '共处理 ' + items.length + ' 个集合：成功 ' + processed + ' 个',
        'READONLY（所有用户可读，仅创建者可读写）：' + roCount + ' 个',
        'READWRITE（所有用户可读写）：' + rwCount + ' 个（sync_flags / poi_meta / poi 集合）',
        (Array.isArray(plan.excluded) && plan.excluded.length)
          ? '已排除敏感集合：' + plan.excluded.join('、')
          : ''
      ].filter(Boolean)
      if (failed.length) {
        lines.push('失败 ' + failed.length + ' 个：')
        failed.slice(0, 10).forEach((f) => lines.push('· ' + f.name + '：' + f.msg))
      }
      wx.showModal({
        title: failed.length ? '权限设置部分失败' : '集合权限已设置',
        content: lines.join('\n'),
        showCancel: false
      })
    } catch (e) {
      wx.hideLoading()
      wx.showModal({
        title: '权限设置失败',
        content: (e && (e.message || e.errMsg)) || '异常',
        showCancel: false
      })
    } finally {
      wx.hideLoading()
      this.setData({ superAclRunning: false })
    }
  },

  /** 超级管理员：输入云存储目录（用于一键设置文件权限） */
  onSuperStorageDirInput(e) {
    this.setData({ superStorageDir: String((e && e.detail && e.detail.value) || '') })
  },

  /** 超级管理员：一键把指定目录下所有云存储文件设为 public-read（所有用户可读） */
  async onSuperSetStorageAcl() {
    if (!this.data.isSuperAdmin) {
      wx.showToast({ title: '仅超级管理员可操作', icon: 'none' })
      return
    }
    if (this.data.superStorageAclRunning) return
    const dir = String(this.data.superStorageDir || '').trim().replace(/^\/+/, '')
    if (!dir) {
      wx.showToast({ title: '请填写目录', icon: 'none' })
      return
    }
    this.setData({ superStorageAclRunning: true })
    wx.showLoading({ title: '设置中…', mask: true })
    try {
      const res = await cloudSync.setStorageAcl({ prefix: dir })
      wx.hideLoading()
      if (res && res.ok) {
        const lines = [
          '目录：' + dir,
          '共找到 ' + res.total + ' 个文件，成功 ' + res.processed + ' 个'
        ]
        if (Array.isArray(res.failed) && res.failed.length) {
          lines.push('失败 ' + res.failed.length + ' 个：')
          res.failed.slice(0, 10).forEach((f) => lines.push('· ' + f.name + '：' + f.msg))
        }
        wx.showModal({
          title: '云存储权限已设置',
          content: lines.join('\n'),
          showCancel: false
        })
      } else {
        wx.showToast({ title: (res && res.msg) || '设置失败', icon: 'none' })
      }
    } catch (e) {
      wx.hideLoading()
      wx.showToast({ title: (e && (e.message || e.errMsg)) || '设置失败', icon: 'none' })
    } finally {
      wx.hideLoading()
      this.setData({ superStorageAclRunning: false })
    }
  },

  /** 添加管理员：输入管理员名称 */
  onAddAdminNameInput(e) {
    this.setData({ newAdminName: String((e && e.detail && e.detail.value) || '').trim() })
  },

  /** 添加管理员：输入初始密码 */
  onAddAdminPwdInput(e) {
    this.setData({ newAdminPwd: String((e && e.detail && e.detail.value) || '') })
  },

  /** 添加管理员：授权城市多选（点标题展开/收起，点城市切换勾选） */
  onNewAdminCityToggle(e) {
    const city = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.city) || '').trim()
    if (!city) {
      this.setData({ showNewAdminCityList: !this.data.showNewAdminCityList })
      return
    }
    const cities = (this.data.newAdminCities || []).slice()
    const idx = cities.indexOf(city)
    if (idx >= 0) cities.splice(idx, 1)
    else cities.push(city)
    this.setData({
      newAdminCities: cities,
      newAdminCityOptions: this._buildNewAdminCityOptions(cities),
      newAdminCityText: cities.join('、')
    })
  },

  /** 生成授权城市多选项（WXML 不支持 indexOf，直接给每项带 on 标记） */
  _buildNewAdminCityOptions(selected) {
    const cities = selected || []
    return (this.data.cityNames || []).map((name) => ({
      name,
      on: cities.indexOf(name) >= 0
    }))
  },

  /** 管理授权：切换「添加授权 / 删除授权」子 tab */
  onAdminAuthSubTab(e) {
    const sub = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.sub) || '').trim()
    if (sub !== 'add' && sub !== 'delete') return
    const patch = { adminAuthSubTab: sub }
    if (sub === 'delete') {
      const list = this._adminAccounts().map((a) => {
        const name = String((a && a.name) || '').trim()
        const cities = this._accountCities(a)
        return { name, label: name + '（' + (cities.join('、') || '未授权城市') + '）' }
      })
      patch.adminDeleteList = list
      patch.adminNameList = this._adminNameTags()
    }
    this.setData(patch)
  },

  /** 管理授权：授权城市全选 */
  onNewAdminCityAll() {
    const cities = (this.data.cityNames || []).slice()
    this.setData({
      newAdminCities: cities,
      newAdminCityOptions: this._buildNewAdminCityOptions(cities),
      newAdminCityText: cities.join('、')
    })
  },

  /** 管理授权：授权城市清空 */
  onNewAdminCityNone() {
    this.setData({
      newAdminCities: [],
      newAdminCityOptions: this._buildNewAdminCityOptions([]),
      newAdminCityText: ''
    })
  },

  /** 添加管理员：保存名称、初始密码与多选授权城市，并同步云端 */
  onAddAdminConfirm() {
    if (!this.data.isSuperAdmin) {
      wx.showToast({ title: '仅超级管理员可操作', icon: 'none' })
      return
    }
    const name = String(this.data.newAdminName || '').trim()
    const pwd = String(this.data.newAdminPwd || '').trim()
    const cities = (this.data.newAdminCities || []).filter((c) => String(c || '').trim())
    if (!name || !pwd || !cities.length) {
      wx.showToast({ title: '请填写管理员名称、初始密码并选择授权城市', icon: 'none' })
      return
    }
    if (name.length < 2 || name.length > 12) {
      wx.showToast({ title: '管理员名称需 2-12 个字符', icon: 'none' })
      return
    }
    const valid = this.data.cityNames || []
    if (cities.some((c) => valid.indexOf(c) < 0)) {
      wx.showToast({ title: '请选择有效的授权城市', icon: 'none' })
      return
    }
    if (this._adminAccounts().some((a) => String((a && a.name) || '').trim().toLowerCase() === name.toLowerCase())) {
      wx.showToast({ title: '该管理员已存在', icon: 'none' })
      return
    }
    const savedNames = []
    try {
      const cur = wx.getStorageSync(ADMIN_NAMES_KEY)
      if (Array.isArray(cur)) cur.forEach((n) => { if (String(n || '').trim()) savedNames.push(String(n).trim()) })
    } catch (e) { /* 忽略 */ }
    if (!savedNames.some((n) => n.toLowerCase() === name.toLowerCase())) savedNames.push(name)
    try {
      wx.setStorageSync(ADMIN_NAMES_KEY, savedNames)
    } catch (e) { /* 忽略 */ }
    const accounts = this._adminAccounts()
    accounts.push({ name, pwd, city: cities[0], cities, createdAt: Date.now() })
    try {
      wx.setStorageSync(ADMIN_ACCOUNTS_KEY, accounts)
    } catch (e) { /* 忽略 */ }
    if (cloudSync.adminAddAccount) {
      cloudSync.adminAddAccount(name, pwd, cities).catch(() => {})
    }
    // 同步管理员名单到云端（仅名称），供其它端登录识别管理员
    this._syncAdminNamesToCloud()
    this.setData({
      newAdminName: '',
      newAdminPwd: '',
      newAdminCities: [],
      newAdminCityOptions: this._buildNewAdminCityOptions([]),
      newAdminCityText: '',
      showNewAdminCityList: false,
      adminNameList: this._adminNameTags()
    }, () => this._refreshAdminDeleteList())
    wx.showToast({ title: '管理员已添加（授权' + cities.join('、') + '）', icon: 'none' })
  },

  /** 刷新「删除管理员」下拉记录：名称 + 所管理的城市 */
  _refreshAdminDeleteList() {
    const list = this._adminAccounts().map((a) => {
      const name = String((a && a.name) || '').trim()
      const cities = this._accountCities(a)
      return { name, label: name + '（' + (cities.join('、') || '未授权城市') + '）' }
    })
    const selected = String(this.data.adminDeleteSelected || '').trim()
    this.setData({
      adminDeleteList: list,
      adminDeleteSelected: list.some((x) => x.name === selected) ? selected : ''
    })
  },

  /** 删除管理员：点记录旁边的 × 标记为已删除（本地与云端同步） */
  onDeleteAdminMark(e) {
    if (!this.data.isSuperAdmin) {
      wx.showToast({ title: '仅超级管理员可操作', icon: 'none' })
      return
    }
    const name = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.name) || '').trim()
    if (!name || name.toLowerCase() === ADMIN_NAME.toLowerCase()) return
    const accounts = this._adminAccounts()
    const target = accounts.find((a) => String((a && a.name) || '').trim().toLowerCase() === name.toLowerCase())
    if (!target) return
    target.deleted = true
    target.deletedAt = Date.now()
    try {
      wx.setStorageSync(ADMIN_ACCOUNTS_KEY, accounts)
    } catch (err) { /* 忽略 */ }
    const names = []
    try {
      const cur = wx.getStorageSync(ADMIN_NAMES_KEY)
      if (Array.isArray(cur)) cur.forEach((n) => {
        const v = String(n || '').trim()
        if (v && v.toLowerCase() !== name.toLowerCase()) names.push(v)
      })
    } catch (err) { /* 忽略 */ }
    try {
      wx.setStorageSync(ADMIN_NAMES_KEY, names)
    } catch (err) { /* 忽略 */ }
    if (cloudSync.adminDeleteAccount) cloudSync.adminDeleteAccount(name).catch(() => {})
    // 同步管理员名单到云端（仅名称），供其它端登录识别管理员
    this._syncAdminNamesToCloud()
    this.setData({
      adminDeleteSelected: '',
      showAdminDeleteList: false,
      adminNameList: this._adminNameTags()
    }, () => this._refreshAdminDeleteList())
    wx.showToast({ title: '已标记删除：' + name, icon: 'none' })
  },

  /** 取账号授权城市（兼容旧的单 city 字段） */
  _accountCities(account) {
    if (!account) return []
    const cities = Array.isArray(account.cities)
      ? account.cities
      : [String(account.city || '').trim()].filter(Boolean)
    const out = []
    cities.forEach((c) => {
      const v = String(c || '').trim()
      if (v && out.indexOf(v) < 0) out.push(v)
    })
    return out
  },

  /** 管理员展示标签：名称 + 授权城市 */
  _adminNameTags() {
    const tags = [ADMIN_NAME + '（超级管理员）']
    this._adminAccounts().forEach((a) => {
      const name = String((a && a.name) || '').trim()
      if (!name) return
      const cities = this._accountCities(a)
      tags.push(name + (cities.length ? '（' + cities.join('、') + '）' : ''))
    })
    return tags
  },

  /* ---------------- 管理员：开关设置（城市 / 欢迎词） ---------------- */

  /** 读取开关设置并应用到当前页面（所有用户启动时调用） */
  _loadAdminSwitchSettings() {
    let s = {}
    try {
      s = wx.getStorageSync(ADMIN_SWITCH_KEY) || {}
    } catch (e) {
      s = {}
    }
    const city = CITY_NAMES.indexOf(s.city) >= 0 ? s.city : ''
    const cityAdmin = String(s.cityAdmin || '').trim()
    const adminOk = cityAdmin ? this._isAdminName(cityAdmin) : false
    // 欢迎词按城市分开：优先读取当前城市配置，兼容旧全局配置
    const curCity = this._currentCity()
    const cityWelcome =
      s.welcomeByCity && s.welcomeByCity[curCity] ? s.welcomeByCity[curCity] : null
    const welcomeOn = cityWelcome ? !!cityWelcome.on : !!s.welcomeOn
    // 关闭欢迎词时不保留自定义文案，直接使用小程序默认欢迎词
    const welcomeText = welcomeOn
      ? String((cityWelcome ? cityWelcome.text : s.welcomeText) || '').slice(0, 20)
      : ''
    const patch = {
      adminCityOn: !!s.cityOn,
      adminCity: city,
      adminCityAdmin: cityAdmin,
      adminCityAdminOk: adminOk,
      adminCityAdminMsg: cityAdmin ? (adminOk ? '管理员校验通过' : '不在管理员列表中') : '',
      adminWelcomeOn: welcomeOn,
      adminWelcomeText: welcomeText,
      welcomeCustomText: welcomeOn && welcomeText ? welcomeText : ''
    }
    this.setData(patch)
  },

  /** 管理员名单（默认 admin，可扩展本地 admin_names / admin_accounts） */
  _adminNameList() {
    const list = [ADMIN_NAME]
    try {
      const saved = wx.getStorageSync(ADMIN_NAMES_KEY)
      if (Array.isArray(saved)) {
        saved.forEach((n) => {
          const name = String(n || '').trim()
          if (name && !list.some((x) => x.toLowerCase() === name.toLowerCase())) list.push(name)
        })
      }
      const accounts = wx.getStorageSync(ADMIN_ACCOUNTS_KEY)
      if (Array.isArray(accounts)) {
        accounts.forEach((a) => {
          const name = String((a && a.name) || '').trim()
          if (name && !list.some((x) => x.toLowerCase() === name.toLowerCase())) list.push(name)
        })
      }
    } catch (e) {
      /* 忽略 */
    }
    return list
  },

  /** 普通管理员账号列表（含初始密码，已标记删除的不再返回） */
  _adminAccounts() {
    try {
      const accounts = wx.getStorageSync(ADMIN_ACCOUNTS_KEY)
      return Array.isArray(accounts)
        ? accounts.filter((a) => a && a.name && !a.deleted && !a.isHistory)
        : []
    } catch (e) {
      return []
    }
  },

  /** 把当前管理员名单（含超级管理员 admin）同步到云端（仅名称、无密码），供各端登录识别管理员 */
  _syncAdminNamesToCloud() {
    if (typeof cloudSync.pushAdminNames !== 'function') return
    const names = [ADMIN_NAME].concat(
      this._adminAccounts().map((a) => String((a && a.name) || '').trim()).filter(Boolean)
    )
    cloudSync.pushAdminNames(names).catch(() => {})
  },

  /** 校验管理员登录：超级管理员用管理员密码，普通管理员用添加时设置的初始密码 */
  _validateAdminLogin(name, pwd) {
    const n = String(name || '').trim().toLowerCase()
    const p = String(pwd || '')
    if (!n) return false
    if (n === SUPER_ADMIN_NAME) return p === this._adminPwd()
    const acc = this._adminAccounts().find((a) => String(a.name || '').trim().toLowerCase() === n)
    return !!acc && String(acc.pwd || '') === p
  },

  /** 记录所属城市（未标注时按默认城市北京） */
  _recordCity(obj) {
    const raw = typeof obj === 'string' ? obj : (obj && obj.city)
    return String(raw || '').trim() || CITY.name
  },

  /** 当前城市名称 */
  _currentCity() {
    const name =
      (this.startCity && this.startCity.name) ||
      this.data.cityName ||
      this.data.splashCity ||
      (this._savedCity && this._savedCity() && this._savedCity().name) ||
      CITY.name
    return String(name || CITY.name).trim()
  },

  /** 当前登录管理员可管理的城市列表：超级管理员返回空数组（不限城市） */
  _adminManagedCities() {
    const isAdmin = !!this.data.isAdmin || !!wx.getStorageSync(ADMIN_KEY)
    if (!isAdmin) return []
    if (this.data.isSuperAdmin || !!wx.getStorageSync(SUPER_ADMIN_KEY)) return []
    try {
      const bound = wx.getStorageSync(ADMIN_CITY_BIND_KEY)
      const boundList = Array.isArray(bound)
        ? bound
        : String(bound || '').split(/[、,，]/).map((v) => String(v || '').trim())
      const cities = boundList.filter(Boolean)
      if (cities.length) return cities
    } catch (e) { /* 忽略 */ }
    const profile = this._readProfile() || {}
    const nick = String(profile.nickname || '').trim().toLowerCase()
    const acc = this._adminAccounts().find((a) => String(a.name || '').trim().toLowerCase() === nick)
    if (acc) {
      const cities = this._accountCities(acc)
      if (cities.length) return cities
    }
    // 兼容旧管理员：回退到全局管理城市设置
    try {
      const s = wx.getStorageSync(ADMIN_SWITCH_KEY) || {}
      if (s.cityOn && s.city) return [String(s.city).trim()]
    } catch (e) { /* 忽略 */ }
    return []
  },

  /**
   * 当前管理员是否有权操作指定城市：
   * - 普通用户 / 超级管理员：允许
   * - 普通管理员：当前城市与记录城市都必须在授权城市列表内
   */
  _adminCityMatch(city) {
    const isAdmin = !!this.data.isAdmin || !!wx.getStorageSync(ADMIN_KEY)
    if (!isAdmin) return true
    if (this.data.isSuperAdmin || !!wx.getStorageSync(SUPER_ADMIN_KEY)) return true
    const cities = this._adminManagedCities()
    if (!cities.length) return true
    const cur = String(this._currentCity()).trim()
    if (cities.indexOf(cur) < 0) return false
    if (city) {
      const target = String(this._recordCity({ city })).trim()
      if (cities.indexOf(target) < 0) return false
    }
    return true
  },

  /** 当前所选城市是否只允许浏览：非本人城市且非超管 / 该城市管理员 */
  _isReadOnlyCity() {
    // 以「用户所选城市」为准（startCity.name）：data.cityName 会被 _applyList 用地图中心
    // 覆盖、且切城 setData 异步，用它可能在切城瞬间 / 地图中心未匹配时误判城市
    const cur = String(this._currentCity() || this.data.cityName || '').trim()
    if (!cur) return false
    if (this.data.isSuperAdmin || !!wx.getStorageSync(SUPER_ADMIN_KEY)) return false
    const own = String(this._adminOwnLoginCity || this._loginCity || CITY.name).trim()
    if (own && cur === own) return false
    const managed = this._adminManagedCities()
    if (managed.length && managed.indexOf(cur) >= 0) return false
    return !!cur && cur !== own
  },

  /** 刷新当前城市只读状态（选择城市 / 登录 / 城市锁定后调用） */
  _refreshCityReadOnly() {
    this.setData({ cityReadOnly: this._isReadOnlyCity() })
  },

  /** 场馆详情是否只读：非超管 / 本地管理员浏览异地城市场馆时为 true。
   *  与 _isReadOnlyCity 同口径（以当前城市为准）：当前城市既不是本人定位城市、也不在授权城市列表内即只读。
   *  场馆列表按当前城市过滤，故直接用当前城市判断，避免内置场馆缺少 city 字段导致误判。 */
  _isDetailReadOnly() {
    // 异地时只开放超级管理员与有该城市管理权限的管理员；普通用户 / 游客 / 异地管理员一律只读（与 _isReadOnlyCity 同口径）
    return this._isReadOnlyCity()
  },

  /** 写操作守卫：只读城市不能新增 / 修改 / 删除 */
  _guardCityWrite() {
    if (!this.data.cityReadOnly) return true
    wx.showToast({ title: '当前城市仅可浏览', icon: 'none' })
    return false
  },

  /** 城市权限守卫：不匹配时提示并返回 false */
  _guardAdminCity(city) {
    if (this.data.cityReadOnly) {
      wx.showToast({ title: '当前城市仅可浏览', icon: 'none' })
      return false
    }
    if (this._adminCityMatch(city)) return true
    const managed = this._adminManagedCities().join('、')
    wx.showToast({
      title: managed ? '仅可管理' + managed + '的城市数据' : '当前城市无权操作',
      icon: 'none'
    })
    return false
  },

  /** 校验输入的管理员是否在管理员列表中（忽略大小写） */
  _isAdminName(name) {
    const n = String(name || '').trim().toLowerCase()
    if (!n) return false
    return this._adminNameList().some((x) => String(x || '').trim().toLowerCase() === n)
  },

  /** 保存管理员开关设置到本地缓存（欢迎词按城市分开存储） */
  _persistAdminSwitches() {
    let prev = {}
    try {
      prev = wx.getStorageSync(ADMIN_SWITCH_KEY) || {}
    } catch (e) {
      prev = {}
    }
    const welcomeByCity = Object.assign({}, (prev && prev.welcomeByCity) || {})
    const curCity = this._currentCity()
    const welcomeOn = !!this.data.adminWelcomeOn
    // 欢迎词关闭时不保存自定义文案，回到小程序默认欢迎词
    const welcomeText = welcomeOn ? String(this.data.adminWelcomeText || '').slice(0, 20) : ''
    welcomeByCity[curCity] = { on: welcomeOn, text: welcomeText }
    const data = Object.assign({}, prev, {
      cityOn: !!this.data.adminCityOn,
      city: this.data.adminCity || '',
      cityAdmin: String(this.data.adminCityAdmin || '').trim(),
      welcomeOn,
      welcomeText,
      welcomeByCity
    })
    try {
      wx.setStorageSync(ADMIN_SWITCH_KEY, data)
    } catch (e) {
      /* 忽略 */
    }
  },

  /** 切换城市后刷新该城市的欢迎词显示 */
  _syncCityWelcomeFromStorage(cityName) {
    const city = String(cityName || this._currentCity()).trim()
    let s = {}
    try {
      s = wx.getStorageSync(ADMIN_SWITCH_KEY) || {}
    } catch (e) {
      s = {}
    }
    const cw = s.welcomeByCity && s.welcomeByCity[city] ? s.welcomeByCity[city] : null
    const on = cw ? !!cw.on : !!s.welcomeOn
    const text = on ? String((cw ? cw.text : s.welcomeText) || '').slice(0, 20) : ''
    this.setData({
      adminWelcomeOn: on,
      adminWelcomeText: text,
      welcomeCustomText: on && text ? text : ''
    })
    // 欢迎词云端优先：切城市后异步读取该城市云端欢迎词（按城市 + 通用回退）
    this._applyCloudWelcome()
  },

  /**
   * 切换城市后：把「客户端选择了异地城市」作为明确的提取要求交给数据层。
   * 数据层切到该城、清掉旧城缓存并只拉该城分表（不是 83 城全量）；
   * 拉取失败 / 读配额熔断也不忽略，由 60 秒监测在恢复后自动补拉该城数据。
   * 界面先用新城市缓存刷新，数据拉回后再刷新列表 / 标记。
   */
  _afterCitySwitched() {
    const city = String((this.startCity && this.startCity.name) || this.data.cityName || '').trim()
    // 切换城市后按新城市刷新只读状态：授权城市 / 超级管理员可添加，异地非授权城市仅可浏览
    this._refreshCityReadOnly()
    cloudSync
      .requestCityData(city)
      .then(() => {
        if (!this._splashHidden) return
        this._refreshList()
        this._syncMarkers()
      })
      .catch(() => {})
    // 按新城市重新加载免费球场 / 乒乓球馆的云端 POI 场馆
    this._loadTabPoiVenues(true)
    // 运动卡片入口（羽毛球 / 撸铁等）的运动场馆 POI：切城也按新城市重载，
    // 否则 _sportPoiVenues / table.sportVenues 残留旧城市场馆（该分支跳过城市过滤）
    if (this._sportPoiCfg) {
      this._sportPoiVenues = []
      table.setSportVenues([])
      this._loadSportPoiVenues()
    }
    if (this._splashHidden) {
      this._refreshList()
      this._syncMarkers()
    }
  },

  /** 打开「开关设置」子页 */
  onAdminSwitchesOpen() {
    if (!this.data.isAdmin && !wx.getStorageSync(ADMIN_KEY)) {
      wx.showToast({ title: '仅管理员可设置', icon: 'none' })
      return
    }
    if (!this._guardAdminCity()) return
    this._loadAdminSwitchSettings()
    // 先重置为「关」，再异步读取云端（城市专属 / 通用）初始化各开关状态
    this.setData({
      switchCoverOn: false,
      switchCoverPath: '',
      switchCoverType: '',
      switchVideoOn: false,
      switchVideoPath: '',
      switchLogoOn: false,
      switchLogoList: []
    })
    const scope = this._uploadScope()
    backupInfo
      .getBackupInfo()
      .then((info) => {
        let coverOn = false
        let videoOn = false
        let logoOn = false
        let greetOn = false
        let greetText = ''
        if (scope.isSuper) {
          coverOn = !!(info && info.coverFileID)
          // 欢迎视频开关：通用层级（welcomeVideoOn），未设置默认启用
          videoOn = !(info && info.welcomeVideoOn === false)
          logoOn = !!(info && Array.isArray(info.logoFileIDs) && info.logoFileIDs.length)
          greetOn = !!(info && info.welcomeOn)
          greetText = greetOn ? String(info.welcomeText || '') : ''
        } else {
          const cityCfg = info && info.cities && info.cities[scope.city]
          coverOn = !!(cityCfg && cityCfg.coverFileID)
          // 欢迎视频开关：城市专属 > 通用，未设置默认启用
          let videoSwitch = true
          if (cityCfg && typeof cityCfg.welcomeVideoOn === 'boolean') {
            videoSwitch = !!cityCfg.welcomeVideoOn
          } else if (info && typeof info.welcomeVideoOn === 'boolean') {
            videoSwitch = !!info.welcomeVideoOn
          }
          videoOn = videoSwitch
          logoOn = !!(cityCfg && Array.isArray(cityCfg.logoFileIDs) && cityCfg.logoFileIDs.length)
          greetOn = !!(cityCfg && cityCfg.welcomeOn)
          greetText = greetOn ? String(cityCfg.welcomeText || '') : ''
        }
        this.setData({
          switchCoverOn: coverOn,
          switchVideoOn: videoOn,
          switchLogoOn: logoOn,
          adminWelcomeOn: greetOn,
          adminWelcomeText: greetText,
          welcomeCustomText: greetOn && greetText ? greetText : ''
        })
      })
      .catch(() => {})
    this._openAdminSub(ADMIN_SUB.SWITCHES)
  },

  /**
   * 开关设置：确定，统一串行处理各开关——开启则上传（管理员=城市专属/超管=通用），
   * 关闭则回退（管理员回退通用/超管回退默认）。
   * 串行执行：各任务都要读写同一个 sync_flags/backup 文档，并发 Promise.all 既会互相覆盖，
   * 又会在瞬间放大请求量；一旦命中 -405015（客户端请求数超限），剩余任务直接标记失败不再发请求。
   */
  onAdminSwitchesConfirm() {
    if (!this._guardAdminCity()) return
    const scope = this._uploadScope()
    const jobs = []
    const addJob = (name, fn) => jobs.push({ name, fn })
    // 程序封面
    if (this.data.switchCoverOn) {
      if (this.data.switchCoverPath) addJob('程序封面', () => this._uploadCoverFile(scope, this.data.switchCoverPath, this.data.switchCoverType))
    } else {
      addJob('程序封面', () => this._clearCityCover(scope))
    }
    // 欢迎视频：开启（上传新视频或仅启用）、关闭（禁用播放，含默认欢迎视频）
    if (this.data.switchVideoOn) {
      addJob('欢迎视频', () => this._enableWelcomeVideo(scope, this.data.switchVideoPath))
    } else {
      addJob('欢迎视频', () => this._disableWelcomeVideo(scope))
    }
    // 商业logo
    if (this.data.switchLogoOn) {
      if (this.data.switchLogoList.length) addJob('商业logo', () => this._uploadLogoFiles(scope, this.data.switchLogoList))
    } else {
      addJob('商业logo', () => this._clearCityLogo(scope))
    }
    // 欢迎词：开启则传城市专属/通用文本，关闭则清除（管理员回退通用/超管回退默认）
    if (this.data.adminWelcomeOn) {
      addJob('欢迎词', () => this._uploadWelcomeText(scope))
    } else {
      addJob('欢迎词', () => this._clearCityWelcome(scope))
    }
    if (!jobs.length) {
      this._closeAdminSub()
      return
    }
    wx.showLoading({ title: '正在上传', mask: true })
    ;(async () => {
      const list = []
      let limited = false
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i]
        if (limited) {
          list.push({ name: job.name, ok: false, msg: cloudSync.CLIENT_LIMIT_TIP })
          continue
        }
        let r = null
        try {
          r = await job.fn()
        } catch (e) {
          r = { ok: false, msg: (e && (e.message || e.errMsg)) || '失败' }
        }
        const item = Object.assign({ name: job.name }, r || {})
        if (!item.ok && cloudSync.isClientRateLimitError(item.msg)) limited = true
        list.push(item)
      }
      wx.hideLoading()
      const fails = list.filter((r) => r && !r.ok)
      const success = list.length - fails.length
      const logoItem = list.find((r) => r && typeof r.added === 'number')
      const logoFail = logoItem ? (logoItem.failed || 0) : 0
      if (fails.length || logoFail) {
        const parts = []
        fails.forEach((f) => parts.push((f.name || '项目') + '：' + (cloudSync.friendlyCloudError(f.msg) || '失败')))
        if (logoFail) parts.push('logo ' + logoFail + ' 张失败')
        const onlyLimited = fails.length === list.length && cloudSync.clientRateLimited()
        wx.showModal({
          title: onlyLimited ? '请求过于频繁' : '部分内容未上传',
          content: '成功 ' + success + ' 项。' + parts.join('；') +
            (onlyLimited ? '，请 60 秒后再试。' : '，可重新进入开关设置续传。'),
          showCancel: false
        })
      } else {
        wx.showToast({ title: '已更新', icon: 'success' })
      }
      this._closeAdminSub()
    })().catch(() => {
      wx.hideLoading()
      wx.showToast({ title: '操作失败', icon: 'none' })
      this._closeAdminSub()
    })
  },

  /** 欢迎词开关（仅切换暂存状态，确定时统一上传） */
  onAdminWelcomeSwitch(e) {
    if (!this._guardAdminCity()) return
    const on = !!(e && e.detail && e.detail.value)
    const text = String(this.data.adminWelcomeText || '').slice(0, 20)
    this.setData({
      adminWelcomeOn: on,
      // 关闭欢迎词时清空自定义文案，使用小程序默认欢迎词
      adminWelcomeText: on ? text : '',
      welcomeCustomText: on && text ? text : ''
    })
  },

  /** 欢迎词输入（最多 20 字，仅暂存，确定时统一上传） */
  onAdminWelcomeInput(e) {
    if (!this._guardAdminCity()) return
    const text = String((e && e.detail && e.detail.value) || '').slice(0, 20)
    this.setData({
      adminWelcomeText: text,
      welcomeCustomText: this.data.adminWelcomeOn && text ? text : ''
    })
  },

  /** 程序封面开关 */
  onSwitchCoverToggle(e) {
    const on = !!(e && e.detail && e.detail.value)
    this.setData({
      switchCoverOn: on,
      switchCoverPath: on ? this.data.switchCoverPath : '',
      switchCoverType: on ? this.data.switchCoverType : ''
    })
  },

  /** 欢迎视频开关 */
  onSwitchVideoToggle(e) {
    const on = !!(e && e.detail && e.detail.value)
    this.setData({ switchVideoOn: on, switchVideoPath: on ? this.data.switchVideoPath : '' })
  },

  /** 商业logo开关 */
  onSwitchLogoToggle(e) {
    const on = !!(e && e.detail && e.detail.value)
    this.setData({ switchLogoOn: on, switchLogoList: on ? this.data.switchLogoList : [] })
  },

  /** 欢迎词统一上传：写入云端 sync_flags/backup（超管通用 / 普通管理员绑定当前城市），并同步本地缓存 */
  _uploadWelcomeText(scope) {
    const on = !!this.data.adminWelcomeOn
    const text = on ? String(this.data.adminWelcomeText || '').slice(0, 20) : ''
    return cloudSync
      .setWelcomeInfo({ city: scope.city, on, text })
      .then((r) => {
        if (r && r.ok) {
          this._persistAdminSwitches()
          return { ok: true, msg: '欢迎词已上传' }
        }
        return { ok: false, msg: (r && r.msg) || '欢迎词上传失败' }
      })
      .catch((e) => ({ ok: false, msg: (e && (e.message || e.errMsg)) || '欢迎词上传失败' }))
  },

  /** 清除封面：管理员清除城市专属回退通用，超管清除通用回退默认 */
  async _clearCityCover(scope) {
    try {
      const reg = await cloudSync.clearCityBackupInfo({ city: scope.city, fields: ['cover'] })
      if (!reg || !reg.ok) throw new Error((reg && reg.msg) || '清除封面失败')
      const fids = (reg && reg.removedFileIDs) || []
      if (fids.length && wx.cloud && typeof wx.cloud.deleteFile === 'function') {
        await new Promise((resolve) => {
          wx.cloud.deleteFile({ fileList: fids, success: resolve, fail: resolve })
        })
      }
      welcomeVideo.removeCoverLocal()
      welcomeVideo.clearCoverCache()
      // 清除后刷新本地缓存：避免退出再登录时云端读取失败回退到旧缓存，导致开关仍显示「开」
      await backupInfo.getBackupInfo().catch(() => null)
      this.setData({ switchCoverOn: false, switchCoverPath: '', switchCoverType: '' })
      if (this.data.showSplash) {
        this._startupMediaResolved = false
        this.setData({ splashCoverSrc: '', splashCoverType: '' }, () => this._prepareStartupMedia(true))
      }
      return { ok: true, msg: scope.isSuper ? '程序封面已清除，使用默认' : '程序封面已切换为通用' }
    } catch (e) {
      return { ok: false, msg: (e && (e.message || e.errMsg)) || '清除封面失败' }
    }
  },

  /** 清除欢迎视频：管理员清除城市专属回退通用，超管清除通用回退默认 */
  async _clearCityVideo(scope) {
    try {
      const reg = await cloudSync.clearCityBackupInfo({ city: scope.city, fields: ['welcome'] })
      if (!reg || !reg.ok) throw new Error((reg && reg.msg) || '清除视频失败')
      const fids = (reg && reg.removedFileIDs) || []
      if (fids.length && wx.cloud && typeof wx.cloud.deleteFile === 'function') {
        await new Promise((resolve) => {
          wx.cloud.deleteFile({ fileList: fids, success: resolve, fail: resolve })
        })
      }
      welcomeVideo.removeLocal()
      welcomeVideo.clearCachedFileID()
      if (this.data.showSplash) {
        this._startupMediaResolved = false
        this._welcomeOverlayDone = true
        this.setData(
          { splashCoverSrc: '', splashCoverType: '', showWelcomeOverlay: false, welcomeOverlaySrc: '' },
          () => this._prepareStartupMedia(true)
        )
      }
      return { ok: true, msg: scope.isSuper ? '欢迎视频已清除，使用默认' : '欢迎视频已切换为通用' }
    } catch (e) {
      return { ok: false, msg: (e && (e.message || e.errMsg)) || '清除视频失败' }
    }
  },

  /** 关闭欢迎视频：禁用欢迎视频播放（启动时不播放欢迎视频，也不播放默认欢迎视频） */
  async _disableWelcomeVideo(scope) {
    try {
      const reg = await cloudSync.setVideoOn({ city: scope.city, on: false })
      if (!reg || !reg.ok) throw new Error((reg && reg.msg) || '关闭欢迎视频失败')
      welcomeVideo.removeLocal()
      welcomeVideo.clearCachedFileID()
      if (this.data.showSplash) {
        this._startupMediaResolved = false
        this._welcomeOverlayDone = true
        this.setData(
          { showWelcomeOverlay: false, welcomeOverlaySrc: '' },
          () => this._prepareStartupMedia(true)
        )
      }
      return { ok: true, msg: '欢迎视频已关闭' }
    } catch (e) {
      return { ok: false, msg: (e && (e.message || e.errMsg)) || '关闭欢迎视频失败' }
    }
  },

  /** 开启欢迎视频：选了新视频则上传（上传即启用）；未选新视频则仅设置开关启用（播放默认/通用视频） */
  async _enableWelcomeVideo(scope, filePath) {
    if (filePath) {
      return this._uploadWelcomeVideoFile(scope, filePath)
    }
    try {
      const reg = await cloudSync.setVideoOn({ city: scope.city, on: true })
      if (!reg || !reg.ok) throw new Error((reg && reg.msg) || '开启欢迎视频失败')
      if (this.data.showSplash) {
        this._startupMediaResolved = false
        this._welcomeOverlayDone = false
        this.setData({ showWelcomeOverlay: false, welcomeOverlaySrc: '' }, () => this._prepareStartupMedia(true))
      }
      return { ok: true, msg: '欢迎视频已开启' }
    } catch (e) {
      return { ok: false, msg: (e && (e.message || e.errMsg)) || '开启欢迎视频失败' }
    }
  },

  /** 清除logo：管理员清除城市专属回退通用，超管清除通用回退默认 */
  async _clearCityLogo(scope) {
    try {
      const reg = await cloudSync.clearCityBackupInfo({ city: scope.city, fields: ['logo'] })
      if (!reg || !reg.ok) throw new Error((reg && reg.msg) || '清除logo失败')
      const fids = (reg && reg.removedFileIDs) || []
      if (fids.length && wx.cloud && typeof wx.cloud.deleteFile === 'function') {
        await new Promise((resolve) => {
          wx.cloud.deleteFile({ fileList: fids, success: resolve, fail: resolve })
        })
      }
      // 清除后刷新本地缓存：避免退出再登录时云端读取失败回退到旧缓存，导致开关仍显示「开」
      await backupInfo.getBackupInfo().catch(() => null)
      this.setData({ switchLogoOn: false, switchLogoList: [] })
      this._prepareSplashLogos(true)
      return { ok: true, msg: scope.isSuper ? '商业logo已清除，使用默认' : '商业logo已切换为通用' }
    } catch (e) {
      return { ok: false, msg: (e && (e.message || e.errMsg)) || '清除logo失败' }
    }
  },

  /** 清除欢迎词：管理员清除城市专属回退通用，超管清除通用回退默认 */
  async _clearCityWelcome(scope) {
    try {
      const reg = await cloudSync.clearCityBackupInfo({ city: scope.city, fields: ['welcomeText'] })
      if (!reg || !reg.ok) throw new Error((reg && reg.msg) || '清除欢迎词失败')
      const info = await backupInfo.getBackupInfo().catch(() => null)
      const on = !!(info && info.welcomeOn)
      const text = on ? String(info.welcomeText || '').slice(0, 20) : ''
      this.setData({
        adminWelcomeOn: on,
        adminWelcomeText: text,
        welcomeCustomText: on && text ? text : ''
      })
      this._persistAdminSwitches()
      return { ok: true, msg: scope.isSuper ? '欢迎词已清除，使用默认' : '欢迎词已切换为通用' }
    } catch (e) {
      return { ok: false, msg: (e && (e.message || e.errMsg)) || '清除欢迎词失败' }
    }
  },

  /** 启动时读取云端欢迎词（按城市 + 通用回退），覆盖本地显示 */
  _applyCloudWelcome() {
    backupInfo
      .getBackupInfo()
      .then((info) => {
        if (!info || !info.welcomeSet) return
        const on = !!info.welcomeOn
        const text = on ? String(info.welcomeText || '').slice(0, 20) : ''
        this.setData({
          adminWelcomeOn: on,
          adminWelcomeText: text,
          welcomeCustomText: on && text ? text : ''
        })
        this._persistAdminSwitches()
      })
      .catch(() => {})
  },

  /** POI 更新可选城市：超级管理员全量城市；普通管理员只允许其授权城市 */
  _poiUpdateCityNames() {
    const names = (this.data.cityNames && this.data.cityNames.length ? this.data.cityNames : CITY_NAMES) || []
    const isSuper = this.data.isSuperAdmin || !!wx.getStorageSync(SUPER_ADMIN_KEY)
    if (isSuper) return names
    const managed = this._adminManagedCities()
    if (!managed.length) return names
    return names.filter((n) => managed.indexOf(n) >= 0)
  },

  /** 管理员页「更新场馆 POI」：选城市（可多选）→ 选关键词 → 检索腾讯 POI → 写入对应云端集合 */
  openPoiUpdate() {
    if (!this.data.isAdmin && !wx.getStorageSync(ADMIN_KEY)) {
      wx.showToast({ title: '仅管理员可更新 POI', icon: 'none' })
      return
    }
    if (!this._guardAdminCity()) return
    const isSuper = this.data.isSuperAdmin || !!wx.getStorageSync(SUPER_ADMIN_KEY)
    const names = this._poiUpdateCityNames()
    // 超级管理员：默认选中当前城市，可继续多选其它城市；
    // 普通管理员：城市选择框隐藏，直接更新其全部授权城市（不可改选）
    const selectedCities = isSuper ? [this._currentCity()] : names.slice()
    this._openAdminSub(ADMIN_SUB.POI_UPDATE, {
      poiUpdateSelected: {},
      poiUpdateCustomOn: false,
      poiUpdateKeyword: '',
      poiUpdateResult: '',
      poiUpdating: false,
      poiUpdateCitySelectable: isSuper,
      poiUpdateCities: selectedCities,
      poiUpdateCityOptions: this._buildResetOptCityOptions(names, selectedCities)
    })
  },

  closePoiUpdate() {
    if (this.data.poiUpdating) return
    this._closeAdminSub()
  },

  /** 浮动窗口内部点击不触发遮罩关闭 */
  onPoiUpdateStop() {},

  /** 勾选 / 取消勾选关键词（可多选） */
  onPoiUpdatePick(e) {
    const raw = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.index
    const idx = Number(raw != null ? raw : ((e && e.detail && e.detail.value) || 0))
    const name = this.data.poiUpdateNames[idx] || ''
    if (!name) return
    const selected = Object.assign({}, this.data.poiUpdateSelected || {})
    if (selected[name]) delete selected[name]
    else selected[name] = true
    const patch = {
      poiUpdateSelected: selected,
      poiUpdateCustomOn: !!selected['自定义关键词'],
      poiUpdateResult: ''
    }
    if (name === '自定义关键词' && !selected[name]) patch.poiUpdateKeyword = ''
    this.setData(patch)
  },

  onPoiUpdateKeywordInput(e) {
    this.setData({ poiUpdateKeyword: (e && e.detail && e.detail.value) || '' })
  },

  /** 勾选 / 取消勾选城市（可多选） */
  onPoiUpdateCityToggle(e) {
    const city = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.city) || '').trim()
    if (!city) return
    const selected = (this.data.poiUpdateCities || []).slice()
    const idx = selected.indexOf(city)
    if (idx >= 0) selected.splice(idx, 1)
    else selected.push(city)
    const names = this._poiUpdateCityNames()
    this.setData({
      poiUpdateCities: selected,
      poiUpdateCityOptions: this._buildResetOptCityOptions(names, selected),
      poiUpdateResult: ''
    })
  },

  async confirmPoiUpdate() {
    if (this.data.poiUpdating) return
    if (!this.data.isAdmin && !wx.getStorageSync(ADMIN_KEY)) {
      wx.showToast({ title: '仅管理员可更新 POI', icon: 'none' })
      return
    }
    if (!this._guardAdminCity()) return
    const selected = this.data.poiUpdateSelected || {}
    const names = (this.data.poiUpdateNames || []).filter((n) => selected[n])
    if (!names.length) {
      wx.showToast({ title: '请先选择关键词', icon: 'none' })
      return
    }
    const tasks = []
    for (let i = 0; i < names.length; i++) {
      const name = names[i]
      if (name === '自定义关键词') {
        const kw = String(this.data.poiUpdateKeyword || '').trim()
        if (!kw) {
          wx.showToast({ title: '请填写自定义关键词', icon: 'none' })
          return
        }
        tasks.push({ name, keyword: kw, collection: 'custom', label: '自定义 POI' })
      } else {
        const cfg = poiConfigOf(name)
        if (cfg && cfg.keyword && cfg.collection) {
          tasks.push({ name, keyword: cfg.keyword, collection: cfg.collection, label: cfg.label || name })
        }
      }
    }
    if (!tasks.length) {
      wx.showToast({ title: '请选择有效的关键词', icon: 'none' })
      return
    }
    const cities = (this.data.poiUpdateCities || []).map((c) => String(c || '').trim()).filter(Boolean)
    if (!cities.length) {
      wx.showToast({ title: '请先选择城市', icon: 'none' })
      return
    }
    this.setData({ poiUpdating: true, poiUpdateResult: '' })
    wx.showLoading({ title: '正在检索 POI', mask: true })
    const lines = []
    const errors = []
    let totalWrote = 0
    let anySynced = false
    try {
      const total = cities.length * tasks.length
      let done = 0
      // 城市级有限并发 2（每城内部任务仍串行），替代「城市 × 任务」全串行：
      // 共享的 lines / errors / 计数在单线程内 push 无竞态；并发度保持低位避免 LBS 与云开发限流
      const POI_CITY_CONCURRENCY = 2
      const runCity = async (city) => {
        // 城市中心坐标作为检索基准：优先用内置城市经纬度，缺失时回退当前地图中心
        const cityCfg = CITIES.find((c) => c.name === city)
        const point =
          cityCfg && isFinite(Number(cityCfg.latitude)) && isFinite(Number(cityCfg.longitude))
            ? { latitude: Number(cityCfg.latitude), longitude: Number(cityCfg.longitude) }
            : this._centerPoint() || {}
        let cityWrote = 0
        let cityErr = 0
        console.log('[POI] 开始更新城市：' + city + '（项目 ' + tasks.length + ' 个）')
        for (let i = 0; i < tasks.length; i++) {
          const cfg = tasks[i]
          done++
          try {
            wx.showLoading({ title: '正在更新 ' + done + '/' + total + '：' + city + '·' + cfg.keyword, mask: true })
            let list = await poi.searchPois(cfg.keyword, city, {
              collection: cfg.collection,
              latitude: Number(point.latitude) || 0,
              longitude: Number(point.longitude) || 0,
              forceRefresh: true
            })
            if (!list || !list.length) throw new Error('没有检索到 POI 数据')
            // 乒乓球场：与乒乓球馆 / 本地场馆数据重合的丢弃；名称含指定关键词的计入乒乓球馆，其余留在乒乓球场
            let dropped = 0
            let toTablse = []
            let tabMap = {}
            let tabChangedList = []
            let tablseAdded = 0
            let tablseUpdated = 0
            if (cfg.collection === 'freeTables') {
              const tab = await cloudSync.listPois('Tablse', city, { force: true })
              const tabRows = (tab && tab.ok && Array.isArray(tab.list)) ? tab.list.slice() : []
              tabRows.forEach((row) => {
                if (row && row.id) tabMap[row.id] = row
              })
              let localTabRows = []
              try {
                const cached = wx.getStorageSync('poi_rows_' + city + '_Tablse')
                localTabRows = Array.isArray(cached) ? cached : []
              } catch (e) { /* 忽略本地缓存读取失败 */ }
              const dedupeRows = tabRows.concat(localTabRows)
              list = list.filter((row) => {
                if (poiOverlapsTablse(row, dedupeRows)) {
                  dropped++
                  return false
                }
                if (isTablseVenueByName(row)) {
                  toTablse.push(Object.assign({}, row, {
                    keyword: '乒乓球馆',
                    recordCategory: 'training'
                  }))
                  return false
                }
                return true
              })
            }
            const cloud = await cloudSync.listPois(cfg.collection, city, { force: true })
            if (!cloud || !cloud.ok || !Array.isArray(cloud.list)) {
              throw new Error((cloud && cloud.msg) || '读取云端 POI 失败')
            }
            const cloudMap = {}
            cloud.list.forEach((row) => {
              if (row && row.id) cloudMap[row.id] = row
            })
            const changedList = list.filter((row) => poiRecordChanged(row, cloudMap[row.id]))
            let res = { ok: true, created: 0, updated: 0, failed: 0, skipped: 0 }
            if (changedList.length) {
              res = await cloudSync.upsertPois(cfg.collection, changedList, city, { awaitCloud: true })
              if (!res || !res.ok) throw new Error((res && res.msg) || 'POI 写入云端失败')
              if (res.cloudFailed) throw new Error(res.cloudError || 'POI 写入云端失败')
              cloudSync.markDirty()
            }
            // 核对后把符合条件的免费球场数据写入本地乒乓球馆数据集（直写本地缓存 + 异步更新云端）
            if (toTablse.length) {
              tabChangedList = toTablse.filter((row) => poiRecordChanged(row, tabMap[row.id]))
              if (tabChangedList.length) {
                const tabRes = await cloudSync.upsertPois('Tablse', tabChangedList, city, { awaitCloud: true })
                if (!tabRes || !tabRes.ok) throw new Error((tabRes && tabRes.msg) || '乒乓球馆 POI 写入失败')
                if (tabRes.cloudFailed) throw new Error(tabRes.cloudError || '乒乓球馆 POI 写入云端失败')
                tablseAdded = tabRes.created || 0
                tablseUpdated = tabRes.updated || 0
                cloudSync.markDirty()
              }
            }
            if (changedList.length || cloud.list.length || tabChangedList.length) anySynced = true
            const wrote = (res.created || 0) + (res.updated || 0) + tablseAdded + tablseUpdated
            totalWrote += wrote
            cityWrote += wrote
            console.log('[POI] 城市[' + city + '] 项目[' + cfg.keyword + '] 完成：写入 ' + wrote + ' 条')
            lines.push(
              '【' + city + '·' + cfg.keyword + '】' + cfg.collection +
              '：检索 ' + (list.length + dropped + toTablse.length) + ' 条，云端 ' + cloud.list.length + ' 条，变化 ' + changedList.length + ' 条' +
              (dropped ? '，丢弃与乒乓球馆重合 ' + dropped + ' 条' : '') +
              (toTablse.length
                ? '，按名称计入乒乓球馆 ' + toTablse.length + ' 条（写入本地 ' + (tablseAdded + tablseUpdated) + ' 条）'
                : '') +
              '，写入新增 ' + (res.created || 0) + ' / 更新 ' + (res.updated || 0) +
              (((res.skipped || 0) ? ' / 丢弃重合 ' + res.skipped : '')) +
              ((res.failed || 0) ? ' / 失败 ' + res.failed : '')
            )
          } catch (err) {
            const msg = (err && (err.message || err.errMsg)) || '更新失败'
            cityErr++
            console.error('[POI] 城市[' + city + '] 项目[' + cfg.keyword + '] 失败：' + msg)
            errors.push('【' + city + '·' + cfg.keyword + '】' + msg)
          }
        }
        console.log('[POI] 城市[' + city + '] 更新结束：写入 ' + cityWrote + ' 条，失败 ' + cityErr + ' 个')
      }
      for (let ci = 0; ci < cities.length; ci += POI_CITY_CONCURRENCY) {
        await Promise.all(cities.slice(ci, ci + POI_CITY_CONCURRENCY).map((c) =>
          runCity(c).catch(() => {})))
      }
      if (anySynced) {
        wx.showLoading({ title: '正在同步到本机', mask: true })
        try {
          await cloudSync.syncAll({ forceFull: true })
        } catch (se) {
          console.log('[POI] 同步到本机失败', se)
        }
        table.invalidateCache()
      }
      wx.hideLoading()
      const text = lines.concat(errors).join('\n')
      this.setData({ poiUpdating: false, poiUpdateResult: text })
      if (anySynced || totalWrote > 0 || lines.length) {
        this._refreshList()
        this._syncMarkers()
        if (this._sportPoiCfg) this._loadSportPoiVenues()
        this._loadTabPoiVenues(true)
      }
      if (!lines.length && errors.length) {
        wx.showModal({ title: 'POI 更新失败', content: text, showCancel: false })
        return
      }
      wx.showModal({
        title: totalWrote > 0 ? 'POI 更新成功' : (errors.length ? '部分关键词更新失败' : '云端数据无变化'),
        content: '城市：' + cities.join('、') + '\n' + text,
        showCancel: false
      })
    } catch (e) {
      wx.hideLoading()
      const msg = (e && (e.message || e.errMsg)) || '更新失败，请稍后重试'
      this.setData({ poiUpdating: false, poiUpdateResult: msg })
      wx.showModal({ title: 'POI 更新失败', content: msg, showCancel: false })
    }
  },

  /**
   * 管理员页「数据备份」：弹出选择窗口（流程类似更新场馆 POI），
   * 可多选：免费球场、各运动项目场馆、用户（本机注册用户）、message、场馆详情、日志。
   */
  openDataBackup() {
    if (!this.data.isAdmin && !wx.getStorageSync(ADMIN_KEY)) {
      wx.showToast({ title: '仅管理员可备份数据', icon: 'none' })
      return
    }
    if (!this._guardAdminCity()) return
    const options = [{ key: 'free', label: '免费球场', desc: '云端免费球场记录' }]
    const seenCol = {}
    Object.keys(SPORT_POI_CONFIG).forEach((name) => {
      const cfg = SPORT_POI_CONFIG[name] || {}
      const col = cfg.collection
      if (!col) return
      if (!seenCol[col]) {
        seenCol[col] = {
          key: 'sport:' + col,
          label: name,
          desc: '云端' + (cfg.label || name) + '记录',
          names: [name]
        }
        options.push(seenCol[col])
      } else {
        seenCol[col].names.push(name)
      }
    })
    options.forEach((o) => {
      if (o.names && o.names.length > 1) o.label = o.names.join(' / ')
      if (o.names) delete o.names
    })
    options.push(
      { key: 'buddies', label: '搭子信息' },
      { key: 'customBuddies', label: '自定义搭子信息' },
      { key: 'users', label: '用户' },
      { key: 'messages', label: 'message' },
      { key: 'venueDetails', label: '场馆详情' },
      { key: 'logs', label: '日志' }
    )
    this._openAdminSub(ADMIN_SUB.DATA_BACKUP, {
      backupOptions: options,
      backupSelected: {},
      backupRunning: false,
      backupResult: ''
    })
  },

  closeDataBackup() {
    if (this.data.backupRunning) return
    this._closeAdminSub()
  },

  /** 数据备份弹窗内部点击不冒泡到遮罩 */
  onDataBackupStop() {},

  /** 勾选 / 取消勾选备份分类（可多选） */
  onDataBackupPick(e) {
    const key = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.key
    if (!key) return
    const selected = Object.assign({}, this.data.backupSelected || {})
    if (selected[key]) delete selected[key]
    else selected[key] = true
    this.setData({ backupSelected: selected, backupResult: '' })
  },

  /** 执行数据备份：云函数导出所选分类为 JSON 到云端 backup/，并下载到本机供转发保存 */
  async confirmDataBackup() {
    if (this.data.backupRunning) return
    if (!this._guardAdminCity()) return
    const selectedMap = this.data.backupSelected || {}
    const keys = Object.keys(selectedMap).filter((k) => selectedMap[k])
    if (!keys.length) {
      wx.showToast({ title: '请先选择要备份的数据', icon: 'none' })
      return
    }
    this.setData({ backupRunning: true, backupResult: '' })
    wx.showLoading({ title: '正在备份数据', mask: true })
    try {
      const localUsers = this._registeredUsers().map((u) => ({
        nickname: u.nickname,
        avatar: u.avatar || '',
        gender: u.gender || '',
        intro: u.intro || '',
        contact: u.contact || '',
        guest: !!u.guest,
        updatedAt: Number(u.updatedAt) || 0
      }))
      const res = await cloudSync.exportDataBackup({ keys, localUsers })
      if (!res || !res.ok) throw new Error((res && res.msg) || '导出备份失败')
      let filePath = ''
      if (res.fileID && wx.cloud && typeof wx.cloud.downloadFile === 'function') {
        try {
          const dl = await new Promise((resolve, reject) => {
            wx.cloud.downloadFile({
              fileID: res.fileID,
              success: resolve,
              fail: reject
            })
          })
          filePath = (dl && dl.tempFilePath) || ''
        } catch (e) {
          filePath = ''
        }
      }
      const counts = res.counts || {}
      const detail = Object.keys(counts)
        .map((k) => k + ' ' + counts[k] + ' 条')
        .join('、')
      const errText = res.errors && res.errors.length
        ? '\n失败分类：' + res.errors.map((x) => x.key).join('、')
        : ''
      const text =
        '云端文件：' + (res.cloudPath || 'backup/') +
        (detail ? '\n' + detail : '') +
        errText +
        (filePath ? '\n已下载到本机，可点「转发备份」保存' : '')
      wx.hideLoading()
      this.setData({
        backupRunning: false,
        backupResult: text,
        backupFilePath: filePath || this.data.backupFilePath
      })
      wx.showModal({ title: '数据备份完成', content: text, showCancel: false })
    } catch (e) {
      wx.hideLoading()
      const msg = (e && (e.message || e.errMsg)) || '备份失败，请确认 cloudfunctions/admin 已部署'
      this.setData({ backupRunning: false, backupResult: msg })
      wx.showModal({ title: '数据备份失败', content: msg, showCancel: false })
    }
  },

  /** 用户手势触发：转发 / 保存已生成的备份文件 */
  onExportBackup() {
    const filePath = this.data.backupFilePath
    if (!filePath) {
      wx.showToast({ title: '请先点「数据备份」生成文件', icon: 'none' })
      return
    }
    this._exportBackupFile(filePath)
  },

  /** PC 端保存到磁盘；手机端通过转发保存文件 */
  async _exportBackupFile(filePath) {
    if (typeof wx.saveFileToDisk === 'function') {
      return new Promise((resolve) => {
        wx.saveFileToDisk({
          filePath,
          success: () => {
            wx.showToast({ title: '备份已保存', icon: 'success' })
            resolve(true)
          },
          fail: (err) => {
            const msg = (err && (err.errMsg || err.message)) || ''
            if (/cancel/i.test(msg)) {
              wx.showToast({ title: '已取消保存', icon: 'none' })
              resolve(false)
              return
            }
            return this._shareBackupFile(filePath).then(resolve)
          }
        })
      })
    }
    return this._shareBackupFile(filePath)
  },

  _shareBackupFile(filePath) {
    return new Promise((resolve) => {
      wx.shareFileMessage({
        filePath,
        fileName: '0元约数据备份.zip',
        success: () => {
          wx.showToast({ title: '请在聊天中选择接收人', icon: 'success' })
          resolve(true)
        },
        fail: (err) => {
          const msg = (err && (err.errMsg || err.message)) || ''
          if (/cancel/i.test(msg)) {
            wx.showToast({ title: '已取消转发', icon: 'none' })
          } else {
            wx.showModal({
              title: '转发失败',
              content:
                '请使用真机转发（开发者工具不支持此 API）。' +
                (msg ? '\n原始错误：' + msg : ''),
              showCancel: false
            })
          }
          resolve(false)
        }
      })
    })
  },

  /** 取文件扩展名 */
  _fileExt(path, fallback) {
    const m = String(path || '').match(/\.([a-zA-Z0-9]+)(?:\?.*)?$/)
    return (m && m[1] ? m[1] : fallback || '').toLowerCase()
  },

  /** 有限并发执行：每批最多 size 个，批间让出主线程；结果按原顺序返回。
   * 用于替代逐条 await 的串行循环，同时不把并发拉到触发云开发请求计数上限 */
  async _mapLimit(items, size, worker) {
    const list = Array.isArray(items) ? items : []
    const n = Math.max(1, Number(size) || 1)
    const results = new Array(list.length)
    for (let i = 0; i < list.length; i += n) {
      const batch = list.slice(i, i + n)
      const got = await Promise.all(batch.map((item, k) =>
        Promise.resolve().then(() => worker(item, i + k)).catch(() => null)))
      for (let k = 0; k < got.length; k++) results[i + k] = got[k]
      if (i + n < list.length) await new Promise((r) => setTimeout(r, 0))
    }
    return results
  },

  /** 上传单个本地文件到云存储，返回 fileID */
  _uploadCloudFile(cloudPath, filePath) {
    return new Promise((resolve, reject) => {
      if (cloudSync.clientRateLimited()) {
        reject(new Error(cloudSync.CLIENT_LIMIT_TIP))
        return
      }
      if (!wx.cloud || typeof wx.cloud.uploadFile !== 'function') {
        reject(new Error('云开发未初始化'))
        return
      }
      wx.cloud.uploadFile({
        cloudPath,
        filePath,
        success: (res) => {
          if (res && res.fileID) resolve(res.fileID)
          else reject(new Error('上传失败'))
        },
        fail: (err) => {
          cloudSync.noteCloudError(err)
          reject(new Error((err && (err.errMsg || err.message)) || '上传失败'))
        }
      })
    })
  },

  /** 上传作用域：超级管理员为通用（city 为空、文件名不带城市后缀）；普通管理员绑定当前城市 */
  _uploadScope() {
    const isSuper = this.data.isSuperAdmin || !!wx.getStorageSync(SUPER_ADMIN_KEY)
    if (isSuper) return { isSuper: true, city: '', citySeg: '' }
    const city = this._currentCity()
    return { isSuper: false, city, citySeg: city }
  },

  /** 开关设置：选择程序封面文件（仅暂存，点「确定」统一上传） */
  onSwitchCoverPick() {
    if (!this._guardAdminCity()) return
    if (!this.data.switchCoverOn) return
    const MAX_VIDEO = 40 * 1024 * 1024
    const MAX_IMAGE = 40 * 1024 * 1024
    wx.chooseMedia({
      count: 1,
      mediaType: ['image', 'video'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const f = (res.tempFiles || [])[0]
        const path = f && (f.tempFilePath || f.filePath)
        if (!path) return
        const rawName = String((f && f.name) || '')
        const isVideo =
          (f && f.fileType === 'video') ||
          /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(path) ||
          /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(rawName)
        const isImage =
          !isVideo &&
          ((f && f.fileType === 'image') ||
            /\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(path) ||
            /\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(rawName))
        if (!isVideo && !isImage) {
          wx.showModal({
            title: '文件类型不符',
            content: '请选择图片或视频文件（如 jpg、png、mp4、mov）。',
            showCancel: false
          })
          return
        }
        let size = Number(f && f.size) || 0
        if (!size) {
          try {
            const stat = wx.getFileSystemManager().statSync(path)
            size = Number(stat && stat.size) || 0
          } catch (e) {
            size = 0
          }
        }
        if (!size) {
          wx.showModal({ title: '文件无效', content: '无法读取文件大小，请重新选择。', showCancel: false })
          return
        }
        const maxSize = isVideo ? MAX_VIDEO : MAX_IMAGE
        if (size > maxSize) {
          wx.showModal({
            title: '文件过大',
            content:
              '程序封面' + (isVideo ? '视频不能超过 40M' : '图片不能超过 40M') +
              '，当前 ' + (size / 1024 / 1024).toFixed(1) + 'M。',
            showCancel: false
          })
          return
        }
        this.setData({ switchCoverPath: path, switchCoverType: isVideo ? 'video' : 'image' })
      }
    })
  },

  /** 上传程序封面（从暂存文件上传到云端），返回 { ok, msg } */
  async _uploadCoverFile(scope, filePath, coverType) {
    try {
      const ext = this._fileExt(filePath, coverType === 'video' ? 'mp4' : 'jpg')
      const cloudPath = scope.citySeg
        ? 'backup/cover_' + scope.citySeg + '.' + ext
        : 'backup/cover.' + ext
      const fileID = await this._uploadCloudFile(cloudPath, filePath)
      const reg = await cloudSync.setBackupInfo({
        city: scope.city,
        coverFileID: fileID,
        coverCloudPath: cloudPath,
        coverType: coverType === 'video' ? 'video' : 'image'
      })
      if (!reg || !reg.ok) throw new Error((reg && reg.msg) || '登记文件信息失败')
      backupInfo.mergeBackupInfo({
        _city: this._currentCity(),
        coverFileID: fileID,
        coverCloudPath: cloudPath,
        coverType: coverType === 'video' ? 'video' : 'image',
        coverUpdatedAt: Date.now()
      })
      welcomeVideo.removeCoverLocal()
      welcomeVideo.clearCoverCache()
      if (this.data.showSplash) {
        this._startupMediaResolved = false
        this.setData({ splashCoverSrc: '', splashCoverType: '' }, () => this._prepareStartupMedia(true))
      }
      return { ok: true, msg: '程序封面已上传' }
    } catch (e) {
      return { ok: false, msg: (e && (e.message || e.errMsg)) || '程序封面上传失败' }
    }
  },

  /** 开关设置：选择欢迎视频文件（仅暂存，点「确定」统一上传） */
  onSwitchVideoPick() {
    if (!this._guardAdminCity()) return
    if (!this.data.switchVideoOn) return
    const MAX_VIDEO = 40 * 1024 * 1024
    wx.chooseMedia({
      count: 1,
      mediaType: ['video'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const f = (res.tempFiles || [])[0]
        const path = f && (f.tempFilePath || f.filePath)
        if (!path) return
        const rawName = String((f && f.name) || '')
        const isVideo =
          (f && f.fileType === 'video') ||
          /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(path) ||
          /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(rawName)
        if (!isVideo) {
          wx.showModal({ title: '文件类型不符', content: '请选择视频文件（如 mp4、mov）。', showCancel: false })
          return
        }
        let size = Number(f && f.size) || 0
        if (!size) {
          try {
            const stat = wx.getFileSystemManager().statSync(path)
            size = Number(stat && stat.size) || 0
          } catch (e) {
            size = 0
          }
        }
        if (!size) {
          wx.showModal({ title: '文件无效', content: '无法读取视频文件大小，请重新选择。', showCancel: false })
          return
        }
        if (size > MAX_VIDEO) {
          wx.showModal({
            title: '文件过大',
            content: '欢迎视频不能超过 40M，当前 ' + (size / 1024 / 1024).toFixed(1) + 'M。',
            showCancel: false
          })
          return
        }
        this.setData({ switchVideoPath: path })
      }
    })
  },

  /** 上传欢迎视频（从暂存文件上传到云端），返回 { ok, msg } */
  async _uploadWelcomeVideoFile(scope, filePath) {
    try {
      const cloudPath = scope.citySeg
        ? 'backup/welcome_' + scope.citySeg + '.mp4'
        : 'backup/welcome.mp4'
      const fileID = await this._uploadCloudFile(cloudPath, filePath)
      const reg = await cloudSync.setBackupInfo({
        city: scope.city,
        welcomeFileID: fileID,
        welcomeCloudPath: cloudPath
      })
      if (!reg || !reg.ok) throw new Error((reg && reg.msg) || '登记文件信息失败')
      backupInfo.mergeBackupInfo({
        _city: this._currentCity(),
        welcomeFileID: fileID,
        welcomeCloudPath: cloudPath,
        welcomeUpdatedAt: Date.now()
      })
      welcomeVideo.removeLocal()
      welcomeVideo.clearCachedFileID()
      if (this.data.showSplash) {
        this._startupMediaResolved = false
        this._welcomeOverlayDone = true
        this.setData(
          {
            splashCoverSrc: '',
            splashCoverType: '',
            showWelcomeOverlay: false,
            welcomeOverlaySrc: ''
          },
          () => this._prepareStartupMedia(true)
        )
      }
      return { ok: true, msg: '欢迎视频已上传' }
    } catch (e) {
      return { ok: false, msg: (e && (e.message || e.errMsg)) || '欢迎视频上传失败' }
    }
  },

  /** 计算本地文件 MD5（用于微信相册不返回原文件名时的稳定命名 / 内容匹配） */
  _fileMd5(path) {
    return new Promise((resolve) => {
      try {
        if (typeof wx.getFileInfo === 'function') {
          wx.getFileInfo({
            filePath: path,
            digestAlgorithm: 'md5',
            success: (res) => resolve(String((res && res.digest) || '')),
            fail: () => resolve('')
          })
          return
        }
      } catch (e) {
        /* 忽略 */
      }
      resolve('')
    })
  },

  /** 下载云端文件并计算 MD5（用于匹配历史随机命名的 logo） */
  _cloudFileMd5(fileID) {
    return new Promise((resolve) => {
      try {
        if (cloudSync.clientRateLimited()) {
          resolve('')
          return
        }
        if (fileID && wx.cloud && typeof wx.cloud.downloadFile === 'function') {
          wx.cloud.downloadFile({
            fileID,
            success: (res) => {
              const temp = res && res.tempFilePath
              if (!temp) {
                resolve('')
                return
              }
              this._fileMd5(temp).then(resolve)
            },
            fail: (err) => {
              cloudSync.noteCloudError(err)
              resolve('')
            }
          })
          return
        }
      } catch (e) {
        /* 忽略 */
      }
      resolve('')
    })
  },

  /** 开关设置：选择商业logo图片（仅暂存，点「确定」统一上传） */
  onSwitchLogoPick() {
    if (!this._guardAdminCity()) return
    if (!this.data.switchLogoOn) return
    const MAX_IMAGE = 40 * 1024 * 1024
    wx.chooseMedia({
      count: 20,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: async (res) => {
        const rawFiles = (res.tempFiles || []).filter((f) => f && (f.tempFilePath || f.filePath))
        if (!rawFiles.length) return
        const files = []
        const candidates = []
        let badType = 0
        let badSize = 0
        let badEmpty = 0
        for (let i = 0; i < rawFiles.length; i++) {
          const f = rawFiles[i]
          const p = f.tempFilePath || f.filePath
          const rawName = String(f.name || '')
          const isImage =
            f.fileType === 'image' ||
            /\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(p) ||
            /\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(rawName)
          if (!isImage) {
            badType++
            continue
          }
          let size = Number(f.size) || 0
          if (!size) {
            try {
              const stat = wx.getFileSystemManager().statSync(p)
              size = Number(stat && stat.size) || 0
            } catch (e) {
              size = 0
            }
          }
          if (!size) {
            badEmpty++
            continue
          }
          if (size > MAX_IMAGE) {
            badSize++
            continue
          }
          const ext = this._fileExt(p, 'jpg')
          const origName = rawName.trim()
          const hasRealName = !!origName && !/^(tmp_|wxfile)/i.test(origName)
          candidates.push({ p, ext, origName, hasRealName, i })
        }
        // 并发计算各文件 MD5（每批 4 个），替代逐个 await；结果按原顺序回填
        const md5s = await this._mapLimit(candidates, 4, (c) => this._fileMd5(c.p))
        candidates.forEach((c, k) => {
          const md5 = md5s[k] || ''
          let name = c.origName
          if (c.hasRealName) {
            name = name.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^\.+/, '').trim()
            if (!/\.[a-zA-Z0-9]+$/.test(name)) name += '.' + c.ext
          } else {
            name = (md5 || 'img_' + Date.now() + '_' + c.i) + '.' + c.ext
          }
          files.push({ path: c.p, name: 'logo_' + name, md5 })
        })
        if (!files.length) {
          wx.showModal({
            title: '文件不符合要求',
            content:
              (badType ? '仅支持图片文件（jpg、png、webp、gif、bmp）；' : '') +
              (badSize ? '单张图片不能超过 40M；' : '') +
              (badEmpty ? '存在无法读取大小的文件。' : ''),
            showCancel: false
          })
          return
        }
        // 追加暂存：同名替换，不同名累积，点「确定」时统一上传
        const prev = this.data.switchLogoList || []
        const next = prev.slice()
        files.forEach((nf) => {
          const idx = next.findIndex((x) => x.name === nf.name)
          if (idx >= 0) next[idx] = nf
          else next.push(nf)
        })
        this.setData({ switchLogoList: next })
        if (badType || badSize || badEmpty) {
          wx.showToast({ title: '已选择，部分文件被跳过', icon: 'none' })
        }
      }
    })
  },

  /** 上传商业logo（从暂存列表上传到云端），返回 { ok, msg, added, deleted, failed, total } */
  async _uploadLogoFiles(scope, fileList) {
    const files = Array.isArray(fileList) ? fileList : []
    try {
      let info = null
      try {
        info = await backupInfo.getBackupInfo()
      } catch (e) {
        info = null
      }
      const fileIDs = info && Array.isArray(info.logoFileIDs) ? info.logoFileIDs.slice() : []
      const cloudPaths = info && Array.isArray(info.logoCloudPaths) ? info.logoCloudPaths.slice() : []
      // 以云存储实际存在的文件为准，剔除 sync_flags/backup 中已失效的旧记录
      if (fileIDs.length && !cloudSync.clientRateLimited() && wx.cloud && typeof wx.cloud.getTempFileURL === 'function') {
        const alive = {}
        let checkOk = true
        for (let start = 0; start < fileIDs.length; start += 50) {
          const batch = fileIDs.slice(start, start + 50)
          const map = await new Promise((resolve) => {
            wx.cloud.getTempFileURL({
              fileList: batch,
              success: (res) => {
                const m = {}
                const list = (res && res.fileList) || []
                list.forEach((it) => {
                  if (it && it.fileID && it.status === 0 && it.tempFileURL) m[it.fileID] = true
                })
                resolve(m)
              },
              fail: (err) => {
                cloudSync.noteCloudError(err)
                resolve(null)
              }
            })
          })
          if (!map) {
            checkOk = false
            break
          }
          Object.assign(alive, map)
        }
        if (checkOk) {
          for (let i = fileIDs.length - 1; i >= 0; i--) {
            if (!alive[fileIDs[i]]) {
              fileIDs.splice(i, 1)
              cloudPaths.splice(i, 1)
            }
          }
        }
      }
      const baseNameOf = (p) => String(p || '').replace(/^\/+/, '').split('/').pop().toLowerCase()
      const legacyMd5Cache = {}
      // 预先并发下载历史随机命名 logo 并算 MD5（每批 4 个），
      // 避免主循环里对每个候选逐个 await 下载，造成 N 次串行往返
      const legacyIds = []
      // 历史随机命名 logo 只用于按内容 MD5 去重，每个都要 downloadFile：最多校验前 8 个，
      // 避免一次上传附带几十个云存储下载请求（这也是撞 -405015 的常见来源）
      const LEGACY_MD5_LIMIT = 8
      cloudPaths.forEach((p, idx) => {
        if (legacyIds.length < LEGACY_MD5_LIMIT && /^logo_tmp_/i.test(baseNameOf(p)) && fileIDs[idx]) {
          legacyIds.push(fileIDs[idx])
        }
      })
      const legacyMd5List = await this._mapLimit(legacyIds, 2, (fid) => this._cloudFileMd5(fid))
      legacyIds.forEach((fid, k) => { legacyMd5Cache[fid] = legacyMd5List[k] || '' })
      const citySeg = scope.citySeg
      let added = 0
      let deleted = 0
      let failed = 0
      for (let i = 0; i < files.length; i++) {
        // 命中 -405015 后不再继续上传剩余文件，剩余计入失败并交给串行汇总提示
        if (cloudSync.clientRateLimited()) {
          failed += files.length - i
          break
        }
        const fileName = files[i].name
        const dot = fileName.lastIndexOf('.')
        const cloudName = citySeg
          ? (dot > 0 ? fileName.slice(0, dot) + '_' + citySeg + fileName.slice(dot) : fileName + '_' + citySeg)
          : fileName
        const cloudPath = 'backup/' + cloudName
        let oldIdx = cloudPaths.findIndex((p) => baseNameOf(p) === cloudName.toLowerCase())
        // 历史版本用微信临时随机名（logo_tmp_*）上传的 logo：按文件内容 MD5 匹配
        if (oldIdx < 0 && files[i].md5) {
          for (let j = 0; j < cloudPaths.length; j++) {
            const base = baseNameOf(cloudPaths[j])
            if (!/^logo_tmp_/i.test(base)) continue
            const fid = fileIDs[j]
            // MD5 已在循环前并发预取，这里只做本地比对，不再产生网络等待
            if (legacyMd5Cache[fid] && legacyMd5Cache[fid] === files[i].md5) {
              oldIdx = j
              break
            }
          }
        }
        if (oldIdx >= 0) {
          const oldId = fileIDs[oldIdx]
          if (oldId && wx.cloud && typeof wx.cloud.deleteFile === 'function') {
            await new Promise((resolve) => {
              wx.cloud.deleteFile({ fileList: [oldId], success: resolve, fail: resolve })
            })
          }
          fileIDs.splice(oldIdx, 1)
          cloudPaths.splice(oldIdx, 1)
          deleted++
        } else {
          try {
            const newId = await this._uploadCloudFile(cloudPath, files[i].path)
            fileIDs.push(newId)
            cloudPaths.push(cloudPath)
            added++
          } catch (e) {
            failed++
          }
        }
      }
      const reg = await cloudSync.setBackupInfo({
        city: scope.city,
        logoFileIDs: fileIDs,
        logoCloudPaths: cloudPaths
      })
      if (!reg || !reg.ok) throw new Error((reg && reg.msg) || '登记文件信息失败')
      backupInfo.mergeBackupInfo({
        _city: this._currentCity(),
        logoFileIDs: fileIDs,
        logoCloudPaths: cloudPaths,
        logosUpdatedAt: Date.now()
      })
      this._prepareSplashLogos(true)
      return { ok: true, msg: '商业logo已处理', added, deleted, failed, total: fileIDs.length }
    } catch (e) {
      return { ok: false, msg: (e && (e.message || e.errMsg)) || '商业logo上传失败' }
    }
  },




  /** 地址是否为空 / null / 未填写地址 */
  _isVenueAddressMissing(address) {
    const raw = String(address == null ? '' : address).trim()
    return !raw || /^(null|未填写地址|暂无地址|批量导入)$/i.test(raw)
  },

  /**
   * 场馆地址拆成「位置 + 详细地址」两个表单值。
   * 支持英文点号、中文句点和间隔号；只按第一个分隔符拆分。
   */
  _splitVenueAddressForForm(venue, fallback) {
    const raw = String((venue && venue.address) || '').trim()
    const cached = String(fallback || this._venueAddressForDisplay(venue) || '').trim()
    const source = this._isVenueAddressMissing(raw) ? cached : raw
    if (!source) return { locationText: '', address: '' }
    const match = source.match(/^(.+?)\s*(?:\.|．|·)\s*(.+)$/)
    if (match && match[1].trim() && match[2].trim()) {
      return { locationText: match[1].trim(), address: match[2].trim() }
    }
    return { locationText: source, address: '' }
  },

  /** 球台数量统一归一化：允许 0，范围 0-50；空值走调用方给定的默认值 */
  _normalizeCourtCount(value, fallback) {
    if (value === null || value === undefined || value === '') {
      return typeof fallback === 'number' && isFinite(fallback) ? fallback : 0
    }
    const n = Number(value)
    if (!isFinite(n)) return typeof fallback === 'number' && isFinite(fallback) ? fallback : 0
    return Math.min(50, Math.max(0, Math.round(n)))
  },

  /** 云端正式记录只存 venueCode；读取后还原成表单 / 详情需要的明细字段 */
  _venueWithCode(venue) {
    if (!venue || venue.category === 'buddy') return venue
    const decoded = table.decodeVenueCode(venue.venueCode, venue)
    if (!decoded) return venue
    return Object.assign({}, venue, decoded, { venueCode: venue.venueCode })
  },

  /** 特征值与实际媒体不一致时自愈：按真实图片/视频重算 venueCode 并写回本地缓存 */
  _repairVenueCodeIfNeeded(venue, mediaInfo) {
    if (!venue || venue.category === 'buddy') return venue
    const decoded = table.decodeVenueCode(venue.venueCode, venue)
    if (!decoded) return venue
    const fixed = table.encodeVenueCode(Object.assign({}, venue, {
      images: mediaInfo.images,
      video: mediaInfo.videoUrl
    }))
    if (fixed === String(venue.venueCode)) return venue
    const out = Object.assign({}, venue, { venueCode: fixed })
    this._venueCodeRepaired = this._venueCodeRepaired || {}
    if (this._venueCodeRepaired[venue.id] !== fixed) {
      if (String(venue.id).indexOf('u-') === 0 || String(venue.id).indexOf('imp-') === 0) {
        // 运行时 / 导入场馆都有正式云端记录：直接更新正式表，由 syncAll 推送
        table.updateById(venue.category, venue.id, { venueCode: fixed })
        if (String(venue.id).indexOf('imp-') === 0) venueInfo.removeDetail(venue.id)
      } else {
        venueInfo.saveDetail(venue.id, { venueCode: fixed, cloudSynced: false })
      }
      cloudSync.markDirty()
      this._venueCodeRepaired[venue.id] = fixed
    }
    return out
  },



  /** 管理员页「密码管理」：先输入旧密码确认，再修改管理员登录密码 */
  onAdminPwdManage() {
    if (!this._guardAdminCity()) return
    wx.showModal({
      title: '密码管理',
      editable: true,
      placeholderText: '请输入旧密码',
      confirmText: '下一步',
      success: (res) => {
        if (!res.confirm) return
        const oldPwd = String(res.content || '').trim()
        if (!oldPwd) {
          wx.showToast({ title: '请输入旧密码', icon: 'none' })
          return
        }
        if (oldPwd !== this._adminPwd()) {
          wx.showToast({ title: '旧密码不正确', icon: 'none' })
          return
        }
        wx.showModal({
          title: '修改密码',
          editable: true,
          placeholderText: '请输入新的管理员密码',
          confirmText: '确认修改',
          success: (res2) => {
            if (!res2.confirm) return
            const pwd = String(res2.content || '').trim()
            if (!pwd) {
              wx.showToast({ title: '密码不能为空', icon: 'none' })
              return
            }
            try {
              wx.setStorageSync(ADMIN_PWD_KEY, pwd)
            } catch (e) {
              /* 忽略存储失败 */
            }
            // 云端管理员密码同步更新（后端登录校验用）
            cloudSync.adminSetPassword(pwd).catch(() => {})
            wx.showToast({ title: '密码已更新', icon: 'success' })
          }
        })
      }
    })
  },

  /** 「我」详情页「退出」：先把本次会话退出时间同步到云端 user 表（含游客），再退出回到欢迎封面 */
  onLogoutTap() {
    const profile = this._readProfile()
    // 登录用户（含游客）：第一步同步退出时间到云端 user 登录文档，完成后再继续退出流程
    if (profile && profile.nickname) {
      cloudSync
        .userLogout()
        .catch(() => {})
        .then(() => this._finishLogout())
      return
    }
    this._finishLogout()
  },

  /** 「退出」第二步：退出管理员态并回到欢迎封面（可切换用户 / 注册 / 游客进入）。
   * force=true 用于被异地登录强制下线：清除登录态，不保留「记住我」 */
  _finishLogout(force) {
    this._adminLogout()
    // 结束本机登录会话：清空令牌与本地会话缓存，停止异地踢下线检测
    if (typeof cloudSync.clearLoginSession === 'function') cloudSync.clearLoginSession()
    this._adminFromMenu = false
    this._splashHidden = false
    // 退出回到欢迎页：不再弹出最上层 welcome 视频浮层，封面背景照常播放（欢迎浮层只在冷启动播放一次）
    this._welcomeOverlayDone = true
    // 退出登录：把手动选择过的城市复位为定位城市，避免「选上海退出后再登录仍是上海」
    this._resetToLocatedCity()
    // 退出登录：关闭所有面板，上一用户的表单草稿作废
    this._draft = null
    this._lastFormUser = ''
    // 管理员退出：清除当前登录的 admin 资料，欢迎页回到未登录状态；
    // 普通用户退出：保留登录态（记住我），下次打开小程序免登录进入
    const profile = this._readProfile()
    const wasAdmin = !!profile && this._isAdminNick(profile.nickname)
    if (wasAdmin || force) {
      try {
        wx.removeStorageSync(PROFILE_KEY)
      } catch (e) {
        /* 忽略存储失败 */
      }
    }
    this.setData({
      showProfile: false,
      showList: false,
      showForm: false,
      showGuestTip: false,
      // 退出登录：销毁信息提示条 / 收件箱 / 联系信息（会话列表 + 聊天室）及其弹层，防止残留可点
      inboxPopup: null,
      inboxMsgs: [],
      showInbox: false,
      showMsgPanel: false,
      showChatList: false,
      showChatRoom: false,
      chatSessions: [],
      chatTotalUnread: 0,
      chatSearchText: '',
      chatSearchContact: [],
      chatSearchNew: [],
      showPeerMenu: false,
      peerMenuPeer: '',
      showMsgMenu: false,
      adminSub: '',
      reviewFocus: null,
      reviewDetail: null,
      reviewDetailMedia: [],
      reviewDetailIndex: 0,
      showReviewUserDetail: false,
      reviewUserDetail: null,
      reviewUserLoading: false,
      // 回到欢迎封面：切换用户下拉重新读取用户列表（管理员昵称已移出，不显示）
      userList: this._registeredUsers(),
      showSplash: true,
      splashHide: false,
      splashCoverSrc: '',
      splashCoverType: '',
      showWelcomeOverlay: false,
      welcomeOverlaySrc: '',
      // 管理员退出 / 被强制下线后封面回到未登录态；普通用户保留登录态，点「进入」直接免登录进入
      hasProfile: (wasAdmin || force) ? false : this.data.hasProfile,
      profileName: (wasAdmin || force) ? '' : this.data.profileName,
      profileAvatar: (wasAdmin || force) ? '' : this.data.profileAvatar,
      splashTip: (wasAdmin || force) ? '正在定位所在城市…' : ''
    }, () => {
      this._prepareStartupMedia()
      this._prepareSplashLogos()
    })
  },

  /** 前台周期校验本机会话是否被同名异地登录强制下线（每 30 秒一次，首次立即执行） */
  _startKickCheck() {
    const profile = this._readProfile()
    if (!profile || !profile.nickname) {
      this._stopKickCheck()
      return
    }
    this._stopKickCheck()
    this._kickCheckTimer = setInterval(() => this._checkKickedRemote(), 30000)
    this._checkKickedRemote()
  },

  _stopKickCheck() {
    if (this._kickCheckTimer) {
      clearInterval(this._kickCheckTimer)
      this._kickCheckTimer = null
    }
  },

  /** 拉取自身登录文档，判断本次会话是否已被后续登录踢下线；被踢则强制退出回欢迎页 */
  _checkKickedRemote() {
    if (typeof cloudSync.checkKicked !== 'function') return
    if (this._kickForcing) return
    cloudSync
      .checkKicked()
      .then((res) => {
        if (res && res.kicked) this._onKickedOffline()
      })
      .catch(() => {})
  },

  _onKickedOffline() {
    this._kickForcing = true
    this._stopKickCheck()
    wx.showModal({
      title: '登录失效',
      content: '该账号已在其他设备登录，您已被强制下线',
      showCancel: false,
      confirmText: '知道了',
      success: () => {
        this._kickForcing = false
        this._finishLogout(true)
      }
    })
  },

  /** 点击底部横滑列表中的卡片，等同于单击标记 */
  onCardTap(e) {
    const id = e.currentTarget.dataset.id
    const venue = this.data.list.find((v) => v.id === id)
    if (venue) this.openDetail(venue)
  },

  /* ---------------- 地图拖动：按中心点重新筛选免费球场 ---------------- */

  onRegionChange(e) {
    const type = (e.detail && e.detail.type) || e.type
    if (type !== 'end') return
    console.log('[loc][regionchange] end cause=', (e.detail && e.detail.cause) || '?',
      '数据中心=', JSON.stringify(this.data.mapCenter || {}))
    // 程序内触发的居中/缩放不参与筛选
    if (Date.now() < (this._ignoreRegionUntil || 0)) return
    if (this._centerRefreshPending) return
    // 拖动 / 缩放地图：添加菜单失去焦点，自动关闭
    if (this.data.showMenu) this.closeMenu()
    if (this._regionTimer) clearTimeout(this._regionTimer)
    this._regionTimer = setTimeout(() => this._refreshByMapCenter(), 300)
  },

  _refreshByMapCenter() {
    if (!this.mapCtx || this._centerRefreshPending) return
    // 当前定时回调已消费，避免多个 regionchange 叠加排队
    if (this._regionTimer) {
      clearTimeout(this._regionTimer)
      this._regionTimer = null
    }
    this._centerRefreshPending = true
    this.mapCtx.getCenterLocation({
      success: (res) => {
        const center = { latitude: res.latitude, longitude: res.longitude }
        console.log('[loc][mapCenter] 地图实际中心=', res.latitude, res.longitude, 'matchCity=', (matchCity(center) || {}).name)
        const key = this._centerKey(center)
        const needRefresh = key !== this._centerRefreshKey
        this.viewCenter = center
        // 程序性回写 mapCenter 前屏蔽 regionchange，切断 mapCenter → regionchange 闭环
        const old = this.data.mapCenter || {}
        const sameAsData =
          Math.abs(Number(old.latitude) - center.latitude) < 1e-6 &&
          Math.abs(Number(old.longitude) - center.longitude) < 1e-6
        if (!sameAsData) {
          this._ignoreRegion()
          this.setData({ mapCenter: center })
        }
        this._centerRefreshPending = false
        // 同一中心不重建列表，避免渐进加载反复重置为 50
        if (!needRefresh) return
        if (this.data.selected || this.data.route) return
        if (this.data.dragMode || this.data.pickMode || this.data.showForm) return
        this._centerRefreshKey = key
        this._refreshList()
      },
      fail: () => {
        this._centerRefreshPending = false
      }
    })
  },

  /* ---------------- 地图选点添加（三张数据表格） ---------------- */

  /** 列表面板底部 + 按钮：附近搭子直接打开邀请表单；球场 / 场馆仍先地图选点 */
  onListAddTap() {
    if (!this._guardCityWrite()) return
    const start = this._centerPoint()
    if (this.data.activeTab === 'buddy') {
      // 非注册用户（游客）邀请搭子：仍先弹出注册提示页
      if (this._isGuest()) {
        this.setData({ showGuestTip: true })
        return
      }
      // 注册用户：取消地图选点，直接打开表单；定制总入口先弹关键词输入窗
      this._startBuddyAdd()
      return
    }
    // 免费球场 / 运动场馆：先选点（起点为当前位置 / 地图中心），选完打开表单
    const category = this.data.activeTab
    this._pickThenOpenForm(category, priceOfCategory(category), {
      latitude: start.latitude,
      longitude: start.longitude
    }, { fromList: true })
  },

  /** 当前登录用户是否为游客（未注册） */
  _isGuest() {
    const profile = this._readProfile()
    return !profile || this._isGuestNick(profile.nickname)
  },

  /** 游客提示页：关闭 */
  closeGuestTip() {
    this.setData({ showGuestTip: false })
  },

  /** 游客提示页「注册账号」：去注册页，注册完成后直接打开邀请搭子表单 */
  onGuestTipRegister() {
    this.setData({ showGuestTip: false })
    this._afterRegisterPick = true
    this._fromRegister = true
    wx.navigateTo({ url: '/pages/register/register' })
  },

  /** 游客提示页「取消，继续使用游客身份」：直接打开邀请搭子表单（不做地图选点） */
  onGuestTipCancel() {
    this.setData({ showGuestTip: false })
    this._startBuddyAdd()
  },

  /** 统一的微信地图选点窗口：成功回传坐标与 POI，取消走回调 */
  _openNativeLocationChoice(point, onSuccess, onCancel, tag) {
    wx.chooseLocation({
      latitude: point.latitude,
      longitude: point.longitude,
      success: (res) => {
        const picked =
          res && res.latitude != null
            ? { latitude: res.latitude, longitude: res.longitude }
            : point
        if (typeof onSuccess === 'function') onSuccess(picked, res || null)
      },
      fail: () => {
        if (typeof onCancel === 'function') onCancel()
      }
    })
  },

  /**
   * 先打开微信地图选点窗口（起点 = 当前位置 / 地图中心 / 已选位置），
   * 选择成功 → 打开对应表单，位置编辑框显示选点 POI 名称；
   * 从列表「+」进入时取消 → 回到场馆列表，不打开添加表单。
   */
  _pickThenOpenForm(category, price, start, opts) {
    this._draft = null
    opts = opts || {}
    this._openNativeLocationChoice(
      start,
      (point, poi) => this._openDescribe(category, price, point, poi, opts),
      () => {
        if (opts.fromList) {
          this._landmarkPickMode = false
          this.setData({
            showForm: false,
            showList: true,
            showLocSheet: false,
            showPoiSheet: false,
          })
          this._syncMarkers()
          return
        }
        this._openDescribe(category, price, start, null, opts)
      },
      '_pickThenOpenForm wx.chooseLocation (默认)'
    )
  },

  /** 「球场位置 / 场馆位置」只读框：点击重新进行地图选点 */
  onVenuePoiPick() {
    const form = this.data.form
    if (!form) return
    // 非管理员「补充资料」表单的位置由原场馆坐标锁定，不允许重新定位
    if (form.supplementMode && !this.data.isAdmin) {
      wx.showToast({ title: '补充资料不能修改位置', icon: 'none' })
      return
    }
    const lat = Number(form.latitude) || this.data.mapCenter.latitude
    const lng = Number(form.longitude) || this.data.mapCenter.longitude
    wx.chooseLocation({
      latitude: lat,
      longitude: lng,
      success: (res) => {
        if (!res || res.latitude == null || res.longitude == null) return
        this.setData({
          // 名称由用户手动输入，不回填选点内容；
          // 「球场位置 / 场馆位置」框显示地图选点第一行内容（地点名称），居中显示
          'form.locationText': (res.name || res.address || '').trim(),
          'form.latitude': res.latitude,
          'form.longitude': res.longitude
        })
        this._syncFormDirty()
        // 地图快速定位到所选地点并放到最大比例
        this._focusOnPoint({ latitude: res.latitude, longitude: res.longitude })
      },
      fail: () => {
        /* 用户取消选择 */
      }
    })
  },

  cancelPick() {
    this._draft = null
    // 取消选点：清除选点位置图标，当前位置图标恢复真实定位
    this.meOverride = null
    this.setData({ pickMode: false, pickTip: '', pickPoint: null })
    this._syncMarkers()
  },

  /** 统一构造描述页面的表单数据（搭子自动填入注册资料） */
  _makeForm(category, price, point, draft) {
    const tab = TABS.find((t) => t.key === category) || TABS[0]
    const realPrice = price || priceOfCategory(category)
    const companion = category === 'buddy' && isCompanionSport(this._entrySport)
    const labels = labelOfForm(category, realPrice, companion)
    let formTitle = labels.title
    let categoryLabel = tab.label
    if (category !== 'buddy') {
      let parentLabel = ''
      if (category === 'training') {
        parentLabel = this._sportTabLabel() || String(this.data.activeLabel || '').trim()
      } else {
        // 免费球场 tab 固定按运动推导为「乒乓球场」，与当前所在 tab 无关。
        // 之前用 activeTab === category 判断，从「附近搭子」进入场馆「补充资料」时
        // activeTab 仍是 buddy，categoryLabel 会回退为「免费球场」，导致「球台数量」
        // 等字段展示与从「免费球场」入口进入时不一致。
        parentLabel = isBuddySport(String(this._entrySport || ''))
          ? (SPORT_POI_CONFIG.free.label || '乒乓球场')
          : String(this.data.activeLabel || '').trim()
      }
      if (parentLabel) {
        formTitle = '添加' + parentLabel
        categoryLabel = parentLabel
      }
    }
    const venueLabel = this._sportTabLabel() || '运动场馆'
    const profile = this._readProfile()
    const form = Object.assign(
      {
        category: tab.key,
        categoryLabel,
        venueLabel,
        price: realPrice,
        title: formTitle,
        labels,
        companion,
        name: profile ? profile.nickname : '',
        subtitle: profile ? profile.intro || '' : '',
        desc: '',
        address: '',
        phone: '',
        gender: profile ? profile.gender || '' : '',
        avatar: profile ? profile.avatar || '' : '',
        voice: '',
        voiceDuration: 0,
        video: '',
        videoThumb: '',
        images: [],
        // 场地表单：场地类型 / 数量 / 围挡 / 灯光 / 开放时间
        venueType: category === 'training' ? 'indoor' : 'outdoor',
        courtCount: 4,
        hasFence: 'yes',
        hasLight: 'yes',
        hasCourt: 'yes',
        hasNet: 'yes',
        openMode: '',
        openStart: '08:00',
        openEnd: '21:00',
        openStart2: '',
        openEnd2: '',
        openTime: ''
      },
      draft || {},
      {
        category: tab.key,
        categoryLabel,
        venueLabel,
        price: realPrice,
        title: formTitle,
        labels,
        companion,
        gender: draft && draft.gender ? draft.gender : profile ? profile.gender || '' : '',
        avatar: draft && draft.avatar ? draft.avatar : profile ? profile.avatar || '' : '',
        voice: draft && draft.voice ? draft.voice : '',
        voiceDuration: (draft && draft.voiceDuration) || 0,
        video: draft && draft.video ? draft.video : '',
        videoThumb: draft && draft.videoThumb ? draft.videoThumb : '',
        phone: (draft && draft.phone) || '',
        venueType: (draft && draft.venueType) || (category === 'training' ? 'indoor' : 'outdoor'),
        venueCode: (draft && draft.venueCode) || '',
        courtCount: this._normalizeCourtCount(draft && draft.courtCount, 4),
        hasFence: (draft && draft.hasFence) || 'yes',
        hasLight: (draft && draft.hasLight) || 'yes',
        hasCourt: (draft && draft.hasCourt) || 'yes',
        hasNet: (draft && draft.hasNet) || 'yes',
        openMode: (draft && draft.openMode) || '',
        openStart: (draft && draft.openStart) || '08:00',
        openEnd: (draft && draft.openEnd) || '21:00',
        openStart2: (draft && draft.openStart2) || '',
        openEnd2: (draft && draft.openEnd2) || '',
        openTime: (draft && draft.openTime) || '',
        // 约定位置必须由用户明确选择 / 输入，默认值不算
        locPicked: !!(draft && draft.locPicked),
        locLockedToVenue: false,
        locDisplayName: '',
        latitude: Number(point.latitude.toFixed(6)),
        longitude: Number(point.longitude.toFixed(6))
      }
    )
    // 场地特征字符串是权威数据：有 code 时覆盖表单默认 / 草稿中的明细字段
    if (category !== 'buddy' && draft && draft.venueCode) {
      const decoded = table.decodeVenueCode(draft.venueCode, form)
      if (decoded) Object.assign(form, decoded)
    }
    // 搭子：位置单选（免费球场 / 运动场馆 / 自定位置）
    const d = new Date()
    const pad = (n) => (n < 10 ? '0' + n : '' + n)
    if (category === 'buddy') {
      const locMode = (draft && draft.locMode) || 'custom'
      form.locMode = locMode
      if (locMode === 'custom') {
        // 已保存的搭子（keepLocationText）沿用保存内容，其余留空由逆地理编码回填
        form.locationText = draft && draft.keepLocationText ? draft.locationText || '' : ''
        if (!draft) {
          // 第一次打开表单（约定位置未确定）：
          // 当前位置 100 米内有球场 / 场馆 → 默认选中最近的一个
          const near = this._nearestVenue(point)
          if (near) {
            form.locMode = near.category === 'free' ? 'court' : 'venue'
            form.locVenueId = near.id
            // 自动匹配到的位置已在表单中显示，视为「已选」，否则点确定会被「请选择约定位置」拦截
            form.locPicked = true
            form.locationText = near.name + (near.address ? '（' + near.address + '）' : '')
            form.latitude = Number(near.latitude.toFixed(6))
            form.longitude = Number(near.longitude.toFixed(6))
          } else {
            // 100 米内没有球场 / 场馆：约定位置留空，显示「请选择球场/场馆/地图选点」
            form.locEmpty = true
          }
        }
      } else {
        // 选定球场 / 场馆：位置保持所选场地，不跟随重新选点
        form.locationText = (draft && draft.locationText) || ''
        if (draft && draft.latitude && draft.longitude) {
          form.latitude = Number(draft.latitude)
          form.longitude = Number(draft.longitude)
        }
      }
      // 约定时间：默认为当前时间
      const meetDefault = new Date(d.getTime() )
      form.meetDate = (draft && draft.meetDate) || meetDefault.getFullYear() + '-' + pad(meetDefault.getMonth() + 1) + '-' + pad(meetDefault.getDate())
      form.meetTime = (draft && draft.meetTime) || pad(meetDefault.getHours()) + ':' + pad(meetDefault.getMinutes())
      // 游客身份添加搭子仅限当天：草稿携带的非当天约定时间作废，回到当前时刻
      if (this._isGuest() && form.meetDate !== this._ymd(d)) {
        form.meetDate = meetDefault.getFullYear() + '-' + pad(meetDefault.getMonth() + 1) + '-' + pad(meetDefault.getDate())
        form.meetTime = pad(meetDefault.getHours()) + ':' + pad(meetDefault.getMinutes())
      }
      // 日历可选日期上限：当前时间 + 3 个月；游客仅限当天
      const maxDate = new Date(d)
      maxDate.setMonth(maxDate.getMonth() + 3)
      form.meetDateEnd = this._isGuest()
        ? this._ymd(d)
        : maxDate.getFullYear() + '-' + pad(maxDate.getMonth() + 1) + '-' + pad(maxDate.getDate())
      // 日历可选日期下限：今天（约定时间不能早于当前时间）
      form.meetDateStart = meetDefault.getFullYear() + '-' + pad(meetDefault.getMonth() + 1) + '-' + pad(meetDefault.getDate())
      // 选今天时，时刻选择的起点为当前时间
      form.meetTimeStart = this._meetTimeStart(form.meetDate)
      const meetTexts = this._meetTexts(form.meetDate, form.meetTime)
      form.meetDateText = meetTexts.date
      form.meetTimeText = meetTexts.time
    } else {
      form.locMode = ''
      // 球场 / 场馆：位置框留空，打开表单后由逆地理编码回填附近 POI（取 pois[0].title）
      form.locationText = (draft && draft.locationText) || ''
      // 球场 / 场馆：名称不用昵称填充，留空走缺省提示（必填，xxx）
      form.name = (draft && draft.name) || ''
      // 约定时间仅搭子表单使用
      form.meetDate = ''
      form.meetTime = ''
      form.meetDateStart = ''
      form.meetDateEnd = ''
      form.meetTimeStart = ''
      form.meetDateText = ''
      form.meetTimeText = ''
      // 备注 = 登录昵称 + 添加于 + 当前时间（打开表单时刻）；游客统一为「游客添加于 …」
      let nick = String((profile && profile.nickname) || '').trim()
     // if (!nick || this._isGuestNick(nick)) nick = '游客'
      const now = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
      form.subtitle = nick + '添加于' + now
    }
    form.locked = this._formLocked(form)
    return form
  },

  /** 昵称是否以「游客」开头 */
  _isGuestNick(name) {
    return String(name || '').trim().indexOf('游客') === 0
  },

  /** 搭子表单：注册用户与游客统一内容，昵称 / 头像 / 性别等一律由登录资料带入，表单内不再提供输入 */
  _formLocked(form) {
    return !!form && form.category === 'buddy'
  },

  /** 选点完成 → 打开描述页面（可一键切换免费球场 / 运动场馆 / 搭子） */
  _openAddForm(point, opts) {
    if (!this._guardCityWrite()) return
    //me adjust
    //const nearby = !!(opts && opts.nearby)
    let draft = this._draft
    // 校验用户：当前登录昵称与草稿所属用户不一致（退出后换号 / 改名重新登录）
    // → 丢弃上一用户的草稿，表单内容按新用户名生成
    const curProfile = this._readProfile()
    const curNick = curProfile ? String(curProfile.nickname).trim() : ''
    if (draft && draft.user && draft.user !== curNick) draft = null
    this._lastFormUser = curNick
    this._draft = null
    // 记录表单来源：从列表「+」进入时，取消表单需回到原列表
    this._formFromList = !!(opts && opts.fromList)
    const category = (draft && draft.category) || this.data.activeTab
    this.selectedVenue = null
    this.routeDest = null
    this.setData({
      pickMode: false,
      pickTip: '',
      pickPoint: null,
      showMenu: false,
      showForm: true,
      showLocSheet: false,
      showList: false,
      selected: null,
      route: null,
      polyline: [],
      form: this._makeForm(category, draft && draft.price, point, draft),
      formDirty: false
    })
    this._formSnapshot = this._formSignature(this.data.form)
    // 约定位置自动匹配到球场 / 场馆时，同步位置选项列表与选中态
    this._syncFormLocOptions()
    // 位置内容：约定位置留空待选时不自动回填；其余逆地理编码回填附近 POI
    if (!this.data.form.locEmpty) this._fillFormLocation(point)
    // 搭子表单：时间选择框下限每分钟刷新
    if (category === 'buddy') this._startMeetTimer()
    this._syncMarkers()
    //me adjust
    //if (nearby) this._focusNearbyOnMap(point)
  },
//me adjust
  /** 邀请搭子表单：把地图居中到当前位置，并显示约 5 公里视野 */
  // _focusNearbyOnMap(point) {
  //   const at = this.userLocation || point
  //   if (!at) return
  //   const center = {
  //     latitude: Number(at.latitude),
  //     longitude: Number(at.longitude)
  //   }
  //   if (!isFinite(center.latitude) || !isFinite(center.longitude)) return
  //   this.setData({ mapCenter: center, mapScale: this._scaleFor(NEARBY_FORM_RADIUS) })
  //   if (this.mapCtx && this.mapCtx.moveToLocation) {
  //     if (typeof this._ignoreRegion === 'function') this._ignoreRegion()
  //     this.mapCtx.moveToLocation({ latitude: center.latitude, longitude: center.longitude })
  //   }
  // },

  onFormInput(e) {
    const field = e.currentTarget.dataset.field
    if (!field) return
    // 详情「补充资料」模式下名称锁定，不接受任何输入
    if (this.data.form && this.data.form.supplementMode && !this.data.isAdmin && field === 'name') return
    const patch = {}
    patch['form.' + field] = e.detail.value
    // 手动输入约定位置视为明确选择；清空后重新变为未选择
    if (field === 'locationText') {
      patch['form.locPicked'] = !!String(e.detail.value || '').trim()
    }
    // 改昵称后重新判定：以「游客」开头才解锁昵称 / 性别 / 头像
    if (field === 'name') {
      patch['form.locked'] = this._formLocked(
        Object.assign({}, this.data.form, { name: e.detail.value || '' })
      )
    }
    this.setData(patch)
    this._syncFormDirty()
  },

  /** 添加场地：室内 / 户外 */
  onVenueTypeTap(e) {
    const type = e.currentTarget.dataset.type
    if (!type) return
    this.setData({ 'form.venueType': type })
    this._syncFormDirty()
  },

  /** 添加场地：场地 / 球台数量步进（1-50） */
  onCourtCountChange(e) {
    const delta = Number(e.currentTarget.dataset.delta) || 0
    const current = this._normalizeCourtCount(this.data.form && this.data.form.courtCount, 0)
    const count = Math.min(50, Math.max(0, current + delta))
    this.setData({ 'form.courtCount': count })
    this._syncFormDirty()
  },

  /** 添加场地：户外条件项（灯光 / 围挡 / 地胶 / 球网）点选切换 */
  onVenueConditionTap(e) {
    const field = e.currentTarget.dataset.field
    if (!field) return
    const current = this.data.form[field] === 'yes' ? 'no' : 'yes'
    const patch = {}
    patch['form.' + field] = current
    this.setData(patch)
    this._syncFormDirty()
  },

  /** 开放时间文本：全天 / 每天 08:00-12:00，14:00-21:00（第二段可选） */
  _openTimeText(form) {
    if (form.openMode === 'allday') return '全天'
    if (form.openMode !== 'daily') return form.openTime || ''
    let text = '每天 ' + (form.openStart || '08:00') + '-' + (form.openEnd || '21:00')
    if (form.openStart2 && form.openEnd2) {
      text += '，' + form.openStart2 + '-' + form.openEnd2
    }
    return text
  },

  /** HH:mm → 分钟数，用于开放时间先后校验 */
  _timeMinutes(value) {
    const m = /^(\d{1,2}):(\d{1,2})$/.exec(String(value || ''))
    if (!m) return NaN
    const h = Number(m[1])
    const min = Number(m[2])
    if (h < 0 || h > 23 || min < 0 || min > 59) return NaN
    return h * 60 + min
  },

  /** 开放时间校验：每段结束必须晚于开始；第二段允许未填，但不允许只填一半 */
  _validateOpenTime(form) {
    if (!form || form.openMode !== 'daily') return ''
    const s1 = this._timeMinutes(form.openStart)
    const e1 = this._timeMinutes(form.openEnd)
    if (!isFinite(s1) || !isFinite(e1)) return '请选择第一段的开始和结束时间'
    if (e1 <= s1) return '结束时间必须大于开始时间'
    const hasS2 = !!String(form.openStart2 || '').trim()
    const hasE2 = !!String(form.openEnd2 || '').trim()
    if (!hasS2 && !hasE2) return ''
    if (hasS2 !== hasE2) return '第二段请同时选择开始和结束时间'
    const s2 = this._timeMinutes(form.openStart2)
    const e2 = this._timeMinutes(form.openEnd2)
    if (!isFinite(s2) || !isFinite(e2)) return '第二段时间格式不正确'
    if (e2 <= s2) return '第二段结束时间必须大于开始时间'
    if (s2 < e1) return '第二段开始时间不能早于第一段结束时间'
    return ''
  },

  /** 统一写入开放时间字段：选择时即自动纠正顺序，保证两段不交错、第二段排在第一段之后 */
  _applyOpenTimeChange(field, value) {
    const form = Object.assign({}, this.data.form, { [field]: value })
    const pad = (n) => (n < 10 ? '0' + n : '' + n)
    const fmt = (m) => {
      const v = Math.max(0, Math.min(1439, Math.round(m)))
      return pad(Math.floor(v / 60)) + ':' + pad(v % 60)
    }
    const s1 = this._timeMinutes(form.openStart)
    const e1 = this._timeMinutes(form.openEnd)
    if (isFinite(s1) && isFinite(e1)) {
      // 第一段：结束必须晚于开始，否则顺延 1 小时
      if (e1 <= s1) form.openEnd = fmt(s1 + 60)
      // 第二段：整体排在第一段之后，且自身结束晚于开始
      const hasS2 = !!String(form.openStart2 || '').trim()
      const hasE2 = !!String(form.openEnd2 || '').trim()
      if (hasS2 || hasE2) {
        let s2 = this._timeMinutes(form.openStart2)
        let e2 = this._timeMinutes(form.openEnd2)
        const firstEnd = this._timeMinutes(form.openEnd)
        if (isFinite(s2)) {
          if (isFinite(e2) && e2 <= s2) {
            form.openEnd2 = fmt(s2 + 60)
            e2 = this._timeMinutes(form.openEnd2)
          }
          if (isFinite(firstEnd) && s2 < firstEnd) {
            const dur = isFinite(e2) && e2 > s2 ? e2 - s2 : 60
            form.openStart2 = fmt(firstEnd)
            if (isFinite(e2)) form.openEnd2 = fmt(firstEnd + dur)
          }
        }
      }
    }
    const patch = {}
    for (const k of ['openStart', 'openEnd', 'openStart2', 'openEnd2']) {
      if (form[k] !== this.data.form[k]) patch['form.' + k] = form[k]
    }
    if (form.openMode === 'daily') patch['form.openTime'] = this._openTimeText(form)
    this.setData(patch)
    this._syncFormDirty()
    return true
  },

  /** 添加场地：开放时间模式（全天 / 每天） */
  onOpenModeTap(e) {
    const mode = e.currentTarget.dataset.mode
    if (!mode) return
    const openMode = this.data.form.openMode === mode ? '' : mode
    const form = Object.assign({}, this.data.form, { openMode })
    this.setData({ 'form.openMode': openMode, 'form.openTime': this._openTimeText(form) })
    this._syncFormDirty()
  },

  onOpenStartChange(e) {
    const value = e.detail.value
    if (value) this._applyOpenTimeChange('openStart', value)
  },

  onOpenEndChange(e) {
    const value = e.detail.value
    if (value) this._applyOpenTimeChange('openEnd', value)
  },

  onOpenStart2Change(e) {
    const value = e.detail.value
    if (value) this._applyOpenTimeChange('openStart2', value)
  },

  onOpenEnd2Change(e) {
    const value = e.detail.value
    if (value) this._applyOpenTimeChange('openEnd2', value)
  },

  /** 搭子性别（决定地图人物 logo：男蓝 / 女粉 / 空 黑色轮廓） */
  onFormGender(e) {
    if (this.data.form.locked) return
    const gender = e.currentTarget.dataset.gender || ''
    this.setData({ 'form.gender': gender })
    this._syncFormDirty()
    // 同步地图上选点位置的搭子 logo（男蓝 / 女粉 / 神秘黑）
    this._syncMarkers()
  },

  /* ---------------- 约定时间（搭子表单） ---------------- */

  /** 约定时间显示文本：2026-10-01 + 15:30 → 「2026年10月1日」+「15时30分」 */
  _meetTexts(meetDate, meetTime) {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(meetDate || '')
    const t = /^(\d{1,2}):(\d{1,2})$/.exec(meetTime || '')
    return {
      date: m ? Number(m[1]) + '年' + Number(m[2]) + '月' + Number(m[3]) + '日' : '',
      time: t ? Number(t[1]) + '时' + (t[2].length < 2 ? '0' + t[2] : t[2]) + '分' : ''
    }
  },

  /** 约定时间：选择日期（打开日历） */
  onMeetDateChange(e) {
    const value = e.detail.value
    if (!value) return
    // 游客身份添加搭子仅限当天：非今天的选择直接忽略
    if (this._isGuest() && value !== this._ymd(new Date())) {
      wx.showToast({ title: '游客身份添加搭子仅限当天', icon: 'none' })
      return
    }
    this._setMeet(value, this.data.form.meetTime)
  },

  /** 约定时间：选择时刻（打开时间选择） */
  onMeetTimeChange(e) {
    const value = e.detail.value
    if (!value) return
    this._setMeet(this.data.form.meetDate, value)
  },

  _setMeet(meetDate, meetTime) {
    const texts = this._meetTexts(meetDate, meetTime)
    this.setData({
      'form.meetDate': meetDate,
      'form.meetTime': meetTime,
      // 选今天时，时刻选择的起点为当前时刻（约定时间不能早于当前时间）
      'form.meetTimeStart': this._meetTimeStart(meetDate),
      'form.meetDateText': texts.date,
      'form.meetTimeText': texts.time
    })
    this._syncFormDirty()
  },

  /** 时刻选择起点：约定日期为今天时从「当前时间」起，其余日期从 00:00 起 */
  _meetTimeStart(meetDate) {
    const d = new Date(Date.now())
    const pad = (n) => (n < 10 ? '0' + n : '' + n)
    const today = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
    return meetDate === today ? pad(d.getHours()) + ':' + pad(d.getMinutes()) : '00:00'
  },

  /** 搭子表单打开期间：时间选择框的下限每分钟按当前实际时间刷新一次 */
  _startMeetTimer() {
    this._stopMeetTimer()
    this._meetTimer = setInterval(() => {
      const form = this.data.form
      if (!form || form.category !== 'buddy' || !this.data.showForm) {
        this._stopMeetTimer()
        return
      }
      const d = new Date(Date.now())
      const pad = (n) => (n < 10 ? '0' + n : '' + n)
      const patch = {
        // 时刻选择起点：今天 → 当前时间
        'form.meetTimeStart': this._meetTimeStart(form.meetDate),
        // 日历可选日期下限同步刷新
        'form.meetDateStart': d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
      }
      // 游客仅限当天：跨天后日历上限也保持当天
      if (this._isGuest()) patch['form.meetDateEnd'] = this._ymd(d)
      this.setData(patch)
    }, 60 * 1000)
  },

  _stopMeetTimer() {
    if (this._meetTimer) clearInterval(this._meetTimer)
    this._meetTimer = null
  },

  /** 解析约定时间（'YYYY-MM-DD' + 'HH:mm'）为 Date。
   *  手动拆解年月日时分再构造，避免 iOS（JavaScriptCore）对 'YYYY/MM/DD HH:mm' 字符串解析失败返回 Invalid Date。 */
  _parseMeetTs(meetDate, meetTime) {
    const dm = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(meetDate || '').trim())
    const tm = /^(\d{1,2}):(\d{1,2})$/.exec(String(meetTime || '').trim())
    if (!dm || !tm) return null
    const d = new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), Number(tm[1]), Number(tm[2]), 0, 0)
    return isNaN(d.getTime()) ? null : d
  },

  /** 约定时间时间戳（保存 / 更新搭子时计算，速览按它排序） */
  _meetTs(form) {
    const d = this._parseMeetTs(form.meetDate, form.meetTime)
    return d ? d.getTime() : Date.now()
  },

  /* ---------------- 列表：场地搭子数量与速览 ---------------- */

  /** 搭子是否为登录者同城（v.city 为保存时记录的城市；未标注 / 未识别为空 → 按默认城市，不因缺标注被隐藏） */
  _sameCityBuddy(v) {
    if (!v) return false
    const myCity = this._resolveCity() || this.data.cityName || (this.startCity && this.startCity.name) || CITY.name
    const vCity = this._venueCity(v) || CITY.name
    return vCity === myCity
  },

  /** 搭子数量统计：按关联的球场 / 场馆 id（locId）汇总，过期搭子不计入，只统计同城搭子 */
  _buddyCountMap() {
    const now = Date.now()
    const counts = {}
    const all = VENUES.concat(table.allVenues())
    const venueById = this._buddyVenueIndex()
    all.forEach((raw) => {
      if (!raw || raw.category !== 'buddy' || !raw.locId) return
      const v = this._withExpiredOverride(raw)
      if (!this._buddyInBuddyScope(v, venueById[v.locId], Object.keys(venueById).length)) return
      if (v.expireAt && v.expireAt < now) return
      if (!this._sameCityBuddy(v)) return
      counts[v.locId] = (counts[v.locId] || 0) + 1
    })
    return counts
  },

  /** 打开「搭子速览」列表（某位置 / 场馆下的多个搭子，按约定时间排序）。
   *  venueName 可缺省：缺省时由首个搭子的关联场馆 / 地址推导标题。 */
  _openBuddyPeek(buddies, venueName) {
    const list = (buddies || []).slice().sort(
      (a, b) => (a.meetTs || a.createdAt || 0) - (b.meetTs || b.createdAt || 0)
    )
    const first = list[0] || {}
    let title = venueName
    if (!title) {
      const venue = first.locId ? this._buddyVenueIndex()[first.locId] : null
      title = (venue && (venue.displayName || venue.name)) || first.address || '自定位置'
    }
    this._peekBuddies = list
    this.setData({
      buddyPeek: {
        venueName: title,
        list: list.map((v) => ({
          id: v.id,
          name: v.name,
          genderText: v.gender === 'male' ? '男' : v.gender === 'female' ? '女' : '保密',
          meetAt: v.meetTs ? table.formatTime(v.meetTs) : v.meetAt || '时间未定',
          subtitle: (function () {
            const sub = v.subtitle && v.subtitle !== '我添加的附近搭子' ? v.subtitle : ''
            const desc = v.desc && v.desc !== '暂未填写描述' ? v.desc : ''
            return sub || desc
          })(),
        }))
      }
    })
  },

  /** 找包含指定搭子的「附近搭子」地图角标分组，无则返回 null */
  _buddyGroupForBuddy(buddy) {
    if (!buddy || !buddy.id) return null
    const groups = this._buddyMarkerGroups || []
    for (const g of groups) {
      if (g && g.buddies && g.buddies.some((v) => v && v.id === buddy.id)) return g
    }
    return null
  },

  /** 长按命中列表元素后的统一处理：搭子多人分组 → 速览列表；否则 → 详情页 */
  _openLongPressVenue(venue) {
    if (!venue) return
    if (venue.category === 'buddy') {
      const grp = this._buddyGroupForBuddy(venue)
      if (grp && grp.buddies.length > 1) {
        this._openBuddyPeek(grp.buddies)
        return
      }
    }
    this.openDetail(venue)
  },

  /** 点击「N个搭子」：只有 1 个搭子 → 直接打开该搭子详情页；多个 → 按约定时间先后弹出简介列表（只统计同城搭子） */
  onVenueBuddies(e) {
    const id = e.currentTarget.dataset.id
    const venue = this.data.list.find((v) => v.id === id)
    if (!venue) return
    const now = Date.now()
    const buddies = VENUES.concat(table.allVenues())
      .map((v) => this._withExpiredOverride(v))
      .filter((v) => v.category === 'buddy' && v.locId === venue.id)
      .filter((v) => !v.expireAt || v.expireAt > now)
      .filter((v) => this._sameCityBuddy(v))
      .sort((a, b) => (a.meetTs || a.createdAt || 0) - (b.meetTs || b.createdAt || 0))
    // 只有 1 个搭子：跳过二级简介列表，直接打开详情页（同样先过云端有效性检查）
    if (buddies.length === 1) {
      this.openDetail(buddies[0])
      return
    }
    this._peekBuddies = buddies
    this.setData({
      buddyPeek: {
        venueName: venue.displayName || venue.name,
        list: buddies.map((v) => ({
          id: v.id,
          name: v.name,
          genderText: v.gender === 'male' ? '男' : v.gender === 'female' ? '女' : '保密',
          // 约定时间统一「2026-11-20 11:20」格式（旧记录按时间戳重排）
          meetAt: v.meetTs ? table.formatTime(v.meetTs) : v.meetAt || '时间未定',
          subtitle: (function () {
            const sub = v.subtitle && v.subtitle !== '我添加的附近搭子' ? v.subtitle : ''
            const desc = v.desc && v.desc !== '暂未填写描述' ? v.desc : ''
            return sub || desc
          })(),
        }))
      }
    })
  },

  /** 关闭搭子速览 */
  closeBuddyPeek() {
    this._peekBuddies = null
    this._peekRestore = null
    this.setData({ buddyPeek: null })
  },

  /** 点击速览里的搭子：弹出该搭子的详细信息页面。
   * 简介列表只是隐藏（不销毁）：退出详情页后恢复到该简介列表状态 */
  onPeekItemTap(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const venue = (this._peekBuddies || [])[idx]
    if (!venue) return
    this._peekRestore = this.data.buddyPeek
    this.setData({ buddyPeek: null })
    this.openDetail(venue)
  },

  /** 点击详情页搭子列表项：打开该搭子的详情页 */
  onDetailBuddyTap(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const buddy = (this._detailBuddies || [])[idx]
    if (buddy) {
      this._saveParentDetail()
      this.openDetail(buddy, true)
    }
  },

  /** 详情页「我找搭子」：打开邀请搭子表单并预选当前球场 / 场馆 */
  onDetailFindBuddy() {
    const venue = this.data.selected
    if (!venue || venue.category === 'buddy') return
    const lat = Number(Number(venue.latitude).toFixed(6))
    const lng = Number(Number(venue.longitude).toFixed(6))
    const point = { latitude: lat, longitude: lng }
    this._saveParentDetail()
    // 表单、位置选项、选中态一次性构造好，避免「详情 → 表单 → 二级列表 → 关闭列表」
    // 多次 setData 造成整屏闪烁；地图中心 / 比例 / 标记保持详情状态不变
    const form = this._makeForm('buddy', '', point, null)
    const mode = venue.category === 'free' ? 'court' : 'venue'
    form.locMode = mode
    form.locVenueId = venue.id
    // 从场馆详情进入：约定位置锁定为该场馆名称，不再显示 / 修改三个位置选择按钮
    form.locationText = venue.name || ''
    form.locDisplayName = venue.name || ''
    form.locLockedToVenue = true
    form.locPicked = true
    form.latitude = lat
    form.longitude = lng
    form.locEmpty = false
    const options = this._buildLocOptions(mode === 'court' ? 'free' : 'training')
    const idx = options.findIndex((o) => o.id === venue.id)
    this._openDescribe('buddy', '', point, null, {
      form,
      locOptions: options,
      locIndex: idx,
      locSheetTitle: mode === 'court' ? '免费球场' : '运动场馆',
      locSheetTone: mode,
      skipLocOptions: true,
      skipFillLocation: true,
      skipRedraw: true
    })
  },

  /** 距离 point 最近且在 100 米内的球场 / 场馆（同城，排除已删除/隐藏），没有返回 null */
  _nearestVenue(point) {
    const city = matchCity(point)
    const cityName = city ? city.name : ''
    const hidden = this._venueHidden()
    let best = null
    let bestD = 100
    VENUES.concat(table.allVenues()).forEach((v) => {
      if (v.category !== 'free' && v.category !== 'training') return
      if (v.isHistory || hidden[v.id]) return
      const vCity = this._venueCity(v)
      if (cityName ? vCity !== cityName : vCity !== '') return
      const d = metersBetween(point, v)
      if (d < bestD) {
        bestD = d
        best = v
      }
    })
    return best
  },

  /** 发布地点：point 附近最近的场馆名，与「地图选点判断场馆」同一逻辑与标准（复用 _nearestVenue），没有返回空串 */
  _publishVenueName(point) {
    if (!point || point.latitude == null || point.longitude == null) return ''
    const near = this._nearestVenue(point)
    return near ? String(near.name || '').trim() : ''
  },

  /** 位置单选项：免费球场 / 运动场馆 → 同城场地列表（名称 / 距离 / 地址 / 坐标） */
  _buildLocOptions(key) {
    return this._buildList(key, this._resolveCity()).map((v) => ({
      id: v.id,
      name: v.name,
      displayName: v.displayName || v.name,
      label: v.name + '（' + v.distanceText + '）',
      // 与主列表行保持一致：名称后显示距离，下面显示描述 / 地址 / 搭子数
      distanceText: v.distanceText,
      buddyCount: v.buddyCount || 0,
      desc: v.desc || '',
      remark: v.addressText || v.remark || v.subtitle || '',
      address: v.addressText || v.address || '',
      latitude: v.latitude,
      longitude: v.longitude
    }))
  },

  /** 表单打开后：已预选球场 / 场馆（10 米内自动匹配）时，同步位置选项列表与选中下标 */
  _syncFormLocOptions() {
    const form = this.data.form
    if (!form || form.category !== 'buddy' || form.locMode === 'custom' || !form.locVenueId) return
    const options = this._buildLocOptions(form.locMode === 'court' ? 'free' : 'training')
    const idx = options.findIndex((o) => o.id === form.locVenueId)
    this.setData({ locOptions: options, locIndex: idx })
  },

  /** 常去位置单选：点免费球场 / 运动场馆 → 弹出二级列表表单（同城选项，按距离由近到远），地图选点取 POI */
  onLocMode(e) {
    const mode = e.currentTarget.dataset.mode
    const form = this.data.form
    if (!form || form.category !== 'buddy' || form.locLockedToVenue) return
    const modeChanged = mode !== form.locMode
    const resetPatch = modeChanged
      ? { 'form.locVenueId': '', 'form.locationText': '', 'form.locPicked': false }
      : {}
    if (mode === 'custom') {
      // 地图选点：取建筑 / 单位名称（编辑框也支持手动输入）
      this.setData(Object.assign({ 'form.locMode': 'custom', showLocSheet: false }, resetPatch))
      this._syncFormDirty()
      this.chooseLandmark()
      return
    }
    const cat = mode === 'court' ? 'free' : 'training'
    // 直接复用主菜单列表数据：行内容（名称/距离/描述/备注/搭子数）与主菜单完全一致
    const options = this._buildLocOptions(cat)
    // 已选场地仍在列表里时保留选中态；切换类别时清除
    const idx = modeChanged ? -1 : options.findIndex((o) => o.id === form.locVenueId)
    this.setData(
      Object.assign(
        {
          'form.locMode': mode,
          locOptions: options,
          locIndex: idx,
          locSheetTitle: mode === 'court' ? '免费球场' : '运动场馆',
          locSheetTone: mode,
          showLocSheet: true
        },
        resetPatch
      )
    )
    this._syncFormDirty()
  },

  /** 关闭二级列表表单：点表单外部 / 表单失去焦点 */
  closeLocSheet() {
    if (this.data.showLocSheet) this.setData({ showLocSheet: false })
  },

  /** 阻止二级表单内部点击冒泡到遮罩（不关闭） */
  onLocSheetStop() {},

  /** 点选下拉列表里的球场 / 场馆 */
  onLocSelect(e) {
    this._applyLocOption(Number(e.currentTarget.dataset.index))
  },

  /** 选定球场 / 场馆：搭子位置与位置信息更新为所选场地，并关闭二级列表表单 */
  _applyLocOption(idx, keepMap) {
    const opt = this.data.locOptions[idx]
    if (!opt) return
    this.setData({
      locIndex: idx,
      showLocSheet: false,
      'form.locVenueId': opt.id,
      'form.locationText': opt.name + (opt.address ? '（' + opt.address + '）' : ''),
      'form.locPicked': true,
      'form.latitude': opt.latitude,
      'form.longitude': opt.longitude
    })
    this._syncFormDirty()
    // 从详情页「我找搭子」预选场地时，表单打开已重绘过标记，这里不再触碰地图
    if (!keepMap) this._focusOnPoint({ latitude: opt.latitude, longitude: opt.longitude })
  },

  /**
   * 位置文案（自定位置用）：坐标 → 逆地理编码附近 POI 名称（取 pois[0].title）
   * 请求失败 / 未配置 Key 时回调空串，由调用方显示「手动输入」提示
   */
  _landmarkText(point, cb) {
    const done = typeof cb === 'function' ? cb : function () {}
    if (!LBS_KEY || !point || point.latitude == null || point.longitude == null) {
      done('')
      return
    }
    wx.request({
      url: 'https://apis.map.qq.com/ws/geocoder/v1/',
      data: {
        location: point.latitude + ',' + point.longitude,
        key: LBS_KEY,
        // 返回附近 POI（按远近排序，取第一个的地标名）
        get_poi: 1
      },
      timeout: 5000,
      success: (res) => {
        const body = res && res.data ? res.data : {}
        if (body.status !== 0) {
          console.warn('逆地理编码失败：', body.status, body.message)
          done('')
          return
        }
        const result = body.result || {}
        const pois = result.pois || []
        const recommend =
          result.formatted_addresses && result.formatted_addresses.recommend
        const text =
          (pois[0] && (pois[0].title || pois[0].name)) ||
          recommend ||
          result.address ||
          ''
        done(text)
      },
      fail: (err) => {
        console.warn('逆地理编码请求失败：', err && err.errMsg)
        done('')
      }
    })
  },

  /** 逆地理编码：取坐标附近 POI 候选，供应用内地址选择列表使用 */
  _landmarkPois(point, cb) {
    const done = typeof cb === 'function' ? cb : function () {}
    if (!LBS_KEY || !point || point.latitude == null || point.longitude == null) {
      done([])
      return
    }
    wx.request({
      url: 'https://apis.map.qq.com/ws/geocoder/v1/',
      data: {
        location: point.latitude + ',' + point.longitude,
        key: LBS_KEY,
        get_poi: 1,
        poi_options: 'policy=2;radius=1000;page_size=20;page_index=1'
      },
      timeout: 5000,
      success: (res) => {
        const body = res && res.data ? res.data : {}
        if (body.status !== 0) {
          console.warn('逆地理编码失败：', body.status, body.message)
          done([])
          return
        }
        const result = body.result || {}
        const pois = result.pois || []
        const options = pois.slice(0, 20).map((p, index) => {
          const loc = p.location || {}
          return {
            key: p.id || 'poi-' + index,
            name: p.title || p.name || '',
            address: p.address || '',
            latitude: loc.lat != null ? loc.lat : point.latitude,
            longitude: loc.lng != null ? loc.lng : point.longitude
          }
        })
        const recommend =
          result.formatted_addresses && result.formatted_addresses.recommend
        if (!options.length && (recommend || result.address)) {
          options.push({
            key: 'fallback',
            name: recommend || result.address,
            address: '',
            latitude: point.latitude,
            longitude: point.longitude
          })
        }
        done(options)
      },
      fail: (err) => {
        console.warn('逆地理编码请求失败：', err && err.errMsg)
        done([])
      }
    })
  },

  /**
   * 表单打开后异步回填位置内容：
   * 取地图中心点 / 当前位置逆地理编码的 pois[0].title；为空时提示「点击地图选点」；
   * 表单已关闭 / 重新打开 / 用户已编辑位置内容时不覆盖
   */
  _fillFormLocation(point) {
    const form = this.data.form
    if (!form) return
    // 约定位置已选定球场 / 场馆的搭子表单不覆盖
    if (form.locMode && form.locMode !== 'custom') return
    this._locToken = (this._locToken || 0) + 1
    const token = this._locToken
    const initial = form.locationText || ''
    const pos = point && point.latitude != null ? point : this.userLocation || this.data.mapCenter
    this._landmarkText(pos, (text) => {
      if (!this.data.form || this._locToken !== token) return
      if ((this.data.form.locationText || '') !== initial) return
      this.setData({ 'form.locationText': text || '点击地图选点' }, () => {
        // 自动回填的地址不算用户修改，同步更新表单快照
        this._formSnapshot = this._formSignature(this.data.form)
      })
    })
  },

  /** 长按地图「已选位置」→ 添加球场 / 场馆：直接以该点 POI 打开表单，不再弹微信地图选点 */
  _openVenueFormFromMapPoint(category, price, point) {
    if (!point || point.latitude == null || point.longitude == null) return
    const p = {
      latitude: Number(point.latitude),
      longitude: Number(point.longitude)
    }
    if (!isFinite(p.latitude) || !isFinite(p.longitude)) return
    // 定位图标与表单分类图标一起落在长按点
    this.meOverride = { latitude: p.latitude, longitude: p.longitude }
    const form = this._makeForm(category, price, p, null)
    form.fromMapPoint = true
    form.latitude = p.latitude
    form.longitude = p.longitude
    form.locationText = '正在获取位置…'
    this._openDescribe(category, price, p, null, {
      form,
      skipFillLocation: true,
      skipFocus: true
    })
    this._syncMarkers()
    // 异步回填长按点的 POI 名称；失败时保留「地图选点」占位，用户可自行修改
    const token = (this._locToken = (this._locToken || 0) + 1)
    this._landmarkText(p, (text) => {
      if (this._locToken !== token) return
      if (!this.data.showForm || !this.data.form || this.data.form.category !== category) return
      if ((this.data.form.locationText || '') !== '正在获取位置…') return
      const poi = String(text || '').trim() || '地图选点'
      this.setData({ 'form.locationText': poi }, () => {
        // 自动回填不算用户修改，同步更新表单快照
        this._formSnapshot = this._formSignature(this.data.form)
      })
    })
  },

  /**
   * 长按地图「已选位置」→ 邀请搭子：直接打开表单，不再弹微信地图选点。
   * 约定位置锁定为长按点的 POI，隐藏「免费球场 / 运动场馆 / 地图选点」按钮。
   */
  _openBuddyFormFromMapPoint(point) {
    if (!point || point.latitude == null || point.longitude == null) return
    const p = {
      latitude: Number(point.latitude),
      longitude: Number(point.longitude)
    }
    if (!isFinite(p.latitude) || !isFinite(p.longitude)) return
    // 定位图标与搭子图标一起落在长按点
    this.meOverride = { latitude: p.latitude, longitude: p.longitude }
    const form = this._makeForm('buddy', '', p, null)
    form.fromMapPoint = true
    form.locMode = 'custom'
    form.locVenueId = ''
    form.locationText = '正在获取位置…'
    form.locDisplayName = ''
    form.locLockedToVenue = true
    form.locPicked = false
    form.latitude = p.latitude
    form.longitude = p.longitude
    form.locEmpty = false
    this._openDescribe('buddy', '', p, null, {
      form,
      skipLocOptions: true,
      skipFillLocation: true
    })
    // 异步回填长按点的 POI 名称；快速重复打开时以最后一次为准
    const token = (this._locToken = (this._locToken || 0) + 1)
    this._landmarkText(p, (text) => {
      if (this._locToken !== token) return
      const poi = String(text || '').trim() || '地图选点'
      this.setData({
        'form.locationText': poi,
        'form.locDisplayName': poi,
        'form.locPicked': true
      }, () => {
        // 回填不算用户修改：更新快照，保持「无变化不保存」判定一致
        if (this.data.showForm && this.data.form && this.data.form.category === 'buddy') {
          this._formSnapshot = this._formSignature(this.data.form)
        }
      })
    })
  },

  /**
   * 邀请搭子表单「地图选点」：与场馆列表「+」一致，打开微信地图选点窗口；
   * 取消时停留在当前表单，成功后回填 POI 地址并把主页地图聚焦到该点。
   */
  chooseLandmark(e) {
    const form = this.data.form
    if (!form || form.locLockedToVenue) return
    const detail = e && e.detail ? e.detail : e || {}

    // 地图长按事件：沿用原逻辑，直接取长按点 POI
    if (detail.latitude != null && detail.longitude != null) {
      const point = { latitude: Number(detail.latitude), longitude: Number(detail.longitude) }
      if (!isFinite(point.latitude) || !isFinite(point.longitude)) return
      const apply = (focusScale) => this._applyBuddyLongPressPoi(point, focusScale)
      if (!this.mapCtx || typeof this.mapCtx.getScale !== 'function') {
        apply(DETAIL_SCALE)
        return
      }
      this.mapCtx.getScale({
        success: (res) => {
          const current = Number(res && res.scale) || 0
          apply(current < 16 ? 16 : 0)
        },
        fail: () => apply(DETAIL_SCALE)
      })
      return
    }

    // 「地图选点」按钮：打开微信原生地图选点窗口；取消则停留在表单
    const start = form.latitude && form.longitude
      ? { latitude: Number(form.latitude), longitude: Number(form.longitude) }
      : this._centerPoint()
    if (!start || !isFinite(Number(start.latitude)) || !isFinite(Number(start.longitude))) return
    this._openNativeLocationChoice(
      start,
      (point, poi) => {
        this._applyBuddyLongPressPoi(point, DETAIL_SCALE)
        const text = String((poi && (poi.name || poi.address)) || '').trim()
        if (text) {
          this.setData({
            'form.locationText': text,
            'form.locDisplayName': text,
            'form.locPicked': true
          })
          this._syncFormDirty()
        }
        this._syncMarkers()
      },
      () => {},
      'chooseLandmark wx.chooseLocation'
    )
  },

  /** 添加球场 / 场馆表单内长按地图：直接把长按点 POI 写入位置栏，不弹添加菜单 */
  _applyVenueLongPressPoi(point) {
    if (!point || point.latitude == null || point.longitude == null) return
    const picked = {
      latitude: Number(point.latitude),
      longitude: Number(point.longitude)
    }
    if (!isFinite(picked.latitude) || !isFinite(picked.longitude)) return
    const form = this.data.form
    if (!form || form.category === 'buddy') return
    // 当前位置定位图标跟随表单分类图标一起移动
    this.meOverride = { latitude: picked.latitude, longitude: picked.longitude }
    this.setData({
      showMenu: false,
      menuPoint: null,
      showLocSheet: false,
      showPoiSheet: false,
      'form.latitude': picked.latitude,
      'form.longitude': picked.longitude,
      'form.locationText': '正在获取位置…'
    })
    this._syncFormDirty()
    this._syncMarkers()
    const token = (this._locToken = (this._locToken || 0) + 1)
    this._landmarkText(picked, (text) => {
      if (this._locToken !== token) return
      if (!this.data.showForm || !this.data.form || this.data.form.category === 'buddy') return
      if ((this.data.form.locationText || '') !== '正在获取位置…') return
      const poi = String(text || '').trim() || '地图选点'
      this.setData({ 'form.locationText': poi })
      this._syncFormDirty()
      this._syncMarkers()
    })
  },

  /**
   * 邀请搭子表单内长按地图：直接把长按点的 POI 写入约定位置，
   * 等效于自动点中「地图选点」，不弹添加场地 / 搭子菜单。
   */
  _applyBuddyLongPressPoi(point, focusScale) {
    if (!point || point.latitude == null || point.longitude == null) return
    const picked = {
      latitude: Number(point.latitude),
      longitude: Number(point.longitude)
    }
    if (!isFinite(picked.latitude) || !isFinite(picked.longitude)) return
    // 当前位置定位图标与搭子图标同步移动到长按点
    this.meOverride = { latitude: picked.latitude, longitude: picked.longitude }
    // 先同步写入坐标并刷新标记：长按当帧就显示位置 logo，不等逆地理编码返回
    this.setData({
      showMenu: false,
      menuPoint: null,
      showLocSheet: false,
      showPoiSheet: false,
      'form.locMode': 'custom',
      'form.locVenueId': '',
      'form.latitude': picked.latitude,
      'form.longitude': picked.longitude,
      'form.locationText': '正在获取位置…',
      'form.locDisplayName': '正在获取位置…',
      'form.locPicked': false,
      'form.locEmpty': false
    })
    this._syncFormDirty()
    // focusScale = 0 表示保持当前地图视野不变，只取 POI
    if (focusScale !== 0) this._focusOnPoint(picked, focusScale || DETAIL_SCALE)
    this._syncMarkers()
    // POI 名称异步回填；失败时保留坐标，提示用户可编辑详细地址
    const token = (this._locToken = (this._locToken || 0) + 1)
    this._landmarkText(picked, (text) => {
      if (this._locToken !== token) return
      if (!this.data.showForm || !this.data.form || this.data.form.category !== 'buddy') return
      const poiText = String(text || '').trim() || '地图选点'
      this.setData({
        'form.locationText': poiText,
        'form.locDisplayName': poiText,
        'form.locPicked': !!String(text || '').trim()
      })
      this._syncFormDirty()
      this._syncMarkers()
    })
  },

  /** 关闭 POI 选择：保留选点模式，可继续点击地图重新选点 */
  closePoiSheet() {
    this._landmarkPickMode = true
    this.setData({
      showPoiSheet: false,
    })
  },

  /** 阻止 POI 选择卡片内部点击冒泡到遮罩 */
  onPoiSheetStop() {},

  /** 选中某个 POI：回填名称、地址与坐标，地图聚焦到该点并保持 18 */
  onPoiSelect(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const opt = this.data.poiOptions[idx]
    if (!opt) return
    const point = {
      latitude: opt.latitude != null ? opt.latitude : (this.data.poiPickPoint || {}).latitude,
      longitude: opt.longitude != null ? opt.longitude : (this.data.poiPickPoint || {}).longitude
    }
    this._landmarkPickMode = false
    this.setData({
      showPoiSheet: false,
      poiOptions: [],
      poiPickPoint: null,
      'form.locMode': 'custom',
      'form.locVenueId': '',
      'form.latitude': point.latitude,
      'form.longitude': point.longitude,
      'form.locationText': opt.name || (this.data.poiPickPoint && '点击地图选点') || ''
    })
    this._syncFormDirty()
    this._focusOnPoint(point, DETAIL_SCALE)
    this._syncMarkers()
  },

  /* ---------------- 长按：图标拖动 / 空白处下拉菜单 ---------------- */

  /** map 原生长按事件（若基础库支持） */
  onMapLongPress(e) {
    // 异地只读城市：非本地管理员 / 非超级管理员不触发长按选点添加
    if (this.data.cityReadOnly) return
    // 双指长按：不弹「已选位置」添加表单，只保留地图系统行为
    if (this._multiTouch || (e.touches && e.touches.length) > 1) return
    const detail = e.detail || {}
    // 事件自带的长按坐标最准：直接用它，标注才会落在手指按下的位置
    const hasPoint = detail.latitude != null && detail.longitude != null
    const point = hasPoint
      ? { latitude: detail.latitude, longitude: detail.longitude }
      : { latitude: this.data.mapCenter.latitude, longitude: this.data.mapCenter.longitude }
    const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0])
    this._longPressAt(t ? t.clientX : null, t ? t.clientY : null, point, hasPoint)
  },

  /** 兜底：按触摸时长判定长按（部分基础库不支持 map 的 longpress） */
  onMapTouchStart(e) {
    // 双指（捏合缩放 / 双指拖动）手势：交给地图系统处理，不参与长按 / 点击判定
    if ((e.touches && e.touches.length) > 1) {
      this._multiTouch = true
      this._touchStart = null
      return
    }
    this._multiTouch = false
    const t = e.touches && e.touches[0]
    this._touchStart = t ? { time: Date.now(), x: t.clientX, y: t.clientY } : null
  },

  /** 拖动/缩放手势不算长按；拖动模式下让图标跟着手指走 */
  onMapTouchMove(e) {
    if (this.data.dragMode) {
      this.onDragTouchMove(e)
      return
    }
    // 手势进行中由单指变为双指（开始缩放）：取消长按判定，交给系统缩放
    if ((e.touches && e.touches.length) > 1) {
      this._multiTouch = true
      this._touchStart = null
      return
    }
    const t = e.touches && e.touches[0]
    if (!t || !this._touchStart) return
    const moved = Math.abs(t.clientX - this._touchStart.x) + Math.abs(t.clientY - this._touchStart.y)
    if (moved > 12) this._touchStart = null
  },

  onMapTouchEnd(e) {
    // 长按图标进入拖动后松手：结束本次拖动
    if (this.data.dragMode) {
      this._touchStart = null
      this.onDragTouchEnd()
      return
    }
    // 双指缩放手势结束：只执行系统放大 / 缩小，不弹添加菜单；
    // 保持 _multiTouch 标记，捏合后基础库补发的 tap 不再作用于表单（下次单指按下时复位）
    if (this._multiTouch || ((e.changedTouches && e.changedTouches.length) > 1)) {
      this._touchStart = null
      return
    }
    const s = this._touchStart
    this._touchStart = null
    if (!s) return
    if (Date.now() - s.time < LONG_PRESS_MS) return
    this._longPressAt(
      s.x,
      s.y,
      {
        latitude: this.data.mapCenter.latitude,
        longitude: this.data.mapCenter.longitude
      },
      false
    )
  },

  /**
   * 统一长按入口：
   * 按在图标上 → 进入拖动模式；按在空白处 → 弹出添加菜单 / 打开添加表单
   * hasPoint：长按事件自带准确坐标（优先使用，标注才会落在手指按下的位置）
   */
  _longPressAt(x, y, fallbackPoint, hasPoint) {
    // 兜底触摸时长判定同样受只读城市限制
    if (this.data.cityReadOnly) return
    // 双指手势（捏放 / 双指长按）：不弹添加菜单 / 表单，单指长按不受影响
    if (this._multiTouch) return
    if (Date.now() - (this._lastLongPressAt || 0) < 1200) return
    this._lastLongPressAt = Date.now()
    // 场馆详情页「我找搭子」锁定了场馆位置：长按地图不选点，也不弹添加菜单 / 表单
    if (
      this.data.showForm &&
      this.data.form &&
      this.data.form.locLockedToVenue &&
      !this.data.form.fromMapPoint
    ) {
      return
    }
    // 长按选点城市校验：地点不在当前选择的城市（如城市选择是北京）时提示并中止
    if (hasPoint && !this._checkLongPressCity(fallbackPoint)) return
    // 表单内长按地图直接更新位置 POI（长按地图点打开的表单，或未锁定场馆的邀请表单），不弹添加菜单
    if (
      this.data.showForm &&
      this.data.form &&
      (this.data.form.fromMapPoint ||
        (this.data.form.category === 'buddy' && !this.data.form.locLockedToVenue))
    ) {
      // focusScale = 0：只在手指按下的位置加标记，不移动地图视图
      const apply = (point) => {
        if (!this._checkLongPressCity(point)) return
        if (this.data.form && this.data.form.category === 'buddy') {
          this._applyBuddyLongPressPoi(point, 0)
        } else {
          this._applyVenueLongPressPoi(point)
        }
      }
      if (hasPoint || x == null || y == null) {
        apply(fallbackPoint)
        return
      }
      this._hitTestMarker(x, y, (markerId) => {
        const marker = markerId ? this.data.markers.find((m) => m.id === markerId) : null
        if (marker) apply({ latitude: marker.latitude, longitude: marker.longitude })
        else this._latLngFromScreen(x, y, apply)
      })
      return
    }
    // 选点模式：长按场馆图标打开对应详情；长按空白处才按当前菜单项新增
    if (this.data.pickMode) {
      const hitVenue = hasPoint ? this._venueNearPoint(fallbackPoint) : null
      if (hitVenue) {
        this.openDetail(hitVenue)
        return
      }
      if (x == null || y == null) {
        if (!this._checkLongPressCity(fallbackPoint)) return
        this._focusOnPoint(fallbackPoint)
        this._openAddForm(fallbackPoint)
        return
      }
      this._hitTestMarker(x, y, (markerId) => {
        const marker = markerId ? this.data.markers.find((m) => m.id === markerId) : null
        if (marker) {
          const venue = this.data.list[markerId - 1]
          if (venue) {
            this.openDetail(venue)
            return
          }
          const point = { latitude: marker.latitude, longitude: marker.longitude }
          if (!this._checkLongPressCity(point)) return
          this._focusOnPoint(point)
          this._openAddForm(point)
          return
        }
        this._latLngFromScreen(x, y, (point) => {
          if (!this._checkLongPressCity(point)) return
          this._focusOnPoint(point)
          this._openAddForm(point)
        })
      })
      return
    }
    if (x == null || y == null) {
      // 原生长按事件只带经纬度：先按地理距离判断是否按在场馆图标上
      const venue = hasPoint ? this._venueNearPoint(fallbackPoint) : null
      if (venue) {
        this._openLongPressVenue(venue)
        return
      }
      if (!this._checkLongPressCity(fallbackPoint)) return
      this._openMenu(fallbackPoint)
      return
    }
    this._hitTestMarker(x, y, (markerId) => {
      if (markerId) {
        // 长按同城球场 / 场馆 / 搭子地标：搭子多人分组打开速览，其余打开详情
        const venue = this.data.list[markerId - 1]
        if (venue) {
          this._openLongPressVenue(venue)
          return
        }
      }
      // 有事件坐标：再按地理距离兜底判断是否命中场馆图标
      if (hasPoint) {
        const venue = this._venueNearPoint(fallbackPoint)
        if (venue) {
          this._openLongPressVenue(venue)
          return
        }
        if (!this._checkLongPressCity(fallbackPoint)) return
        this._openMenu(fallbackPoint)
        return
      }
      this._latLngFromScreen(x, y, (point) => {
        if (!this._checkLongPressCity(point)) return
        this._openMenu(point)
      })
    })
  },

  /**
   * 按经纬度查找长按位置附近的场馆标记：
   * map 原生 bindlongpress 有时只带经纬度、不带屏幕坐标，
   * 此时用地理距离判定是否按在场馆图标上。
   */
  _venueNearPoint(point, maxMeters) {
    if (!point || point.latitude == null || point.longitude == null) return null
    const limit = Number(maxMeters) > 0 ? Number(maxMeters) : 80
    let best = null
    let bestD = limit
    ;(this.data.list || []).forEach((v) => {
      if (!v || v.latitude == null || v.longitude == null) return
      const d = metersBetween(point, v)
      if (d <= bestD) {
        bestD = d
        best = v
      }
    })
    return best
  },

  /** 命中检测：长按位置 40px 内最近的列表标记（marker id），无命中返回 null */
  _hitTestMarker(x, y, cb) {
    if (!this.mapCtx) {
      cb(null)
      return
    }
    this.mapCtx.getRegion({
      success: (region) => {
        wx.createSelectorQuery()
          .in(this)
          .select('#mainMap')
          .boundingClientRect((rect) => {
            const sw = region && region.southwest
            const ne = region && region.northeast
            if (!rect || !sw || !ne) {
              cb(null)
              return
            }
            const spanLat = ne.latitude - sw.latitude
            const spanLng = ne.longitude - sw.longitude
            let best = null
            let bestDist = 40
            this.data.list.forEach((v, i) => {
              // 线性近似：标记经纬度 → 屏幕坐标
              const mx = rect.left + ((v.longitude - sw.longitude) / spanLng) * rect.width
              const my = rect.top + (1 - (v.latitude - sw.latitude) / spanLat) * rect.height
              const d = Math.hypot(mx - x, my - y)
              if (d <= bestDist) {
                bestDist = d
                best = i + 1 // marker id = 列表下标 + 1
              }
            })
            cb(best)
          })
          .exec()
      },
      fail: () => cb(null)
    })
  },

  /**
   * 屏幕坐标 → 经纬度：
   * 先用当前视野（getRegion + 地图实际区域）换算，与命中检测同一套算法，
   * 保证标注落在手指位置；失败再退回 fromScreenLocation
   */
  _latLngFromScreen(x, y, cb) {
    if (!this.mapCtx) return
    this._latLngFromScreenByRegion(x, y, (point) => {
      if (point) {
        cb(point)
        return
      }
      if (!this.mapCtx.fromScreenLocation) return
      this.mapCtx.fromScreenLocation({
        x,
        y,
        success: (res) => cb({ latitude: res.latitude, longitude: res.longitude })
      })
    })
  },

  _latLngFromScreenByRegion(x, y, cb) {
    if (!this.mapCtx) {
      cb(null)
      return
    }
    this.mapCtx.getRegion({
      success: (region) => {
        wx.createSelectorQuery()
          .in(this)
          .select('#mainMap')
          .boundingClientRect((rect) => {
            const sw = region && region.southwest
            const ne = region && region.northeast
            if (!rect || !sw || !ne) {
              cb(null)
              return
            }
            cb({
              latitude: ne.latitude - ((y - rect.top) / rect.height) * (ne.latitude - sw.latitude),
              longitude:
                sw.longitude + ((x - rect.left) / rect.width) * (ne.longitude - sw.longitude)
            })
          })
          .exec()
      },
      fail: () => cb(null)
    })
  },

  /* ---------------- 手指按住图标拖动 ---------------- */

  /** 缓存拖动期间 屏幕↔经纬度 换算参数（拖动时地图被锁住，视野不变） */
  _prepareDragProj() {
    if (!this.mapCtx) return
    this.mapCtx.getRegion({
      success: (region) => {
        wx.createSelectorQuery()
          .in(this)
          .select('#mainMap')
          .boundingClientRect((rect) => {
            const sw = region && region.southwest
            const ne = region && region.northeast
            if (!rect || !sw || !ne) return
            this._dragProj = { rect, sw, ne }
          })
          .exec()
      }
    })
  },

  onDragTouchStart() {
    this._dragPoint = null
  },

  /** 手指移动：拖动中的图标实时跟随（遮罩锁住地图，地图不跟着动） */
  onDragTouchMove(e) {
    const t = e.touches && e.touches[0]
    const proj = this._dragProj
    if (!t || !proj) return
    if (e.touches && e.touches.length > 1) return
    const point = {
      latitude:
        proj.ne.latitude -
        ((t.clientY - proj.rect.top) / proj.rect.height) * (proj.ne.latitude - proj.sw.latitude),
      longitude:
        proj.sw.longitude +
        ((t.clientX - proj.rect.left) / proj.rect.width) * (proj.ne.longitude - proj.sw.longitude)
    }
    this._dragPoint = point
    const idx = this.data.markers.findIndex((m) => m.id === this._dragMarkerId)
    if (idx >= 0) {
      this.setData({
        ['markers[' + idx + '].latitude']: point.latitude,
        ['markers[' + idx + '].longitude']: point.longitude
      })
    }
  },

  onDragTouchEnd() {
    const point = this._dragPoint
    const markerId = this._dragMarkerId
    this._dragPoint = null
    this._dragProj = null
    this._endDrag(markerId, point)
  },

  cancelDrag() {
    this._endDrag(this._dragMarkerId, null)
  },

  /** 结束拖动：有位移 → 保存新位置；无位移 / 位移太小 → 恢复原状 */
  _endDrag(markerId, point) {
    const venue = markerId ? this.data.list[markerId - 1] : null
    const isAdmin = !!this.data.isAdmin || !!wx.getStorageSync(ADMIN_KEY)
    if (isAdmin && venue && !this._adminCityMatch(this._recordCity(venue))) {
      wx.showToast({ title: '仅可管理所在城市的数据', icon: 'none' })
      this._syncMarkers()
      return
    }
    this._dragMarkerId = null
    this._dragPoint = null
    this._dragProj = null
    const moved =
      !!point && !!venue && metersBetween(venue, point) > 15 // 15m 内视为没动
    this.setData({ dragMode: false, dragName: '' })
    if (!moved || !venue) {
      this._syncMarkers()
      return
    }
    if (venue.userAdded) {
      // 运行时添加的记录：新位置写回表格
      table.updatePosition(venue.category, venue.id, point.latitude, point.longitude)
    } else {
      // 内置示例数据：包内文件不可写，位置覆盖存 storage
      this._saveVenueMove(venue.id, point)
    }
    this._refreshList()
    wx.showToast({ title: '「' + venue.name + '」位置已更新', icon: 'none' })
  },

  /** 小块配置 storage 的读取缓存：这类数据只在页面内部写入，写后缓存对象即被更新 */
  _cachedStorage(key, cacheName) {
    if (this[cacheName] !== undefined) return this[cacheName]
    let value = {}
    try {
      const raw = wx.getStorageSync(key)
      value = raw && typeof raw === 'object' ? raw : {}
    } catch (e) {
      value = {}
    }
    this[cacheName] = value
    return value
  },

  /** 内置示例数据被拖动后的位置覆盖 */
  _venueMoves() {
    return this._cachedStorage(VENUE_MOVES_KEY, '_movesCache')
  },

  _saveVenueMove(id, point) {
    try {
      const moves = this._venueMoves()
      moves[id] = { latitude: point.latitude, longitude: point.longitude }
      wx.setStorageSync(VENUE_MOVES_KEY, moves)
    } catch (e) {
      /* 忽略存储失败 */
    }
  },

  /** 弹出下拉菜单：到这去 / 标注免费 / 标注收费 / 添加搭子 */
  _openMenu(point) {
    this._lastLongPressAt = Date.now()
    this.selectedVenue = null
    this.routeDest = null
    // 长按选点：当前位置图标更新到点按的位置（重新定位或点击该图标时恢复）
    this.meOverride = {
      latitude: Number(point.latitude.toFixed(6)),
      longitude: Number(point.longitude.toFixed(6))
    }
    this.setData({
      showMenu: true,
      showForm: false,
      showList: false,
      pickMode: false,
      pickTip: '',
      selected: null,
      route: null,
      polyline: [],
      menuPoint: {
        latitude: Number(point.latitude.toFixed(6)),
        longitude: Number(point.longitude.toFixed(6))
      }
    })
    this._syncMarkers()
  },

  closeMenu() {
    this.setData({ showMenu: false, menuPoint: null })
    this._syncMarkers()
  },

  onMenuAction(e) {
    const action = e.currentTarget.dataset.action
    const point = this.data.menuPoint
    if (!point) return
    if (action === 'route') {
      // 到这去：以该点为终点规划路线
      this.setData({ showMenu: false, menuPoint: null })
      this.startRoute({
        id: 'map-point',
        name: '地图选点',
        address: '长按选中的位置',
        latitude: point.latitude,
        longitude: point.longitude
      })
      return
    }
    // 标注免费 → 绿色标记；标注收费 → 红色标记；添加搭子 → 粉色标记
    // 长按菜单直接以长按点的 POI 打开表单，不再弹微信地图选点窗口
    if (action === 'free' && this.data.sportMode) return
    if (action === 'free') this._openVenueFormFromMapPoint('free', 'free', point)
    else if (action === 'paid') this._openVenueFormFromMapPoint('training', 'paid', point)
    else if (action === 'buddy') this._openBuddyFormFromMapPoint(point)
  },

  /** 描述页面：标注免费 / 标注收费 / 添加搭子（poi：微信地图选点结果，可空）
   *  opts.form / locOptions / locIndex：详情页「我找搭子」预构造，合并为同一次 setData；
   *  skip* 跳过二次写入、逆地理编码回填和标记重绘，避免整屏闪烁。
   */
  _openDescribe(category, price, point, poi, opts) {
    opts = opts || {}
    this._landmarkPickMode = false
    this._draft = null
    this.selectedVenue = null
    this.routeDest = null
    this._formFromList = !!opts.fromList
    const form = opts.form || this._makeForm(category, price, point, null)
    if (poi && (poi.name || poi.address)) {
      // 位置编辑框显示微信地图选点的 POI 内容；搭子表单视为自定位置
      if (category === 'buddy') {
        form.locMode = 'custom'
        form.locVenueId = ''
      }
      form.locationText = (poi.name || poi.address || '').trim()
    }
    const patch = {
      showMenu: false,
      showForm: true,
      showList: false,
      pickMode: false,
      showLocSheet: false,
      showPoiSheet: false,
      selected: null,
      route: null,
      polyline: [],
      menuPoint: null,
      form,
      formDirty: false,
      supplementMode: !!opts.supplement
    }
    if (opts.locOptions) {
      patch.locOptions = opts.locOptions
      patch.locIndex = opts.locIndex == null ? -1 : opts.locIndex
      if (opts.locSheetTitle) patch.locSheetTitle = opts.locSheetTitle
      if (opts.locSheetTone) patch.locSheetTone = opts.locSheetTone
    }
    this.setData(patch)
    // 位置自动回填是打开表单时的初始化，不算用户修改
    this._formSnapshot = this._formSignature(form)
    // 约定位置自动匹配到球场 / 场馆时，同步位置选项列表与选中态
    if (!opts.skipLocOptions) this._syncFormLocOptions()
    // 未带微信选点结果时：位置内容由逆地理编码回填附近 POI（取 pois[0].title，取不到提示「手动输入」）
    if (!opts.skipFillLocation && !(poi && (poi.name || poi.address))) this._fillFormLocation(point)
    // 搭子表单：时间选择框下限每分钟刷新
    if (category === 'buddy') {
      this._startMeetTimer()
      if (!opts.skipRedraw) this._syncMarkers()
    } else if (!opts.skipFocus) {
      // 免费球场 / 运动场馆：常规入口打开表单后聚焦到选点；
      // 长按地图点入口保持当前视野，避免地图重绘
      this._focusOnPoint(point)
    }
  },

  /* ---------------- 描述页面的图片上传 ---------------- */

  /**
   * 「照片/视频」：弹出拍摄 / 相册选择。
   * 选中后首先检查文件：视频时长 >30s、照片 >40M 的直接禁止采用，
   * 提示「尺寸超限」，只有合规文件写入表单。
   * 拍摄场景由 maxDuration: 30 在录制时直接限制时长。
   */
  choosePhotoVideo() {
    const hasVideo = !!this.data.form.video
    const rest = 6 - (this.data.form.images || []).length
    if (rest <= 0 && hasVideo) {
      wx.showToast({ title: '照片最多 6 张，可先删除再上传', icon: 'none' })
      return
    }
    wx.chooseMedia({
      count: Math.max(rest, hasVideo ? 0 : 1),
      mediaType: ['mix'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      maxDuration: 30,
      success: (res) => {
        const MAX_IMG = 40 * 1024 * 1024
        const MAX_VIDEO = 40 * 1024 * 1024
        // 第一步：先做尺寸检查，超限文件直接拒绝
        const files = res.tempFiles || []
        const ok = files.filter((f) => {
          if (!f) return false
          const isVideo = f.duration != null || !!f.thumbTempFilePath
          if (isVideo) return Number(f.duration) <= 30 && (!f.size || f.size <= MAX_VIDEO)
          return !f.size || f.size <= MAX_IMG
        })
        const overVideo = files.some(
          (f) => f && (f.duration != null || !!f.thumbTempFilePath) && Number(f.duration) > 30
        )
        const overVideoSize = files.some(
          (f) => f && (f.duration != null || !!f.thumbTempFilePath) && f.size > MAX_VIDEO
        )
        const overImg = files.some((f) => f && !(f.duration != null || !!f.thumbTempFilePath) && f.size > MAX_IMG)
        if (overVideo) wx.showToast({ title: '尺寸超限：视频不能超过 30 秒', icon: 'none' })
        else if (overVideoSize) wx.showToast({ title: '尺寸超限：视频不能超过 40M', icon: 'none' })
        if (overImg) wx.showToast({ title: '尺寸超限：照片不能超过 40M', icon: 'none' })
        if (!ok.length) return
        // 第二步：只写入合规文件
        const images = (this.data.form.images || []).slice()
        const patch = {}
        ok.forEach((f, i) => {
          const isVideo = f.duration != null || !!f.thumbTempFilePath
          if (isVideo) {
            // 视频只保留一个：新选覆盖旧选
            patch['form.video'] = this._persistImage(f.tempFilePath, 'v' + i)
            patch['form.videoThumb'] = f.thumbTempFilePath
              ? this._persistImage(f.thumbTempFilePath, 'vt' + i)
              : ''
          } else if (images.length < 6) {
            images.push(this._persistImage(f.tempFilePath, images.length))
          }
        })
        if (images.length !== (this.data.form.images || []).length) patch['form.images'] = images
        if (Object.keys(patch).length) this.setData(patch)
        if (Object.keys(patch).length) this._syncFormDirty()
      }
    })
  },

  /** 临时图片保存到用户目录，保证下次启动仍能显示 */
  _persistImage(tempFilePath, index) {
    if (!tempFilePath) return tempFilePath
    try {
      const fs = wx.getFileSystemManager()
      const ext = (String(tempFilePath).split('.').pop() || 'jpg').toLowerCase()
      const target = wx.env.USER_DATA_PATH + '/upload-' + Date.now() + '-' + index + '.' + ext
      // 新版基础库已废弃 saveFileSync，改用 copyFileSync；旧版回退 saveFileSync
      if (typeof fs.copyFileSync === 'function') fs.copyFileSync(tempFilePath, target)
      else if (typeof fs.saveFileSync === 'function') fs.saveFileSync(tempFilePath, target)
      else return tempFilePath
      return target
    } catch (err) {
      const msg = String((err && (err.errMsg || err.message)) || err || '')
      console.warn('[index] 媒体保存到本地失败（本地存储空间不足？）:', msg)
      // 本地存储空间不足：明确提示一次，避免上传图片/视频看似「没反应」
      if (!this._storageFullTipped && /存储|storage|limit|full|exceed|quota/i.test(msg)) {
        this._storageFullTipped = true
        wx.showToast({ title: '本地存储空间不足，请清理后重试', icon: 'none', duration: 2500 })
      }
      return tempFilePath
    }
  },

  /** 单击「照片/视频」：已有内容 → 打开缩略图预览页（可删除）；无内容 → 直接选择 */
  onPhotoVideoTap() {
    if ((this.data.form.images || []).length || this.data.form.video) {
      this.setData({ mediaReview: true })
      return
    }
    this.choosePhotoVideo()
  },

  /** 预览页里的「＋ 添加」：关闭预览并进入选择 */
  reviewAddMore() {
    this.setData({ mediaReview: false })
    this.choosePhotoVideo()
  },

  closeMediaReview() {
    this.setData({ mediaReview: false })
  },

  removeImage(e) {
    const index = Number(e.currentTarget.dataset.index)
    const images = (this.data.form.images || []).slice()
    images.splice(index, 1)
    // 预览页里删光照片且无视频时自动关闭预览层
    const patch = { 'form.images': images }
    if (!images.length && !this.data.form.video) patch.mediaReview = false
    this.setData(patch)
    this._syncFormDirty()
  },

  previewImage(e) {
    const url = e.currentTarget.dataset.url
    wx.previewImage({ current: url, urls: this.data.form.images || [] })
  },

  /* ---------------- 搭子：头像 / 语音 / 视频 ---------------- */

  /** 邀请搭子表单第一行头像：有图单击预览，无图单击选择 */
  onProfileAvatarTap() {
    if (this.data.form.avatar) this.previewAvatar()
    else this.chooseAvatar()
  },

  chooseAvatar() {
    // 注册昵称（非游客开头）锁定头像，不可更换
    if (this.data.form.locked) return
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: (res) => {
        const file = (res.tempFiles || [])[0]
        if (!file) return
        // 头像图片同样不超过 40M
        if (file.size && file.size > 40 * 1024 * 1024) {
          wx.showToast({ title: '图片超过 40M，请换一张', icon: 'none' })
          return
        }
        this.setData({ 'form.avatar': this._persistImage(file.tempFilePath, 0) })
        this._syncFormDirty()
      }
    })
  },

  previewAvatar() {
    const url = this.data.form.avatar
    if (url) wx.previewImage({ current: url, urls: [url] })
  },

  removeAvatar() {
    if (this.data.form.locked) return
    this.setData({ 'form.avatar': '' })
    this._syncFormDirty()
  },

  /** 录音器（单例，避免重复注册回调）；_recTarget 区分录音归属（表单 / 发送信息面板） */
  _recorder() {
    if (!this.recorder) {
      this.recorder = wx.getRecorderManager()
      this.recorder.onStop((res) => {
        this.setData({ recording: false })
        if (!res || !res.tempFilePath) return
        const url = this._persistImage(res.tempFilePath, 0)
        const dur = Math.max(1, Math.round((res.duration || 0) / 1000))
        if (this._recTarget === 'msg') {
          // 发送信息面板：语音留言
          this.setData({ msgVoice: url, msgVoiceDuration: dur })
        } else if (this._recTarget === 'info') {
          // 场馆详情独立编辑表单：语音留言（不写入添加场地的 form）
          this.setData({ 'infoForm.voice': url, 'infoForm.voiceDuration': dur })
        } else if (this._recTarget === 'chat') {
          // 联系信息聊天页：语音留言
          this.setData({ chatVoice: url, chatVoiceDuration: dur })
        } else if (this._recTarget === 'broadcast') {
          // 超级管理员广播：语音内容
          this.setData({ bcVoice: url, bcVoiceDuration: dur })
          this._bcDirty = true
        } else {
          this.setData({ 'form.voice': url, 'form.voiceDuration': dur })
          this._syncFormDirty()
        }
      })
      this.recorder.onError(() => {
        this.setData({ recording: false })
        wx.showToast({ title: '录音失败，请检查麦克风权限', icon: 'none' })
      })
    }
    return this.recorder
  },

  /** 单击「语音留言」：有语音 → 播放；没有 → 提示长按录音 */
  onVoiceBtnTap() {
    if (this.data.recording) return
    if (this.data.form.voice) {
      this.playVoice()
      return
    }
    // 单击：在按钮下方显示半透明提示框「长按录音」，1.6s 后自动隐藏
    if (this._voiceTipTimer) clearTimeout(this._voiceTipTimer)
    this.setData({ voiceTip: true })
    this._voiceTipTimer = setTimeout(() => {
      this._voiceTipTimer = null
      this.setData({ voiceTip: false })
    }, 1600)
  },

  /** 长按「语音留言」按钮：开始录音（松开后用新语音替换旧语音） */
  startVoice() {
    if (this.data.recording) return
    // 开始录音即隐藏「长按录音」提示框
    if (this._voiceTipTimer) {
      clearTimeout(this._voiceTipTimer)
      this._voiceTipTimer = null
    }
    if (this.data.voiceTip) this.setData({ voiceTip: false })
    this._recTarget = 'form'
    if (this.data.form.voice) {
      this.setData({ 'form.voice': '', 'form.voiceDuration': 0 })
      this._syncFormDirty()
    }
    this._recorder().start({ duration: 60000, format: 'mp3', sampleRate: 16000, numberOfChannels: 1 })
    this.setData({ recording: true })
  },

  /** 松开按钮：结束录音 */
  stopVoice() {
    if (!this.data.recording) return
    this._recorder().stop()
  },

  removeVoice() {
    this.setData({ 'form.voice': '', 'form.voiceDuration': 0 })
    this._syncFormDirty()
  },

  _audio() {
    if (!this.audio) {
      this.audio = wx.createInnerAudioContext()
      // 语音文件丢失（fileID 失效）统一处理：清理失效引用并提示，避免静默无声
      this.audio.onError(() => {
        const src = this.audio && this.audio.src
        if (src && /^cloud:\/\//.test(src)) {
          cloudSync.reportMissingMedia(src)
          if (!this._missingMediaTipAt || Date.now() - this._missingMediaTipAt > 3000) {
            this._missingMediaTipAt = Date.now()
            wx.showToast({ title: '文件丢失', icon: 'none', duration: 1800 })
          }
        }
      })
    }
    return this.audio
  },

  playVoice() {
    const src = this.data.form.voice
    if (!src) return
    const audio = this._audio()
    audio.stop()
    // 表单里的语音试听只播一遍
    audio.loop = false
    audio.src = src
    audio.play()
  },

  previewVideo() {
    const url = this.data.form.video
    if (!url) return
    if (wx.previewMedia) {
      wx.previewMedia({ sources: [{ url, type: 'video' }] })
      return
    }
    wx.showToast({ title: '当前版本不支持预览', icon: 'none' })
  },

  removeVideo() {
    // 预览页里删掉视频且无照片时自动关闭预览层
    const patch = { 'form.video': '', 'form.videoThumb': '' }
    if (!(this.data.form.images || []).length) patch.mediaReview = false
    this.setData(patch)
    this._syncFormDirty()
  },

  /** 场馆详情：点击联系电话直接拨打 */
  callVenuePhone(e) {
    const phone = String((e && e.currentTarget && e.currentTarget.dataset.phone) || '').trim()
    if (!phone) return
    wx.makePhoneCall({
      phoneNumber: phone.replace(/[\s-]/g, ''),
      fail: () => {}
    })
  },

  /** 详情面板里播放搭子的语音留言（只播一遍，结束后点「播放」重播） */
  playDetailVoice() {
    const src = this.data.selected && this.data.selected.voice
    if (!src) return
    const audio = this._audio()
    audio.stop()
    // 搭子详情：语音不循环，播完即停
    audio.loop = false
    audio.src = src
    audio.play()
  },

  /** 录音中离开表单时先结束录音 */
  _stopRecording() {
    if (this.data.recording && this.recorder) {
      this.recorder.stop()
      this.setData({ recording: false })
    }
  },

  cancelForm() {
    const form = this.data.form
    this._landmarkPickMode = false
    const isSupplement = !!(form && form.supplementMode)
    const fromList = !!this._formFromList
    this._formFromList = false
    this._stopRecording()
    this._stopMeetTimer()
    this._draft = null
    if (this._voiceTipTimer) {
      clearTimeout(this._voiceTipTimer)
      this._voiceTipTimer = null
    }
    this._formSnapshot = null
    this._adminFormSnapshot = null
    // 详情「补充资料」表单：取消后回到当前场馆详情
    const supplementVenue = isSupplement
      ? VENUES.concat(table.allVenues()).find((v) => v.id === form.supplementVenueId)
      : null
    // 从详情页「我找搭子」进来的表单：取消后返回父详情（地图不重绘，避免抖动）
    const restoreParent = !supplementVenue && !!this._parentDetail
    // 从列表页「+」进来的表单：取消后回到原列表；其余回到地图主界面
    const backToList = fromList && !supplementVenue && !restoreParent
    const patch = {
      showForm: false,
      showLocSheet: false,
      showPoiSheet: false,
      voiceTip: false,
      mediaReview: false,
      formDirty: false,
    }
    if (backToList) patch.showList = true
    // 详情分支由 openDetail / _restoreParentDetail 自己提交界面状态
    if (supplementVenue || restoreParent) {
      this.setData(patch)
      if (supplementVenue) {
        this.openDetail(supplementVenue, true)
        return
      }
      this._restoreParentDetail(true)
      return
    }
    // 列表 / 地图主界面：逻辑状态先行，标题提示与标记合并为一次 setData，避免二次重绘
    Object.assign(this.data, patch)
    // 关闭表单后「附近搭子」要恢复场馆 + 搭子概览标记，其余分类移除表单选点图标
    this._syncMarkers(patch)
  },

  /**
   * 保存时的位置：搭子页不再显示位置栏，直接取选点坐标；
   * 坐标缺失（如未选点直接加搭子）时用地图中心兜底
   */
  _formPoint() {
    const form = this.data.form
    const lat = Number(form.latitude)
    const lng = Number(form.longitude)
    if (lat && lng && !isNaN(lat) && !isNaN(lng)) {
      return { latitude: lat, longitude: lng }
    }
    const c = this.data.mapCenter || this._centerPoint()
    return { latitude: Number(c.latitude), longitude: Number(c.longitude) }
  },

  /** 表单字段签名：只比较用户会修改、且最终会提交的字段 */
  _formSignature(form) {
    const fields = [
      'category', 'name', 'subtitle', 'gender', 'locationText', 'address', 'phone',
      'desc', 'voice', 'voiceDuration', 'images', 'video', 'videoThumb',
      'venueType', 'courtCount', 'hasFence', 'hasLight', 'hasCourt', 'hasNet',
      'openMode', 'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime',
      'locMode', 'locPicked', 'locVenueId', 'locDisplayName', 'meetDate', 'meetTime',
      'latitude', 'longitude', 'price'
    ]
    const value = {}
    fields.forEach((key) => {
      let v = form && form[key]
      if (Array.isArray(v)) v = v.slice()
      if (v == null) v = ''
      value[key] = v
    })
    return JSON.stringify(value)
  },

  /** 同步「确定」按钮状态：表单内容与打开时快照一致 → 置灰，有改动 → 激活 */
  _syncFormDirty() {
    const form = this.data.form
    const dirty = !!(form && this._formSnapshot != null && this._formSignature(form) !== this._formSnapshot)
    if (this.data.formDirty !== dirty) this.setData({ formDirty: dirty })
  },

  /** 管理员详情页表单签名：复用通用字段，补充正式记录相关字段 */
  _adminFormSignature(form) {
    return this._formSignature(form)
  },

  /** 管理员详情页表单保存：无变化不保存，有变化再复用正式表单校验与管理员直存分支 */
  async saveAdminDetailForm() {
    const form = this.data.form
    if (!form || !form.supplementVenueId) {
      wx.showToast({ title: '未找到对应场馆，无法保存', icon: 'none' })
      return
    }
    const changed = !this._adminFormSnapshot ||
      this._adminFormSignature(form) !== this._adminFormSnapshot
    if (!changed) {
      wx.showToast({ title: '没有检测到修改', icon: 'none' })
      return
    }
    await this.saveForm()
    this._adminFormSnapshot = null
  },

  /** 管理员「补充资料」保存：直接更新正式场地记录 / 详情覆盖，并同步云端与其他客户端 */
  async _saveAdminVenueSupplement(form, point, options) {
    const deferCloud = !!(options && options.deferCloud)
    const venueId = form.supplementVenueId || ''
    const venue = VENUES.concat(table.allVenues()).find((v) => v && v.id === venueId)
    if (!venue) {
      wx.showToast({ title: '未找到对应场馆，无法保存', icon: 'none' })
      return false
    }
    if (!this._guardAdminCity(this._recordCity(venue))) return false
    const location = String(form.locationText || '').trim()
    const detail = String(form.address || '').trim()
    // 有详细地址时用点号拼接，保证再次打开详情表单仍可拆回「位置 / 详细地址」
    let address = detail ? [location, detail].filter(Boolean).join('.') : location
    if (this._isVenueAddressMissing(address)) address = this._venueAddressForDisplay(venue)
    const codeForm = Object.assign({}, form, {
      openMode: form.openMode || (String(form.openTime || '').indexOf('全天') >= 0 ? 'allday' : form.openMode)
    })
    const patch = {
      name: String(form.name || '').trim() || venue.name,
      address,
      phone: String(form.phone || '').trim(),
      desc: String(form.desc || '').trim(),
      voice: form.voice || '',
      voiceDuration: Number(form.voiceDuration) || 0,
      images: (form.images || []).slice(),
      media: [],
      video: form.video || '',
      videoThumb: form.videoThumb || '',
      // 详情标题区展示的场馆数据一并写回正式记录；venueCode 为云端唯一压缩字段
      venueCode: table.encodeVenueCode(codeForm),
      venueType: form.venueType || 'outdoor',
      courtCount: this._normalizeCourtCount(form.courtCount, 0),
      hasFence: form.hasFence || 'yes',
      hasLight: form.hasLight || 'yes',
      hasCourt: form.hasCourt || 'yes',
      hasNet: form.hasNet || 'yes',
      openMode: codeForm.openMode || '',
      openStart: codeForm.openStart || '',
      openEnd: codeForm.openEnd || '',
      openStart2: codeForm.openStart2 || '',
      openEnd2: codeForm.openEnd2 || '',
      openTime: this._openTimeText(codeForm)
    }
    const cloudPatch = Object.assign({}, patch, {
      latitude: point.latitude,
      longitude: point.longitude
    })
    if (String(venueId).indexOf('u-') === 0 || String(venueId).indexOf('imp-') === 0) {
      table.updateById(venue.category, venueId, cloudPatch)
      if (String(venueId).indexOf('imp-') === 0) venueInfo.removeDetail(venueId)
    } else {
      venueInfo.saveDetail(venueId, Object.assign({}, patch, { cloudSynced: false }))
    }
    if (!this._isVenueAddressMissing(address)) {
      await this._persistVenueAddress(venue, address, deferCloud)
    }
    // 管理员详情「保存修改」：本地立即生效，关闭详情返回上一级，云端异步写入
    if (deferCloud) {
      this._syncAdminVenueRecordAsync(venueId, venue.category, cloudPatch)
      this._formFromList = false
      this.setData({
        showForm: false,
        supplementMode: false,
        adminDetailForm: false,
        showInfoEdit: false,
        infoForm: null
      })
      this.closeAll()
      this._refreshList()
      return true
    }
    const cloudRes = await cloudSync.updateVenueRecord(venueId, venue.category, cloudPatch)
    const cloudFailed = !cloudRes || !cloudRes.ok
    if (cloudFailed) {
      console.warn('管理员正式记录云端写入失败：', cloudRes && cloudRes.msg)
      wx.showModal({
        title: '本地已保存，云端写入失败',
        content: (cloudRes && cloudRes.msg) || '请确认 cloudfunctions/admin 已部署且已用管理员登录',
        showCancel: false
      })
      return false
    }
    cloudSync.markDirty()
    await cloudSync.syncAll()
    this._formFromList = false
    this.setData({ showForm: false, supplementMode: false })
    this._refreshList()
    await this.openDetail(table.allVenues().find((v) => v.id === venueId) || venue, true)
    wx.showToast({ title: '已保存并同步云端', icon: 'success' })
    return true
  },

  /** 快速保存后的异步上云：写正式记录 → 拉取云端变更 → onSynced 刷新本地显示与缓存 */
  _syncAdminVenueRecordAsync(venueId, category, cloudPatch) {
    Promise.resolve()
      .then(() => cloudSync.updateVenueRecord(venueId, category, cloudPatch))
      .then((res) => {
        if (!res || !res.ok) {
          wx.showToast({ title: '云端写入失败，本次修改未生效', icon: 'none' })
          // 云端未写入时绝不能再拉取：否则旧数据会覆盖本地修改
          return null
        }
        // 正式记录已写云端：先标记本地行已同步，避免下一轮 syncAll 反向推送 / 覆盖
        if (String(venueId).indexOf('u-') === 0 || String(venueId).indexOf('imp-') === 0) {
          table.markSynced(category, venueId)
        }
        cloudSync.markDirty()
        // syncAll 会拉取云端变化；onSynced 回调负责刷新列表 / 详情 / 缓存
        return cloudSync.syncAll()
      })
      .then(() => this._refreshList())
      .catch((e) => {
        console.warn('管理员云端异步同步失败：', e)
        cloudSync.markDirty()
      })
  },

  /** 详情「补充资料」提交：普通用户只写 venue_supplements 待审核表；云端异步上传，审核由管理员登录后进行 */
  async _saveAddressSupplement(form, point) {
    const location = String(form.locationText || '').trim()
    const detail = String(form.address || '').trim()
    const address = [location, detail].filter(Boolean).join(' · ')
    const desc = String(form.desc || '').trim()
    const phone = String(form.phone || '').trim()
    if (!address && !phone && !desc && !form.voice && !form.video && !(form.images || []).length) {
      wx.showToast({ title: '请至少补充地址、联系方式或一项资料', icon: 'none' })
      return
    }
    const profile = this._readProfile() || {}
    const venueId = form.supplementVenueId || ''
    const item = {
      id: 's-' + form.category + '-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
      venueId,
      venueName: form.supplementVenueName || form.name,
      category: form.category,
      user: String(profile.nickname || '').trim() || '游客',
      name: form.name,
      // 场馆条件随补充表单一并上云，审核通过后按 code 更新正式记录
      venueCode: table.encodeVenueCode(form),
      // 数据审核来源标记：supplement = 对已有场馆的补充
      kind: 'supplement',
      venueType: form.venueType || '',
      courtCount: this._normalizeCourtCount(form.courtCount, 0),
      hasFence: form.hasFence || '',
      hasLight: form.hasLight || '',
      hasCourt: form.hasCourt || '',
      hasNet: form.hasNet || '',
      openMode: form.openMode || '',
      openStart: form.openStart || '',
      openEnd: form.openEnd || '',
      openStart2: form.openStart2 || '',
      openEnd2: form.openEnd2 || '',
      openTime: this._openTimeText(form),
      address,
      phone,
      desc,
      voice: form.voice || '',
      voiceDuration: Number(form.voiceDuration) || 0,
      images: (form.images || []).slice(),
      video: form.video || '',
      videoThumb: form.videoThumb || '',
      latitude: point.latitude,
      longitude: point.longitude,
      status: 'pending',
      createdAt: Date.now(),
      cloudSynced: false
    }
    venueInfo.addSupplement(item)
    cloudSync.markDirty()
    cloudSync.syncAll().catch(() => {})
    const venue = VENUES.concat(table.allVenues()).find((v) => v.id === venueId)
    this._formFromList = false
    this.setData({ showForm: false, supplementMode: false })
    if (venue) {
      // 详情面板异步打开：不阻塞提交与云端上传；审核时机只取决于管理员登录
      this.openDetail(venue, true).catch(() => {})
    }
    wx.showToast({ title: '已提交，等待管理员审核', icon: 'success' })
  },

  /** 新增场地前：在半径范围内查找同类场馆（排除历史 / 已隐藏 / 当前编辑记录） */
  _findVenueNear(point, category, radius, excludeId) {
    let found = null
    const hidden = this._venueHidden()
    table.allVenues().forEach((v) => {
      if (found || !v) return
      if (v.category !== category) return
      if (v.isHistory || hidden[v.id]) return
      if (excludeId && v.id === excludeId) return
      if (!v.latitude || !v.longitude) return
      if (metersBetween(point, v) <= radius) found = v
    })
    return found
  },

  /** 表单「确定」按钮：内容无改动（置灰）时提示补录，有改动才进入保存 */
  onSubmitForm() {
    if (!this.data.formDirty) {
      const form = this.data.form
      wx.showToast({
        title: form && form.category === 'buddy' ? '请输入搭子信息' : '请输入场馆信息',
        icon: 'none'
      })
      return
    }
    this.saveForm()
  },

  /** 保存到对应的数据表格（data/table-*.js 的 storageKey）；搭子校验基于本地数据，云端同步在保存后异步进行 */
  async saveForm() {
    // [诊断] 定位「邀请搭子点确定不能提交」：打印表单关键状态，提交成功后输出日志
    try {
      const dbg = this.data.form || {}
      console.log('[saveForm] 进入', JSON.stringify({
        category: dbg.category,
        cityReadOnly: this.data.cityReadOnly,
        name: dbg.name,
        locPicked: dbg.locPicked,
        locMode: dbg.locMode,
        locVenueId: dbg.locVenueId,
        locationText: dbg.locationText,
        latitude: dbg.latitude,
        longitude: dbg.longitude,
        meetDate: dbg.meetDate,
        meetTime: dbg.meetTime
      }))
    } catch (e) { /* 忽略诊断异常 */ }
    if (!this._guardCityWrite()) return
    this._stopRecording()
    this._stopMeetTimer()
    this._landmarkPickMode = false
    const form = this.data.form
    // 常规保存按必填项校验后提交；补充资料提交审核另有「内容须有修改」的本地校验（见下方 supplementMode 分支）
    // 搭子：未输入昵称时采用缺省昵称「游客 + 8 位随机数」
    const name =
      form.category === 'buddy' && !(form.name || '').trim()
        ? '游客' + String(Math.floor(10000000 + Math.random() * 90000000))
        : (form.name || '').trim()
    if (!name) {
      wx.showToast({ title: '请填写名称', icon: 'none' })
      return
    }
    // 昵称规则：至少 2 个字符（输入框最多 6 个字符）
    if (form.category === 'buddy' && name.length < NICK_MIN) {
      wx.showToast({ title: '昵称至少 ' + NICK_MIN + ' 个字符', icon: 'none' })
      return
    }
    // 场馆位置一旦有值，不允许再被清空 / 写成占位文案
    if (form.category !== 'buddy') {
      const venueId = form.supplementVenueId || form.id
      const locked = venueId && this._venueAddressLocked[venueId]
        ? this._venueAddressCache[venueId]
        : ''
      if (locked && this._isVenueAddressMissing(form.locationText)) {
        form.locationText = locked
      }
    }
    // 搭子：约定位置必选，且必须由用户明确选择 / 输入；自动匹配或默认地址不算
    if (form.category === 'buddy') {
      const locMode = form.locMode || 'custom'
      const locText = String(form.locationText || '').trim()
      const pickedVenue =
        !!form.locPicked && locMode !== 'custom' && !!form.locVenueId // 用户选定球场 / 场馆
      const pickedCustom =
        !!form.locPicked &&
        locMode === 'custom' &&
        !!locText &&
        locText !== '点击地图选点' // 用户地图选点 / 手动输入地点
      if (!pickedVenue && !pickedCustom) {
        console.log('[saveForm] 位置校验失败：locPicked=' + form.locPicked + ' locMode=' + locMode + ' locVenueId=' + form.locVenueId + ' locationText=' + locText)
        wx.showToast({ title: '请选择约定位置', icon: 'none' })
        return
      }
    }
    // 位置自动记入表格，无需手动填写
    const point = this._formPoint()
    if (!point.latitude || !point.longitude || isNaN(point.latitude) || isNaN(point.longitude)) {
      console.log('[saveForm] 未获取到位置：', point)
      wx.showToast({ title: '未获取到位置，请重新选点', icon: 'none' })
      return
    }
    const openTimeError = this._validateOpenTime(form)
    if (openTimeError) {
      wx.showToast({ title: openTimeError, icon: 'none' })
      return
    }
    // 场馆联系电话：选填，填写后按常规号码规则校验
    const venuePhone = String(form.phone || '').trim()
    if (form.category !== 'buddy' && venuePhone && !VENUE_PHONE_RE.test(venuePhone)) {
      wx.showToast({ title: '联系电话格式不正确', icon: 'none' })
      return
    }
    // 普通管理员：仅可增删改其管理城市的数据，城市不匹配则无权修改
    if (this.data.isAdmin || wx.getStorageSync(ADMIN_KEY)) {
      if (!this._guardAdminCity(matchCity(point).name)) return
      const editId = form.id || form.supplementVenueId || ''
      if (editId) {
        const editing = VENUES.concat(table.allVenues()).find((v) => v && v.id === editId)
        if (editing && !this._guardAdminCity(this._recordCity(editing))) return
      }
    }
    // 详情「补充资料」：管理员直接更新正式数据，普通用户才进入待审核表
    if (form.supplementMode) {
      const isAdmin = !!this.data.isAdmin || !!wx.getStorageSync(ADMIN_KEY)
      if (isAdmin) {
        await this._saveAdminVenueSupplement(form, point, {
          deferCloud: !!form.adminDetailEdit
        })
      } else {
        // 补充资料提交审核：本地必须先检测到内容有实际修改，避免空提交 / 重复审核。
        // 表单打开时已用 _formSnapshot 记录初始签名，自动回填也会同步更新，故签名一致即视为未修改。
        const changed = !this._formSnapshot ||
          this._formSignature(form) !== this._formSnapshot
        if (!changed) {
          wx.showToast({ title: '内容没有修改，无需提交', icon: 'none' })
          return
        }
        await this._saveAddressSupplement(form, point)
      }
      return
    }
    const city = matchCity(point)
    const price = form.price || priceOfCategory(form.category)
    const isBuddy = form.category === 'buddy'

    // 新增球场 / 场馆：20 米内已有同类场馆时先确认；取消则直接退出添加页
    if (!isBuddy) {
      const near = this._findVenueNear(point, form.category, 20, form.id || form.supplementVenueId || '')
      if (near) {
        const confirmed = await new Promise((resolve) => {
          wx.showModal({
            title: '附近已有场馆',
            content: '该地址 20 米内已有「' + (near.name || '场馆') + '」，仍要保存吗？',
            confirmText: '确定保存',
            cancelText: '退出添加',
            success: (r) => resolve(!!(r && r.confirm)),
            fail: () => resolve(false)
          })
        })
        if (!confirmed) {
          this.setData({
            showForm: false,
            showLocSheet: false,
            showPoiSheet: false
          })
          return
        }
      }
    }

    // 搭子：约定时间必须已在表单中选好（日期和时间都要有），再做合法性校验
    if (isBuddy) {
      if (!String(form.meetDate || '').trim() || !String(form.meetTime || '').trim()) {
        console.log('[saveForm] 约定时间为空：meetDate=' + form.meetDate + ' meetTime=' + form.meetTime)
        wx.showToast({ title: '请选择约定时间', icon: 'none' })
        return
      }
      const meet = this._parseMeetTs(form.meetDate, form.meetTime)
      if (!meet) {
        console.log('[saveForm] 约定时间解析失败：meetDate=' + form.meetDate + ' meetTime=' + form.meetTime)
        wx.showToast({ title: '请选择约定时间', icon: 'none' })
        return
      }
      // 游客身份添加搭子仅限当天：约定日期必须是今天
      if (this._isGuest() && form.meetDate !== this._ymd(new Date())) {
        wx.showToast({ title: '游客身份添加搭子仅限当天', icon: 'none' })
        return
      }
      // 约定时间只能是当前时间及之后：按分钟比较，当前这一分钟内的时间（即当前时间）都可以约
/*      const nowMin = new Date()
      nowMin.setSeconds(0, 0)
      if (meet.getTime() < nowMin.getTime()) {
        wx.showToast({ title: '约定时间只能是当前时间及之后', icon: 'none' })
        return
      }*/
      // 注册用户：约定时间最多三个月之内（游客已被限制为当天，此条兜底）
      const maxMeet = new Date()
      maxMeet.setMonth(maxMeet.getMonth() + 3)
      if (meet.getTime() > maxMeet.getTime()) {
        wx.showToast({ title: '约定时间不能超过三个月', icon: 'none' })
        return
      }
      // 检索同一用户已有的搭子记录：约定时间与本次相差不足 2 小时 → 提示重新选择
      // 同一用户判定：搭子昵称相同，或（注册用户）登录昵称相同 —— 换昵称发布也逃不过校验
      const GAP = 2 * 60 * 60 * 1000
      const newTs = meet.getTime()
      const profileNick = String((this._readProfile() || {}).nickname || '').trim()
      let conflict = null
      table.allVenues().forEach((v) => {
        if (conflict) return
        if (v.category !== 'buddy') return
        if (v.fromHot) return // 静态搭子不是用户发布的记录，不参与间隔校验
        if (!this._sameSport(v)) return // 两小时间隔仅在同一运动项目内校验
        const sameUser =
          (v.name || '').trim() === name ||
          (!!profileNick && !this._isGuest() && (v.loginNick || '').trim() === profileNick)
        if (!sameUser) return
        // 只统计仍有效（未过期）的搭子
        if (v.expireAt && v.expireAt < Date.now()) return
        const ts = Number(v.meetTs) || 0
        if (ts > 0 && Math.abs(newTs - ts) < GAP) conflict = v
      })
      if (conflict) {
        // 不关闭表单，让用户重新输入约定时间（meetAt 直接显示，避免旧格式解析异常）
        console.log('[saveForm] 两小时间隔冲突：', conflict.id, conflict.meetAt, conflict.meetTs)
        const conflictTime = String(conflict.meetAt || '').match(/\d{1,2}:\d{1,2}$/)
        wx.showToast({
          title: '您在' + (conflictTime ? conflictTime[0] : '之前') + '已约，两次约定间隔少于两小时',
          icon: 'none'
        })
        return
      }
    }

    // 普通用户新加球场 / 场馆：不直接写入正式数据表，先进入数据审核待审核文件；
    // 管理员通过后再写入对应数据表并同步客户端，未通过则从待审核文件删除
    const isAdminUser = !!this.data.isAdmin || !!wx.getStorageSync(ADMIN_KEY)
    if (!isBuddy && !isAdminUser) {
      await this._submitNewVenueReview(form, point, {
        name,
        price,
        city: city ? city.name : '',
        openTimeText: this._openTimeText(form)
      })
      return
    }

    // 同一用户可多次添加搭子：每次保存都新增一条记录（不再按昵称覆盖旧记录）
    // row / publishAt 需在下方保存后回填逻辑中继续使用，故声明在块外（块作用域内声明的 const 块外不可见）
    const publishAt = this.userLocation || this._centerPoint() || point
    let row = null
    {
      // 标注者昵称 = 保存当时的登录者昵称（未登录/无资料时记「游客」）
      const profile = this._readProfile()
      const loginNick = String((profile && profile.nickname) || '').trim() || '游客'
      const openTimeText = isBuddy ? '' : this._openTimeText(form)
      const locationText = String(form.locationText || '').trim()
      const addressDetail = String(form.address || '').trim()
      // 定制关键词搭子：发布关键词 + 发布信息时的位置 + 选择的约定位置
      const customKw = isBuddy ? this._customKeyword() : ''
      row = table.add(form.category, {
        name,
        price,
        // creator：搭子昵称；loginNick：保存时的登录昵称（同一用户多次添加搭子据此识别）
        creator: isBuddy ? name : loginNick,
        loginNick,
        // 搭子有效期 = 约定时间 + 2 小时（到约定时间两小时后失效）
        expireAt: isBuddy ? this._meetTs(form) + BUDDY_TTL : 0,
        gender: isBuddy ? form.gender || '' : '',
        subtitle: (form.subtitle || '').trim(),
        // 场馆联系电话（搭子不使用该字段）
        phone: isBuddy ? '' : String(form.phone || '').trim(),
        // 搭子：对搭子的要求 / 常去位置信息（所选球场场馆，或自定位置文本）
        desc: (form.desc || '').trim(),
        // 搭子：约定时间（2026年10月1日15时30分）
//        meetAt: isBuddy ? ((form.meetDateText || '') + (form.meetTimeText || '')) : '',
        meetAt: isBuddy ? ((form.meetDate || '') + ' ' + (form.meetTime || '')) : '',
        // 搭子：约定时间时间戳（速览排序用）与关联的球场 / 场馆 id（用于统计该场地搭子数量）
        meetTs: isBuddy ? this._meetTs(form) : 0,
        locId: isBuddy ? form.locVenueId || '' : '',
        // 搭子：按入口运动项目分类别记录（乒乓 / 羽毛球 / 定制关键词等）
        sport: isBuddy ? this._currentSport() : '',
        // 定制关键词搭子：关键词 / 发布位置 / 选择的位置，随搭子记录同步到云端
        keyword: customKw,
        // 发布地点：登录者发布找搭子信息时的实际位置（当前定位 POI），与「约定地点」区分；
        // text 由保存后异步逆地理编码回填，其余两类记录不涉及该字段
        publishLocation: isBuddy
          ? {
              latitude: Number(publishAt.latitude) || point.latitude,
              longitude: Number(publishAt.longitude) || point.longitude,
              text: ''
            }
          : null,
        selectedLocation: customKw
          ? {
              latitude: point.latitude,
              longitude: point.longitude,
              text: locationText,
              address: addressDetail,
              locId: form.locVenueId || ''
            }
          : null,
        // 地址：地图选点 POI + 表单填写的详细地址（搭子 / 球场 / 场馆一致）
        address: [locationText, addressDetail].filter(Boolean).join(' · '),
        latitude: point.latitude,
        longitude: point.longitude,
        city: city ? city.name : '',
        images: form.images || [],
        avatar: isBuddy ? form.avatar || '' : '',
        // 三类表单统一保存语音与视频
        voice: form.voice || '',
        voiceDuration: Number(form.voiceDuration) || 0,
        video: form.video || '',
        videoThumb: form.videoThumb || '',
        // 场地表单：venueCode 是云端压缩字段，明细仅用于本机渲染
        venueCode: isBuddy ? '' : table.encodeVenueCode(form),
        // 场地表单新增：室内/户外、球台数量、户外条件、开放时间
        venueType: isBuddy
          ? ''
          : form.venueType || (form.category === 'training' ? 'indoor' : 'outdoor'),
        courtCount: isBuddy ? 0 : this._normalizeCourtCount(form.courtCount, 0),
        hasFence: isBuddy ? '' : form.hasFence || 'yes',
        hasLight: isBuddy ? '' : form.hasLight || 'yes',
        hasCourt: isBuddy ? '' : form.hasCourt || 'yes',
        hasNet: isBuddy ? '' : form.hasNet || 'yes',
        openMode: isBuddy ? '' : form.openMode || '',
        openStart: isBuddy ? '' : form.openStart || '',
        openEnd: isBuddy ? '' : form.openEnd || '',
        openStart2: isBuddy ? '' : form.openStart2 || '',
        openEnd2: isBuddy ? '' : form.openEnd2 || '',
        openTime: openTimeText
      })
    }

    // 搭子：保存后异步回填发布地点地址文本——优先取附近场馆名（与地图选点判断场馆同标准），否则逆地理编码取 POI
    if (isBuddy && row && row.id) {
      const venueName = this._publishVenueName(publishAt)
      if (venueName) {
        table.updateById('buddy', row.id, {
          publishLocation: Object.assign({}, row.publishLocation, { text: venueName })
        })
        cloudSync.markDirty()
        cloudSync.syncAll().catch(() => {})
      } else {
        this._landmarkText(publishAt, (text) => {
          const poiText = String(text || '').trim()
          if (!poiText) return
          table.updateById('buddy', row.id, {
            publishLocation: Object.assign({}, row.publishLocation, { text: poiText })
          })
          cloudSync.markDirty()
          cloudSync.syncAll().catch(() => {})
        })
      }
    }

    this._draft = null
    this._formFromList = false
    this.viewCenter = point
    this._ignoreRegion()
    // 新增 / 更新的记录（含媒体文件）异步同步到云端：不阻塞页面关闭；
    // markDirty 会保留待同步标志，失败后由 30 秒监测自动重试。
    cloudSync.markDirty()
    cloudSync.syncAll().catch(() => {})
    console.log('[saveForm] 提交成功 category=' + form.category)

    // 搭子：提交成功弹窗，让用户选择「继续发布」或「退出」
    if (form.category === 'buddy') {
      // 提交完成：先把已提交内容视为新基线并置灰确定按钮，再弹确认框
      this.setData({ formDirty: false })
      try {
        this._formSnapshot = this._formSignature(form)
      } catch (e) {
        this._formSnapshot = null
        console.error('[saveForm] 计算表单快照异常', e)
      }
      // 等确定按钮置灰渲染完成后再弹窗，避免弹窗期间按钮仍显示为激活
      setTimeout(() => {
        wx.showModal({
          title: '提示',
          content: '找搭子信息发布成功',
          confirmText: '确定',
          cancelText: '退出',
          success: (res) => {
            if (res.confirm) this._continueBuddyForm(point)
            else this._exitBuddyForm(point)
          }
        })
      }, 120)
      return
    }

    // 球场 / 场馆：保存后关闭表单，切到对应菜单，地图移到新位置
    this._parentDetail = null
    this.setData({ showForm: false, showLocSheet: false, showPoiSheet: false, formDirty: false })
    this.applyTab(form.category, { fit: false })
    this.setData({
      mapCenter: { latitude: point.latitude, longitude: point.longitude },
      mapScale: LOCATED_SCALE
    })
    this._syncMarkers()
    if (this.mapCtx) {
      setTimeout(() => {
        this.mapCtx.moveToLocation(point)
        this._syncMarkers()
      }, 60)
    }
    wx.showToast({
      title: '已保存到「' + table.labelOf(form.category) + '」表格',
      icon: 'none'
    })
  },

  /** 提交搭子成功后「确定」：继续发布——复位表单，保持找搭子页面，确定按钮重新置灰 */
  _continueBuddyForm(point) {
    const at = this.userLocation || this._centerPoint() || point
    let form = null
    try {
      form = this._makeForm('buddy', '', at, null)
    } catch (e) {
      console.error('[continueBuddyForm] 生成表单异常', e)
    }
    const patch = {
      formDirty: false,
      showLocSheet: false,
      showPoiSheet: false,
      locOptions: [],
      locIndex: -1
    }
    if (form) patch.form = form
    this.setData(patch)
    if (form) {
      this._formSnapshot = this._formSignature(form)
      this._startMeetTimer()
      // 约定位置未自动匹配到场馆时，同步位置选项列表与选中态
      this._syncFormLocOptions()
      // 约定位置留空待选（locEmpty）时不逆地理编码回填 POI，保持信息栏无内容；
      // 与首次打开表单 _openAddForm 的行为一致（已匹配场馆时此处无需回填）
      if (!this.data.form.locEmpty) this._fillFormLocation(at)
      this._syncMarkers()
    }
  },

  /** 提交搭子成功后「退出」：退出找搭子页面，返回上一级（父详情优先，否则回搭子菜单） */
  _exitBuddyForm(point) {
    // 从详情页「我找搭子」进入：返回父详情
    if (this._parentDetail && this._restoreParentDetail(false)) {
      this._refreshList()
      return
    }
    // 其余：关闭表单，切到搭子菜单，地图移到新发布位置
    this._parentDetail = null
    this.setData({ showForm: false, showLocSheet: false, showPoiSheet: false, formDirty: false })
    this.applyTab('buddy', { fit: false })
    this.setData({
      mapCenter: { latitude: point.latitude, longitude: point.longitude },
      mapScale: LOCATED_SCALE
    })
    this._syncMarkers()
    if (this.mapCtx) {
      setTimeout(() => {
        this.mapCtx.moveToLocation(point)
        this._syncMarkers()
      }, 60)
    }
  },
/*
同一用户可以发布多次找搭子信息，两次连续信息之间的时间不少于两个小时。浏览搭子页面第一行显示日期，默认是当前日期，由用户日历选择，当前日期之前的，以及当前日期之后三个月的日期都不能选择。按日期将有搭子的场地按距离排成一个表格，展现在日期下面，表格第一列表头是“场馆名称”，是按距离由近到远显示的场地名称，第二列表头是“距离(米)”，该场地到当前位置的距离，第三列表头是“搭子昵称”，下面对应内容是对应的该场地当天的搭子昵称列表，第四列是“预定时间”，第五列是"搭子简介"，点击对应列打开搭子详细信息。
*/
  /* ---------------- 搭子：约定时间后 2 小时自动清除 / 取消搭子 ---------------- */

  /** 清除已过有效期（约定时间 + 2 小时）的搭子，返回清除条数 */
  _purgeBuddies() {
    let removedRows = []
    try {
      removedRows = table.purgeExpired('buddy', BUDDY_TTL)
    } catch (e) {
      removedRows = []
    }
    const removed = Array.isArray(removedRows) ? removedRows.length : 0
    // 云端：过期数据标记为无效（历史数据保留，不删除）；标记失败的留在队列由管理员处理
    if (removed > 0) {
      removedRows.forEach((r) => {
        if (r && r.id) cloudSync.markRecordInvalid(r.id, 'buddy')
      })
      cloudSync.syncAll().catch(() => {})
      this._refreshList()
      wx.showToast({ title: '已清除 ' + removed + ' 个超过 2 小时的搭子', icon: 'none' })
    }
    // 留言有效期与搭子一致：过期的留言一并清除
    this._purgeMsgs()
    return removed
  },

  /** 当前登录用户自己发布的搭子 */
  _myBuddy() {
    const profile = this._readProfile()
    if (!profile || !profile.nickname) return null
    const nick = String(profile.nickname).trim()
    return (
      this.data.list.find(
        (v) => v.category === 'buddy' && !v.fromHot && String(v.name || '').trim() === nick
      ) || null
    )
  },

  /** 管理员入口：未登录打开登录框；已登录确认退出 */
  onAdminTap() {
    if (!this.data.isAdmin) return
    wx.showModal({
      title: '退出管理员',
      content: '退出后列表不再显示删除功能',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        try {
          wx.removeStorageSync(ADMIN_KEY)
          wx.removeStorageSync(SUPER_ADMIN_KEY)
          wx.removeStorageSync(ADMIN_CITY_BIND_KEY)
        } catch (e) {
          /* 忽略 */
        }
        this._adminOwnLoginCity = ''
        this.setData({ isAdmin: false, isSuperAdmin: false, adminSel: {}, adminSub: '', reviewList: [], reviewFocus: null })
      }
    })
  },

  onAdminNameInput(e) {
    this.setData({ adminName: e.detail.value })
  },

  onAdminPwdInput(e) {
    this.setData({ adminPwd: e.detail.value })
  },

  cancelAdminLogin() {
    this.setData({ showAdminLogin: false, adminName: '', adminPwd: '' })
  },

  /**
   * 管理员登录后后台生成逐日统计报表：
   * - 云端按用户数据逐日统计，追加写入 dating.log 并同步云端（每日最多一次，缺失日期自动补齐）
   * - 本机同步以追加模式写入 dating.log
   */
  _runDailyStatsReport() {
    const d = new Date(Date.now() + 8 * 3600 * 1000)
    const today = d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2)
    let localLast = ''
    try {
      localLast = wx.getStorageSync(DATING_LOG_LAST_DATE_KEY) || ''
    } catch (e) {
      localLast = ''
    }
    if (localLast && localLast >= today) return
    cloudSync.dailyStatsReport().then((r) => {
      if (!r || !r.ok) return
      if (r.lastDate) {
        try {
          wx.setStorageSync(DATING_LOG_LAST_DATE_KEY, r.lastDate)
        } catch (e) {
          /* 忽略 */
        }
      }
      if (!r.appendedText) return
      // 本机 dating.log 追加写入（文件不存在时先创建）
      try {
        const fs = wx.getFileSystemManager()
        const filePath = wx.env.USER_DATA_PATH + '/dating.log'
        const data = r.appendedText
        const writeFirst = () => {
          fs.writeFile({ filePath, data, encoding: 'utf8', success: () => {}, fail: () => {} })
        }
        fs.appendFile({
          filePath,
          data,
          encoding: 'utf8',
          success: () => {},
          fail: writeFirst
        })
      } catch (e) {
        /* 本地日志写入失败不影响云端日志 */
      }
    }).catch(() => {})
  },

  /** 管理员登录：admin / 123 —— 登录后昵称为 admin，并进入小程序主界面 */
  doAdminLogin() {
    // 管理员昵称忽略大小写；支持超级管理员 admin 及已添加的管理员账号（共用管理员密码）
    const adminPwdInput = this.data.adminPwd
    const loginName = String(this.data.adminName || '').trim()
    const lowerName = loginName.toLowerCase()
    const isKnownAdmin = this._adminNameList().some((n) => String(n || '').trim().toLowerCase() === lowerName)
    const isSuperAdmin = lowerName === SUPER_ADMIN_NAME
    if (isKnownAdmin && this._validateAdminLogin(loginName, this.data.adminPwd)) {
      this._adminOwnLoginCity = ''
      try {
        wx.setStorageSync(ADMIN_KEY, true)
        if (isSuperAdmin) wx.setStorageSync(SUPER_ADMIN_KEY, true)
        else wx.removeStorageSync(SUPER_ADMIN_KEY)
      } catch (e) {
        /* 忽略 */
      }
      this.setData({
        isAdmin: true,
        isSuperAdmin,
        showAdminLogin: false,
        adminName: '',
        adminPwd: '',
        // 第四项标签「我」→「管理员」
        tabs: this._tabsData(true)
      })
      
      this._refreshReviewList()
      this._refreshCityReadOnly()
      // 登录不自动执行归档：新增只在超管面板「归档过期数据」累计提醒，
      // 完全由超管手动点一次执行一次，避免登录频繁或标志更新引发转移。
      // 管理员身份即当前用户：超级管理员昵称 admin，普通管理员保留登录名称（保留原头像）
      this._saveProfile({
        nickname: isSuperAdmin ? ADMIN_NAME : loginName,
        avatar: (this._readProfile() || {}).avatar || '',
        gender: '',
        intro: '管理员',
        admin: true,
        updatedAt: Date.now()
      })
      // 超级管理员登录后：把本地管理员名单同步到云端（仅名称），供各端登录识别管理员
      if (isSuperAdmin) this._syncAdminNamesToCloud()
      // 换人：上一用户表单草稿作废，列表 / 搭子表格按 admin 重建「我」标记
      this._draft = null
      this._lastFormUser = ''
      if (this._splashHidden) this._applyList(this.data.activeTab)
      // 管理员登录云端后端：密码校验通过后本机 openid 记入管理员名单（之后才能管理远端数据）
      const onCloudLoginOk = (r) => {
        // 可管理城市以服务端绑定为准；超管不限城市。
        // 本地模式（云函数已禁用）没有服务端绑定结果，保留本地已有绑定，不做覆盖。
        if (!(r && r.mode === 'local')) {
          try {
            if (r.super) wx.removeStorageSync(ADMIN_CITY_BIND_KEY)
            else {
              const bound = Array.isArray(r.cities) && r.cities.length
                ? r.cities
                : String(r.city || '').split(/[、,，]/).map((v) => String(v || '').trim()).filter(Boolean)
              wx.setStorageSync(ADMIN_CITY_BIND_KEY, bound)
            }
          } catch (e) { /* 忽略 */ }
        }
        // 授权城市写入后刷新只读状态：授权城市 / 超管可添加，异地仅可浏览
        this._refreshCityReadOnly()
        // 后台生成逐日统计报表：追加写入 dating.log 并同步云端（每日最多一次，缺失日期自动补齐）
        this._runDailyStatsReport()
        // 过期数据归档已由上面的超管登录专属云函数触发，这里不再重复调用
        // 管理员登录时拉取云端待审核资料：审核时机由管理员登录决定，不依赖提交端
        cloudSync.syncAll()
          .then(() => this._refreshReviewList())
          .catch(() => {})
      }
      cloudSync.adminLogin(adminPwdInput, loginName).then((r) => {
        if (r && r.ok) {
          onCloudLoginOk(r)
          return null
        }
        // 云端 admin_config 被清空后密码会回退为默认值：用默认密码重试一次，并把本地密码同步为默认值
        const msg = String((r && r.msg) || '')
        if (/密码错误/.test(msg) && String(adminPwdInput) !== ADMIN_PWD) {
          return cloudSync.adminLogin(ADMIN_PWD, loginName).then((r2) => {
            if (r2 && r2.ok) {
              try { wx.setStorageSync(ADMIN_PWD_KEY, ADMIN_PWD) } catch (e) { /* 忽略 */ }
              onCloudLoginOk(r2)
              wx.showToast({ title: '云端密码已重置为默认密码', icon: 'none' })
              return null
            }
            wx.showModal({
              title: '云端管理员登录失败',
              content: (r2 && r2.msg) || '云端未生成管理员权限，请检查 admin 云函数部署',
              showCancel: false
            })
            return null
          })
        }
        wx.showModal({
          title: '云端管理员登录失败',
          content: msg || '云端未生成管理员权限，请检查 admin 云函数部署',
          showCancel: false
        })
        return null
      }).catch(() => {}).then(() => this._checkAdminLoginCity(isSuperAdmin))
      // 仍在欢迎封面时：登录即进入小程序（_hideSplash 内部会触发后台 POI 同步）
      if (!this._splashHidden) {
        this._hideSplash()
      } else {
        // 已在主界面登录管理员：_hideSplash 会因幂等直接返回，必须在这里显式触发 POI 同步
        const syncAfterLogin = () => this._backgroundSyncPoiForEntry(this.userLocation || this._centerPoint())
        wx.getLocation({
          type: 'gcj02',
          success: (res) => {
            this.userLocation = { latitude: res.latitude, longitude: res.longitude }
            syncAfterLogin()
          },
          fail: syncAfterLogin
        })
      }
      wx.showToast({ title: '管理员已登录', icon: 'success' })
    } else {
      wx.showToast({ title: '账号或密码错误', icon: 'none' })
    }
  },

  /**
   * 管理员登录后校验登录所在城市：
   * - 普通管理员：不在授权城市 → 提示部分功能不可用
   * - 超级管理员：弹出城市选择列表
   */
  _checkAdminLoginCity(isSuper) {
    const finish = (city, loc) => {
      if (loc) {
        this.userLocation = loc
        this._adminActualLocation = loc
      }
      const ownCity = city || (this.userLocation ? matchCity(this.userLocation) : null)
      if (isSuper) {
        // 超级管理员登录后保持当前城市 / 正常定位运行
        this._adminOwnLoginCity = ownCity ? ownCity.name : ''
        return
      }
      const authorized = this._adminManagedCities()
      if (authorized.length && (!ownCity || authorized.indexOf(ownCity.name) < 0)) {
        wx.showModal({
          title: '提示',
          content: '您目前不在被授权城市，一些功能将不能正常使用。',
          showCancel: false
        })
      }
    }
    wx.getLocation({
      type: 'gcj02',
      success: (res) => {
        const loc = { latitude: res.latitude, longitude: res.longitude }
        finish(matchCity(loc), loc)
      },
      fail: () => finish(this.userLocation ? matchCity(this.userLocation) : null, null)
    })
  },

  /** 管理员：勾选 / 取消勾选某个数据项 */
  onAdminCheck(e) {
    const id = e.currentTarget.dataset.id
    const sel = Object.assign({}, this.data.adminSel)
    if (sel[id]) delete sel[id]
    else sel[id] = true
    this.setData({ adminSel: sel })
  },

  /** 管理员：删除单个数据项 */
  onAdminDeleteRow(e) {
    if (!this._guardAdminCity()) return
    const id = e.currentTarget.dataset.id
    const venue = this.data.list.find((v) => v.id === id)
    if (!venue) return
    if (!this._guardAdminCity(this._recordCity(venue))) return
    wx.showModal({
      title: '删除数据？',
      content: '将删除「' + venue.name + '」这条记录',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        this._adminRemoveVenue(venue)
        this._refreshList()
        this._syncMarkers()
        wx.showToast({ title: '已删除', icon: 'none' })
      }
    })
  },

  /** 管理员：表头「删除」批量删除所有勾选的数据项 */
  onAdminDeleteChecked() {
    if (!this._guardAdminCity()) return
    const sel = this.data.adminSel || {}
    const targets = this.data.list.filter((v) => sel[v.id])
    if (!targets.length) {
      wx.showToast({ title: '请先勾选要删除的数据项', icon: 'none' })
      return
    }
    if (!targets.every((v) => this._adminCityMatch(this._recordCity(v)))) {
      wx.showToast({ title: '包含非管理城市数据，无权删除', icon: 'none' })
      return
    }
    wx.showModal({
      title: '批量删除',
      content: '将删除勾选的 ' + targets.length + ' 条数据',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        targets.forEach((v) => this._adminRemoveVenue(v, true))
        this.setData({ adminSel: {} })
        this._refreshList()
        this._syncMarkers()
        wx.showToast({ title: '已删除 ' + targets.length + ' 条', icon: 'none' })
      }
    })
  },

  /**
   * 管理员删除一条数据：本地移除；云端全部标记为历史数据（不硬删除）。
   * 级联：删场地 → 关联搭子（locId）→ 搭子的留言；删搭子 → 其留言。
   */
  _adminRemoveVenue(venue, silent) {
    if (!venue) return
    if (!this._guardAdminCity(this._recordCity(venue))) return
    // 静态搭子属于本地数据：只在本机隐藏，不调用云端
    if (venue.fromHot) {
      this._hideVenue(venue.id)
      if (!silent) {
        this._refreshList()
        this._syncMarkers()
      }
      return
    }
    if (venue.category === 'buddy') {
      // 管理员删搭子：本机移除 + 云端标记历史（含关联留言）
      if (venue.userAdded) table.removeByName('buddy', venue.name)
      else this._hideVenue(venue.id)
      cloudSync.adminMarkBuddyInvalid(venue.id).catch(() => {})
    } else {
      // 管理员删场地：级联删除该场地关联的搭子与留言
      if (venue.userAdded) table.removeByName(venue.category, venue.name)
      else this._hideVenue(venue.id)
      const buddies = VENUES.concat(table.allVenues()).filter(
        (b) => b.category === 'buddy' && b.locId === venue.id
      )
      buddies.forEach((b) => {
        if (b.fromHot) {
          // 静态搭子：仅本机隐藏
          this._hideVenue(b.id)
          return
        }
        // 本机：运行时新增的移出表格；内置示例标记隐藏
        if (b.userAdded) table.removeById('buddy', b.id)
        else this._hideVenue(b.id)
        // 云端：搭子与其关联留言标记为历史数据
        cloudSync.adminMarkBuddyInvalid(b.id).catch(() => {})
      })
      // 场地本身也标记为历史数据
      cloudSync.adminMarkVenueInvalid(venue.id, venue.category).catch(() => {})
    }
    if (!silent) {
      this._refreshList()
      this._syncMarkers()
    }
  },

  /** 列表里「我找搭子」右侧「不用找了」：删除前弹窗确认，再删除这一条搭子记录（同名多条互不影响） */
  onRemoveMine(e) {
    const id = e.currentTarget.dataset.id
    const venue = this.data.list.find((v) => v.id === id && v.mine)
    if (!venue) return
    wx.showModal({
      title: '撤销搭子信息？',
      content: '确定删除「' + (venue.name || '') + '」这条搭子信息吗？删除后不可恢复。',
      confirmText: '撤销',
      confirmColor: '#dc2626',
      cancelText: '再想想',
      success: (res) => {
        if (res.confirm) this._removeMineBuddy(venue)
      }
    })
  },

  /** 删除自己发布的一条搭子记录（内置示例数据则标记隐藏） */
  _removeMineBuddy(venue) {
    if (!venue) return
    if (venue.userAdded) {
      table.removeById('buddy', venue.id)
      // 本机记录删除后同步删除云端记录与关联留言
      this._deleteMsgsByBuddy(venue.id)
      cloudSync.markRecordInvalid(venue.id, 'buddy')
      cloudSync.syncAll().catch(() => {})
    } else this._hideVenue(venue.id) // 内置示例数据：包内文件不可写，标记隐藏
    this._draft = null
    this._refreshList()
    this._syncMarkers()
    wx.showToast({ title: '已删除搭子', icon: 'none' })
  },

  /** 点自己的昵称 / 地图上自己的 logo：确认是否取消搭子 */
  _confirmCancelBuddy(venue) {
    if (!venue) return
    wx.showModal({
      title: '取消搭子？',
      content: '将移除「' + venue.name + '」在地图上的标签，并清空表单中该昵称的全部内容',
      confirmText: '取消搭子',
      confirmColor: '#dc2626',
      cancelText: '再等等',
      success: (res) => {
        if (res.confirm) this._cancelBuddy(venue)
      }
    })
  },

  /** 取消搭子：删除表格记录（内置数据则隐藏），并清空表单中该昵称的全部数据 */
  _cancelBuddy(venue) {
    if (!venue) return
    if (venue.userAdded) table.removeByName('buddy', venue.name)
    else this._hideVenue(venue.id)
    this._draft = null
    this._stopRecording()
    const point = { latitude: venue.latitude, longitude: venue.longitude }
    this.setData({
      // 表单重置为空白（昵称/性别/头像仍取自注册资料，其余已填内容全部清掉）
      form: this._makeForm('buddy', '', point, null),
      showForm: false,
      selected: null,
      showList: false,
    })
    this._refreshList()
    wx.showToast({ title: '已取消搭子', icon: 'none' })
  },

  /** 隐藏内置示例数据里的某条（包内文件不可写，存 storage） */
  _hideVenue(id) {
    try {
      const map = this._venueHidden()
      map[id] = 1
      wx.setStorageSync(VENUE_HIDDEN_KEY, map)
    } catch (e) {
      /* 忽略存储失败 */
    }
  },

  _venueHidden() {
    return this._cachedStorage(VENUE_HIDDEN_KEY, '_hiddenCache')
  },

  /** 被标注过期的搭子：id → 过期时间戳（静态搭子包内数据不可写，存 storage 覆盖过期时间） */
  _venueExpired() {
    return this._cachedStorage(BUDDY_EXPIRED_KEY, '_expiredCache')
  },

  /** 把某条搭子信息标注为过期（过期时间记为当前时间） */
  _markBuddyExpired(id) {
    if (!id) return
    try {
      const map = this._venueExpired()
      map[id] = Date.now()
      wx.setStorageSync(BUDDY_EXPIRED_KEY, map)
    } catch (e) {
      /* 忽略存储失败 */
    }
  },

  /** 应用过期标注：被标注过的搭子过期时间覆盖为标注时间 */
  _withExpiredOverride(v) {
    if (!v || !v.id) return v
    const ts = this._venueExpired()[v.id]
    if (!ts) return v
    return Object.assign({}, v, { expireAt: ts })
  },

  /** 静态搭子：内置示例 / 本地静态搭子（非用户发布、非云端 u- 记录） */
  _isStaticBuddy(v) {
    if (!v || v.category !== 'buddy') return false
    if (v.fromHot || v.userAdded === false) return true
    return !v.userAdded && String(v.id || '').indexOf('u-') !== 0
  },

  /** 点附近搭子表单里自己的昵称：确认取消搭子 */
  onNameTap() {
    const form = this.data.form
    if (!form || form.category !== 'buddy') return
    const profile = this._readProfile()
    if (!profile || !profile.nickname) return
    if (String(form.name || '').trim() !== String(profile.nickname).trim()) return
    const venue = this._myBuddy()
    if (!venue) {
      wx.showToast({ title: '你还没有发布搭子', icon: 'none' })
      return
    }
    this._confirmCancelBuddy(venue)
  },
  /* ---------------- 地图点击：单击 / 双击 ---------------- */

  onMarkerTap(e) {
    const id = e.detail && e.detail.markerId != null ? e.detail.markerId : e.markerId
    // 点击标记后的短时间内，忽略地图区域的 tap（避免误关闭面板）
    this._markerGuardUntil = Date.now() + TAP_INTERVAL * 2

    if (this.data.showForm) return
    if (this.data.showMenu) {
      this.setData({ showMenu: false })
      return
    }
    // 选点模式：直接以该标记的位置作为新增位置
    if (this.data.pickMode) {
      const marker = this.data.markers.find((m) => m.id === id)
      if (marker) this._openAddForm({ latitude: marker.latitude, longitude: marker.longitude })
      return
    }
    if (id === ME_MARKER_ID) {
      // 点击当前位置图标：清除选点覆盖，重新回到真实定位位置
      this.meOverride = null
      this._centerOnUser(LOCATED_SCALE + 1)
      this._syncMarkers()
      return
    }
    if (id === DEST_MARKER_ID) {
      this._handleTap('dest', DEST_MARKER_ID, this.routeDest)
      return
    }
    // 「附近搭子」概览模式标记：40000+i → 搭子分组（地图上只渲染搭子，不再有场馆地标）
    if (id >= BUDDY_MARKER_BASE && id < BUDDY_MARKER_BASE + MAX_MARKERS) {
      const g = (this._buddyMarkerGroups || [])[id - BUDDY_MARKER_BASE]
      if (!g || !g.buddies.length) return
      // 统一打开「搭子速览」列表：这里不再按 g.buddies.length 区分单/多，
      // 避免与原生 map 图层异步渲染产生竞态（角标数字已显示、但 JS 侧分组
      // 刚刷新为单人时，点击角标 marker 会被误判为单人并错误打开「联系搭子」
      // 详情页）。单个搭子从速览条目进入详情。
      this._openBuddyPeek(g.buddies)
      return
    }
    const venue = this.data.list[id - 1]
    if (!venue) return
    // 点地图上自己发布的位置 logo：确认是否取消搭子
    const mine = this._myBuddy()
    if (mine && mine.id === venue.id) {
      this._confirmCancelBuddy(venue)
      return
    }
    this._handleTap('marker', venue.id, venue)
  },

  onMapTap(e) {
    // 双指捏放（缩放）后的补发 tap：只执行系统缩放，不作用于已选位置表单
    if (this._multiTouch) return
    // 二级列表表单打开时点地图：视为点表单外部 → 只关闭，不触发选点
    if (this.data.showLocSheet) {
      this.closeLocSheet()
      return
    }
    // 添加菜单失去焦点（点了地图别处）→ 自动关闭
    if (this.data.showMenu) {
      this.closeMenu()
      return
    }
    // 表单打开时单击地图：搭子表单打开系统地图选点窗口（与列表「+」一致）
    if (this.data.showForm) {
      if (this.data.form.category === 'buddy') {
        const detail = e.detail || {}
        const point =
          detail.latitude != null
            ? { latitude: detail.latitude, longitude: detail.longitude }
            : { latitude: this.data.mapCenter.latitude, longitude: this.data.mapCenter.longitude }
        this.chooseLandmark(point)
      }
      return
    }
    // 长按刚触发过的那次抬手，不再当作点击
    if (Date.now() - (this._lastLongPressAt || 0) < 1000) return
    if (Date.now() < (this._markerGuardUntil || 0)) return
    const detail = e.detail || {}
    const point =
      detail.latitude != null
        ? { latitude: detail.latitude, longitude: detail.longitude }
        : { latitude: this.data.mapCenter.latitude, longitude: this.data.mapCenter.longitude }
    // 选点模式：单击只选中位置（显示定位图标），长按地图才打开添加表单
    if (this.data.pickMode) {
      // 当前位置图标更新到点按的位置
      this.meOverride = { latitude: point.latitude, longitude: point.longitude }
      this.setData({ pickPoint: point })
      // 地图快速定位到选中的点并放到最大比例
      this._focusOnPoint(point)
      return
    }
    // key 固定为 'map'：双击时地图可能缩放导致两次坐标不同，以第一次点击的坐标为准
    this._handleTap('map', 'map', point)
  },

  /**
   * 统一的单击/双击判定：
   * 单击 → 300ms 后执行单击逻辑；期间再次点击同一目标 → 双击逻辑
   */
  _handleTap(type, key, payload) {
    const now = Date.now()
    const last = this._lastTap

    if (last && last.type === type && last.key === key && now - last.time < TAP_INTERVAL * 2) {
      this._lastTap = null
      if (this._tapTimer) {
        clearTimeout(this._tapTimer)
        this._tapTimer = null
      }
      this._onDouble(type, this._lastPayload || payload)
      return
    }
    this._lastTap = { type, key, time: now }
    this._lastPayload = payload
    if (this._tapTimer) clearTimeout(this._tapTimer)
    this._tapTimer = setTimeout(() => {
      this._tapTimer = null
      this._onSingle(type, payload)
    }, TAP_INTERVAL)
  },

  _onSingle(type, payload) {
    if (type === 'marker') {
      this.openDetail(payload)
    } else if (type === 'map') {
      // 单击空白处：收起面板 / 路线
      this.closeAll()
    } else if (type === 'dest') {
      this.startNavigation()
    }
  },

  _onDouble(type, payload) {
    if (type === 'marker') {
      this.startRoute(payload)
    } else if (type === 'dest') {
      this.startNavigation()
    }
    // 双击地图不再弹出添加菜单（添加菜单改为长按空白处弹出）
  },

  /* ---------------- 详情面板（轮播图 / 视频） ---------------- */

  async openDetail(venue, asChild) {
    // 非从父详情进入：清空返回栈，避免残留的父详情被误恢复
    if (!asChild) this._parentDetail = null
    // 列表里保存的是轻量副本：打开详情前回填完整字段（图片 / 视频 / 描述等）
    venue = this._fullVenue(venue)
    // 运行时记录（u- 前缀，云端有对应文档）：打开详情前先检查云端该记录是否仍有效
    // 无效（已被删除 / 标记历史 / 已过期）→ 提示并阻止打开；内置示例记录不查云端直接打开
    // 本地刚新增 / 修改、尚未推送到云端的记录（如邀请搭子表单刚保存）跳过检查
    if (venue && venue.id && String(venue.id).indexOf('u-') === 0 && venue.cloudSynced !== false) {
      const valid = await cloudSync.checkRecordValid(venue.id, venue.category)
      if (!valid) {
        wx.showToast({
          title: venue.category === 'buddy' ? '这条找搭子记录已无效' : '该场地已不能正常使用',
          icon: 'none'
        })
        return
      }
    }
    // 场馆描述 / 音视频：先应用管理员审核后的正式覆盖（内置场馆 / 运行时记录统一生效）
    if (venue && venue.category !== 'buddy') {
      venue = this._venueWithCode(venueInfo.applyTo(venue))
    }
    const isBuddy = venue.category === 'buddy'
    const mediaInfo = table.venueMediaInfo(venue)
    if (!isBuddy) venue = this._repairVenueCodeIfNeeded(venue, mediaInfo)
    this.selectedVenue = venue
    this.routeDest = null
    const hasVideo = mediaInfo.hasVideo
    // 媒体区仅在确有图片 / 视频时显示；兼容 images / media / 字符串视频三种数据形态
    const media = isBuddy
      ? (venue.media || []).filter((m) => m && m.url && !cloudSync.isInvalidMedia(m.url))
      : mediaInfo.images
          .filter((url) => !cloudSync.isInvalidMedia(url))
          .map((url, i) => {
            const original = (venue.media || []).find((m) => m && m.url === url) || {}
            return Object.assign(
              { type: 'image', url, title: '上传图片 ' + (i + 1), bg: venue.bg },
              original
            )
          })
    const hasMedia = media.length > 0 || hasVideo
    // 管理员打开场馆详情：标题区直接构造一份可编辑的添加场馆表单
    const isAdminVenueDetail =
      (!!this.data.isAdmin || !!wx.getStorageSync(ADMIN_KEY)) && !isBuddy
    let adminVenueForm = null
    if (isAdminVenueDetail) {
      const point = {
        latitude: Number(venue.latitude),
        longitude: Number(venue.longitude)
      }
      const price = venue.price || priceOfCategory(venue.category)
      adminVenueForm = this._makeForm(venue.category, price, point, null)
      ;[
        'venueType', 'courtCount', 'hasFence', 'hasLight', 'hasCourt', 'hasNet',
        'openMode', 'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime'
      ].forEach((key) => {
        if (venue[key] != null && venue[key] !== '') adminVenueForm[key] = venue[key]
      })
      adminVenueForm.name = venue.name || ''
      adminVenueForm.venueCode = venue.venueCode || ''
      const splitAddress = this._splitVenueAddressForForm(venue)
      adminVenueForm.locationText = splitAddress.locationText
      adminVenueForm.address = splitAddress.address
      adminVenueForm.phone = venue.phone || ''
      adminVenueForm.desc = venue.desc || ''
      adminVenueForm.voice = venue.voice || ''
      adminVenueForm.voiceDuration = Number(venue.voiceDuration) || 0
      adminVenueForm.images = Array.isArray(venue.images) ? venue.images.slice() : []
      adminVenueForm.video = mediaInfo.videoUrl
      adminVenueForm.videoThumb = (venue.video && venue.video.poster) || venue.videoThumb || ''
      adminVenueForm.locked = false
      adminVenueForm.supplementMode = true
      adminVenueForm.supplementVenueId = venue.id
      adminVenueForm.supplementVenueName = venue.name
      adminVenueForm.adminDetailEdit = true
      this._adminFormSnapshot = this._adminFormSignature(adminVenueForm)
    }
    // 球场 / 场馆：详情页里的搭子列表（按约定时间先后，过期不计，只显示同城搭子）
    const now = Date.now()
    const selectedBuddies =
      venue.category !== 'buddy'
        ? VENUES.concat(table.allVenues())
            .map((v) => this._withExpiredOverride(v))
            .filter((v) => v.category === 'buddy' && v.locId === venue.id)
            .filter((v) => !v.expireAt || v.expireAt > now)
            .filter((v) => this._sameCityBuddy(v))
            .sort((a, b) => (a.meetTs || a.createdAt || 0) - (b.meetTs || b.createdAt || 0))
        : []
    // 保留完整搭子对象：点击列表项打开搭子详情页用
    this._detailBuddies = selectedBuddies
    const buddyRows = selectedBuddies.map((v) => ({
      id: v.id,
      name: v.name,
      // 约定时间统一「2026-11-20 11:20」格式（旧记录按时间戳重排）
      meetAt: v.meetTs ? table.formatTime(v.meetTs) : v.meetAt || '时间未定'
    }))
    // 球场 / 场馆：「添加时间」一项由搭子列表替代
    const meta = (venue.meta || []).filter((m) => {
      if (venue.category === 'buddy') return true
      // 开放时间 / 球台数量 / 添加时间已在详情标题区与搭子列表中展示，避免重复
      return !['添加时间', '开放时间', '球台数量'].includes(m.label)
    })
    // 搭子：传入的 venue 可能是列表行对象 —— _buildList 对本人发布的搭子把行 subtitle
    // 覆盖为约定位置文本（场馆名（地址）），该行又被 onBtDetail 等入口直接传进来。
    // 详情简介不能信任传入对象的 subtitle → 按 id 从原始记录重取（原始记录 subtitle = 简介）
    const rawBuddy = isBuddy ? table.allVenues().find((v) => v.id === venue.id) : null
    const buddySubtitle = rawBuddy ? rawBuddy.subtitle : venue.subtitle
    // 搭子：第三部分的约定信息（约定地点 / 约定时间 / 过期时间 / 添加时间 / 对搭子的期望）
    let buddyInfo = null
    if (isBuddy) {
      const locVenue = venue.locId
        ? VENUES.concat(table.allVenues()).find(
            (x) => x.id === venue.locId && x.category !== 'buddy'
          )
        : null
      // 是否为登录者本人发布的搭子（昵称与当前登录昵称一致；静态搭子不算）
      const curProfile = this._readProfile()
      const curNick = curProfile && curProfile.nickname ? String(curProfile.nickname).trim() : ''
      const mineBuddy = !venue.fromHot && !!curNick && String(venue.name || '').trim() === curNick
      // 搭子过期时间统一为约定时间 + 2 小时；无约定时间时退回记录自带的过期时间
      const buddyExpireTs = venue.meetTs
        ? venue.meetTs + BUDDY_TTL
        : (Number(venue.expireAt) || 0)
      buddyInfo = {
        // 本人发布的搭子：底部「发送信息」按钮变为「撤销」（删除该条记录）
        mine: mineBuddy,
        // 头像：记录有头像 → 原图；没有 → 他人显示「神秘人」logo；
        // 本人发布的搭子（注册头像也没有）→ 留空，页面显示「我」字头像
        avatar: (venue.avatar && !cloudSync.isInvalidMedia(venue.avatar))
          ? venue.avatar
          : (mineBuddy ? '' : '/assets/avatar-secret.png'),
        // 简介：未填写（table.js 兜底为「我添加的附近搭子」）→ 显示「这个人很懒…」占位，
        // 与列表 / 我的详情页口径一致；取原始记录 subtitle（列表行已被覆盖为位置文本）
        intro:
          buddySubtitle && buddySubtitle !== '我添加的附近搭子'
            ? buddySubtitle
            : '这个人很懒，什么都没写~',
        // 约定地点：选了球场 / 场馆 → 场馆名称（地址）；自定位置 → 保存的位置文字
        place: locVenue
          ? locVenue.name + (this._isVenueAddressMissing(locVenue.address) ? '' : '（' + locVenue.address + '）')
          : venue.address || '自定位置',
        // 约定时间统一「2026-11-20 11:20」格式（旧记录按时间戳重排）
        meetAt: venue.meetTs ? table.formatTime(venue.meetTs) : venue.meetAt || '时间未定',
        expireAt: buddyExpireTs ? table.formatTime(buddyExpireTs) : '长期有效',
        // 静态搭子详情页不显示添加时间
        createdAt: venue.fromHot ? '' : venue.createdAtText || '',
        wish: venue.desc || '暂未填写',
        voice: venue.voice || '',
        voiceDuration: venue.voiceDuration || 0
      }
    }
    // 球场 / 场馆详情第二行：显示添加时的地图选点位置文本（venue.address），
    // 不再显示「昵称添加于时间」；搭子详情第二行 = 原始记录的简介（未填写 → 「这个人很懒…」，
    // 不再显示 table.js 兜底的「我添加的附近搭子」，也不会显示列表行覆盖成的位置文本）
    const detailSubtitle = isBuddy
      ? (buddySubtitle && buddySubtitle !== '我添加的附近搭子'
          ? buddySubtitle
          : '这个人很懒，什么都没有留下')
      : (venue.address && venue.address !== '未填写地址' ? venue.address : venue.subtitle || '')
    // 非管理员详情标题第二行：场馆无图片 / 视频资料时引导球友补充资料
    const rawAddress = String(venue.address || '').trim()
    const addressText =
      !rawAddress || /^(null|未填写地址)$/i.test(rawAddress) ? '' : rawAddress
    // 第 9/10 位均为 0 且实际也无媒体时提示补充资料，避免旧 code 误报
    const codeDecoded = table.decodeVenueCode(venue.venueCode, venue)
    const showAddressSupplement = !isBuddy &&
      (codeDecoded ? codeDecoded.needSupplement && !mediaInfo.hasMedia : !hasMedia)
    // 场地状况：室内 / 室外；室外只列出灯光、围挡、地胶、球网中确实存在的项目
    let conditionText = ''
    if (!isBuddy && venue.venueType === 'indoor') {
      conditionText = '室内'
    } else if (!isBuddy && venue.venueType === 'outdoor') {
      const present = []
      if (venue.hasLight === 'yes') present.push('灯光有')
      if (venue.hasFence === 'yes') present.push('围挡有')
      if (venue.hasCourt === 'yes') present.push('地胶有')
      if (venue.hasNet === 'yes') present.push('球网有')
      conditionText = present.length ? '室外 · ' + present.join(' · ') : '室外'
    }
    // 异地场馆（非超管 / 本地管理员浏览非本人城市）：详情只读，整页透明遮罩挡住功能按钮，不进入编辑表单
    const detailReadOnly = this._isDetailReadOnly()
    this.setData({
      selected: Object.assign({}, venue, {
        meta,
        media,
        hasMedia,
        video: mediaInfo.videoUrl && !cloudSync.isInvalidMedia(mediaInfo.videoUrl)
          ? (venue.video && typeof venue.video === 'object'
              ? Object.assign({}, venue.video, { url: mediaInfo.videoUrl })
              : { url: mediaInfo.videoUrl, poster: venue.videoThumb || '', bg: venue.bg })
          : null,
        buddyInfo,
        subtitle: detailSubtitle,
        addressText,
        conditionText
      }),
      showAddressSupplement,
      adminDetailForm: detailReadOnly ? false : !!adminVenueForm,
      detailReadOnly,
      canEditInfo: false,
      canSupplementInfo: false,
      // 管理员与普通用户使用同一详情页，统一通过「补充资料」表单添加资料
      showInfoEdit: false,
      infoForm: null,
      selectedBuddies: buddyRows,
      route: null,
      polyline: [],
      detailDimmed: false,
      showList: false,
      // 有视频直接切到视频页自动播放
      showVideo: hasVideo,
      mediaIndex: 0
    })
    // 搭子详情内置联系输入区：打开他人搭子时准备好收件人与有效期，无需跳转第二页
    if (isBuddy && buddyInfo && !buddyInfo.mine) this._prepareBuddyMsg(venue)
    if (adminVenueForm && !detailReadOnly) this.setData({ form: adminVenueForm })
    // 场馆地址缺失时，与「补充资料」表单保持同一口径：按坐标取最近 POI 名称显示
    const addressToken = (this._detailAddressToken || 0) + 1
    this._detailAddressToken = addressToken
    if (!isBuddy && !addressText) {
      const cached = this._venueAddressForDisplay(venue)
      if (cached) {
        // 已有反查结果：立即显示，并继续确保云端写入成功
        this.selectedVenue.address = cached
        this.setData({ 'selected.addressText': cached })
        this._persistVenueAddress(venue, cached)
      } else {
        this._landmarkText(
          { latitude: venue.latitude, longitude: venue.longitude },
          (text) => {
            if (this._detailAddressToken !== addressToken) return
            const address = String(text || '').trim()
            if (!address) return
            // 同步列表、详情与「补充资料」表单，并写入云端
            this._persistVenueAddress(venue, address)
          }
        )
      }
    }
    this._syncMarkers()
    // 自动播放搭子的视频（等 video 组件渲染完成）；语音留言改为第三部分提示播放
    if (hasVideo) {
      setTimeout(() => {
        const ctx = wx.createVideoContext('detailVideo', this)
        if (ctx && ctx.play) ctx.play()
      }, 320)
    }
    // 选中场地 / 搭子：地图快速定位到该点并放大（原来只调用 moveToLocation，没有缩放）
    // 回读此时地图的实际显示比例，供「地图选点」使用同一数值
    this._focusOnPoint({ latitude: venue.latitude, longitude: venue.longitude }, undefined, (scale) => {
      if (scale != null) {
        this._venueDetailScale = Math.round(scale)
      }
    })
  },

  /** 非管理员详情标题栏「补充资料」：以当前场馆名称打开添加表单，保存后进入云端待审核表 */
  openSupplementFromDetail() {
    const venue = this.selectedVenue
    if (!venue || venue.category === 'buddy') return
    const point = {
      latitude: Number(venue.latitude),
      longitude: Number(venue.longitude)
    }
    if (!isFinite(point.latitude) || !isFinite(point.longitude)) {
      wx.showToast({ title: '该场馆暂无坐标，无法补充资料', icon: 'none' })
      return
    }
    const price = venue.price || priceOfCategory(venue.category)
    const form = this._makeForm(venue.category, price, point, null)
    const rawAddress = String(venue.address || '').trim()
    const cachedAddress = this._venueAddressForDisplay(venue)
    const addressMissing = this._isVenueAddressMissing(rawAddress) && !cachedAddress
    form.name = venue.name
    form.venueCode = venue.venueCode || ''
    form.phone = venue.phone || ''
    // 把详情页已有的场馆数据回填到表单，避免保存时被默认值覆盖
    ;[
      'venueType', 'courtCount', 'hasFence', 'hasLight', 'hasCourt', 'hasNet',
      'openMode', 'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime'
    ].forEach((key) => {
      if (venue[key] != null && venue[key] !== '') form[key] = venue[key]
    })
    // 管理员打开的补充资料表单不锁定任何功能按钮
    form.locked = !!this.data.isAdmin ? false : true
    form.supplementMode = true
    form.supplementVenueId = venue.id
    form.supplementVenueName = venue.name
    // 标题改为「补充 + 场馆名称 + 资料」，与常规「添加 XX」区分
    form.title = '补充' + venue.name + '资料'
    const splitAddress = addressMissing
      ? { locationText: '', address: '' }
      : this._splitVenueAddressForForm(venue, cachedAddress || rawAddress)
    form.locationText = splitAddress.locationText
    form.address = splitAddress.address
    form.desc = ''
    form.voice = ''
    form.voiceDuration = 0
    form.images = []
    form.video = ''
    form.videoThumb = ''
    const openForm = () => {
      this._openDescribe(venue.category, price, point, null, {
        form,
        supplement: true,
        skipFillLocation: true,
        skipLocOptions: true
      })
    }
    if (addressMissing) {
      // 地址缺失：用该场馆经纬度的逆地理编码首选 POI 名称填充位置框
      this._landmarkText(point, (text) => {
        const address = String(text || '').trim()
        const split = this._splitVenueAddressForForm({ address })
        form.locationText = split.locationText || '点击地图选点'
        form.address = split.address
        if (address) this._persistVenueAddress(venue, address)
        openForm()
      })
      return
    }
    if (cachedAddress && this._isVenueAddressMissing(rawAddress)) {
      this._persistVenueAddress(venue, cachedAddress)
    }
    openForm()
  },

  /* ---------------- 场馆描述 / 音视频：管理员编辑 + 用户补充待审核 ---------------- */

  /** 打开详情内的独立编辑表单；管理员直接改正式数据，其他用户提交审核 */
  openInfoEditor() {
    if (!this._guardCityWrite()) return
    const selected = this.data.selected
    if (!selected || selected.category === 'buddy') return
    const infoForm = venueInfo.formOf(selected)
    this.setData({
      showInfoEdit: true,
      infoForm,
      voiceTip: false,
      mediaReview: false
    })
    this._infoFormSnapshot = this._infoFormSignature(infoForm)
  },

  closeInfoEditor() {
    this._stopRecording()
    this._infoFormSnapshot = null
    this.setData({ showInfoEdit: false, infoForm: null, voiceTip: false, mediaReview: false })
  },

  /** 资料编辑表单签名 */
  _infoFormSignature(form) {
    const fields = ['desc', 'voice', 'voiceDuration', 'images', 'video', 'videoThumb']
    const value = {}
    fields.forEach((key) => {
      let v = form && form[key]
      if (Array.isArray(v)) v = v.slice()
      if (v == null) v = ''
      value[key] = v
    })
    return JSON.stringify(value)
  },

  onInfoInput(e) {
    const field = e.currentTarget.dataset.field
    if (!field || !this.data.infoForm) return
    const patch = {}
    patch['infoForm.' + field] = e.detail.value
    this.setData(patch)
  },

  onInfoVoiceBtnTap() {
    if (this.data.recording) return
    if (this.data.infoForm && this.data.infoForm.voice) {
      this.playInfoVoice()
      return
    }
    if (this._voiceTipTimer) clearTimeout(this._voiceTipTimer)
    this.setData({ voiceTip: true })
    this._voiceTipTimer = setTimeout(() => {
      this._voiceTipTimer = null
      this.setData({ voiceTip: false })
    }, 1600)
  },

  startInfoVoice() {
    if (this.data.recording) return
    if (this._voiceTipTimer) {
      clearTimeout(this._voiceTipTimer)
      this._voiceTipTimer = null
    }
    if (this.data.voiceTip) this.setData({ voiceTip: false })
    this._recTarget = 'info'
    if (this.data.infoForm && this.data.infoForm.voice) {
      this.setData({ 'infoForm.voice': '', 'infoForm.voiceDuration': 0 })
    }
    this._recorder().start({ duration: 60000, format: 'mp3', sampleRate: 16000, numberOfChannels: 1 })
    this.setData({ recording: true })
  },

  stopInfoVoice() {
    if (!this.data.recording || this._recTarget !== 'info') return
    this._recorder().stop()
  },

  removeInfoVoice() {
    this.setData({ 'infoForm.voice': '', 'infoForm.voiceDuration': 0 })
  },

  playInfoVoice() {
    const src = this.data.infoForm && this.data.infoForm.voice
    if (!src) return
    const audio = this._audio()
    audio.stop()
    audio.loop = false
    audio.src = src
    audio.play()
  },

  /** 详情页「图片或视频」：相册选图 / 拍照 / 相册选视频 / 拍视频，规则同添加场地页面 */
  chooseInfoPhotoVideo() {
    const form = this.data.infoForm
    if (!form) return
    const hasVideo = !!form.video
    const images = (form.images || []).slice()
    const rest = 6 - images.length
    if (rest <= 0 && hasVideo) {
      wx.showToast({ title: '图片最多 6 张，可先删除再上传', icon: 'none' })
      return
    }
    wx.chooseMedia({
      count: Math.max(rest, hasVideo ? 0 : 1),
      mediaType: ['mix'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      maxDuration: 30,
      success: (res) => {
        const MAX_IMG = 40 * 1024 * 1024
        const MAX_VIDEO = 40 * 1024 * 1024
        const files = res.tempFiles || []
        const ok = files.filter((f) => {
          if (!f) return false
          const isVideo = f.duration != null || !!f.thumbTempFilePath
          if (isVideo) return Number(f.duration) <= 30 && (!f.size || f.size <= MAX_VIDEO)
          return !f.size || f.size <= MAX_IMG
        })
        if (files.some((f) => f && (f.duration != null || !!f.thumbTempFilePath) && Number(f.duration) > 30)) {
          wx.showToast({ title: '尺寸超限：视频不能超过 30 秒', icon: 'none' })
        } else if (files.some((f) => f && (f.duration != null || !!f.thumbTempFilePath) && f.size > MAX_VIDEO)) {
          wx.showToast({ title: '尺寸超限：视频不能超过 40M', icon: 'none' })
        }
        if (files.some((f) => f && !(f.duration != null || !!f.thumbTempFilePath) && f.size > MAX_IMG)) {
          wx.showToast({ title: '尺寸超限：照片不能超过 40M', icon: 'none' })
        }
        if (!ok.length) return
        const nextImages = images.slice()
        const patch = {}
        ok.forEach((f, i) => {
          const isVideo = f.duration != null || !!f.thumbTempFilePath
          if (isVideo) {
            patch['infoForm.video'] = this._persistImage(f.tempFilePath, 'iv' + i)
            patch['infoForm.videoThumb'] = f.thumbTempFilePath
              ? this._persistImage(f.thumbTempFilePath, 'ivt' + i)
              : ''
          } else if (nextImages.length < 6) {
            nextImages.push(this._persistImage(f.tempFilePath, 'ii' + nextImages.length))
          }
        })
        if (nextImages.length !== images.length) patch['infoForm.images'] = nextImages
        if (Object.keys(patch).length) this.setData(patch)
      }
    })
  },

  previewInfoImage(e) {
    const url = e.currentTarget.dataset.url
    const urls = (this.data.infoForm && this.data.infoForm.images) || []
    if (url) wx.previewImage({ current: url, urls })
  },

  removeInfoImage(e) {
    const index = Number(e.currentTarget.dataset.index)
    const images = ((this.data.infoForm && this.data.infoForm.images) || []).slice()
    if (index < 0 || index >= images.length) return
    images.splice(index, 1)
    this.setData({ 'infoForm.images': images })
  },

  previewInfoVideo() {
    const url = this.data.infoForm && this.data.infoForm.video
    if (!url) return
    if (wx.previewMedia) wx.previewMedia({ sources: [{ url, type: 'video' }] })
    else wx.showToast({ title: '当前版本不支持预览', icon: 'none' })
  },

  removeInfoVideo() {
    this.setData({ 'infoForm.video': '', 'infoForm.videoThumb': '' })
  },

  async saveInfoEdit() {
    if (!this._guardCityWrite()) return
    const form = this.data.infoForm
    if (!form) return
    if (this._infoFormSnapshot && this._infoFormSignature(form) === this._infoFormSnapshot) {
      wx.showToast({ title: '没有检测到修改', icon: 'none' })
      return
    }
    const desc = String(form.desc || '').trim()
    if (!desc && !form.voice && !form.video && !(form.images || []).length) {
      wx.showToast({ title: '请填写描述或上传图片 / 音视频', icon: 'none' })
      return
    }
    const isAdmin = !!this.data.isAdmin || !!wx.getStorageSync(ADMIN_KEY)
    if (isAdmin) {
      const venue = this.selectedVenue
      if (!this._guardAdminCity(venue ? this._recordCity(venue) : undefined)) return
      await this._saveAdminVenueInfo(form)
    } else {
      await this._submitInfoSupplement(form)
    }
    this._infoFormSnapshot = null
  },

  /** 管理员保存：直接写入正式覆盖数据与运行时记录，不经过待审核表单 */
  async _saveAdminVenueInfo(form) {
    const venue = this.selectedVenue
    if (!venue) return
    const patch = {
      desc: String(form.desc || '').trim(),
      voice: form.voice || '',
      voiceDuration: Number(form.voiceDuration) || 0,
      images: (form.images || []).slice(),
      video: form.video || '',
      videoThumb: form.videoThumb || ''
    }
    if (String(venue.id).indexOf('u-') === 0 || String(venue.id).indexOf('imp-') === 0) {
      table.updateById(venue.category, venue.id, patch)
      if (String(venue.id).indexOf('imp-') === 0) venueInfo.removeDetail(venue.id)
    } else {
      venueInfo.saveDetail(venue.id, patch)
    }
    cloudSync.markDirty()
    cloudSync.syncAll().catch(() => {})
    this.setData({ showInfoEdit: false, infoForm: null, voiceTip: false, mediaReview: false })
    this._refreshList()
    await this.openDetail(venue, true)
    wx.showToast({ title: '场馆信息已更新', icon: 'success' })
  },

  /** 其他用户提交：只写独立的待审核表单，不改动正式表单 / 当前详情数据 */
  async _submitInfoSupplement(form) {
    const venue = this.selectedVenue
    if (!venue) return
    const profile = this._readProfile() || {}
    const item = {
      id: 's-' + venue.category + '-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
      venueId: venue.id,
      venueName: venue.name,
      category: venue.category,
      // 数据审核来源标记：supplement = 对已有场馆的补充
      kind: 'supplement',
      latitude: Number(venue.latitude) || 0,
      longitude: Number(venue.longitude) || 0,
      user: String(profile.nickname || '').trim() || '游客',
      desc: String(form.desc || '').trim(),
      address: String(venue.address || '').trim(),
      phone: String(form.phone || '').trim(),
      voice: form.voice || '',
      voiceDuration: Number(form.voiceDuration) || 0,
      images: (form.images || []).slice(),
      video: form.video || '',
      videoThumb: form.videoThumb || '',
      status: 'pending',
      createdAt: Date.now(),
      cloudSynced: false
    }
    venueInfo.addSupplement(item)
    cloudSync.markDirty()
    cloudSync.syncAll().catch(() => {})
    this.setData({ showInfoEdit: false, infoForm: null, voiceTip: false, mediaReview: false })
    wx.showToast({ title: '已提交，等待管理员审核', icon: 'success' })
  },

  /** 普通用户新加球场 / 场馆：写入数据审核待审核文件（kind = new），管理员通过后才进入正式数据表 */
  async _submitNewVenueReview(form, point, meta) {
    const info = meta || {}
    const profile = this._readProfile() || {}
    const loginNick = String((profile && profile.nickname) || '').trim() || '游客'
    const locationText = String(form.locationText || '').trim()
    const addressDetail = String(form.address || '').trim()
    const address = [locationText, addressDetail].filter(Boolean).join(' · ')
    const now = Date.now()
    const name = String(info.name || form.name || '').trim()
    const item = {
      id: 's-new-' + form.category + '-' + now + '-' + Math.floor(Math.random() * 1000),
      kind: 'new',
      venueId: 'u-' + form.category + '-' + now,
      venueName: name,
      name,
      category: form.category,
      price: info.price || form.price || '',
      city: info.city || '',
      user: loginNick,
      creator: loginNick,
      loginNick,
      latitude: Number(point.latitude) || 0,
      longitude: Number(point.longitude) || 0,
      address,
      phone: String(form.phone || '').trim(),
      desc: String(form.desc || '').trim(),
      voice: form.voice || '',
      voiceDuration: Number(form.voiceDuration) || 0,
      images: (form.images || []).slice(),
      video: form.video || '',
      videoThumb: form.videoThumb || '',
      venueCode: table.encodeVenueCode(form),
      venueType: form.venueType || (form.category === 'training' ? 'indoor' : 'outdoor'),
      courtCount: this._normalizeCourtCount(form.courtCount, 0),
      hasFence: form.hasFence || 'yes',
      hasLight: form.hasLight || 'yes',
      hasCourt: form.hasCourt || 'yes',
      hasNet: form.hasNet || 'yes',
      openMode: form.openMode || '',
      openStart: form.openStart || '',
      openEnd: form.openEnd || '',
      openStart2: form.openStart2 || '',
      openEnd2: form.openEnd2 || '',
      openTime: info.openTimeText || '',
      status: 'pending',
      createdAt: now,
      cloudSynced: false
    }
    venueInfo.addSupplement(item)
    cloudSync.markDirty()
    cloudSync.syncAll().catch(() => {})
    this._draft = null
    this._formFromList = false
    this._parentDetail = null
    this.setData({ showForm: false, showLocSheet: false, showPoiSheet: false, supplementMode: false })
    wx.showToast({ title: '已提交，等待管理员审核', icon: 'success' })
  },

  /* ---------------- 管理员：数据审核（客户端上传的场馆数据） ---------------- */

  /** 判断待审核数据来源：新加（new）或补充（supplement） */
  _reviewKindOf(item) {
    if (!item) return 'supplement'
    if (item.kind === 'new' || item.isNew === true || item.entryType === 'new') return 'new'
    if (item.kind === 'supplement') return 'supplement'
    const id = String(item.id || '')
    if (id.indexOf('s-new-') === 0) return 'new'
    if (id.indexOf('s-') === 0) return 'supplement'
    if (!item.venueId) return 'new'
    const venue = VENUES.concat(table.allVenues()).find((v) => v && v.id === item.venueId)
    return venue ? 'supplement' : 'new'
  },

  /** 补充类数据：对比原场馆，标记本次新补充的字段 */
  _buildReviewMarks(item) {
    const marks = {
      desc: false,
      address: false,
      phone: false,
      voice: false,
      images: false,
      video: false,
      conditions: false,
      any: false
    }
    if (!item || this._reviewKindOf(item) !== 'supplement') return marks
    const venue = VENUES.concat(table.allVenues()).find((v) => v && v.id === item.venueId) || {}
    const norm = (v) => String(v == null ? '' : v).trim()
    if (norm(item.desc) && norm(item.desc) !== norm(venue.desc)) marks.desc = true
    if (norm(item.address) && norm(item.address) !== norm(venue.address)) marks.address = true
    if (norm(item.phone) && norm(item.phone) !== norm(venue.phone)) marks.phone = true
    if (item.voice && norm(item.voice) !== norm(venue.voice)) marks.voice = true
    const origMedia = table.venueMediaInfo(venue)
    const itemImages = Array.isArray(item.images) ? item.images.filter(Boolean) : []
    if (itemImages.length && JSON.stringify(itemImages) !== JSON.stringify(origMedia.images || [])) {
      marks.images = true
    }
    const rawVideo = item.video && typeof item.video === 'object' ? item.video.url : item.video
    if (norm(rawVideo) && norm(rawVideo) !== norm(origMedia.videoUrl)) marks.video = true
    const condFields = [
      'venueType', 'courtCount', 'hasFence', 'hasLight', 'hasCourt', 'hasNet',
      'openMode', 'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime'
    ]
    marks.conditions = condFields.some((key) => {
      if (item[key] === undefined || item[key] === null || item[key] === '') return false
      return norm(item[key]) !== norm(venue[key])
    })
    marks.any = Object.keys(marks).some((key) => key !== 'any' && marks[key])
    return marks
  },

  /** 审核详情场地状况文案 */
  _buildReviewConditionText(item) {
    if (!item) return ''
    const parts = []
    if (item.venueType === 'indoor') {
      parts.push('室内')
    } else if (item.venueType === 'outdoor') {
      const present = []
      if (item.hasLight === 'yes') present.push('灯光有')
      if (item.hasFence === 'yes') present.push('围挡有')
      if (item.hasCourt === 'yes') present.push('地胶有')
      if (item.hasNet === 'yes') present.push('球网有')
      parts.push(present.length ? '室外 · ' + present.join(' · ') : '室外')
    }
    if (Number(item.courtCount) > 0) parts.push('球台 ' + Number(item.courtCount) + ' 张')
    if (item.openTime) parts.push('开放时间：' + item.openTime)
    return parts.join(' · ')
  },

  _refreshReviewList() {
    const all = VENUES.concat(table.allVenues())
    let list = venueInfo
      .pendingSupplements()
      .map((s) => {
        const venue = all.find((v) => v && v.id === s.venueId)
        const rawLat = s.latitude != null && s.latitude !== '' ? s.latitude : (venue && venue.latitude)
        const rawLng = s.longitude != null && s.longitude !== '' ? s.longitude : (venue && venue.longitude)
        const lat = Number(rawLat)
        const lng = Number(rawLng)
        const kind = this._reviewKindOf(s)
        return Object.assign({}, s, {
          city: String((s && s.city) || (venue && venue.city) || '').trim(),
          kind,
          kindText: kind === 'new' ? '新加' : '补充',
          createdAtText: table.formatTime(s.createdAt),
          latitude: isFinite(lat) ? lat : 0,
          longitude: isFinite(lng) ? lng : 0,
          iconPath: venue ? this._markerIcon(venue) : (s.category ? this._markerIcon(s) : ICON.point)
        })
      })
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    // 普通管理员仅显示其授权城市的待审核数据
    if (this.data.isAdmin && !this._adminIsSuper()) {
      const managed = this._adminManagedCities()
      if (managed.length) {
        list = list.filter((item) => managed.indexOf(this._recordCity({ city: item.city })) >= 0)
      }
    }
    this.setData({ reviewList: list })
  },

  /** 是否超级管理员登录 */
  _adminIsSuper() {
    return !!(this.data.isSuperAdmin || wx.getStorageSync(SUPER_ADMIN_KEY))
  },

  onReviewOpen() {
    if (!this._guardAdminCity()) return
    this._refreshReviewList()
    this._openAdminSub(ADMIN_SUB.REVIEW, { reviewFocus: null })
    // 拉取客户端最新上传的待审核数据后再刷新列表
    cloudSync
      .syncAll({ forceFull: true })
      .then(() => {
        if (this.data.adminSub === ADMIN_SUB.REVIEW) this._refreshReviewList()
      })
      .catch(() => {})
  },

  onReviewBack() {
    const hadFocus = !!this.data.reviewFocus
    this._closeAdminSub(null, () => {
      if (hadFocus) this._syncMarkers()
    })
  },

  /** 点击审核列表项：地图定位到该场馆并显示定位 logo，同时打开该条数据详情页 */
  onReviewItemTap(e) {
    const id = e.currentTarget.dataset.id
    const item = (this.data.reviewList || []).find((s) => s && s.id === id)
    if (!item) return
    const media = this._buildReviewMedia(item)
    const kind = this._reviewKindOf(item)
    const marks = this._buildReviewMarks(item)
    const patch = {
      reviewDetail: item,
      reviewDetailKind: kind,
      reviewDetailMarks: marks,
      reviewDetailConditionText: this._buildReviewConditionText(item),
      reviewDetailMedia: media,
      reviewDetailIndex: 0,
      showReviewUserDetail: false,
      reviewUserDetail: null,
      reviewUserLoading: false
    }
    const lat = Number(item.latitude)
    const lng = Number(item.longitude)
    if (isFinite(lat) && isFinite(lng) && (lat || lng)) {
      patch.reviewFocus = {
        id: item.id,
        latitude: lat,
        longitude: lng,
        iconPath: item.iconPath || ICON.point
      }
      this.setData(patch, () => {
        this._focusOnPoint({ latitude: lat, longitude: lng }, DETAIL_SCALE)
      })
    } else {
      this.setData(patch)
      wx.showToast({ title: '未找到该场馆位置', icon: 'none' })
    }
    // 云端媒体（cloud://）转成临时 https 地址，确保轮播区图片 / 视频能正常显示播放
    this._resolveReviewMediaUrls(media).then((resolved) => {
      if (!this.data.reviewDetail || this.data.reviewDetail.id !== item.id) return
      this.setData({ reviewDetailMedia: resolved })
    })
  },

  /** 把审核媒体中的 cloud:// fileID 批量换成可播放的临时 https 地址 */
  _resolveReviewMediaUrls(media) {
    return new Promise((resolve) => {
      const list = Array.isArray(media) ? media : []
      const fileList = []
      list.forEach((m) => {
        if (!m) return
        if (/^cloud:\/\//.test(String(m.url || ''))) fileList.push(m.url)
        if (/^cloud:\/\//.test(String(m.thumb || ''))) fileList.push(m.thumb)
      })
      const uniq = fileList.filter((v, i) => v && fileList.indexOf(v) === i)
      if (!uniq.length || !wx.cloud || typeof wx.cloud.getTempFileURL !== 'function') {
        resolve(list)
        return
      }
      wx.cloud.getTempFileURL({
        fileList: uniq,
        success: (res) => {
          const map = {}
          ;((res && res.fileList) || []).forEach((f) => {
            if (f && f.fileID && f.tempFileURL) map[f.fileID] = f.tempFileURL
          })
          resolve(
            list.map((m) => {
              if (!m) return m
              return Object.assign({}, m, {
                url: map[m.url] || m.url,
                thumb: map[m.thumb] || m.thumb
              })
            })
          )
        },
        fail: () => resolve(list)
      })
    })
  },

  /** 审核数据详情：返回审核列表 */
  onReviewDetailBack() {
    const hadFocus = !!this.data.reviewFocus
    this.setData(
      {
        reviewDetail: null,
        reviewDetailMedia: [],
        reviewDetailIndex: 0,
        showReviewUserDetail: false,
        reviewUserDetail: null,
        reviewFocus: null
      },
      () => {
        if (hadFocus) this._syncMarkers()
      }
    )
  },

  /** 审核详情媒体轮播切换 */
  onReviewDetailSwiperChange(e) {
    const current = Number(e && e.detail && e.detail.current) || 0
    this.setData({ reviewDetailIndex: current })
  },

  /** 审核详情图片点击预览 */
  previewReviewImage(e) {
    const url = e.currentTarget.dataset.url
    if (!url) return
    const urls = (this.data.reviewDetailMedia || [])
      .filter((m) => m && m.type === 'image' && m.url)
      .map((m) => m.url)
    wx.previewImage({ current: url, urls: urls.length ? urls : [url] })
  },

  /** 审核详情语音播放 */
  playReviewVoice() {
    const item = this.data.reviewDetail
    if (!item || !item.voice) return
    try {
      const ctx = wx.createInnerAudioContext()
      ctx.src = item.voice
      const destroy = () => {
        try { ctx.destroy() } catch (e) { /* 忽略 */ }
      }
      ctx.onEnded(destroy)
      ctx.onError(() => {
        if (item.voice && /^cloud:\/\//.test(item.voice)) {
          cloudSync.reportMissingMedia(item.voice)
          wx.showToast({ title: '文件丢失', icon: 'none', duration: 1800 })
        }
        destroy()
      })
      ctx.play()
    } catch (e) { /* 忽略 */ }
  },

  /** 构建审核详情媒体轮播数据：图片在前、视频在后，统一在播放区轮播 */
  _buildReviewMedia(item) {
    const out = []
    const images = Array.isArray(item && item.images) ? item.images : []
    images.forEach((url, i) => {
      if (url) out.push({ key: 'img-' + i, type: 'image', url, thumb: url })
    })
    const rawVideo = item && item.video
    const videoUrl = typeof rawVideo === 'string' ? rawVideo : (rawVideo && rawVideo.url) || ''
    if (videoUrl) {
      const thumb =
        (item && item.videoThumb) ||
        (rawVideo && typeof rawVideo === 'object' && (rawVideo.poster || rawVideo.videoThumb)) ||
        ''
      out.push({ key: 'video', type: 'video', url: videoUrl, thumb })
    }
    return out
  },

  /** 审核详情：点击提供者昵称，打开该用户数据详情页 */
  onReviewUserTap(e) {
    if (!this._guardAdminCity()) return
    const item = this.data.reviewDetail
    const nick = String(
      (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.nick) ||
        (item && item.user) ||
        ''
    ).trim()
    if (!nick) return
    this._openReviewUserDetail(nick)
  },

  /** 打开用户数据详情页（审核详情与用户管理共用同一页面） */
  _openReviewUserDetail(nick) {
    const name = String(nick || '').trim()
    if (!name) return
    const local = this._buildReviewUserDetail(name, null)
    this.setData({
      showReviewUserDetail: true,
      reviewUserDetail: local,
      reviewUserLoading: true,
      reviewUserTab: 'login'
    })
    cloudSync
      .fetchUserDetail(name)
      .then((res) => {
        if (!this.data.showReviewUserDetail) return
        if (!res || !res.ok) {
          this.setData({ reviewUserLoading: false })
          return
        }
        this.setData({
          reviewUserDetail: this._buildReviewUserDetail(name, res),
          reviewUserLoading: false
        })
      })
      .catch(() => {
        if (this.data.showReviewUserDetail) this.setData({ reviewUserLoading: false })
      })
  },

  /** 用户详情页：联系按钮，向该用户发送信息 */
  onUserDetailContact() {
    if (!this._guardAdminCity()) return
    const detail = this.data.reviewUserDetail
    const nick = String((detail && detail.nickname) || '').trim()
    if (!nick) return
    wx.showModal({
      title: '联系 ' + nick,
      editable: true,
      placeholderText: '请输入要发送的信息内容',
      confirmText: '发送',
      success: (res) => {
        if (!res.confirm) return
        this._sendAdminMessage([nick], res.content)
      }
    })
  },

  /** 用户详情页：删除按钮，将该用户从数据库中删除 */
  onUserDetailDelete() {
    if (!this._guardAdminCity()) return
    const detail = this.data.reviewUserDetail
    const nick = String((detail && detail.nickname) || '').trim()
    if (!nick) return
    const profile = this._readProfile() || {}
    if (nick === profile.nickname) {
      wx.showToast({ title: '当前登录用户不可删除', icon: 'none' })
      return
    }
    wx.showModal({
      title: '删除用户',
      content: '将从数据库删除用户「' + nick + '」及其发布内容，不可恢复',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        this._deleteUsersByNames([nick])
      }
    })
  },

  /** 关闭用户数据详情页，返回审核详情或用户管理列表 */
  onReviewUserBack() {
    this.setData({ showReviewUserDetail: false, reviewUserDetail: null, reviewUserLoading: false, reviewUserTab: 'login' })
  },

  /** 用户数据页：切换「登录 / 发布 / 联系 / 提交」历史 tab */
  onReviewUserTab(e) {
    const tab = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.tab) || '')
    if (!tab || tab === this.data.reviewUserTab) return
    this.setData({ reviewUserTab: tab })
  },

  /** 组装用户数据详情：昵称 / 联系方式 / 登录次数 / 发布信息次数 / 对外联系详情 */
  _buildReviewUserDetail(nick, cloud) {
    const name = String(nick || '').trim()
    const localUser = this._readUserList().find((u) => u && String(u.nickname || '').trim() === name) || {}
    const account = (cloud && cloud.account) || {}
    const login = (cloud && cloud.login) || {}
    const sessions = Array.isArray(login.sessions) ? login.sessions.filter((s) => s && s.loginAt) : []
    const loginCount = sessions.length
    const firstSession = sessions.length ? sessions[0] : null
    const lastSession = sessions.length ? sessions[sessions.length - 1] : null
    const firstLoginAt =
      Number(login.firstLoginAt) || (firstSession && Number(firstSession.loginAt)) || 0
    const lastLoginAt = Number(login.lastLoginAt) || (lastSession && Number(lastSession.loginAt)) || 0

    // 发布信息统计：本机/云端同步来的用户发布记录（u- 前缀或 userAdded）
    const all = VENUES.concat(table.allVenues())
    const isMine = (v) => {
      if (!v || !v.id) return false
      if (String(v.id).indexOf('u-') !== 0 && !v.userAdded) return false
      const creator = String(v.creator || '').trim()
      const loginNick = String(v.loginNick || '').trim()
      if (v.category === 'buddy') {
        return creator === name || loginNick === name || String(v.name || '').trim() === name
      }
      return creator === name || loginNick === name
    }
    const mine = all.filter(isMine)
    const freeCount = mine.filter((v) => v.category === 'free').length
    const trainingCount = mine.filter((v) => v.category === 'training').length
    const buddyCount = mine.filter((v) => v.category === 'buddy').length
    const parts = []
    if (buddyCount) parts.push('搭子 ' + buddyCount + ' 条')
    if (freeCount) parts.push('球场 ' + freeCount + ' 条')
    if (trainingCount) parts.push('场馆 ' + trainingCount + ' 条')
    const supplements = venueInfo
      .supplements()
      .filter((s) => s && String(s.user || '').trim() === name)

    // 对外联系详情：该用户作为发送方发出的留言
    const outbound = this._readMsgs()
      .filter((m) => m && String(m.fromNick || '').trim() === name)
      .sort((a, b) => (Number(b.sentAt) || 0) - (Number(a.sentAt) || 0))
      .map((m) => {
        const media = []
        if (Array.isArray(m.images) && m.images.length) media.push('图片 ' + m.images.length + ' 张')
        if (m.video) media.push('视频')
        if (m.voice) media.push('语音')
        return {
          id: m.id,
          toNick: m.toNick || '未知用户',
          sentText: m.sentText || table.formatTime(m.sentAt),
          text: String(m.text || '').trim(),
          mediaText: media.join(' / '),
          hasMedia: media.length > 0
        }
      })

    // 登录历史：按登录文档 sessions 倒序，最近在前
    const loginList = sessions
      .slice()
      .reverse()
      .slice(0, 50)
      .map((s, i) => ({
        key: 'login-' + i,
        loginText: s.loginAt ? table.formatTime(s.loginAt) : '',
        exitText: s.exitAt ? table.formatTime(s.exitAt) : '在线中',
        ip: s.ip || ''
      }))

    // 发布历史：该用户发布的搭子 / 球场 / 场馆记录
    const publishList = mine.map((v) => {
      const isBuddy = v.category === 'buddy'
      const locVenue = v.locId
        ? all.find((x) => x && x.id === v.locId && x.category !== 'buddy')
        : null
      const pubLoc = v.publishLocation || null
      return {
        id: v.id,
        category: v.category,
        isBuddy,
        // 发布地点：登录者发布找搭子信息时的实际位置（POI 地址文本），与约定地点区分
        publishPlace: isBuddy ? String((pubLoc && pubLoc.text) || '').trim() : '',
        // 约定地点（搭子）/ 场地位置（球场、场馆）
        place: isBuddy
          ? (locVenue
              ? locVenue.name + (locVenue.address ? '（' + locVenue.address + '）' : '')
              : v.address || '自定位置')
          : (String(v.name || '').trim() + (v.address ? '（' + v.address + '）' : '')),
        meetText: isBuddy
          ? (v.meetTs ? table.formatTime(v.meetTs) : v.meetAt || '时间未定')
          : '',
        desc: String(v.desc || '').trim(),
        createdAtText: v.createdAtText || (v.createdAt ? table.formatTime(v.createdAt) : '')
      }
    })

    // 提交历史：该用户提交的场馆数据（待审核文件）
    const submitList = supplements.map((s) => ({
      id: s.id,
      venueName: String(s.venueName || s.name || '').trim() || '场馆数据',
      city: String(s.city || '').trim(),
      desc: String(s.desc || '').trim(),
      address: String(s.address || '').trim(),
      createdAtText: s.createdAt ? table.formatTime(s.createdAt) : ''
    }))

    return {
      nickname: name,
      avatar: account.avatar || localUser.avatar || '',
      gender: account.gender || localUser.gender || '',
      intro: account.intro || localUser.intro || '',
      contact: account.contact || localUser.contact || '',
      createdAtText: (account.createdAt || localUser.createdAt)
        ? table.formatTime(account.createdAt || localUser.createdAt)
        : '',
      loginCount,
      firstLoginText: firstLoginAt ? table.formatTime(firstLoginAt) : '',
      lastLoginText: lastLoginAt ? table.formatTime(lastLoginAt) : '',
      lastIp: login.lastIp || (lastSession && lastSession.ip) || '',
      publishCount: mine.length,
      publishBreakdown: parts.join(' / '),
      supplementCount: supplements.length,
      outboundCount: outbound.length,
      outboundMsgs: outbound.slice(0, 50),
      loginList,
      publishList,
      submitList
    }
  },

  /** 审核列表最右侧勾选框：选 √ 直接审核通过 */
  onApproveSupplement(e) {
    const id = e.currentTarget.dataset.id
    const item = venueInfo.supplements().find((s) => s && s.id === id)
    if (!item) return
    if (!this._guardAdminCity(this._recordCity({ city: item.city }))) return
    this._approveInfoSupplement(item)
  },

  /** 审核列表最右侧勾选框：选 × 从待审核数据文件中删除该条上传数据 */
  onRejectSupplement(e) {
    const id = e.currentTarget.dataset.id
    if (!id) return
    const item =
      (this.data.reviewList || []).find((s) => s && s.id === id) ||
      venueInfo.supplements().find((s) => s && s.id === id) ||
      { id }
    this._deleteReviewItem(item)
  },

  /** 审核详情：点「删除」从待审核数据文件中删除该条数据 */
  onReviewDetailDelete() {
    const item = this.data.reviewDetail
    if (!item || !item.id) return
    this._deleteReviewItem(item)
  },

  /** 审核详情：点「通过」审核通过并通知提交者 */
  onReviewDetailApprove() {
    const item = this.data.reviewDetail
    if (!item || !item.id) return
    const live = venueInfo.supplements().find((s) => s && s.id === item.id) || item
    if (!this._guardAdminCity(this._recordCity({ city: live.city || item.city }))) return
    this._approveInfoSupplement(live)
  },

  /** 从待审核数据文件中删除该条数据（本地 + 云端集合），并关闭详情 */
  async _deleteReviewItem(item) {
    const id = item && item.id
    if (!id) return
    if (!this._guardAdminCity(this._recordCity({ city: item.city }))) return
    const hadFocus = !!(this.data.reviewFocus && this.data.reviewFocus.id === id)
    try {
      await cloudSync.deleteSupplement(id)
    } catch (e) { /* 忽略云端删除失败，本地仍移除 */ }
    venueInfo.removeSupplement(id)
    this._refreshReviewList()
    this.setData(
      {
        reviewFocus: null,
        reviewDetail: null,
        reviewDetailMedia: [],
        reviewDetailIndex: 0,
        showReviewUserDetail: false,
        reviewUserDetail: null
      },
      () => {
        if (hadFocus) this._syncMarkers()
      }
    )
    wx.showToast({ title: '已删除', icon: 'none' })
  },

  /** 审核通过后向提交者发送通知留言 */
  _notifySupplementSubmitter(item) {
    const nick = String((item && item.user) || '').trim()
    if (!nick) return
    const noticeId = 'msg-audit-' + item.id
    const msgs = this._readMsgs()
    if (msgs.some((m) => m && m.id === noticeId)) return
    const now = Date.now()
    const venueName = String((item && (item.venueName || item.name)) || '场馆')
    const text = '您提交的' + venueName + ' 已通过，感谢您的支持'
    msgs.push({
      id: noticeId,
      buddyId: '',
      toNick: nick,
      fromNick: '系统通知',
      fromAvatar: '',
      fromIntro: '场馆数据审核',
      text,
      images: [],
      video: '',
      videoThumb: '',
      voice: '',
      voiceDuration: 0,
      sentAt: now,
      sentText: table.formatTime(now),
      expireAt: 0,
      seen: false,
      notice: true,
      cloudSynced: false
    })
    this._saveMsgs(msgs)
  },

  async _approveInfoSupplement(item) {
    if (!this._guardAdminCity(this._recordCity({ city: item && item.city }))) return
    const kind = this._reviewKindOf(item)
    const venue = VENUES.concat(table.allVenues()).find((v) => v.id === item.venueId)
    if (kind === 'new') {
      // 新加数据：审核通过后才写入对应正式数据表
      const category = item.category === 'training' ? 'training' : 'free'
      table.add(category, {
        name: String(item.name || item.venueName || '').trim(),
        price: item.price || '',
        creator: item.loginNick || item.user || '',
        loginNick: item.loginNick || item.user || '',
        desc: String(item.desc || '').trim(),
        address: String(item.address || '').trim(),
        phone: String(item.phone || '').trim(),
        latitude: Number(item.latitude) || 0,
        longitude: Number(item.longitude) || 0,
        city: item.city || '',
        images: (item.images || []).slice(),
        voice: item.voice || '',
        voiceDuration: Number(item.voiceDuration) || 0,
        video: item.video || '',
        videoThumb: item.videoThumb || '',
        venueType: item.venueType || (category === 'training' ? 'indoor' : 'outdoor'),
        courtCount: this._normalizeCourtCount(item.courtCount, 0),
        hasFence: item.hasFence || 'yes',
        hasLight: item.hasLight || 'yes',
        hasCourt: item.hasCourt || 'yes',
        hasNet: item.hasNet || 'yes',
        openMode: item.openMode || '',
        openStart: item.openStart || '',
        openEnd: item.openEnd || '',
        openStart2: item.openStart2 || '',
        openEnd2: item.openEnd2 || '',
        openTime: item.openTime || '',
        venueCode: item.venueCode || ''
      })
    } else {
      const patch = {
        desc: String(item.desc || '').trim(),
        voice: item.voice || '',
        voiceDuration: Number(item.voiceDuration) || 0,
        images: (item.images || []).slice(),
        video: item.video || '',
        videoThumb: item.videoThumb || ''
      }
      // 地址 / 联系方式补充才覆盖对应字段；未补充时保留原值
      if (item.address) patch.address = String(item.address).trim()
      if (item.phone) patch.phone = String(item.phone).trim()
      // 审核通过时把补充表里的场地特征字符串写回正式覆盖
      const venueCode = item.venueCode || (item.venueType ? table.encodeVenueCode(item) : '')
      if (venueCode) {
        const decoded = table.decodeVenueCode(venueCode, Object.assign({}, venue || {}, item))
        if (decoded) Object.assign(patch, decoded, { venueCode })
      }
      if (String(item.venueId).indexOf('u-') === 0 || String(item.venueId).indexOf('imp-') === 0) {
        table.updateById((venue && venue.category) || item.category, item.venueId, patch)
        if (String(item.venueId).indexOf('imp-') === 0) venueInfo.removeDetail(item.venueId)
      } else {
        venueInfo.saveDetail(item.venueId, patch)
      }
    }
    venueInfo.updateSupplement(item.id, {
      status: 'approved',
      approvedAt: Date.now(),
      cloudSynced: false
    })
    // 向提交信息者发送审核通过通知
    this._notifySupplementSubmitter(item)
    cloudSync.markDirty()
    cloudSync.syncAll().catch(() => {})
    this._refreshReviewList()
    this._refreshList()
    const hadFocus = !!(this.data.reviewFocus && this.data.reviewFocus.id === item.id)
    const detailOpen = !!(this.data.reviewDetail && this.data.reviewDetail.id === item.id)
    if (hadFocus || detailOpen) {
      this.setData(
        {
          reviewFocus: null,
          reviewDetail: detailOpen ? null : this.data.reviewDetail,
          reviewDetailMedia: detailOpen ? [] : this.data.reviewDetailMedia,
          reviewDetailIndex: detailOpen ? 0 : this.data.reviewDetailIndex,
          showReviewUserDetail: detailOpen ? false : this.data.showReviewUserDetail,
          reviewUserDetail: detailOpen ? null : this.data.reviewUserDetail
        },
        () => {
          if (hadFocus) this._syncMarkers()
        }
      )
    }
    if (this.data.selected && this.selectedVenue && this.selectedVenue.id === item.venueId) {
      await this.openDetail(venue || this.selectedVenue, true)
    }
    wx.showToast({ title: '审核通过，已通知提交者', icon: 'success' })
  },

  /* ---------------- 搭子留言：发送 / 收件箱（本机多用户模拟收发） ---------------- */

  /** 读取全部留言（含已过期，读取后过滤） */
  _readMsgs() {
    try {
      const list = wx.getStorageSync(MSG_KEY)
      return Array.isArray(list) ? list.filter((m) => m && m.id) : []
    } catch (e) {
      return []
    }
  },

  /** 保存全部留言 */
  _saveMsgs(list) {
    try {
      wx.setStorageSync(MSG_KEY, list)
    } catch (e) {
      /* 忽略存储失败 */
    }
  },

  /** 读取本机已读游标：{ peer: 最后读到的 sentAt } */
  _readMsgRead() {
    try {
      const m = wx.getStorageSync(MSG_READ_KEY)
      return m && typeof m === 'object' ? m : {}
    } catch (e) {
      return {}
    }
  },

  /** 保存本机已读游标 */
  _saveMsgRead(map) {
    try {
      wx.setStorageSync(MSG_READ_KEY, map || {})
    } catch (e) {
      /* 忽略存储失败 */
    }
  },

  /** 判定一条留言对当前用户是否未读：我收到的、且 sentAt 晚于我对该发送者的已读游标 */
  _isMsgUnread(m, nick, read) {
    if (!m) return false
    if (String(m.toNick || '').trim() !== nick) return false
    const from = String(m.fromNick || '').trim()
    if (!from) return false
    return (m.sentAt || 0) > (read[from] || 0)
  },

  /** 清理已读游标：删除当前有效留言里已没有任何「我收到」记录的 peer（体积随联系人数，非留言数） */
  _pruneReadCursors() {
    const profile = this._readProfile() || {}
    const nick = String(profile.nickname || '').trim()
    const read = this._readMsgRead()
    const peers = Object.keys(read)
    if (!peers.length) return
    const now = Date.now()
    const alivePeers = {}
    this._readMsgs().forEach((m) => {
      if (!m) return
      if (String(m.toNick || '').trim() === nick && String(m.fromNick || '').trim()) {
        if (!m.expireAt || m.expireAt > now) alivePeers[m.fromNick] = true
      }
    })
    let changed = false
    peers.forEach((p) => {
      if (!alivePeers[p]) {
        delete read[p]
        changed = true
      }
    })
    if (changed) this._saveMsgRead(read)
  },

  /** 从云端登录文档拉取已读游标并合并到本机（跨端已读状态；游标只增不减，取 max） */
  _syncReadCursorsFromCloud() {
    const profile = this._readProfile()
    const nick = profile && profile.nickname ? String(profile.nickname).trim() : ''
    if (!nick) return
    cloudSync
      .pullMsgRead(nick)
      .then((remote) => {
        if (!remote) return
        const local = this._readMsgRead()
        let changed = false
        Object.keys(remote).forEach((p) => {
          const at = Number(remote[p]) || 0
          if (at > (local[p] || 0)) {
            local[p] = at
            changed = true
          }
        })
        if (changed) {
          this._saveMsgRead(local)
          this._refreshChatSessions()
        }
      })
      .catch(() => {})
  },

  /** 读取本机会话偏好标记（置顶 / 隐藏）：{ peer: true } */
  _readChatFlag(key) {
    try {
      const m = wx.getStorageSync(key)
      return m && typeof m === 'object' ? m : {}
    } catch (e) {
      return {}
    }
  },

  /** 保存本机会话偏好标记 */
  _saveChatFlag(key, map) {
    try {
      wx.setStorageSync(key, map || {})
    } catch (e) {
      /* 忽略存储失败 */
    }
  },

  /** 在线状态文案：在线 / 上次在线 xx（相对时间） */
  _presenceText(p) {
    if (!p) return ''
    if (p.online) return '在线'
    const at = Number(p.lastActiveAt) || 0
    if (!at) return ''
    const diff = Date.now() - at
    if (diff < 60 * 1000) return '上次在线 刚刚'
    if (diff < 3600 * 1000) return '上次在线 ' + Math.floor(diff / 60000) + ' 分钟前'
    if (diff < 24 * 3600 * 1000) return '上次在线 ' + Math.floor(diff / 3600000) + ' 小时前'
    const d = new Date(at)
    const pad = (n) => (n < 10 ? '0' + n : '' + n)
    return '上次在线 ' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
  },

  /* ---------------- 会话列表：批量拉取在线状态 ---------------- */

  /** 防抖批量拉取会话列表中所有对方的在线状态，回填每个会话的 online / presenceText */
  _scheduleSessionsPresence() {
    if (this._presenceTimer) return
    this._presenceTimer = setTimeout(() => {
      this._presenceTimer = null
      this._refreshSessionsPresence()
    }, 250)
  },

  _refreshSessionsPresence() {
    const peers = (this.data.chatSessions || []).map((s) => s.peer).filter(Boolean)
    if (!peers.length) return
    cloudSync
      .pullPeerPresences(peers)
      .then((map) => {
        const cache = this._presenceCache || (this._presenceCache = {})
        Object.keys(map || {}).forEach((p) => { cache[p] = map[p] || null })
        // 会话列表可能已变化：只按当前列表打补丁
        const patched = (this.data.chatSessions || []).map((s) => {
          const p = cache[s.peer] || null
          return Object.assign({}, s, {
            online: !!(p && p.online),
            presenceText: p ? this._presenceText(p) : ''
          })
        })
        this.setData({ chatSessions: patched })
      })
      .catch(() => {})
  },

  /* ---------------- 会话列表：点击头像弹出菜单 ---------------- */

  /** 点击会话列表头像：弹出会话操作菜单（标为未读 / 置顶 / 不显示 / 删除），菜单左下角锚定在所选头像中心 */
  onSessionPeerMenu(e) {
    const peer = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.peer) || '').trim()
    if (!peer) return
    const index = Number((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.index) || 0)
    // 触点（视口坐标）：头像节点查不到时兜底锚点
    const touch = (e && e.changedTouches && e.changedTouches[0]) || null
    const open = (x, y) => {
      this.setData(
        {
          showPeerMenu: true,
          peerMenuPeer: peer,
          chatPinned: !!this._readChatFlag(CHAT_PIN_KEY)[peer],
          peerMenuX: x,
          peerMenuY: y
        },
        () => this._clampPeerMenu()
      )
    }
    wx.createSelectorQuery()
      .select('#session-avatar-' + index)
      .boundingClientRect()
      .exec((res) => {
        const rect = res && res[0]
        if (rect) {
          open(rect.left + rect.width / 2, rect.top + rect.height / 2)
        } else if (touch) {
          open(touch.clientX, touch.clientY)
        } else {
          open(24, 120)
        }
      })
  },

  /** 菜单越界修正：保持左下角锚点的前提下整体收进屏幕（顶部放不下时下移，右缘超出时左移） */
  _clampPeerMenu() {
    wx.createSelectorQuery()
      .select('.peer-menu')
      .boundingClientRect()
      .exec((res) => {
        const rect = res && res[0]
        if (!rect) return
        const info = wx.getSystemInfoSync()
        const margin = 8
        let dx = 0
        let dy = 0
        if (rect.top < margin) {
          dy = margin - rect.top
        } else if (rect.bottom > info.windowHeight - margin) {
          dy = info.windowHeight - margin - rect.bottom
        }
        if (rect.right > info.windowWidth - margin) {
          dx = info.windowWidth - margin - rect.right
        }
        if (rect.left + dx < margin) dx = margin - rect.left
        if (dx || dy) {
          this.setData({
            peerMenuX: this.data.peerMenuX + dx,
            peerMenuY: this.data.peerMenuY + dy
          })
        }
      })
  },

  closePeerMenu() {
    this.setData({ showPeerMenu: false })
  },

  /** 阻止弹层内容点击冒泡到遮罩关闭菜单 */
  noop() {},

  /** 标为未读：清掉该会话的已读游标（本地清除 + 云端置 0），角标重新计数 */
  onPeerMenuMarkUnread() {
    const peer = this.data.peerMenuPeer
    this.closePeerMenu()
    if (!peer) return
    const profile = this._readProfile() || {}
    const nick = String(profile.nickname || '').trim()
    const read = this._readMsgRead()
    if (read[peer] === undefined) return
    delete read[peer]
    this._saveMsgRead(read)
    if (nick) cloudSync.resetMsgReadCursor(nick, peer).catch(() => {})
    this._refreshChatSessions()
  },

  /** 置顶 / 取消置顶该聊天（本机偏好，置顶会话排在列表最前） */
  onPeerMenuPin() {
    const peer = this.data.peerMenuPeer
    this.closePeerMenu()
    if (!peer) return
    const pinned = this._readChatFlag(CHAT_PIN_KEY)
    if (pinned[peer]) delete pinned[peer]
    else pinned[peer] = true
    this._saveChatFlag(CHAT_PIN_KEY, pinned)
    this.setData({ chatPinned: !!pinned[peer] })
    this._refreshChatSessions()
  },

  /** 不显示该聊天：会话从列表隐藏；对方来新消息（产生未读）时自动恢复显示 */
  onPeerMenuHide() {
    const peer = this.data.peerMenuPeer
    this.closePeerMenu()
    if (!peer) return
    const hidden = this._readChatFlag(CHAT_HIDE_KEY)
    hidden[peer] = true
    this._saveChatFlag(CHAT_HIDE_KEY, hidden)
    this._refreshChatSessions()
  },

  /** 删除该聊天：确认后清除与该联系人的全部留言（本地 + 云端标记无效）与偏好标记 */
  onPeerMenuDelete() {
    const peer = this.data.peerMenuPeer
    this.closePeerMenu()
    if (!peer) return
    wx.showModal({
      title: '删除该聊天',
      content: '将删除与「' + peer + '」的全部聊天记录，且不可恢复',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        this._deleteMsgsByPeer(peer)
        this._refreshChatSessions()
      }
    })
  },

  /** 删除与指定联系人的全部留言（本地移除 + 云端标记无效），并清掉该会话的游标与偏好标记 */
  _deleteMsgsByPeer(peer) {
    if (!peer) return
    const profile = this._readProfile() || {}
    const nick = String(profile.nickname || '').trim()
    const all = this._readMsgs()
    const removedIds = {}
    const kept = all.filter((m) => {
      const from = String(m.fromNick || '').trim()
      const to = String(m.toNick || '').trim()
      const hit = (from === peer && to === nick) || (from === nick && to === peer)
      if (hit && m.id) removedIds[m.id] = true
      return !hit
    })
    this._saveMsgs(kept)
    // 已读游标：本地清除 + 云端置 0
    const read = this._readMsgRead()
    if (read[peer] !== undefined) {
      delete read[peer]
      this._saveMsgRead(read)
    }
    if (nick) cloudSync.resetMsgReadCursor(nick, peer).catch(() => {})
    // 置顶 / 隐藏标记一并清理
    const pinned = this._readChatFlag(CHAT_PIN_KEY)
    if (pinned[peer]) {
      delete pinned[peer]
      this._saveChatFlag(CHAT_PIN_KEY, pinned)
    }
    const hidden = this._readChatFlag(CHAT_HIDE_KEY)
    if (hidden[peer]) {
      delete hidden[peer]
      this._saveChatFlag(CHAT_HIDE_KEY, hidden)
    }
    // 云端标记无效（同 _purgeMsgs / _deleteMsgsByBuddy 的既有机制）
    Object.keys(removedIds).forEach((id) => cloudSync.markMsgInvalid(id))
    cloudSync.syncAll().catch(() => {})
  },

  /** 清除已过期留言（有效期与搭子信息一致）；云端同步标记为无效（历史数据保留） */
  _purgeMsgs() {
    const now = Date.now()
    const removed = this._readMsgs().filter((m) => m.expireAt && m.expireAt <= now)
    if (!removed.length) return
    this._saveMsgs(this._readMsgs().filter((m) => !m.expireAt || m.expireAt > now))
    this._pruneReadCursors()
    removed.forEach((m) => {
      if (m.id) cloudSync.markMsgInvalid(m.id)
    })
    cloudSync.syncAll().catch(() => {})
  },

  /** 删除搭子记录时级联处理关联留言（本地移除；云端标记无效，历史数据仅管理员可处理） */
  _deleteMsgsByBuddy(buddyId) {
    if (!buddyId) return
    const removed = this._readMsgs().filter((m) => m.buddyId === buddyId)
    const kept = this._readMsgs().filter((m) => m.buddyId !== buddyId)
    this._saveMsgs(kept)
    this._pruneReadCursors()
    // 云端：全部入待归档队列，失败的（权限 / 网络）留在队列下次重试
    removed.forEach((m) => {
      cloudSync.markMsgInvalid(m.id)
    })
    cloudSync.syncAll().catch(() => {})
  },

  /* ---------------- 静态搭子自动回复：发送信息 1 分钟后弹出聊天信息对话框并标注搭子过期 ---------------- */

  _readStaticReplies() {
    try {
      const list = wx.getStorageSync(STATIC_REPLY_PENDING_KEY)
      return Array.isArray(list) ? list.filter((r) => r && r.buddyId && r.dueAt) : []
    } catch (e) {
      return []
    }
  },

  _saveStaticReplies(list) {
    try {
      wx.setStorageSync(STATIC_REPLY_PENDING_KEY, list)
    } catch (e) {
      /* 忽略存储失败 */
    }
  },

  /** 预约自动回复：写入待触发队列并启动定时器（同一搭子重复发送则重新计时） */
  _scheduleStaticReply(buddy) {
    if (!buddy || !buddy.id) return
    const profile = this._readProfile() || {}
    const toNick = String(profile.nickname || '').trim() || '游客'
    const text = STATIC_REPLY_TEXTS[Math.floor(Math.random() * STATIC_REPLY_TEXTS.length)]
    const entry = {
      buddyId: buddy.id,
      buddyName: buddy.name || '搭子',
      buddyAvatar: (buddy.buddyInfo && buddy.buddyInfo.avatar) || buddy.avatar || '',
      buddyIntro: (buddy.buddyInfo && buddy.buddyInfo.intro) || buddy.subtitle || '',
      toNick,
      text,
      dueAt: Date.now() + STATIC_REPLY_DELAY
    }
    const list = this._readStaticReplies().filter((r) => r.buddyId !== buddy.id)
    list.push(entry)
    this._saveStaticReplies(list)
    this._armStaticReplyTimer(entry)
  },

  _armAllStaticReplies() {
    if (!this._staticReplyTimers) this._staticReplyTimers = {}
    this._readStaticReplies().forEach((entry) => this._armStaticReplyTimer(entry))
  },

  _armStaticReplyTimer(entry) {
    if (!entry || !entry.buddyId) return
    if (!this._staticReplyTimers) this._staticReplyTimers = {}
    const old = this._staticReplyTimers[entry.buddyId]
    if (old) clearTimeout(old)
    const delay = Math.max(0, Number(entry.dueAt) - Date.now())
    this._staticReplyTimers[entry.buddyId] = setTimeout(() => {
      delete this._staticReplyTimers[entry.buddyId]
      this._fireStaticReply(entry.buddyId)
    }, delay)
  },

  _clearStaticReplyTimers() {
    const timers = this._staticReplyTimers || {}
    Object.keys(timers).forEach((k) => clearTimeout(timers[k]))
    this._staticReplyTimers = {}
  },

  /** 到点触发：写入一条搭子发来的信息 → 标注该条搭子信息过期 → 自动弹出「收到的信息」聊天对话框 */
  _fireStaticReply(buddyId) {
    const list = this._readStaticReplies()
    const entry = list.find((r) => r.buddyId === buddyId)
    if (!entry) return
    this._saveStaticReplies(list.filter((r) => r.buddyId !== buddyId))
    // 搭子已被隐藏 / 已标注过期 → 不再回复
    if (this._venueHidden()[buddyId]) return
    if (this._venueExpired()[buddyId]) return
    const now = Date.now()
    const reply = {
      id: 'msg-reply-' + now,
      buddyId: entry.buddyId,
      toNick: entry.toNick,
      fromNick: entry.buddyName,
      fromAvatar: entry.buddyAvatar,
      fromIntro: entry.buddyIntro,
      text: entry.text,
      images: [],
      video: '',
      videoThumb: '',
      voice: '',
      voiceDuration: 0,
      sentAt: now,
      sentText: table.formatTime(now),
      // 自动回复不受搭子过期影响，避免刚弹出就被清理
      expireAt: 0,
      seen: false
    }
    const msgs = this._readMsgs()
    msgs.push(reply)
    this._saveMsgs(msgs)
    // 该条搭子信息标注过期：详情 / 列表 / 地图同步刷新
    this._markBuddyExpired(entry.buddyId)
    const sel = this.data.selected
    if (sel && sel.id === entry.buddyId && sel.buddyInfo) {
      this.setData({
        'selected.expireAt': now,
        'selected.buddyInfo.expireAt': table.formatTime(now)
      })
    }
    this._refreshList()
    // 封面阶段不弹面板：留言保持未读，进入主界面后由 _checkInbox 弹出
    if (this._splashHidden) this._checkInbox()
  },

  /** 检查收件箱：当前登录用户有未读且未过期的留言 → 弹出信息提示条；联系信息列表打开时只刷新未读 */
  _checkInbox() {
    const profile = this._readProfile()
    const nick = profile && profile.nickname ? String(profile.nickname).trim() : ''
    if (!nick) return
    const now = Date.now()
    const all = this._readMsgs()
    // 同步顶部「联系信息」未读数角标
    const badge = this._buildChatSessions().total
    if (badge !== this.data.chatTotalUnread) this.setData({ chatTotalUnread: badge })
    // 联系信息列表 / 会话页打开时：只更新会话列表，不抢占提示条
    if (this.data.showChatList || this.data.showChatRoom) {
      this._refreshChatSessions()
      return
    }
    // fresh：尚未弹过提示条（popped）且未读（游标之后）的消息；弹出只标记 popped，保持未读供会话列表红点提醒
    const read = this._readMsgRead()
    const fresh = all.filter(
      (m) => this._isMsgUnread(m, nick, read) && !m.popped && (!m.expireAt || m.expireAt > now)
    )
    if (!fresh.length) return
    this._saveMsgs(
      all.map((m) => (fresh.some((f) => f.id === m.id) ? Object.assign({}, m, { popped: true }) : m))
    )
    // 对话框已打开时直接追加到会话；否则先弹出「昵称 + 回复内容」提示条，点击提示条再打开对话框
    const keepOpen = !!this.data.showInbox
    const prev = Array.isArray(this.data.inboxMsgs) ? this.data.inboxMsgs : []
    const merged =
      keepOpen || this.data.inboxPopup
        ? prev.concat(fresh.filter((m) => !prev.some((p) => p.id === m.id)))
        : fresh
    const patch = {
      inboxMsgs: merged,
      inboxPopup: keepOpen ? null : fresh[fresh.length - 1],
      chatTotalUnread: this._buildChatSessions().total
    }
    if (!keepOpen) patch.showInbox = false
    this.setData(patch)
  },

  /** 点击新信息提示条：打开联系信息会话列表 */
  openInboxFromPopup() {
    this._openChatList({ quiet: true, popup: false })
  },

  /* ---------------- 联系信息（微信风格）：会话列表 + 聊天详情 ---------------- */

  /** 会话对象摘要：文字优先，其次按媒体类型简写 */
  _chatBrief(m) {
    if (!m) return ''
    if (m.text) return m.text
    if (m.voice) return '[语音]'
    if (m.video) return '[视频]'
    if (m.images && m.images.length) return '[图片]'
    return '[消息]'
  },

  /** 由留言构建会话列表：按对方昵称分组，取每人最后一条，统计未读；支持置顶 / 隐藏偏好 */
  _buildChatSessions() {
    const profile = this._readProfile() || {}
    const nick = String(profile.nickname || '').trim()
    const now = Date.now()
    const read = this._readMsgRead()
    const pinned = this._readChatFlag(CHAT_PIN_KEY)
    const hidden = this._readChatFlag(CHAT_HIDE_KEY)
    const all = this._readMsgs().filter((m) => !m.expireAt || m.expireAt > now)
    const map = {}
    all.forEach((m) => {
      const from = String(m.fromNick || '').trim()
      const to = String(m.toNick || '').trim()
      // 与我相关的留言才构成会话
      let peer = ''
      if (from === nick && to) peer = to
      else if (to === nick && from) peer = from
      if (!peer) return
      const mine = from === nick
      const s = map[peer] || (map[peer] = {
        peer,
        avatar: '',
        intro: '',
        lastText: '',
        lastTime: '',
        lastAt: 0,
        mine: false,
        unread: 0
      })
      if (!mine && m.fromAvatar && !s.avatar) s.avatar = m.fromAvatar
      if (!mine && m.fromIntro && !s.intro) s.intro = m.fromIntro
      if (!mine && (m.sentAt || 0) > (read[peer] || 0)) s.unread++
      const at = m.sentAt || 0
      if (at >= s.lastAt) {
        s.lastAt = at
        s.lastText = this._chatBrief(m)
        s.lastTime = m.sentText || ''
        s.mine = mine
      }
    })
    const presenceCache = this._presenceCache || {}
    const sessions = Object.keys(map)
      .map((k) => {
        const s = map[k]
        const p = presenceCache[s.peer] || null
        return Object.assign({}, s, {
          online: !!(p && p.online),
          presenceText: p ? this._presenceText(p) : ''
        })
      })
      // 「不显示该聊天」：无未读才隐藏；对方来新消息（产生未读）时自动恢复显示
      .filter((s) => !hidden[s.peer] || s.unread > 0)
      // 置顶会话排最前，其余按最后消息时间倒序
      .sort((a, b) => ((pinned[b.peer] ? 1 : 0) - (pinned[a.peer] ? 1 : 0)) || (b.lastAt - a.lastAt))
    const total = sessions.reduce((n, s) => n + (s.unread || 0), 0)
    return { sessions, total }
  },

  /** 刷新会话列表（含未读总数） */
  _refreshChatSessions() {
    const { sessions, total } = this._buildChatSessions()
    this.setData({ chatSessions: sessions, chatTotalUnread: total })
    if (this.data.chatSearchText) this._buildChatSearchResults()
    this._scheduleSessionsPresence()
  },

  /** 搜索昵称：已联系人 + 全部搭子（含未联系），各自按昵称排序 */
  _buildChatSearchResults() {
    const kw = String(this.data.chatSearchText || '').trim().toLowerCase()
    if (!kw) {
      this.setData({ chatSearchContact: [], chatSearchNew: [] })
      return
    }
    const profile = this._readProfile() || {}
    const myNick = String(profile.nickname || '').trim()
    const match = (name) => String(name || '').toLowerCase().indexOf(kw) >= 0
    const byName = (a, b) => String(a.peer).localeCompare(String(b.peer), 'zh-CN')

    // 已联系：来自会话列表
    const contacted = {}
    ;(this.data.chatSessions || []).forEach((s) => {
      const peer = String(s.peer || '').trim()
      if (peer && peer !== myNick) contacted[peer] = s
    })
    const contact = Object.keys(contacted)
      .filter(match)
      .map((peer) => Object.assign({}, contacted[peer], { contact: true }))
      .sort(byName)

    // 全部搭子昵称（含未联系过）：搭子表的 name 字段，按昵称去重
    const buddyMap = {}
    let rows = []
    try {
      rows = table.rows('buddy') || []
    } catch (e) {
      rows = []
    }
    rows.forEach((r) => {
      const name = String((r && r.name) || '').trim()
      if (!name || name === myNick) return
      if (!buddyMap[name]) {
        buddyMap[name] = {
          peer: name,
          avatar: String(r.avatar || ''),
          intro: String(r.desc || ''),
          contact: false,
          unread: 0,
          lastText: '',
          lastTime: ''
        }
      }
    })
    const fresh = Object.keys(buddyMap)
      .filter((name) => match(name) && !contacted[name])
      .map((name) => buddyMap[name])
      .sort(byName)

    this.setData({ chatSearchContact: contact, chatSearchNew: fresh })
  },

  /** 搜索框输入 */
  onChatSearchInput(e) {
    const text = String((e && e.detail && e.detail.value) || '')
    this.setData({ chatSearchText: text }, () => this._buildChatSearchResults())
  },

  /** 清空搜索，恢复会话列表 */
  clearChatSearch() {
    this.setData({ chatSearchText: '', chatSearchContact: [], chatSearchNew: [] })
  },

  /** 打开联系信息会话列表 */
  _openChatList(opts) {
    const o = opts || {}
    this.setData(
      {
        showChatList: true,
        showChatRoom: false,
        showInbox: false,
        inboxPopup: null,
        showMsgPanel: false,
        detailDimmed: false,
        chatPlusOpen: false,
        chatEmojiOpen: false,
        chatSearchText: '',
        chatSearchContact: [],
        chatSearchNew: []
      },
      () => this._refreshChatSessions()
    )
  },

  /** 关闭联系信息（回到地图） */
  closeChatList() {
    this.setData({
      showChatList: false,
      showChatRoom: false,
      chatPlusOpen: false,
      chatEmojiOpen: false,
      inboxPopup: null,
      chatSearchText: '',
      chatSearchContact: [],
      chatSearchNew: []
    })
  },

  /** 点击会话行 / 头像：打开与对方的聊天详情页，并将该会话标为已读 */
  openChatRoom(e) {
    const peer = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.peer) || '').trim()
    if (!peer) return
    const profile = this._readProfile() || {}
    const nick = String(profile.nickname || '').trim()
    const now = Date.now()
    const all = this._readMsgs()
    // 会话摘要里的对方头像；未联系过的搭子从搜索结果里取头像
    const sess = (this.data.chatSessions || []).find((s) => s.peer === peer)
    const hit = (this.data.chatSearchContact || [])
      .concat(this.data.chatSearchNew || [])
      .find((s) => s.peer === peer)
    const peerAvatar = (sess && sess.avatar) || (hit && hit.avatar) || ''
    // 该会话全部留言（未过期），按时间升序
    const rel = all
      .filter((m) => {
        const from = String(m.fromNick || '').trim()
        const to = String(m.toNick || '').trim()
        return (
          ((from === nick && to === peer) || (from === peer && to === nick)) &&
          (!m.expireAt || m.expireAt > now)
        )
      })
      .sort((a, b) => (a.sentAt || 0) - (b.sentAt || 0))
      .map((m) => {
        const mine = String(m.fromNick || '').trim() === nick
        return Object.assign({}, m, {
          mine,
          avatar: mine ? profile.avatar || '' : m.fromAvatar || peerAvatar,
          timeText: m.sentText || '',
          readState: mine ? 'sent' : ''
        })
      })
    // 标记该会话为已读：把对该 peer 的已读游标推进到「本会话最新一条来信的 sentAt」。
    // 游标只增不减，写进用户自己的登录文档（用户是创建者，有写权限），换端后拉回即可保持已读。
    const read = this._readMsgRead()
    const latestAt = rel.reduce((max, m) => (!m.mine && (m.sentAt || 0) > max ? m.sentAt || 0 : max), 0)
    if (latestAt > (read[peer] || 0)) {
      read[peer] = latestAt
      this._saveMsgRead(read)
      cloudSync.pushMsgReadCursor(nick, peer, latestAt).catch(() => {})
    }
    this.setData(
      {
        showChatRoom: true,
        chatPeer: peer,
        chatMsgs: rel,
        chatText: '',
        chatImages: [],
        chatVideo: '',
        chatVideoThumb: '',
        chatVoice: '',
        chatVoiceDuration: 0,
        chatPlusOpen: false,
        chatEmojiOpen: false
      },
      () => {
        this._refreshChatSessions()
        this._chatScrollBottom()
      }
    )
    // 发件方视角：拉取对方读到我发消息的游标，刷新「已读 / 未读」展示
    this._refreshPeerReadState(peer, nick)
  },

  /** 拉取对方对我发消息的已读游标，刷新本聊天室「已读 / 未读」展示（发件方视角） */
  _refreshPeerReadState(peer, nick) {
    if (!peer || !nick) return
    cloudSync
      .pullMsgRead(peer)
      .then((peerRead) => {
        // 会话已关闭或已切换到别的对象：丢弃过期结果
        if (!this.data.showChatRoom || this.data.chatPeer !== peer) return
        const at = peerRead ? Number(peerRead[nick]) || 0 : 0
        const patched = (this.data.chatMsgs || []).map((m) =>
          m.mine ? Object.assign({}, m, { readState: (m.sentAt || 0) <= at ? 'read' : 'sent' }) : m
        )
        this.setData({ chatMsgs: patched })
      })
      .catch(() => {})
  },

  /** 聊天页滚到最新一条 */
  _chatScrollBottom() {
    const msgs = this.data.chatMsgs || []
    if (!msgs.length) return
    this.setData({ chatScrollTo: 'chatmsg-' + (msgs.length - 1) })
  },

  /** 聊天页返回会话列表 */
  closeChatRoom() {
    this.setData({ showChatRoom: false, chatPlusOpen: false, chatEmojiOpen: false })
  },

  /** 聊天页输入 */
  onChatInput(e) {
    this.setData({ chatText: e.detail.value })
  },

  /** 聊天页：+ 号展开 / 收起附件菜单 */
  toggleChatPlus() {
    this.setData({ chatPlusOpen: !this.data.chatPlusOpen, chatEmojiOpen: false })
  },

  /** 聊天页：表情面板展开 / 收起 */
  toggleChatEmoji() {
    this.setData({ chatEmojiOpen: !this.data.chatEmojiOpen, chatPlusOpen: false })
  },

  /** 聊天页：点选表情追加到输入 */
  onChatEmoji(e) {
    const ch = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.ch) || '')
    if (!ch) return
    this.setData({ chatText: (this.data.chatText || '') + ch })
  },

  /** 聊天页：选择图片 / 视频（复用已持久化的附件逻辑） */
  chatChooseMedia() {
    const hasVideo = !!this.data.chatVideo
    const rest = 6 - (this.data.chatImages || []).length
    if (rest <= 0 && hasVideo) {
      wx.showToast({ title: '照片最多 6 张，可先删除再上传', icon: 'none' })
      return
    }
    wx.chooseMedia({
      count: Math.max(rest, hasVideo ? 0 : 1),
      mediaType: ['mix'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      maxDuration: 30,
      success: (res) => {
        const MAX_IMG = 40 * 1024 * 1024
        const MAX_VIDEO = 40 * 1024 * 1024
        const files = res.tempFiles || []
        const ok = files.filter((f) => {
          if (!f) return false
          const isVideo = f.duration != null || !!f.thumbTempFilePath
          if (isVideo) return Number(f.duration) <= 30 && (!f.size || f.size <= MAX_VIDEO)
          return !f.size || f.size <= MAX_IMG
        })
        if (!ok.length) return
        const images = (this.data.chatImages || []).slice()
        const patch = { chatPlusOpen: false }
        ok.forEach((f, i) => {
          const isVideo = f.duration != null || !!f.thumbTempFilePath
          if (isVideo) {
            patch.chatVideo = this._persistImage(f.tempFilePath, 'cv' + i)
            patch.chatVideoThumb = f.thumbTempFilePath
              ? this._persistImage(f.thumbTempFilePath, 'cvt' + i)
              : ''
          } else if (images.length < 6) {
            images.push(this._persistImage(f.tempFilePath, 'ci' + images.length))
          }
        })
        patch.chatImages = images
        this.setData(patch)
      }
    })
  },

  /** 聊天页：删除待发视频 */
  chatRemoveVideo() {
    this.setData({ chatVideo: '', chatVideoThumb: '' })
  },

  /** 聊天页：删除待发语音 */
  chatRemoveVoice() {
    this.setData({ chatVoice: '', chatVoiceDuration: 0 })
  },

  /** 聊天页：单击语音按钮 → 有语音则播放，否则提示长按 */
  onChatVoiceBtnTap() {
    if (this.data.recording) return
    if (this.data.chatVoice) {
      const audio = this._audio()
      audio.stop()
      audio.loop = false
      audio.src = this.data.chatVoice
      audio.play()
      return
    }
    wx.showToast({ title: '长按录音', icon: 'none' })
  },

  /** 聊天页：长按开始录音 */
  chatStartVoice() {
    if (this.data.recording) return
    if (this.data.chatVoice) this.setData({ chatVoice: '', chatVoiceDuration: 0 })
    this._recTarget = 'chat'
    this._recorder().start({ duration: 60000, format: 'mp3', sampleRate: 16000, numberOfChannels: 1 })
    this.setData({ recording: true })
  },

  /** 聊天页：松开结束录音 */
  chatStopVoice() {
    if (!this.data.recording || this._recTarget !== 'chat') return
    this._recorder().stop()
  },

  /** 聊天页：播放会话中的语音 */
  playChatVoice(e) {
    const url = e.currentTarget.dataset.url
    if (!url) return
    const audio = this._audio()
    audio.stop()
    audio.loop = false
    audio.src = url
    audio.play()
  },

  /** 聊天页：预览会话中的视频 */
  previewChatVideo(e) {
    const url = e.currentTarget.dataset.url
    if (!url) return
    if (wx.previewMedia) {
      wx.previewMedia({ sources: [{ url, type: 'video' }] })
      return
    }
    wx.showToast({ title: '当前版本不支持预览', icon: 'none' })
  },

  /* ---------------- 消息气泡：点击弹出「复制 / 删除」菜单 ---------------- */

  /** 点击消息气泡（或长按媒体）：弹出复制 / 删除菜单 */
  onMsgBubbleTap(e) {
    const id = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '')
    if (!id) return
    const msg = (this.data.chatMsgs || []).find((m) => m.id === id)
    if (!msg) return
    this.setData({
      showMsgMenu: true,
      msgMenuId: id,
      msgMenuCanCopy: !!msg.text
    })
  },

  closeMsgMenu() {
    this.setData({ showMsgMenu: false })
  },

  /** 复制：仅文本消息支持，复制到剪贴板 */
  onMsgMenuCopy() {
    const id = this.data.msgMenuId
    const msg = (this.data.chatMsgs || []).find((m) => m.id === id)
    const text = msg && msg.text ? String(msg.text) : ''
    this.closeMsgMenu()
    if (!text) return
    wx.setClipboardData({
      data: text,
      success: () => wx.showToast({ title: '已复制', icon: 'none' })
    })
  },

  /** 删除：确认后删除单条消息（本地移除 + 云端标记无效） */
  onMsgMenuDelete() {
    const id = this.data.msgMenuId
    this.closeMsgMenu()
    if (!id) return
    wx.showModal({
      title: '删除消息',
      content: '删除后不可恢复',
      confirmText: '删除',
      confirmColor: '#dc2626',
      success: (res) => {
        if (!res.confirm) return
        this._deleteMsgById(id)
        this.setData({ chatMsgs: (this.data.chatMsgs || []).filter((m) => m.id !== id) })
        this._refreshChatSessions()
      }
    })
  },

  /** 删除单条留言：本地移除 + 云端标记无效 */
  _deleteMsgById(id) {
    if (!id) return
    const kept = this._readMsgs().filter((m) => m && m.id !== id)
    this._saveMsgs(kept)
    cloudSync.markMsgInvalid(id)
    cloudSync.syncAll().catch(() => {})
  },

  /** 聊天页：发送信息给对方 */
  chatSend() {
    const text = String(this.data.chatText || '').trim()
    const hasMedia =
      (this.data.chatImages || []).length || this.data.chatVideo || this.data.chatVoice
    if (!text && !hasMedia) {
      wx.showToast({ title: '请输入信息或附加媒体', icon: 'none' })
      return
    }
    const peer = String(this.data.chatPeer || '').trim()
    if (!peer) return
    const profile = this._readProfile() || {}
    const now = Date.now()
    const msg = {
      id: 'msg-' + now + '-chat',
      buddyId: '',
      toNick: peer,
      fromNick: String(profile.nickname || '').trim() || '游客',
      fromAvatar: profile.avatar || '',
      fromIntro: profile.intro || '',
      text,
      images: (this.data.chatImages || []).slice(),
      video: this.data.chatVideo || '',
      videoThumb: this.data.chatVideoThumb || '',
      voice: this.data.chatVoice || '',
      voiceDuration: this.data.chatVoiceDuration || 0,
      sentAt: now,
      sentText: table.formatTime(now),
      // 会话信息不跟随搭子过期，避免刚发出即失效
      expireAt: 0,
      seen: true,
      popped: true
    }
    const list = this._readMsgs()
    list.push(msg)
    this._saveMsgs(list)
    const mineMsg = Object.assign({}, msg, { mine: true, avatar: profile.avatar || '', timeText: msg.sentText, readState: 'sent' })
    this.setData(
      {
        chatMsgs: (this.data.chatMsgs || []).concat([mineMsg]),
        chatText: '',
        chatImages: [],
        chatVideo: '',
        chatVideoThumb: '',
        chatVoice: '',
        chatVoiceDuration: 0,
        chatPlusOpen: false,
        chatEmojiOpen: false
      },
      () => {
        this._chatScrollBottom()
        this._refreshChatSessions()
      }
    )
    cloudSync.syncAll().catch(() => {})
  },

  /** 聊天信息对话框底部右侧「回复」：打开发送信息面板，回复最后一条信息的发送者 */
  onInboxReply() {
    const msgs = this.data.inboxMsgs || []
    if (!msgs.length) return
    const last = msgs[msgs.length - 1]
    const fromNick = String(last.fromNick || '').trim()
    if (!fromNick) return
    this.setData({
      showInbox: false,
      showMsgPanel: true,
      detailDimmed: false,
      msgTarget: fromNick,
      msgText: '',
      msgVoice: '',
      msgVoiceDuration: 0,
      msgImages: [],
      msgVideo: '',
      msgVideoThumb: ''
    })
    this._msgBuddyId = last.buddyId || ''
    // 回复自动信息不跟随搭子过期时间，避免刚发出就被清理
    this._msgExpireAt = 0
  },

  /** 关闭收到的信息面板 */
  closeInbox() {
    this.setData({ showInbox: false, inboxMsgs: [] })
  },

  /** 收件箱图片预览 */
  previewMsgImage(e) {
    const url = e.currentTarget.dataset.url
    if (url) wx.previewImage({ current: url, urls: [url] })
  },

  /** 发送面板：预览附加的视频 */
  previewMsgVideo() {
    const url = this.data.msgVideo
    if (!url) return
    if (wx.previewMedia) {
      wx.previewMedia({ sources: [{ url, type: 'video' }] })
      return
    }
    wx.showToast({ title: '当前版本不支持预览', icon: 'none' })
  },

  /** 发送面板：播放已录语音 */
  msgPlayVoiceTap() {
    const src = this.data.msgVoice
    if (!src) return
    const audio = this._audio()
    audio.stop()
    audio.loop = false
    audio.src = src
    audio.play()
  },

  /** 收件箱语音播放（只播一遍） */
  playInboxVoice(e) {
    const url = e.currentTarget.dataset.url
    if (!url) return
    const audio = this._audio()
    audio.stop()
    audio.loop = false
    audio.src = url
    audio.play()
  },

  /**
   * 准备搭子详情内置联系输入区：
   * 留言有效期与该搭子信息的有效期一致，收件人取自当前搭子昵称。
   */
  _prepareBuddyMsg(v) {
    if (!v) return
    this._msgBuddyId = v.id
    this._msgExpireAt = v.meetTs
      ? v.meetTs + BUDDY_TTL
      : (Number(v.expireAt) || Date.now() + BUDDY_TTL)
    this.setData({
      msgTarget: v.name || '搭子',
      msgText: '',
      msgVoice: '',
      msgVoiceDuration: 0,
      msgImages: [],
      msgVideo: '',
      msgVideoThumb: '',
      msgVoiceTip: false
    })
  },

  /** 清空详情页内的联系输入区（文字 / 语音 / 媒体） */
  clearBuddyMsg() {
    this._stopRecording()
    this.setData({
      msgText: '',
      msgVoice: '',
      msgVoiceDuration: 0,
      msgImages: [],
      msgVideo: '',
      msgVideoThumb: '',
      msgVoiceTip: false
    })
  },

  /** 关闭发送信息面板 */
  closeMsgPanel() {
    this._stopRecording()
    this.setData({ showMsgPanel: false, detailDimmed: false })
  },

  /** 信息内容输入 */
  onMsgInput(e) {
    this.setData({ msgText: e.detail.value })
  },

  /** 单击「语音留言」：有语音 → 播放；没有 → 提示长按录音 */
  onMsgVoiceBtnTap() {
    if (this.data.recording) return
    if (this.data.msgVoice) {
      const audio = this._audio()
      audio.stop()
      audio.loop = false
      audio.src = this.data.msgVoice
      audio.play()
      return
    }
    if (this._voiceTipTimer) clearTimeout(this._voiceTipTimer)
    this.setData({ msgVoiceTip: true })
    this._voiceTipTimer = setTimeout(() => {
      this._voiceTipTimer = null
      this.setData({ msgVoiceTip: false })
    }, 1600)
  },

  /** 长按「语音留言」：开始录音（松开后保存） */
  msgStartVoice() {
    if (this.data.recording) return
    if (this._voiceTipTimer) {
      clearTimeout(this._voiceTipTimer)
      this._voiceTipTimer = null
    }
    if (this.data.msgVoiceTip) this.setData({ msgVoiceTip: false })
    if (this.data.msgVoice) this.setData({ msgVoice: '', msgVoiceDuration: 0 })
    this._recTarget = 'msg'
    this._recorder().start({ duration: 60000, format: 'mp3', sampleRate: 16000, numberOfChannels: 1 })
    this.setData({ recording: true })
  },

  /** 松开按钮：结束录音 */
  msgStopVoice() {
    if (!this.data.recording || this._recTarget !== 'msg') return
    this._recorder().stop()
  },

  /** 删除已录语音 */
  msgRemoveVoice() {
    this.setData({ msgVoice: '', msgVoiceDuration: 0 })
  },

  /** 「附加媒体」：选择照片 / 视频随信息发送 */
  msgChooseMedia() {
    const hasVideo = !!this.data.msgVideo
    const rest = 6 - (this.data.msgImages || []).length
    if (rest <= 0 && hasVideo) {
      wx.showToast({ title: '照片最多 6 张，可先删除再上传', icon: 'none' })
      return
    }
    wx.chooseMedia({
      count: Math.max(rest, hasVideo ? 0 : 1),
      mediaType: ['mix'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      maxDuration: 30,
      success: (res) => {
        const MAX_IMG = 40 * 1024 * 1024
        const MAX_VIDEO = 40 * 1024 * 1024
        const files = res.tempFiles || []
        const ok = files.filter((f) => {
          if (!f) return false
          const isVideo = f.duration != null || !!f.thumbTempFilePath
          if (isVideo) return Number(f.duration) <= 30 && (!f.size || f.size <= MAX_VIDEO)
          return !f.size || f.size <= MAX_IMG
        })
        if (!ok.length) return
        const images = (this.data.msgImages || []).slice()
        const patch = {}
        ok.forEach((f, i) => {
          const isVideo = f.duration != null || !!f.thumbTempFilePath
          if (isVideo) {
            patch.msgVideo = this._persistImage(f.tempFilePath, 'mv' + i)
            patch.msgVideoThumb = f.thumbTempFilePath
              ? this._persistImage(f.thumbTempFilePath, 'mvt' + i)
              : ''
          } else if (images.length < 6) {
            images.push(this._persistImage(f.tempFilePath, 'mi' + images.length))
          }
        })
        patch.msgImages = images
        this.setData(patch)
      }
    })
  },

  /** 删除附加照片 */
  msgRemoveImage(e) {
    const idx = Number(e.currentTarget.dataset.index)
    const images = (this.data.msgImages || []).slice()
    if (idx < 0 || idx >= images.length) return
    images.splice(idx, 1)
    this.setData({ msgImages: images })
  },

  /** 删除附加视频 */
  msgRemoveVideo() {
    this.setData({ msgVideo: '', msgVideoThumb: '' })
  },

  /** 发送：写入留言表（收件人 = 搭子昵称，有效期 = 搭子有效期） */
  msgSend() {
    const text = String(this.data.msgText || '').trim()
    const hasMedia =
      (this.data.msgImages || []).length || this.data.msgVideo || this.data.msgVoice
    if (!text && !hasMedia) {
      wx.showToast({ title: '请输入信息或附加媒体', icon: 'none' })
      return
    }
    const profile = this._readProfile() || {}
    const now = Date.now()
    const msg = {
      id: 'msg-' + now,
      // 关联的搭子记录 id：删除搭子信息时留言随之删除
      buddyId: this._msgBuddyId || '',
      toNick: this.data.msgTarget,
      fromNick: String(profile.nickname || '').trim() || '游客',
      fromAvatar: profile.avatar || '',
      fromIntro: profile.intro || '',
      text,
      images: (this.data.msgImages || []).slice(),
      video: this.data.msgVideo || '',
      videoThumb: this.data.msgVideoThumb || '',
      voice: this.data.msgVoice || '',
      voiceDuration: this.data.msgVoiceDuration || 0,
      sentAt: now,
      sentText: table.formatTime(now),
      // 信息有效时间与搭子信息的有效时间一致
      expireAt: this._msgExpireAt || 0
    }
    const list = this._readMsgs()
    list.push(msg)
    this._saveMsgs(list)
    this._stopRecording()
    // 发送后清空输入区：详情页内可继续编辑下一条，不残留上一条文字 / 语音 / 媒体
    this.setData({
      showMsgPanel: false,
      detailDimmed: false,
      msgText: '',
      msgVoice: '',
      msgVoiceDuration: 0,
      msgImages: [],
      msgVideo: '',
      msgVideoThumb: '',
      msgVoiceTip: false
    })
    wx.showToast({ title: '已发送给 ' + msg.toNick, icon: 'none' })
    // 刷新搭子列表：接收信息数量 logo 即时更新（含本人发送 → 闪烁）
    this._refreshList()
    // 留言（含媒体）同步到远端微信云服务器
    cloudSync.syncAll().catch(() => {})
    // 给静态搭子发送信息：1 分钟后自动回复（三选一）并标注该条搭子信息过期
    const buddy = this.data.selected
    if (
      buddy &&
      buddy.id === msg.buddyId &&
      this._isStaticBuddy(buddy) &&
      !this._venueExpired()[buddy.id]
    ) {
      this._scheduleStaticReply(buddy)
    }
  },

  /** 搭子详情页「不找了」：登录者本人的搭子，删除前弹窗确认，再删除该条记录并关闭详情 */
  onDetailRemoveMine() {
    // 异地城市只读限制不针对本人发布的搭子：本人可删除自己的记录
    const v = this.data.selected
    if (!v || !v.buddyInfo || !v.buddyInfo.mine || this.data.detailDimmed) return
    wx.showModal({
      title: '撤销搭子信息？',
      content: '确定删除「' + (v.name || '') + '」这条搭子信息吗？删除后不可恢复。',
      confirmText: '撤销',
      confirmColor: '#dc2626',
      cancelText: '再想想',
      success: (res) => {
        if (res.confirm) this._detailRemoveMine(v)
      }
    })
  },

  /** 详情页删除本人搭子记录（含父详情列表同步移除），并关闭详情 */
  _detailRemoveMine(v) {
    if (!v) return
    if (table.removeById('buddy', v.id)) {
      // 删除搭子信息：与其关联的留言随之删除；云端记录一并删除
      this._deleteMsgsByBuddy(v.id)
      cloudSync.markRecordInvalid(v.id, 'buddy')
      cloudSync.syncAll().catch(() => {})
      // 从上一级场馆详情的搭子列表里同步移除该条，返回父详情时信息行已清除
      if (this._parentDetail) {
        this._parentDetail.buddies = (this._parentDetail.buddies || []).filter(
          (b) => b && b.id !== v.id
        )
      }
      this._refreshList()
      this.closeAll()
      this._syncMarkers()
      wx.showToast({ title: '已删除搭子', icon: 'none' })
    }
  },

  /** 停止详情里的语音 / 视频播放 */
  _stopDetailMedia() {
    if (this.audio) {
      try {
        this.audio.stop()
      } catch (e) {
        /* 忽略停止失败 */
      }
    }
  },

  /** 打开下一级页面前保存当前详情，供取消后返回 */
  _saveParentDetail() {
    const parent = this.data.selected
    if (!parent) return
    this._parentDetail = {
      selected: Object.assign({}, parent),
      buddies: (this._detailBuddies || []).slice()
    }
  },

  /** 存在父详情则恢复并返回 true；skipRedraw 用于避免地图标记重复重绘抖动 */
  _restoreParentDetail(skipRedraw) {
    const parent = this._parentDetail
    if (!parent) return false
    this._parentDetail = null
    this._detailBuddies = parent.buddies
    this.selectedVenue = parent.selected
    this.setData({
      selected: Object.assign({}, parent.selected),
      selectedBuddies: parent.buddies.map((v) => ({
        id: v.id,
        name: v.name,
        meetAt: v.meetTs ? table.formatTime(v.meetTs) : v.meetAt || '时间未定'
      })),
      showForm: false,
      showLocSheet: false,
      showMsgPanel: false,
      showList: false,
      route: null,
      polyline: [],
      showVideo: false,
      detailDimmed: false,
    })
    if (!skipRedraw) this._syncMarkers()
    return true
  },

  closeAll() {
    if (!this.data.selected && !this.data.route && !this.data.showList) return
    // 从详情页进入的下一级页面：取消 / 关闭时回到父详情，而不是主地图
    if (this._restoreParentDetail()) return
    const fromDetail = !!this.data.selected
    // 仅关闭列表页（附近搭子 / 场馆列表）：没有改动地图数据，不重绘标记 / 不重算中心；
    // 标题与提示行内容保持不变，不隐藏提示
    if (!fromDetail && !this.data.route) {
      this.setData({ showList: false })
      return
    }
    this.selectedVenue = null
    this.routeDest = null
    // 关掉详情里的语音播放与未完成的录音
    this._stopDetailMedia()
    this._stopRecording()
    // 二级表单关闭后回到上一级列表（附近搭子等菜单的列表页）
    this.setData({
      selected: null,
      route: null,
      polyline: [],
      showVideo: false,
      detailDimmed: false,
      showInfoEdit: false,
      infoForm: null,
      showList: fromDetail,
    })
    // 从场地「N个搭子」简介列表进入详情：退出详情后恢复该简介列表状态
    if (this._peekRestore && this.data.showList) {
      this.setData({ buddyPeek: this._peekRestore })
    }
    this._peekRestore = null
    this._syncMarkers()
  },

  /** 异地场馆只读遮罩：拦截对功能按钮的点击并提示 */
  onDetailReadOnlyMask() {
    wx.showToast({ title: '异地场馆仅可浏览', icon: 'none' })
  },

  onSwiperChange(e) {
    this.setData({ mediaIndex: e.detail.current })
  },

  onMediaError(e) {
    const ds = e.currentTarget.dataset || {}
    const index = ds.index
    if (index == null || !this.data.selected) return
    const item = (this.data.selected.media || [])[index]
    const patch = {}
    patch['selected.media[' + index + '].failed'] = true
    // 检测到文件丢失：置空该对象 url（防止下次加载）并清理失效 fileID
    if (item && item.url && /^cloud:\/\//.test(item.url)) {
      cloudSync.reportMissingMedia(item.url)
      patch['selected.media[' + index + '].url'] = ''
    }
    this.setData(patch)
  },

  onReviewMediaError(e) {
    const ds = e.currentTarget.dataset || {}
    const index = ds.index
    if (index == null) return
    const item = (this.data.reviewDetailMedia || [])[index]
    const patch = {}
    patch['reviewDetailMedia[' + index + '].failed'] = true
    if (item && item.url && /^cloud:\/\//.test(item.url)) {
      cloudSync.reportMissingMedia(item.url)
      patch['reviewDetailMedia[' + index + '].url'] = ''
    }
    this.setData(patch)
  },

  /** 媒体（图片 / 视频）加载失败统一入口：清理失效 fileID，显示「文件丢失」占位 */
  onCloudMediaError(e) {
    const ds = e.currentTarget.dataset || {}
    const url = ds.url || ''
    if (url && /^cloud:\/\//.test(url)) {
      const cleared = cloudSync.reportMissingMedia(url)
      if (cleared || !this._missingMediaTipAt || Date.now() - this._missingMediaTipAt > 3000) {
        this._missingMediaTipAt = Date.now()
        wx.showToast({ title: '文件丢失', icon: 'none', duration: 1800 })
      }
      // 若传了 data-fail-key，则把对应对象标记为丢失以显示占位
      if (ds.failKey) {
        const patch = {}
        patch[ds.failKey] = true
        this.setData(patch)
      }
    }
  },

  showVideo() {
    const video = this.data.selected && this.data.selected.video
    if (!video) return
    if (!video.url) {
      wx.showToast({ title: '示例未配置视频地址，可在 data/venues.js 中配置', icon: 'none', duration: 2200 })
      return
    }
    this.setData({ showVideo: true })
    // 手动切到视频页也自动播放
    setTimeout(() => {
      const ctx = wx.createVideoContext('detailVideo', this)
      if (ctx && ctx.play) ctx.play()
    }, 320)
  },

  hideVideo() {
    this.setData({ showVideo: false })
  },

  /* ---------------- 路线规划 & 导航 ---------------- */

  startRoute(dest) {
    if (!dest) return
    this.selectedVenue = null
    this.setData({ showList: false })
    this.routeDest = {
      id: dest.id,
      name: dest.name,
      address: dest.address || '地图选点位置',
      latitude: dest.latitude,
      longitude: dest.longitude
    }
    this._applyRoute()
    this._syncMarkers()
    this._drawRouteLine()
    setTimeout(() => this._fitRoute(), 120)
  },

  _activeStart() {
    return (
      this.routeStart || {
        latitude: this.userLocation ? this.userLocation.latitude : CITY.latitude,
        longitude: this.userLocation ? this.userLocation.longitude : CITY.longitude,
        label: this.userLocation ? '我的位置' : CITY.name + '中心（未定位）'
      }
    )
  },

  _applyRoute() {
    const dest = this.routeDest
    if (!dest) return
    const start = this._activeStart()
    const meters = metersBetween(start, dest)
    const est = estimateTexts(meters)
    this.setData({
      route: {
        startLabel: start.label,
        destName: dest.name,
        destAddress: dest.address,
        distanceText: this._formatDistance(meters),
        walkText: est.walkText,
        bikeText: est.bikeText
      }
    })
  },

  _drawRouteLine() {
    const start = this._activeStart()
    const dest = this.routeDest
    if (!dest) return
    this.setData({
      polyline: [
        {
          points: [
            { latitude: start.latitude, longitude: start.longitude },
            { latitude: dest.latitude, longitude: dest.longitude }
          ],
          color: '#0ea5e9CC',
          width: 5,
          dottedLine: true,
          borderColor: '#ffffff',
          borderWidth: 2
        }
      ]
    })
  },

  /** 更换起点（默认为当前位置） */
  chooseStart() {
    const center = this._activeStart()
    wx.chooseLocation({
      latitude: center.latitude,
      longitude: center.longitude,
      success: (res) => {
        this.routeStart = {
          latitude: res.latitude,
          longitude: res.longitude,
          label: res.name || res.address || '自定义出发点'
        }
        this._applyRoute()
        this._syncMarkers()
        this._drawRouteLine()
        setTimeout(() => this._fitRoute(), 120)
      },
      fail: () => {
        // 用户取消选择
      }
    })
  },

  /** 恢复为当前位置作为起点 */
  resetStart() {
    this.routeStart = null
    this._applyRoute()
    this._syncMarkers()
    this._drawRouteLine()
    setTimeout(() => this._fitRoute(), 120)
  },

  /** 在微信内置地图中打开导航 */
  startNavigation() {
    const dest = this.routeDest
    if (!dest) return
    wx.openLocation({
      latitude: dest.latitude,
      longitude: dest.longitude,
      name: dest.name,
      address: dest.address,
      scale: 17,
      fail: () => {
        wx.showToast({ title: '无法打开内置地图', icon: 'none' })
      }
    })
  },

  cancelRoute() {
    this.routeDest = null
    this.setData({ route: null, polyline: [], detailDimmed: false })
    this._syncMarkers()
  },

  navigateFromDetail() {
    if (!this.data.selected || this.data.detailDimmed) return
    this.startRoute(this.data.selected)
    this.setData({ detailDimmed: true })
    setTimeout(() => this.startNavigation(), 60)
  }
})
/*
wx.request({
  url: 'https://apis.map.qq.com/ws/geocoder/v1/',
  data: {
    location: latitude + ',' + longitude,
    key: LBS_KEY,
    get_poi: 1 // 返回附近 POI 列表
  },
  success: (res) => {
    const r = res.data.result
    // r.formatted_addresses.recommend → 推荐地址（如「锦江区红星路三段」）
    // r.address_component → 省/市/区/街道
    // r.pois → 附近 POI 数组 [{title, address, distance, location}, ...]
    //        取 pois[0].title 即该点最近的地标名称
  }
  fail: () => {
    // 返回默认数据
  }
})
*/