/**
 * 腾讯位置服务 Key（WebServiceAPI）唯一配置处：
 * 在腾讯位置服务控制台「应用管理 → 我的应用」复制已分配额度的 Key 替换下方字符串；
 * 需开启 WebServiceAPI，并把 apis.map.qq.com 加入小程序 request 合法域名。
 * 全项目（POI 搜索 / 逆地理编码）统一读取这里，改完重新编译小程序即可生效。
 */
const LBS_KEY = 'YWGBZ-PNFCZ-AKNX4-723OZ-FA6EF-G3BKB'  //'TJXBZ-ST6L4-KYMUE-FFHEL-KDIXS-KWFSD'

module.exports = { LBS_KEY }
