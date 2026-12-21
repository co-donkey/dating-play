/* 验证列表底部胶囊按钮：文字随 tab / 运动项目变化，配色规则齐全 */
const fs = require('fs')
const path = require('path')

let pageCfg = null
global.Page = (c) => { pageCfg = c }
global.getApp = () => ({ globalData: {} })
global.wx = {
  getStorageSync: () => '',
  setStorageSync: () => {},
  removeStorageSync: () => {},
  getStorageInfoSync: () => ({ keys: [] }),
  cloud: {},
  getSystemInfoSync: () => ({ windowWidth: 375, windowHeight: 667 }),
  createSelectorQuery: () => ({ select: () => ({ boundingClientRect: () => ({ exec: () => {} }) }) }),
  showToast: () => {},
  showModal: () => {},
  getFileSystemManager: () => ({})
}
require('../pages/index/index.js')

const root = path.join(__dirname, '..')
const wxml = fs.readFileSync(path.join(root, 'pages/index/index.wxml'), 'utf8')
const wxss = fs.readFileSync(path.join(root, 'pages/index/index.wxss'), 'utf8')
const out = []

function labelFor(entrySport, tab) {
  const ctx = Object.assign({}, pageCfg, { _entrySport: entrySport })
  return pageCfg._fabLabel.call(ctx, tab)
}

// 场景 1：附近搭子
out.push({
  name: '附近搭子 → 我找搭子',
  pass: labelFor('乒乓球', { key: 'buddy', label: '附近搭子' }) === '我找搭子',
  detail: labelFor('乒乓球', { key: 'buddy', label: '附近搭子' })
})

// 场景 2：免费球场（乒乓球入口 tab 标签为「乒乓球场」）
out.push({
  name: '免费球场 → 添加乒乓球场',
  pass: labelFor('乒乓球', { key: 'free', label: '乒乓球场' }) === '添加乒乓球场',
  detail: labelFor('乒乓球', { key: 'free', label: '乒乓球场' })
})

// 场景 3-5：运动场馆随运动项目变（乒乓球馆 / 羽毛球馆 / 健身馆）
const cases = [
  ['乒乓球', '乒乓球馆', '添加乒乓球馆'],
  ['羽毛球', '羽毛球馆', '添加羽毛球馆'],
  ['撸铁', '健身馆', '添加健身馆'],
  ['网球', '网球馆', '添加网球馆']
]
cases.forEach(([sport, tabLabel, expect]) => {
  const got = labelFor(sport, { key: 'training', label: tabLabel })
  out.push({
    name: sport + ' → ' + expect,
    pass: got === expect,
    detail: got
  })
})

// 场景 6：定制关键词按项目名显示（定制关键词的场馆 tab 标签就是关键词本身）
const custom = labelFor('定制:夜跑', { key: 'training', label: '夜跑' })
out.push({
  name: '定制关键词按项目名显示',
  pass: custom === '添加夜跑',
  detail: custom
})

// 场景 6b：无场馆配置时回退到 tab 标签
const noCfg = labelFor('郊游', { key: 'training', label: '运动场馆' })
out.push({
  name: '无场馆配置时回退 tab 标签',
  pass: noCfg === '添加运动场馆',
  detail: noCfg
})

// 场景 7：初始值兜底
out.push({
  name: 'data 初始 fabLabel',
  pass: pageCfg.data.fabLabel === '我找搭子',
  detail: pageCfg.data.fabLabel
})

// 场景 8：wxml 绑定文字按钮、无加号残留
out.push({
  name: 'wxml 绑定 fabLabel 且移除加号',
  pass: /class="list-fab"[^>]*bindtap="onListAddTap"/.test(wxml) &&
    /<text class="list-fab-text">\{\{fabLabel\}\}<\/text>/.test(wxml) &&
    !/list-fab-plus">＋/.test(wxml),
  detail: 'checked'
})

// 场景 9：wxss 三套 tab 主题渐变 + 胶囊样式
out.push({
  name: 'wxss 三套主题色与胶囊按钮',
  pass: ['.list-panel.theme-buddy .list-fab', '.list-panel.theme-free .list-fab', '.list-panel.theme-training .list-fab']
    .every((s) => wxss.indexOf(s) >= 0) &&
    /\.list-fab \{[\s\S]{0,600}?border-radius: 999rpx/.test(wxss) &&
    /\.list-fab-text/.test(wxss) &&
    /min-width: 300rpx/.test(wxss),
  detail: 'checked'
})

out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
process.exit(out.every((x) => x.pass) ? 0 : 1)
