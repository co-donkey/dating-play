/** 兼容旧调用：健身馆搜索 = keyword「健身」的通用 POI 搜索 */
const poi = require('./poi.js')

function searchGyms(city, opts) {
  return poi.searchPois('健身', city, opts)
}

function toMarkers(list) {
  return poi.toMarkers(list)
}

module.exports = {
  searchGyms,
  toMarkers,
  MARKER_BASE: poi.MARKER_BASE
}
