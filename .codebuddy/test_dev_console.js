/* 验证「开发者工具」：电脑端操作台清单生成逻辑 + 小程序端逐项列表与面板结构 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { TASKS, scanLocal, buildIndex, parseIndex } = require('../tools/dev-console')

const root = path.join(__dirname, '..')
const wxml = fs.readFileSync(path.join(root, 'pages/index/index.wxml'), 'utf8')
const wxss = fs.readFileSync(path.join(root, 'pages/index/index.wxss'), 'utf8')
const js = fs.readFileSync(path.join(root, 'pages/index/index.js'), 'utf8')
const out = []

// 场景 1：操作台任务清单完整，且含自动生成清单与小程序内项
out.push({
  name: '操作台任务清单',
  pass: ['1', '2', '3', '4', 'sync', 'clear'].every((id) => TASKS.some((t) => t.id === id)) &&
    TASKS.find((t) => t.id === '1').cmd === 'node tools/dev-console.js 1' &&
    TASKS.find((t) => t.id === 'sync').where === '小程序内',
  detail: TASKS.map((t) => t.id)
})

// 场景 2：本地目录扫描（含子目录，忽略非图片 / _index.json）
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devconsole-'))
fs.mkdirSync(path.join(tmp, 'sub'))
fs.writeFileSync(path.join(tmp, 'a.png'), 'x')
fs.writeFileSync(path.join(tmp, 'sub', 'b.jpg'), 'x')
fs.writeFileSync(path.join(tmp, 'note.txt'), 'x')
fs.writeFileSync(path.join(tmp, '_index.json'), '{}')
const scanned = scanLocal(tmp)
out.push({
  name: '本地目录扫描',
  pass: scanned.length === 2 && scanned.indexOf('a.png') >= 0 && scanned.indexOf('sub/b.jpg') >= 0,
  detail: scanned
})

// 场景 3：按云端实际目录生成清单（相对前缀、忽略 _index.json、去重、排序）
const keys = [
  'default/logo/b.png', 'default/logo/a.png', 'default/logo/sub/c.jpg',
  'default/logo/_index.json', 'default/logo/readme.txt', 'other/x.png', 'default/logo/a.png'
]
const text = buildIndex(keys, 'default/logo/')
const parsed = parseIndex(text)
out.push({
  name: '自动生成 _index.json',
  pass: parsed.length === 3 && parsed.join(',') === 'a.png,b.png,sub/c.jpg',
  detail: parsed
})

// 场景 4：清单内容格式可直接被小程序 parseLogoIndex 读取
out.push({
  name: '清单格式 JSON files 数组',
  pass: JSON.parse(text).files.length === 3 && text.charAt(0) === '{',
  detail: text.replace(/\n/g, '')
})

// 场景 5：小程序端 DEV_TOOLS 与电脑端 TASKS 一致
let pageCfg = null
global.Page = (c) => { pageCfg = c }
global.getApp = () => ({ globalData: {} })
global.wx = {
  getStorageSync: () => '', setStorageSync: () => {}, removeStorageSync: () => {},
  getStorageInfoSync: () => ({ keys: [] }), cloud: {},
  getSystemInfoSync: () => ({ windowWidth: 375, windowHeight: 667 }),
  createSelectorQuery: () => ({ select: () => ({ boundingClientRect: () => ({ exec: () => {} }) }) }),
  showToast: () => {}, showModal: () => {}, getFileSystemManager: () => ({})
}
require('../pages/index/index.js')
const devTools = pageCfg.data.devTools
out.push({
  name: '小程序 DEV_TOOLS 与操作台一致',
  pass: devTools.length === TASKS.length && TASKS.every((t) =>
    devTools.some((d) => d.id === t.id && d.name === t.name && d.where === t.where && d.cmd === t.cmd)),
  detail: devTools.map((d) => d.id)
})

// 场景 6：小程序三项处理方法存在
out.push({
  name: '逐项选择处理方法',
  pass: ['onDevToolSelect', 'onDevToolCopy', 'onDevToolRun'].every((m) => typeof pageCfg[m] === 'function') &&
    /devToolSelected/.test(js) && /devToolResult/.test(js),
  detail: 'checked'
})

// 场景 7：wxml 有开发者工具 tab 与 wx:elif 面板、逐项列表
out.push({
  name: 'wxml 面板与逐项列表',
  pass: /data-tab="devTools"/.test(wxml) &&
    /wx:elif="\{\{superTab === 'devTools'\}\}"/.test(wxml) &&
    /wx:for="\{\{devTools\}\}"/.test(wxml) &&
    /bindtap="onDevToolSelect"/.test(wxml) &&
    /catchtap="onDevToolCopy"/.test(wxml) &&
    /catchtap="onDevToolRun"/.test(wxml) &&
    /node tools\/dev-console\.js/.test(wxml),
  detail: 'checked'
})

// 场景 8：wxss 列表样式齐全
out.push({
  name: 'wxss 列表样式',
  pass: ['.dev-tool-list', '.dev-tool-item.active', '.dev-tool-cmd', '.dev-tool-run', '.dev-tool-result']
    .every((s) => wxss.indexOf(s) >= 0),
  detail: 'checked'
})

fs.rmSync(tmp, { recursive: true, force: true })
out.forEach((x) => console.log((x.pass ? 'PASS' : 'FAIL') + ' ' + x.name + ' ' + JSON.stringify(x.detail)))
console.log('RESULT ' + (out.every((x) => x.pass) ? 'PASS' : 'FAIL'))
process.exit(out.every((x) => x.pass) ? 0 : 1)
