/* 静态结构校验：超级管理员面板「开发者工具」之后新增「过期归档」功能模块，
 * 且归档过期数据的执行逻辑整体迁移到这里（历史数据页只保留统计 / 备份 / 清理）。
 * 不依赖小程序运行时，直接检查 wxml / wxss / js 的结构与调用链。 */
const fs = require('fs')
const path = require('path')
const root = path.join(__dirname, '..')
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8')
const wxml = read('pages/index/index.wxml')
const js = read('pages/index/index.js')
const wxss = read('pages/index/index.wxss')
const cfg = JSON.parse(read('cloudfunctions/archiveTask/config.json'))

const out = []
const rec = (name, pass, detail) => out.push({ name, pass: !!pass, detail })
const at = (s, sub) => s.indexOf(sub)

// ① tabbar：新 tab 紧跟「开发者工具」
const tabDev = at(wxml, 'data-tab="devTools"')
const tabArchive = at(wxml, 'data-tab="archive"')
const tabBarEnd = at(wxml, '</view>\n            <view class="admin-menu-group" wx:if="{{superTab === \'reset\'}}"')
rec('tabbar 新增「过期归档」选项', tabDev > 0 && tabArchive > tabDev &&
  at(wxml.slice(tabArchive, tabArchive + 500), 'super-tab-label">过期归档') > 0,
  { tabDev, tabArchive })
rec('过期归档位于开发者工具之后、tabbar 之内',
  tabArchive > tabDev && tabBarEnd > tabArchive, { tabBarEnd })
rec('新 tab 带待归档计数角标',
  /super-tab-badge" wx:if="\{\{archivePending > 0\}\}"/.test(wxml) &&
  at(wxml, 'super-tab-icon-wrap') > tabArchive, {})

// ② 内容区块：位于 devTools 区块之后、adminAuth 区块之前
const secDev = at(wxml, 'wx:elif="{{superTab === \'devTools\'}}"')
const secArchive = at(wxml, 'wx:elif="{{superTab === \'archive\'}}"')
const secAdminAuth = at(wxml, 'wx:elif="{{superTab === \'adminAuth\'}}"')
rec('过期归档内容区块紧跟开发者工具模块',
  secDev > 0 && secArchive > secDev && secAdminAuth > secArchive,
  { secDev, secArchive, secAdminAuth })
const sec = wxml.slice(secArchive, secAdminAuth)
rec('模块内含归档执行按钮与超管守卫入口',
  at(sec, 'bindtap="onArchiveRun"') > 0 &&
  at(sec, 'archiveRunning') > 0 && at(sec, 'archivePendingText') > 0, {})
rec('模块内含累计提醒与历史表统计',
  at(sec, 'archivePendingTip') > 0 && at(sec, 'archive-pending-card') > 0 &&
  at(sec, 'historyStats.free') > 0 && at(sec, 'historyStats.buddy') > 0, {})
rec('模块说明无自动执行与定时触发器',
  at(sec, '没有定时触发器') > 0 && at(sec, '不随登录自动执行') > 0, {})

// ③ 旧位置：历史数据子页移除归档按钮，只留指引
const secHistory = wxml.slice(at(wxml, "wx:elif=\"{{adminSub === 'history'}}\""), at(wxml, "wx:elif=\"{{adminSub === 'superAdmin'}}\""))
rec('历史数据页不再放归档按钮', at(secHistory, 'bindtap="onHistoryMark"') < 0 &&
  at(secHistory, 'archivePendingText') < 0, {})
rec('历史数据页给出归档入口指引', at(secHistory, '超级管理员 - 过期归档') > 0, {})

// ④ js：执行入口、防重复、成功后刷新、tab 切换与进入面板时刷新计数
const fnArchive = at(js, 'onArchiveRun()')
rec('index.js 有 onArchiveRun 且仅超管可用',
  fnArchive > 0 && at(js.slice(fnArchive, fnArchive + 500), 'isSuperAdmin') > 0, {})
rec('归档执行有防重复与失败复位',
  at(js.slice(fnArchive, fnArchive + 1400), 'archiveRunning') > 0 &&
  at(js.slice(fnArchive, fnArchive + 1400), '.catch(') > 0, {})
rec('成功后刷新累计提醒与统计',
  at(js.slice(fnArchive, fnArchive + 1400), '_loadArchivePending()') > 0 &&
  at(js.slice(fnArchive, fnArchive + 1400), '_loadHistoryStats()') > 0, {})
rec('保留 onHistoryMark 兼容别名', /onHistoryMark\(\) \{ this\.onArchiveRun\(\) \}/.test(js), {})
const fnTab = js.slice(at(js, 'onSuperTabTap(e)'), at(js, '/* ---------------- 管理员：广播'))
rec('切到过期归档 tab 只读取数据不触发归档',
  at(fnTab, "tab === 'archive'") > 0 && at(fnTab, '_loadArchivePending()') > 0 &&
  at(fnTab, '_loadHistoryStats()') > 0 && at(fnTab, 'adminMarkExpired') < 0, {})
const fnOpen = js.slice(at(js, 'onSuperAdminOpen()'), at(js, 'onSuperAdminBack()'))
rec('进入超管面板即刷新 tab 角标计数', at(fnOpen, '_loadArchivePending()') > 0, {})

// ⑤ 样式与配置
rec('wxss 新增角标 / 提醒卡片 / 统计网格样式',
  ['.super-tab-badge', '.archive-pending-card', '.archive-pending-tip', '.archive-stat-grid']
    .every((c) => at(wxss, c) > 0), {})
rec('旧的 history-pending-tip 样式已替换', at(wxss, '.history-pending-tip') < 0, {})
rec('云函数仍无定时触发器', !cfg.triggers || cfg.triggers.length === 0, cfg)

out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
process.exit(out.every((x) => x.pass) ? 0 : 1)
