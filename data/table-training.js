/**
 * 数据表格：训练场馆（「训练场馆」菜单里通过地图选点新增的记录）
 *
 * 列：id | price | name | subtitle | desc | address | latitude | longitude | city | images | venueType | courtCount | hasFence | hasLight | hasCourt | hasNet | openMode | openStart | openEnd | openStart2 | openEnd2 | openTime | createdAt
 *   price: paid 收费（红色标记）/ free 免费（绿色标记）
 *   images: 描述页面上传的图片本地路径数组
 *
 * 说明：小程序运行环境无法写包内文件，运行时新增的记录保存在 wx.storage 的 table_training，
 *       读取时与本文件的 rows 合并（表格文件的 rows 在前，运行时新增在后）。
 */
module.exports = {
  name: '训练场馆',
  storageKey: 'table_training',
  columns: ['id', 'price', 'name', 'subtitle', 'desc', 'address', 'latitude', 'longitude', 'city', 'images', 'venueType', 'courtCount', 'hasFence', 'hasLight', 'hasCourt', 'hasNet', 'openMode', 'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime', 'createdAt'],
  rows: []
}
