/**
 * 城市索引与集合名映射（与小程序 data/city.json 保持一致，云函数目录内自带一份 city.json）。
 * 城市相关集合名 = 原集合名 + 三位城市序号，如 fit + 001 → fit001。
 */
const CITY_LIST = require('./city.json')
const DEFAULT_CITY = '北京'
const DEFAULT_CITY_CODE = '001'

function padCode(v) {
  const s = String(v == null ? '' : v).trim()
  if (/^\d{1,3}$/.test(s)) return ('000' + s).slice(-3)
  return ''
}

function normalizeCity(value) {
  return String(value == null ? '' : value).trim() || DEFAULT_CITY
}

/** 城市名 → 三位序号（未知城市回退北京 001） */
function cityCode(city) {
  const name = normalizeCity(city)
  const hit = CITY_LIST.find((c) => c && String(c.name || '').trim() === name)
  return hit ? (padCode(hit.code) || DEFAULT_CITY_CODE) : DEFAULT_CITY_CODE
}

/** 城市相关集合名：base + 三位序号 */
function cityTable(base, city) {
  return String(base || '') + cityCode(city)
}

/** 全部城市名（按 city.json 顺序） */
function allCityNames() {
  return CITY_LIST.map((c) => String((c && c.name) || '').trim()).filter(Boolean)
}

/** 城市名列表 → 去重后的三位序号列表 */
function cityCodesFor(cities) {
  const out = []
  ;(Array.isArray(cities) ? cities : []).forEach((c) => {
    const code = cityCode(c)
    if (code && out.indexOf(code) < 0) out.push(code)
  })
  return out
}

/** 城市名是否在 city.json 索引表内（未知城市不能安全拼集合名，避免落到默认城市分表） */
function isKnownCity(value) {
  const name = String(value == null ? '' : value).trim()
  return CITY_LIST.some((c) => c && String(c.name || '').trim() === name)
}

/** 管理员授权城市列表（兼容数组 / 逗号分隔字符串，去重、去空、过滤未知城市） */
function normalizeCities(value) {
  const raw = Array.isArray(value)
    ? value
    : String(value == null ? '' : value).split(/[、,，]/)
  const out = []
  raw.forEach((v) => {
    const name = String(v == null ? '' : v).trim()
    if (name && isKnownCity(name) && out.indexOf(name) < 0) out.push(name)
  })
  return out
}

module.exports = {
  CITY_LIST,
  DEFAULT_CITY,
  DEFAULT_CITY_CODE,
  padCode,
  normalizeCity,
  normalizeCities,
  isKnownCity,
  cityCode,
  cityTable,
  allCityNames,
  cityCodesFor
}
