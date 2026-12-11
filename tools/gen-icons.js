/**
 * 生成地图 marker 图标（纯 Node，无需依赖）
 * 用法: node tools/gen-icons.js
 */
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

const SIZE = 96

const COLORS = {
  free: [22, 163, 74], // 免费球场 绿
  training: [37, 99, 235], // 运动场馆 蓝
  point: [239, 68, 68], // 地图选点 红
  paid: [220, 38, 38], // 收费场馆 红（用户标注）
  start: [14, 165, 233], // 出发点 天蓝
  me: [37, 99, 235] // 我的位置 蓝点
}

/** 搭子标记：人物 logo，无性别黑色轮廓 / 男蓝 / 女粉，靠头发与胸部轮廓区分 */
const PERSONS = {
  buddy: { color: [31, 41, 55], gender: 'unknown' }, // 未知性别：黑色人物轮廓
  'buddy-male': { color: [37, 99, 235], gender: 'male' },
  'buddy-female': { color: [219, 39, 119], gender: 'female' }
}

/** 注册页内置头像：男 / 女 / 神秘（圆形 + 白色人物轮廓） */
const AVATARS = {
  'avatar-male': { color: [37, 99, 235], gender: 'male' },
  'avatar-female': { color: [219, 39, 119], gender: 'female' },
  'avatar-secret': { color: [91, 33, 182], gender: 'unknown' }
}

/* ---------------- PNG 编码 ---------------- */
const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buf) {
  let c = -1
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crc])
}

function encodePNG(width, height, rgba) {
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/* ---------------- 形状（圆 + 底部尖角） ---------------- */
const CX = 48
const CY = 38
const R_OUT = 30
const R_IN = 22 // 白色描边内缘
const DOT = 12 // 中心白点半径

const TRI = [
  [30, 60],
  [48, 92],
  [66, 60]
]

function inCircle(x, y, cx, cy, r) {
  const dx = x - cx
  const dy = y - cy
  return dx * dx + dy * dy <= r * r
}

function inTriangle(x, y, tri) {
  const [a, b, c] = tri
  const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
  const d1 = cross(a, b, [x, y])
  const d2 = cross(b, c, [x, y])
  const d3 = cross(c, a, [x, y])
  const neg = d1 < 0 || d2 < 0 || d3 < 0
  const pos = d1 > 0 || d2 > 0 || d3 > 0
  return !(neg && pos)
}

function shrinkTri(tri, d) {
  const cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3
  const cy = (tri[0][1] + tri[1][1] + tri[2][1]) / 3
  return tri.map(([x, y]) => {
    const vx = x - cx
    const vy = y - cy
    const len = Math.hypot(vx, vy) || 1
    return [x - (vx / len) * d, y - (vy / len) * d]
  })
}

const TRI_IN = shrinkTri(TRI, 12)

function inPin(x, y, inner) {
  const r = inner ? R_IN : R_OUT
  const tri = inner ? TRI_IN : TRI
  return inCircle(x, y, CX, CY, r) || inTriangle(x, y, tri)
}

function inEllipse(x, y, cx, cy, rx, ry) {
  const dx = (x - cx) / rx
  const dy = (y - cy) / ry
  return dx * dx + dy * dy <= 1
}

/**
 * 人物轮廓：
 * unknown → 光头简笔轮廓；male → 短发 + 宽肩直筒；female → 长发（两侧到肩）+ 胸部凸起轮廓
 */
function personShape(x, y, gender) {
  // 头部
  if (inCircle(x, y, 48, 28, 6.2)) return true

  if (gender === 'female') {
    // 长发：两侧延伸到肩部
    if (inEllipse(x, y, 41.8, 33, 3.2, 6.5)) return true
    if (inEllipse(x, y, 54.2, 33, 3.2, 6.5)) return true
    // 肩部 / 躯干（窄肩）
    if (inEllipse(x, y, 48, 39, 9.8, 4.8)) return true
    if (inEllipse(x, y, 48, 47, 8.6, 9)) return true
    // 胸部轮廓：上胸两侧凸起
    if (inCircle(x, y, 43.8, 42.5, 2.6)) return true
    if (inCircle(x, y, 52.2, 42.5, 2.6)) return true
    return false
  }

  if (gender === 'male') {
    // 短发：头顶略宽的短发轮廓
    if (inEllipse(x, y, 48, 26.5, 7, 4.2)) return true
    // 宽肩直筒躯干
    if (inEllipse(x, y, 48, 39, 11.5, 5.2)) return true
    if (inEllipse(x, y, 48, 47, 10, 9.5)) return true
    return false
  }

  // unknown：简洁人物轮廓
  if (inEllipse(x, y, 48, 39, 11, 5.2)) return true
  if (inEllipse(x, y, 48, 47, 9.4, 9.2)) return true
  return false
}

function render(color, gender) {
  const out = Buffer.alloc(SIZE * SIZE * 4)
  const [cr, cg, cb] = color
  const SS = 3 // 每像素 3x3 采样抗锯齿
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let alpha = 0
      let r = 0
      let g = 0
      let b = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS
          const py = y + (sy + 0.5) / SS
          if (!inPin(px, py, false)) continue
          alpha++
          const isRing = !inPin(px, py, true)
          const isDot = gender
            ? personShape(px, py, gender)
            : inCircle(px, py, CX, CY - 2, DOT)
          if (isRing || isDot) {
            r += 255
            g += 255
            b += 255
          } else {
            r += cr
            g += cg
            b += cb
          }
        }
      }
      const total = SS * SS
      const idx = (y * SIZE + x) * 4
      if (alpha === 0) {
        out[idx] = 0
        out[idx + 1] = 0
        out[idx + 2] = 0
        out[idx + 3] = 0
      } else {
        out[idx] = Math.round(r / alpha)
        out[idx + 1] = Math.round(g / alpha)
        out[idx + 2] = Math.round(b / alpha)
        out[idx + 3] = Math.round((alpha / total) * 255)
      }
    }
  }
  return encodePNG(SIZE, SIZE, out)
}

/** 当前位置图标：外发光 + 白环 + 实心圆点 */
function renderDot(color) {
  const out = Buffer.alloc(SIZE * SIZE * 4)
  const [cr, cg, cb] = color
  const CX_D = SIZE / 2
  const CY_D = SIZE / 2
  const layers = [
    { r: 44, alpha: 0.16, color: [cr, cg, cb] }, // 光晕
    { r: 30, alpha: 1, color: [255, 255, 255] }, // 白环
    { r: 24, alpha: 1, color: [cr, cg, cb] }, // 主色圆
    { r: 9, alpha: 1, color: [255, 255, 255] } // 中心白点
  ]
  const SS = 4
  const total = SS * SS
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let a = 0
      let r = 0
      let g = 0
      let b = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS
          const py = y + (sy + 0.5) / SS
          const dist = Math.hypot(px - CX_D, py - CY_D)
          let sa = 0
          let sr = 0
          let sg = 0
          let sb = 0
          for (const layer of layers) {
            if (dist > layer.r) continue
            const la = layer.alpha
            sr = layer.color[0] * la + sr * (1 - la)
            sg = layer.color[1] * la + sg * (1 - la)
            sb = layer.color[2] * la + sb * (1 - la)
            sa = la + sa * (1 - la)
          }
          a += sa
          r += sr
          g += sg
          b += sb
        }
      }
      const idx = (y * SIZE + x) * 4
      if (a === 0) continue
      const alpha = a / total
      out[idx] = Math.round(r / a)
      out[idx + 1] = Math.round(g / a)
      out[idx + 2] = Math.round(b / a)
      out[idx + 3] = Math.round(alpha * 255)
    }
  }
  return encodePNG(SIZE, SIZE, out)
}

/**
 * 内置头像：彩色圆形 + 白环 + 白色人物轮廓
 * （personShape 坐标系在 pin 内，这里向下平移 13 使人物居中）
 */
function renderAvatar(color, gender) {
  const out = Buffer.alloc(SIZE * SIZE * 4)
  const [cr, cg, cb] = color
  const SS = 3
  const total = SS * SS
  const CX_A = 48
  const CY_A = 48
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let alpha = 0
      let r = 0
      let g = 0
      let b = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS
          const py = y + (sy + 0.5) / SS
          const d = Math.hypot(px - CX_A, py - CY_A)
          if (d > 46) continue
          alpha++
          const isRing = d > 40
          const isPerson = personShape(px, py - 13, gender)
          if (isRing || isPerson) {
            r += 255
            g += 255
            b += 255
          } else {
            r += cr
            g += cg
            b += cb
          }
        }
      }
      const idx = (y * SIZE + x) * 4
      if (alpha === 0) {
        out[idx] = 0
        out[idx + 1] = 0
        out[idx + 2] = 0
        out[idx + 3] = 0
      } else {
        out[idx] = Math.round(r / alpha)
        out[idx + 1] = Math.round(g / alpha)
        out[idx + 2] = Math.round(b / alpha)
        out[idx + 3] = Math.round((alpha / total) * 255)
      }
    }
  }
  return encodePNG(SIZE, SIZE, out)
}

const dir = path.join(__dirname, '..', 'assets')
fs.mkdirSync(dir, { recursive: true })
Object.entries(COLORS).forEach(([name, color]) => {
  const file = path.join(dir, `pin-${name}.png`)
  fs.writeFileSync(file, name === 'me' ? renderDot(color) : render(color))
})

Object.entries(PERSONS).forEach(([name, opt]) => {
  const file = path.join(dir, `pin-${name}.png`)
  fs.writeFileSync(file, render(opt.color, opt.gender))
})

Object.entries(AVATARS).forEach(([name, opt]) => {
  const file = path.join(dir, `${name}.png`)
  fs.writeFileSync(file, renderAvatar(opt.color, opt.gender))
})
