/**
 * 电脑端操作台：把「必须单独在电脑上执行」的操作集中到一个菜单，逐项选择处理。
 * 全程不调用云函数——小程序沙箱读不到电脑本地目录，云函数在云端同样读不到，
 * 只有本地 Node 进程能读目录 + 直连 COS 上传 + 生成清单文件。
 *
 * 用法（在 F:\0元约 根目录执行）：
 *   node tools/dev-console.js                 交互菜单，逐项选择
 *   node tools/dev-console.js 1              直接执行第 1 项，随后输入本地目录
 *   node tools/dev-console.js 1 D:\logo      直接执行第 1 项并指定目录
 *   node tools/dev-console.js 2              仅刷新云端 _index.json（不需本地目录）
 *   node tools/dev-console.js 3              校验云端清单
 *   node tools/dev-console.js 4              通用项：任意本地目录 → 任意云存储前缀 + 清单
 *
 * 凭证（第一次使用需设置一次，与 tools/set-collection-acl.js 相同）：
 *   set TENCENTCLOUD_SECRETID=你的SecretId
 *   set TENCENTCLOUD_SECRETKEY=你的SecretKey
 * 可选：--env <环境ID>  --secret-id <id>  --secret-key <key>  --token <token>
 *        --prefix <云存储前缀>  --dry-run（只扫描不上传）
 */
const fs = require('fs')
const path = require('path')
const readline = require('readline')
const { createClient } = require('./cloudStorage')

const IMG_EXT = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg']
const LOGO_PREFIX = 'default/logo/'
const INDEX_NAME = '_index.json'

/** 需要单独调用的操作清单：小程序「开发者工具」面板里的列表与此保持一致 */
const TASKS = [
  {
    id: '1', name: '上传 Logo 并自动生成清单', where: '电脑端',
    desc: '输入电脑上的图片目录，上传到云存储 default/logo/，并自动生成 _index.json',
    cmd: 'node tools/dev-console.js 1'
  },
  {
    id: '2', name: '仅刷新云端清单', where: '电脑端',
    desc: '不上传图片，按云端 default/logo/ 现有文件重新生成 _index.json',
    cmd: 'node tools/dev-console.js 2'
  },
  {
    id: '3', name: '校验云端清单', where: '电脑端',
    desc: '对比 _index.json 与云端目录，列出漏登记 / 多余的条目',
    cmd: 'node tools/dev-console.js 3'
  },
  {
    id: '4', name: '通用本地目录上传', where: '电脑端',
    desc: '任意本地目录 → 指定云存储前缀，同样自动生成该目录的 _index.json',
    cmd: 'node tools/dev-console.js 4'
  },
  {
    id: 'sync', name: '同步云端清单（引进图片）', where: '小程序内',
    desc: '超管面板点「同步云端清单」，把清单里无上传记录的图片登记进小程序',
    cmd: ''
  },
  {
    id: 'clear', name: '清空 logo', where: '小程序内',
    desc: '超管面板点「清空logo」，清空登记清单并删除云存储文件',
    cmd: ''
  },
  {
    id: 'diag', name: '搭子数据诊断', where: '小程序内',
    desc: '列出三张本地表条数、缓存字节、云端状态与搭子被过滤的原因',
    cmd: ''
  },
  {
    id: 'refull', name: '强制全量同步', where: '小程序内',
    desc: '以云端为准重新拉取三张记录表并重建本地缓存',
    cmd: ''
  }
]

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.indexOf('--') === 0) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next && next.indexOf('--') !== 0) { out[key] = next; i++ }
      else out[key] = true
    } else out._.push(a)
  }
  return out
}

function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  return new Promise((resolve) => rl.question(q, (v) => { rl.close(); resolve(String(v || '').trim()) }))
}

function isImg(name) { return IMG_EXT.indexOf(path.extname(name).toLowerCase()) >= 0 }

/** 扫描本地目录，返回相对路径（/ 分隔），自动忽略 _index.json 与非图片 */
function scanLocal(dir) {
  const out = []
  function walk(cur, base) {
    let entries = []
    try { entries = fs.readdirSync(cur, { withFileTypes: true }) } catch (e) { return }
    entries.forEach((ent) => {
      const full = path.join(cur, ent.name)
      const rel = base ? base + '/' + ent.name : ent.name
      if (ent.isDirectory()) walk(full, rel)
      else if (ent.isFile() && isImg(ent.name) && ent.name !== INDEX_NAME) out.push(rel)
    })
  }
  walk(dir, '')
  return out.sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))
}

/** 云端 Key 列表 → 清单内容（相对前缀，忽略 _index.json 与非图片） */
function buildIndex(keys, prefix) {
  const files = []
  const seen = {}
  keys.forEach((k) => {
    const key = String(k || '').replace(/^\/+/, '')
    if (!key || key.indexOf(prefix) !== 0) return
    const rel = key.slice(prefix.length)
    if (!rel || rel === INDEX_NAME || !isImg(rel)) return
    if (seen[rel]) return
    seen[rel] = 1
    files.push(rel)
  })
  files.sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))
  return JSON.stringify({ files }, null, 2) + '\n'
}

function parseIndex(text) {
  try {
    const obj = JSON.parse(String(text || ''))
    const arr = Array.isArray(obj) ? obj : (obj && Array.isArray(obj.files) ? obj.files : [])
    return arr.map((v) => String(v || '').trim()).filter(Boolean)
  } catch (e) { return [] }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const dryRun = !!args['dry-run']
  const clientOpts = {
    env: args.env,
    secretId: args['secret-id'],
    secretKey: args['secret-key'],
    token: args.token
  }

  console.log('=== 电脑端操作台（不调用云函数）===')
  TASKS.forEach((t) => console.log('  [' + t.id + '] ' + t.name + '  [' + t.where + ']'))
  console.log('  [0] 退出')
  const choice = String(args._[0] || await ask('请选择要处理的项：')).trim()
  if (!choice || choice === '0') return
  // 小程序内项只在「超级管理员 → 开发者工具」里逐项执行，电脑端操作台不连云存储
  if (TASKS.some((t) => t.id === choice && t.where === '小程序内')) {
    console.log('此项请在小程序「开发者工具」面板里点「立即执行」，电脑端操作台不处理。')
    return
  }

  // 通用项可自定义前缀，其余固定 default/logo/
  let prefix = String(args.prefix || LOGO_PREFIX).trim().replace(/^\/+/, '')
  if (prefix && !/\/$/.test(prefix)) prefix += '/'
  if (choice === '4') {
    const p = String(args._[2] || await ask('云存储前缀（默认 ' + LOGO_PREFIX + '）：')).trim()
    prefix = (p || LOGO_PREFIX).replace(/^\/+/, '')
    if (prefix && !/\/$/.test(prefix)) prefix += '/'
  }

  const needDir = choice === '1' || choice === '4'
  let dir = String(args._[1] || '').trim()
  if (needDir && !dir) dir = await ask('输入电脑上的本地文件目录：')
  if (needDir && (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory())) {
    console.log('目录不存在：' + dir)
    return
  }

  let client = null
  if (!dryRun) client = await createClient(clientOpts)
  console.log('环境 ' + (client ? client.env : '(dry-run)') + '，云存储 ' + (client ? client.bucket : '-') +
    '，前缀 ' + prefix)

  // 第 1 / 4 项：上传本地图片
  if (needDir) {
    const files = scanLocal(dir)
    console.log('本地扫描到 ' + files.length + ' 张图片')
    if (!files.length) return
    let ok = 0
    for (let i = 0; i < files.length; i++) {
      const rel = files[i]
      const key = prefix + rel
      const buf = fs.readFileSync(path.join(dir, rel.split('/').join(path.sep)))
      if (dryRun) { console.log('  [dry-run] ' + key); ok++; continue }
      await client.putObject(key, buf)
      ok++
      if ((i + 1) % 20 === 0 || i === files.length - 1) console.log('  已上传 ' + (i + 1) + '/' + files.length)
    }
    console.log('上传完成 ' + ok + ' 张')
  }

  // 第 1 / 2 / 4 项：按云端实际目录自动生成 _index.json
  if (choice === '1' || choice === '2' || choice === '4') {
    let keys = []
    if (dryRun) {
      if (needDir) keys = scanLocal(dir).map((r) => prefix + r)
    } else keys = await client.listObjects(prefix)
    const text = buildIndex(keys, prefix)
    const indexKey = prefix + INDEX_NAME
    if (dryRun) console.log('[dry-run] 将生成 ' + indexKey + '：\n' + text)
    else {
      await client.putObject(indexKey, text, 'application/json; charset=utf-8')
      console.log('已生成并上传 ' + indexKey + '，共 ' + JSON.parse(text).files.length + ' 张')
    }
    console.log('小程序里点「同步云端清单」即可把这些图片引进来。')
    return
  }

  // 第 3 项：校验云端清单与目录
  if (choice === '3') {
    const keys = await client.listObjects(prefix)
    const actual = buildIndex(keys, prefix)
    let listed = []
    try { listed = parseIndex(await client.getText(prefix + INDEX_NAME)) } catch (e) { /* 清单不存在 */ }
    const expect = JSON.parse(actual).files
    const missing = expect.filter((f) => listed.indexOf(f) < 0)
    const extra = listed.filter((f) => expect.indexOf(f) < 0)
    console.log('云端目录 ' + expect.length + ' 张，清单登记 ' + listed.length + ' 张')
    console.log('漏登记 ' + missing.length + (missing.length ? '：' + missing.join('、') : ''))
    console.log('多登记 ' + extra.length + (extra.length ? '：' + extra.join('、') : ''))
    if (missing.length || extra.length) console.log('执行第 2 项即可一键刷新成与目录一致。')
    return
  }

  console.log('未知选项：' + choice)
}

if (require.main === module) {
  main().catch((e) => {
    console.error('执行失败：' + (e && e.message ? e.message : e))
    process.exit(1)
  })
}

module.exports = { TASKS, scanLocal, buildIndex, parseIndex }
