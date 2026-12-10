---
name: miniprogram-dev
description: 微信小程序开发实操：项目结构与配置、WXML/WXSS/JS 页面与组件、生命周期、数据绑定与 setData 性能、网络请求与 wx.login 登录、云开发与自建后端取舍、分包与包体积、提审前自查、真机调试与发布。用户要新建或修改小程序、排查小程序报错、优化性能或准备提审上线时使用。
---

# 微信小程序开发

## 工作流程

1. **摸清现状**：原生还是跨端框架、基础库版本、是否已有项目、后端是云开发还是自建。能读取文件时，先看 `app.json`、`project.config.json` 和相关页面再动手。
2. **明确交付物**：一个页面、一个组件、一段请求封装，还是一份排查结论。
3. **给完整代码**：页面四件套一起给并标明路径；改旧代码只给改动处并说明原因。
4. **说清怎么验证**：开发者工具里看什么，真机上测什么。
5. **规则类内容加提醒**：接口权限、类目资质、审核要求、包体积上限等以微信开放文档和公众平台当前规则为准。

细节参考：
- 登录与请求封装：`references/login-and-request.md`
- 性能、分包与包体积：`references/performance-and-packages.md`
- 提审前自查清单：`references/review-checklist.md`

## 项目结构与配置

```
├── app.js / app.json / app.wxss   应用入口、全局配置、全局样式
├── sitemap.json                   页面是否允许被微信搜索收录
├── pages/<页面名>/                 每个页面同名的 .js .json .wxml .wxss
├── components/                    自定义组件
├── services/                      按业务拆分的接口调用
├── utils/request.js               统一请求封装
└── project.config.json            开发者工具与项目设置
```

- `pages` 的第一项是启动页；新页面必须在 `pages` 或分包的 `pages` 中登记才能跳转。
- tabBar 页面只能用 `wx.switchTab` 进入；页面栈有层数上限，深层跳转改用 `wx.redirectTo` 或 `wx.reLaunch`。
- 页面 `.json` 可覆盖窗口配置，并用 `usingComponents` 引入组件。
- 环境区分：用 `wx.getAccountInfoSync().miniProgram.envVersion`（develop / trial / release）切换接口地址，不要手改代码发版。
- AppSecret 绝不放进小程序代码和仓库。

## 页面与组件

WXML 要点：
- `wx:for` 一定带 `wx:key`（唯一 id，或纯数字/字符串列表用 `*this`）。
- `wx:if` 会销毁和重建节点，`hidden` 只切换显示；频繁切换用 `hidden`。
- `bindtap` 会冒泡，`catchtap` 阻止冒泡；参数用 `data-*` 传，在 `e.currentTarget.dataset` 里取。
- 模板里不能调用页面方法做计算；格式化放到 JS 里先算好，或用 WXS。

WXSS 要点：以 750rpx 为设计稿全宽；组件样式默认隔离，外部要改组件样式用 `externalClasses` 或 `styleIsolation` 配置。

自定义组件骨架：

```js
Component({
  options: { multipleSlots: true },
  properties: {
    item: { type: Object, value: {} },
    selected: { type: Boolean, value: false }
  },
  data: { expanded: false },
  observers: {
    'item.status'(status) {
      this.setData({ statusText: status === 1 ? '已完成' : '进行中' })
    }
  },
  lifetimes: {
    attached() {},
    detached() { clearTimeout(this.timer) }
  },
  methods: {
    onTap() {
      this.triggerEvent('select', { id: this.data.item.id })
    }
  }
})
```

页面里使用：`<order-card item="{{order}}" bind:select="onSelect" />`，事件参数在 `e.detail` 里。

## 生命周期

| 对象 | 顺序与用途 |
| --- | --- |
| App | `onLaunch`（只一次，做初始化和登录）→ `onShow` / `onHide`（前后台切换）；`onError` 收集错误 |
| 页面 | `onLoad(options)` 取参数、发首屏请求 → `onShow` 每次显示都执行 → `onReady` 首次渲染完成 → `onHide` / `onUnload` |
| 组件 | `created`（不能 setData）→ `attached` 初始化 → `ready` → `detached` 清理；`pageLifetimes` 感知所在页面的 show / hide |

常见坑：
- `onLaunch` 里异步登录，首页 `onLoad` 已经开始请求，拿不到 token。解决：把登录做成共享的 Promise，请求前统一等待（见 `references/login-and-request.md`）。
- 返回上一页需要刷新数据的，放在 `onShow`；只需一次的放在 `onLoad`。
- 定时器、事件监听、WebSocket 在 `onUnload` / `detached` 里清理。

## 数据绑定与 setData

- 只传变化的字段，用路径更新：`this.setData({ 'list[3].checked': true })`。
- 和渲染无关的数据不要放进 `data`，挂在 `this` 的其他属性上。
- 滚动、计时器、输入等高频事件里不要每次 setData，先合并或节流。
- 单次数据量别太大；分页加载用路径追加，不要整表重设：

```js
const start = this.data.list.length
const patch = {}
newItems.forEach((item, i) => { patch[`list[${start + i}]`] = item })
this.setData(patch)
```

- 页面切到后台后停止 setData；依赖渲染结果的逻辑放在 setData 的回调里。

## 网络请求与登录

- `wx.request` 的域名要在后台配置为合法域名并使用 HTTPS；开发者工具里可以临时关闭校验，真机和上线必须配好。
- 统一封装请求：基础地址、登录态请求头、统一错误提示、登录态失效时重新登录一次再重试。
- 登录主线：`wx.login` 拿 code → 发给自己的后端 → 后端调用 code2Session 拿到 openid 和 session_key → 后端签发自己的登录态（如 token）返回前端。session_key 不下发到前端。
- 手机号、头像昵称的获取方式调整过多次，按开放文档当前推荐的组件和接口实现。

完整代码和安全清单见 `references/login-and-request.md`。

## 云开发还是自建后端

| 考虑点 | 云开发 | 自建后端 |
| --- | --- | --- |
| 上手速度 | 快，免服务器和域名配置 | 要准备服务器、域名、HTTPS、部署 |
| 运维 | 平台托管 | 自己负责监控、扩容、备份 |
| 已有系统对接 | 需要额外打通 | 直接复用现有接口和数据库 |
| 多端复用（App、H5、后台） | 较受限 | 一套接口多端共用 |
| 费用 | 按平台当前套餐计费 | 服务器与带宽成本 |
| 迁移成本 | 数据和函数与平台绑定较深 | 自主可控 |

建议：验证想法、纯小程序的小项目、没有后端同学的团队，先用云开发；已有业务系统、要多端共用、对数据可控性要求高的，用自建后端。价格与配额请看云开发当前的官方说明，不要凭印象报数。

## 分包与包体积（摘要）

- 主包只放启动页、tabBar 页和它们的公共依赖，其余按业务拆分包。
- 图片、字体、音视频放 CDN，不要打进代码包。
- 用开发者工具的代码依赖分析找出未使用的文件和过大的依赖。
- 主包、单个分包和整体都有体积上限，以开发者工具提示和官方文档为准。

配置示例和排查顺序见 `references/performance-and-packages.md`。

## 提审前自查（摘要）

提交前至少核对：类目与资质是否匹配、功能是否完整可用、是否填写并遵守用户隐私保护指引、拒绝授权后是否还能正常使用、有无诱导分享、是否给审核人员准备了测试账号和说明。完整清单见 `references/review-checklist.md`，每一项都请对照公众平台当前的审核规范确认。

## 真机调试与发布

1. **模拟器自测**：开发者工具编译，看控制台报错、网络面板和 AppData。
2. **预览**：扫码在真机打开，重点测 iOS 与 Android 的差异。
3. **真机调试**：用开发者工具的真机调试查看真机上的日志和请求；也可以在体验版里用 `wx.setEnableDebug({ enableDebug: true })` 打开调试面板，正式版记得关掉。
4. **上传与体验版**：开发者工具上传代码，填写版本号和说明；在公众平台把这个版本设为体验版，并添加体验成员。
5. **提交审核**：填写功能说明、测试账号和需要审核人员注意的路径。
6. **发布**：审核通过后在后台发布；后台提供分阶段发布、版本回退等能力时，按需使用。
7. **更新提示**：用 `wx.getUpdateManager()` 监听新版本，在 `onUpdateReady` 里提示用户重启。

真机常见差异：
- iOS 解析 `"2024-05-01 10:00"` 这类日期会失败，改用 `"2024/05/01 10:00"` 或时间戳。
- 图片和接口都必须是 HTTPS；未配置的域名在真机上会直接请求失败。
- 本地缓存有容量上限，不要把大列表整份写进 Storage。
- 安全区：底部固定按钮用 `env(safe-area-inset-bottom)` 留出空间。

## 回复检查

交付前自查：代码是否完整并标明路径；是否说明了验证方法；是否把密钥留在服务端；涉及规则和上限的地方是否提醒以官方文档为准。
