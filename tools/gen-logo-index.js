/**
 * 生成 default/logo/ 的图片清单文件 _index.json（纯本地，不联网、不调用云函数）。
 *
 * 使用场景：开发者从电脑端把图片直接放进云存储 default/logo/ 后，
 * 需要让小程序知道有哪些文件（客户端没有列举目录的 API）。
 * 在电脑上对「准备上传 / 已上传」的图片文件夹跑一次本脚本，
 * 把生成的 _index.json 一并放进云存储 default/logo/ 目录即可；
 * 小程序里点「同步云端清单」就会读取它并登记所有图片。
 *
 * 用法：
 *   node tools/gen-logo-index.js <图片目录> [输出的 _index.json 路径]
 * 例：
 *   node tools/gen-logo-index.js D:\logo_images
 *   node tools/gen-logo-index.js D:\logo_images D:\logo_images\_index.json
 *
 * 清单格式：{"files":["a.png","sub/b.jpg"]}
 * 相对路径以传入的图片目录为根，支持子目录；非图片文件自动忽略。
 */
const fs = require('fs')
const path = require('path')

const IMG_EXT = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg']

function walk(dir, base, out) {
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (e) {
    return
  }
  entries.forEach((ent) => {
    const full = path.join(dir, ent.name)
    const rel = base ? base + '/' + ent.name : ent.name
    if (ent.isDirectory()) {
      walk(full, rel, out)
    } else if (ent.isFile() && IMG_EXT.indexOf(path.extname(ent.name).toLowerCase()) >= 0) {
      out.push(rel.split(path.sep).join('/'))
    }
  })
}

function main() {
  const dir = process.argv[2]
  if (!dir) {
    console.log('用法: node tools/gen-logo-index.js <图片目录> [输出文件]')
    process.exit(1)
  }
  const root = path.resolve(dir)
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    console.log('目录不存在: ' + root)
    process.exit(1)
  }
  const files = []
  walk(root, '', files)
  files.sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))
  const outPath = process.argv[3] ? path.resolve(process.argv[3]) : path.join(root, '_index.json')
  fs.writeFileSync(outPath, JSON.stringify({ files }, null, 2) + '\n', 'utf8')
  console.log('已生成 ' + outPath + '，共 ' + files.length + ' 张图片')
  console.log('把该文件与图片一起放进云存储 default/logo/ 目录，小程序点「同步云端清单」即可引入。')
}

main()
