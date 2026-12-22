<p align="right">
  <strong>简体中文</strong> · <a href="README.md">English</a>
</p>

# Android Live 安卓真机

在任务侧边栏以 60fps 实时查看和操作安卓真机。你和 Agent 可以操作同一台手机，也可以让 Agent 在独立的
后台画面里工作，你照常用自己的手机。

## 能做什么

- **实时画面与操作**：触控、滚动、键盘（支持输入法）、系统按键、旋转、关闭手机屏幕。
- **多台手机同时看**：最多并排显示六台，可以把你的操作同步到每一台。
- **剪贴板、声音、截图与录屏**：手机和电脑互相复制粘贴，在电脑上播放手机声音，录成 MP4。
- **传文件**：把文件拖到画面上就传到手机，APK 会直接安装。
- **USB 或 Wi-Fi**：用 USB 准备好 Wi-Fi，或用二维码、配对码配对；插线、拔线时画面会自动跟着切换。
- **Agent 工具**：点击、滑动、输入、启动 App、读取画面元素、截图、录屏、传文件，以及不打扰你的后台画面。

## 开始之前

1. 安装 [Android SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools)（adb）。macOS 可以执行 `brew install android-platform-tools`。
2. 在手机上打开**开发者选项 → USB 调试**，接上数据线后点**允许**；或在侧边栏用 Wi-Fi 连接（Android 11 以上）。
3. 告诉 Agent 打开手机，例如：“在侧边栏打开我的安卓手机。”

## 要求与限制

| 功能 | 需要 |
| --- | --- |
| 实时画面、触控、输入、传文件、录屏 | Android 5 以上 |
| 后台画面 | Android 10 以上 |
| 手机声音、读取画面元素、无线配对 | Android 11 以上 |

- 在 macOS 上开发和测试。Windows 和 Linux 上不支持剪贴板同步、从侧边栏保存截图和二维码配对，Agent 截图另外需要 `ffmpeg`，其余功能没有测试过。
- 银行类等受保护的 App 可能显示黑屏，或拒绝在后台画面打开。

## 隐私

- 插件只通过 adb 和你的手机通信，并在本机（`127.0.0.1`，由随机令牌保护）提供页面；没有服务器，自己不会把内容发到别处。
- 和其他工具一样，Agent 读到的内容会交给你使用的 AI 模型：截图、画面文字，以及设备列表（包含 SIM 卡的电话号码和 ICCID）。
- 实时画面打开时，手机上复制的文字会同步到电脑剪贴板（macOS）。把电脑剪贴板自动同步到手机默认关闭。
- 手机名称、你填写的号码和最近的 Wi-Fi 地址只存在这台电脑上（macOS 在 `~/Library/Application Support/Android Live`，其他系统在 `~/.config/android-live`）。

## 开发

- `i18n.js` 存放界面文字的所有语言版本；`node --test .tests/android-live.test.mjs` 会检查有没有遗漏。
- `helper/build.sh` 用 `helper/*.java` 构建 `bin/android-live-ui.dex`。
- `bin/scrcpy-server` 和 `node/vendor/mediabunny.cjs` 是未经修改的上游发布文件，见 `THIRD-PARTY-LICENSES.txt`。
