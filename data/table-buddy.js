/**
 * 数据表格：附近搭子（「附近搭子」菜单里通过地图选点新增的记录）
 *
 * 列：id | gender | avatar | voice | voiceDuration | video | videoThumb | name | subtitle | desc | address | latitude | longitude | city | images | createdAt
 *   gender: male 男（蓝） / female 女（粉） / 空 未知（黑色人物轮廓）
 *   avatar: 头像图片路径；voice / voiceDuration: 语音留言与时长（秒）
 *   video / videoThumb: 视频留言与封面
 *   name: 搭子昵称；desc: 人员描述
 *   sport: 入口运动类别（乒乓球 / 羽毛球 / 定制关键词；缺省视为乒乓球）
 *   locId: 约定场地 id（免费球场 / 运动场馆 / 云端 POI 场馆）
 *   images: 描述页面上传的图片本地路径数组
 *
 * 说明：小程序运行环境无法写包内文件，运行时新增的记录保存在 wx.storage 的 table_buddy，
 *       读取时与本文件的 rows 合并（表格文件的 rows 在前，运行时新增在后）。
 */
module.exports = {
  name: '附近搭子',
  storageKey: 'table_buddy',
  columns: [
    'id',
    'gender',
    'avatar',
    'voice',
    'voiceDuration',
    'video',
    'videoThumb',
    'name',
    'subtitle',
    'desc',
    'sport',
    'locId',
    'address',
    'latitude',
    'longitude',
    'city',
    'images',
    'createdAt'
  ],
  rows: []
}
