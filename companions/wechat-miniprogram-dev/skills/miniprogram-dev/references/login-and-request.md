# 登录与请求封装

## 登录时序

```
小程序                         自己的后端                      微信接口
  │ wx.login() 得到 code          │                               │
  │──── POST /auth/login {code} ─▶│                               │
  │                               │── code2Session(appid, secret, code) ─▶│
  │                               │◀──── openid、session_key 等 ──────────│
  │                               │ 查找或创建用户，签发自己的 token        │
  │◀──── { token, expiresAt } ────│ session_key 只存在服务端               │
  │ 保存 token，之后的请求都带上     │                               │
```

要点：
- code 只能用一次，且有效期很短，拿到就立刻发给后端。
- 后端调用 code2Session 需要 appid 和 AppSecret，接口地址、参数和返回字段以微信开放文档为准。
- openid 是用户在这个小程序里的标识；需要在多个应用之间识别同一用户时，再了解 unionid 的获取条件。
- 后端签发的 token 要有过期时间；过期后前端重新走一遍登录即可，不需要用户操作。

## 前端：utils/request.js

```js
const BASE_URLS = {
  develop: 'https://dev-api.example.com',
  trial: 'https://test-api.example.com',
  release: 'https://api.example.com'
}
const env = wx.getAccountInfoSync().miniProgram.envVersion
const BASE_URL = BASE_URLS[env] || BASE_URLS.release

let loginPromise = null

function login() {
  if (loginPromise) return loginPromise
  loginPromise = new Promise((resolve, reject) => {
    wx.login({
      success: ({ code }) => {
        wx.request({
          url: `${BASE_URL}/auth/login`,
          method: 'POST',
          data: { code },
          success: (res) => {
            if (res.statusCode === 200 && res.data.token) {
              wx.setStorageSync('token', res.data.token)
              resolve(res.data.token)
            } else {
              reject(new Error('登录失败'))
            }
          },
          fail: reject
        })
      },
      fail: reject
    })
  }).finally(() => { loginPromise = null })
  return loginPromise
}

async function ensureToken() {
  return wx.getStorageSync('token') || login()
}

function send(options, token) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: `${BASE_URL}${options.url}`,
      method: options.method || 'GET',
      data: options.data,
      header: { Authorization: `Bearer ${token}`, ...options.header },
      timeout: options.timeout || 15000,
      success: resolve,
      fail: reject
    })
  })
}

async function request(options, retried = false) {
  const token = await ensureToken()
  const res = await send(options, token)
  if (res.statusCode === 401 && !retried) {
    wx.removeStorageSync('token')
    return request(options, true)
  }
  if (res.statusCode >= 200 && res.statusCode < 300) return res.data
  const message = (res.data && res.data.message) || '网络开小差了，请稍后再试'
  if (!options.silent) wx.showToast({ title: message, icon: 'none' })
  throw Object.assign(new Error(message), { statusCode: res.statusCode })
}

module.exports = { request, login }
```

使用：`const { request } = require('../../utils/request')`，然后 `await request({ url: '/orders', data: { page: 1 } })`。

说明：
- `loginPromise` 保证同一时间只发起一次登录，`onLaunch` 和首页 `onLoad` 并发请求也不会重复登录。
- 401 只重试一次，避免死循环。
- 需要静默失败的请求（如埋点）传 `silent: true`。

## 后端：登录接口示意（Node.js 18+）

```js
app.post('/auth/login', async (req, res) => {
  const { code } = req.body
  if (!code) return res.status(400).json({ message: '缺少 code' })
  const params = new URLSearchParams({
    appid: process.env.WX_APPID,
    secret: process.env.WX_SECRET,
    js_code: code,
    grant_type: 'authorization_code'
  })
  const wx = await fetch(`https://api.weixin.qq.com/sns/jscode2session?${params}`).then((r) => r.json())
  if (!wx.openid) return res.status(401).json({ message: '登录失败，请重试' })
  const user = await users.findOrCreateByOpenid(wx.openid, wx.unionid)
  await sessions.saveSessionKey(user.id, wx.session_key)
  const token = signToken({ uid: user.id }, { expiresIn: '7d' })
  res.json({ token })
})
```

- AppSecret 从环境变量或密钥管理读取，不写进代码仓库。
- 不要把 `session_key`、完整的微信返回结果写进日志。
- 接口和字段以开放文档当前版本为准，上线前用真实 code 联调一次。

## 手机号与头像昵称

- **手机号**：用 `<button open-type="getPhoneNumber" bindgetphonenumber="onPhone">`，在回调里取 `e.detail.code` 发给后端，由后端调用开放文档中的手机号接口换取。这个能力有主体、费用和使用场景方面的要求，接入前请查阅当前文档。
- **头像昵称**：早年的直接获取接口已多次调整，按开放文档当前推荐的头像昵称填写方式实现（如 `open-type="chooseAvatar"` 的按钮和 `type="nickname"` 的输入框），并允许用户不填。
- **原则**：只在用户需要时再请求，说明用途；用户拒绝后，不影响其他功能的使用。

## 接口安全清单

- [ ] AppSecret、session_key、access_token 只存在服务端。
- [ ] access_token 由服务端统一获取、缓存和刷新，不要每个请求都去换（有效期和调用频率限制以文档为准）。
- [ ] 后端用自己签发的 token 识别用户，不信任前端传来的 openid 或 userId。
- [ ] 每个接口都校验"当前用户能不能操作这条数据"，防止改 id 越权查看他人订单。
- [ ] 加密数据的解密只在服务端做。
- [ ] 用户上传的文字和图片，按要求接入内容安全检测（接口以文档为准）。
- [ ] 日志里对手机号、身份证号等个人信息做脱敏。
