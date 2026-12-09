/**
 * 数据表格：免费球场（「免费球场」菜单里通过地图选点新增的记录）
 *
 * 列：id | price | name | subtitle | desc | address | latitude | longitude | city | images | venueType | courtCount | hasFence | hasLight | hasCourt | hasNet | openMode | openStart | openEnd | openStart2 | openEnd2 | openTime | createdAt
 *   price: free 免费 / paid 收费（决定地图标记颜色）
 *   images: 描述页面上传的图片本地路径数组
 *
 * 说明：小程序运行环境无法写包内文件，运行时新增的记录保存在 wx.storage 的 table_free，
 *       读取时与本文件的 rows 合并（表格文件的 rows 在前，运行时新增在后）。
 *       想落盘成表格文件时，可在开发者工具 Storage 面板导出 table_free，再按上面的列转 CSV。
 */
module.exports = {
  name: '免费球场',
  storageKey: 'table_free',
  columns: ['id', 'price', 'name', 'subtitle', 'desc', 'address', 'latitude', 'longitude', 'city', 'images', 'venueType', 'courtCount', 'hasFence', 'hasLight', 'hasCourt', 'hasNet', 'openMode', 'openStart', 'openEnd', 'openStart2', 'openEnd2', 'openTime', 'createdAt'],
  rows: []
}
