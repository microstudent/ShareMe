<div align="center">

<img src="pic/logo.png" width="88" height="88" alt="ShareMe Logo" />

# ShareMe

**多设备近场音乐同步播放器（Android & Web）**  
**Synchronized Multi-Device Music Player (Android & Web)**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Android%20%7C%20Web-brightgreen.svg)](#-快速开始)
[![Language](https://img.shields.io/badge/Language-CN%20%2F%20EN-orange.svg)](#english)

[中文](#-中文) · [English](#english) · [技术方案 / Design](CORE_DESIGN.md) · [更新日志 / Changelog](CHANGELOG.md)

</div>

---

## 🇨🇳 中文

### 这是什么？
输入同一个 **4 位数字口令**，多台手机或电脑即可自动配对并同步播放同一首歌；支持**左右声道独立调节音量**（两台设备可组成双声道立体声）。

### 统一同步方案（Android & Web）
两端采用同一套简洁的时钟同步原理：
1. **NTP 双向校时**：进房快速发 6 次 `ping/pong`（`t0, t1, t2, t3`），取最小 RTT 样本中位数得到时钟偏移。
2. **预约同一时刻起播**：Host 广播未来的播放锚点 `[startAt, trackPos]`，所有设备在同一个服务端时间戳同时起播（Web 端直接调度到声卡硬件时钟 `AudioBufferSourceNode.start(when, offset)`）。
3. **温和健康检查**：设备晶振误差极小，正常播放中不频繁 `seek`；仅在连续 3 秒漂移超过 `150ms` 时重新对齐，彻底避免卡顿与断续。
4. **独立双声道 + 硬件延迟微调**：Web 端提供独立 `L/R` 声道增益控制与 `-200ms ~ +200ms` 本机输出延迟补偿。

详细原理见 [CORE_DESIGN.md](CORE_DESIGN.md)。

### 目录结构
```text
ShareMe/
├── app/                   # Android 客户端（SyncClock + Wi-Fi Direct + RTSP/WebSocket）
├── web/                   # Web 客户端（零依赖 Web Audio + Cloudflare Workers / 本地 WebSocket）
├── libstreaming/          # Android RTSP / RTP 音频流模块
├── AndroidAsync/          # Android WebSocket / HTTP 库
├── bouncyfastscroller/    # Android 列表快速滚动组件
├── CORE_DESIGN.md         # 简洁技术方案说明
└── .github/               # Issue / PR 开源模板
```

### 快速开始
- **Web（在线体验）**：[https://blog.51kwin.com/playground/shareme/](https://blog.51kwin.com/playground/shareme/)（已接入 Cloudflare Workers + Durable Objects）。
- **Web（本地局域网 / 零后端）**：
  ```bash
  cd web
  node server.mjs        # 启动局域网服务 http://<局域网IP>:3000
  node test-sync.mjs     # 运行同步算法单测
  ```
- **Android**：
  ```bash
  ./gradlew assembleDebug
  ```
  两台设备开启 Wi-Fi Direct，输入相同 4 位数字口令即可配对。

### 参与贡献
欢迎提交 Issue / PR，详见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

---

## English

### Overview
Enter the same **4-digit PIN** on two or more devices to pair automatically and play music in sync, with **independent Left/Right stereo volume control** for dual-device stereo setups.

### Unified Sync Architecture (Android & Web)
Both platforms share the same first-principles sync model:
1. **NTP-style Calibration**: 6 fast `ping/pong` exchanges on join (`t0, t1, t2, t3`); median offset from the lowest-RTT half rejects jitter.
2. **Scheduled Start**: Host broadcasts a future anchor `[startAt, trackPos]` so all devices start at the same server timestamp (on Web, scheduled directly on `AudioBufferSourceNode.start(when, offset)`).
3. **Gentle Drift Check**: No aggressive seeking during playback. Devices only resync if drift exceeds `150ms` for 3 consecutive seconds.
4. **Stereo Split & Latency Offset**: True independent L/R gain control plus a per-device `-200ms ~ +200ms` hardware output compensation slider on Web.

See [CORE_DESIGN.md](CORE_DESIGN.md) for details.

### Structure
- `app/` — Android app (`SyncClock`, Wi-Fi Direct, RTSP/WebSocket)
- `web/` — Zero-dependency Web app (`AudioBufferSourceNode`, WebSocket, LAN server, Cloudflare Worker)
- `libstreaming/`, `AndroidAsync/`, `bouncyfastscroller/` — Android modules

### Quick Start
- **Web (live demo)**: [https://blog.51kwin.com/playground/shareme/](https://blog.51kwin.com/playground/shareme/)
- **Web (local LAN)**: `cd web && node server.mjs` (or run `node test-sync.mjs` for unit tests)
- **Android**: `./gradlew assembleDebug` (JDK 17+, Android SDK 34)

### License
[MIT](LICENSE)
