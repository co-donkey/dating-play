/**
 * 云函数 userip：返回调用者的公网 IP（无需任何权限校验，只读不写）。
 * 客户端小程序无法直接获取公网 IP，登录记录用它把 IP 写入 user 表。
 * 返回：{ ok: true, ip: 'x.x.x.x' }
 */
const cloud = require('wx-server-sdk')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })

exports.main = async () => {
  const { CLIENTIP } = cloud.getWXContext()
  return { ok: true, ip: CLIENTIP || '' }
}
