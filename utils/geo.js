/**
 * 距离 / 时间估算工具（纯前端计算，不依赖地图服务）
 */

const R = 6371000 // 地球平均半径（米）

function rad(d) {
  return (d * Math.PI) / 180
}

/**
 * 两点球面距离（米），入参 { latitude, longitude }
 */
function metersBetween(a, b) {
  const dLat = rad(b.latitude - a.latitude)
  const dLng = rad(b.longitude - a.longitude)
  const s =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) * Math.sin(dLng / 2)
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)))
}

/** 距离文案：100 米以内显示米数，其余统一用 km（如 80m / 0.1km / 2.4km） */
function formatDistance(m) {
  if (m == null) return ''
  if (m < 100) return Math.round(m) + 'm'
  return (m / 1000).toFixed(1) + 'km'
}

/**
 * 方位文案：从 from 指向 to 的八方位（北 / 东北 / 东 …）
 * 以正北为 0°、顺时针递增，每 45° 一个方位
 */
function directionText(from, to) {
  if (!from || !to) return ''
  const dLat = to.latitude - from.latitude
  const dLng = (to.longitude - from.longitude) * Math.cos(rad(from.latitude))
  if (dLat === 0 && dLng === 0) return '正北'
  // atan2(东分量, 北分量) → 与正北的夹角（顺时针）
  let deg = (Math.atan2(dLng, dLat) * 180) / Math.PI
  if (deg < 0) deg += 360
  const names = ['正北', '东北', '正东', '东南', '正南', '西南', '正西', '西北']
  return names[Math.round(deg / 45) % 8]
}

/** 分钟文案：8分钟 / 1.5小时 */
function formatMinutes(min) {
  if (min < 1) return '1分钟'
  if (min < 60) return Math.round(min) + '分钟'
  return (min / 60).toFixed(1) + '小时'
}

/** 步行速度约 80m/min，骑行约 250m/min */
const SPEED = {
  walk: 80,
  bike: 250
}

function estimateTexts(meters) {
  return {
    walkText: formatMinutes(meters / SPEED.walk),
    bikeText: formatMinutes(meters / SPEED.bike)
  }
}

module.exports = {
  metersBetween,
  formatDistance,
  formatMinutes,
  estimateTexts,
  directionText
}
