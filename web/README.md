# ShareMe Web

基于 **ShareMe** 核心设计思路重写的纯前端 / Web 版近场音乐同步播放器。**零外部 npm 依赖**，开箱即用。

详见原工程的核心思路分析：[CORE_DESIGN.md](file:///home/leavesgeek/ShareMe/CORE_DESIGN.md)。

## 特性
- **4 位数字口令配对**（还原原版拨号盘体验）：先进入房间的设备自动成为 **Host**，后加入为 **Client**。
- **双模式通信**：
  - **纯前端模式（`BroadcastChannel`）**：无需任何后端，直接部署 `public/` 到任意静态页面，或在同一浏览器打开两个标签页即可体验完整同步。
  - **局域网多设备模式（WebSocket + HTTP）**：在同一 Wi-Fi / 手机热点下运行 `node server.mjs`，多台手机打开页面输入相同口令即可跨设备同步。
- **NTP 风格 RTT 时钟校准**：双向 `ping/pong`（`t0, t1, t2, t3`）过滤离群 RTT，计算更稳定的 `clockOffset`。
- **平滑漂移校正**：使用 Anchor 时间线 + `playbackRate` 微调（小偏差平滑追赶，大偏差才 `seek`），告别爆音。
- **真正的独立左右声道音量控制**：基于 Web Audio API 的 `ChannelSplitterNode -> GainNode(L/R) -> ChannelMergerNode`，提供 **左声道 / 立体声 / 右声道** 一键预设。
- **内置合成演示曲目 + 本地音频上传**：无 MP3 也可立即播放测试，Host 上传本地 MP3/WAV/OGG 后可通过局域网共享给房间内所有设备。

## 快速启动

### 方式 1：局域网多设备模式（推荐）
```bash
cd /home/leavesgeek/shareme-web
node server.mjs
```
启动后会打印本机访问地址和局域网 IP（默认端口 `3000`）。两台设备打开同一个地址，输入相同的 4 位数字口令即可配对同步。

### 方式 2：纯前端零后端模式
直接将 `public/` 目录部署到静态服务器（如 GitHub Pages / Vercel / `npx serve public`），在页面顶部选择 **纯前端模式 (BroadcastChannel)**，打开两个标签页输入相同的 4 位口令即可体验。

## 运行自检测试
```bash
node test-sync.mjs
```

## 目录结构
- `server.mjs`：零依赖 Node.js 静态资源托管 + RFC 6455 WebSocket 房间信令 + 局域网音频文件中转
- `public/sync-engine.js`：NTP 风格时钟校准与 Anchor 播放漂移计算（纯 ES 模块，可独立单测）
- `public/audio-engine.js`：Web Audio API 独立左右声道管线、内置演示音轨合成与音频播放
- `public/transport.js`：统一通信层（支持 `BroadcastChannel` 与 `WebSocket` 双模式）
- `public/app.js`：状态管理与 UI 交互
- `public/index.html` / `public/styles.css`：现代化响应式播放器界面
