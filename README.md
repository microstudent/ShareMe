<div align="center">

<img src="pic/logo.png" width="88" height="88" alt="ShareMe Logo" />

# ShareMe

**基于 Wi-Fi Direct / Web 的近场多人音乐同步播放器**  
**Face-to-Face Synchronized Music Player for Android & Web**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Android%20%7C%20Web-brightgreen.svg)](#-快速开始--quick-start)
[![Language](https://img.shields.io/badge/Language-CN%20%2F%20EN-orange.svg)](#english)

[中文文档](#-中文文档) · [English](#english) · [核心设计 / Core Design](CORE_DESIGN.md) · [更新日志 / Changelog](CHANGELOG.md)

<br />

<img src="pic/Screenshot.png" width="42%" alt="ShareMe Screenshot" />

</div>

---

## 🇨🇳 中文文档

### 项目简介
**ShareMe** 是一个面向「面对面 / 近场」场景的音乐同步播放工具。无需复杂配置，只要输入相同的 **4 位数字口令**，多台设备即可自动配对、确定主从角色（Host / Client），并同步播放同一首音乐。同时支持**左右声道独立调节音量**，让两台手机可以各自担任左、右声道，组成简易立体声音箱。

### 核心特性
- **4 位口令近场配对**：拨号盘输入口令自动发现并配对，先加入者成为 Host，后加入者成为 Client。
- **同步播放控制**：支持播放、暂停、切歌、进度同步与播放列表下发。
- **独立双声道音量**：支持 L / R 声道独立调节（左机仅左声道、右机仅右声道）。
- **核心原理沉淀**：详见 [CORE_DESIGN.md](CORE_DESIGN.md)，包含原版 Android 架构拆解、NTP 风格 RTT 时钟校准改进方案与纯前端 Web 等价实现映射。

### 模块结构
```text
ShareMe/
├── app/                   # Android 主应用（Kotlin + Java）
├── libstreaming/          # RTSP / RTP 音频流模块
├── AndroidAsync/          # WebSocket / HTTP 异步网络库
├── bouncyfastscroller/    # 列表快速滚动 UI 组件
├── CORE_DESIGN.md         # 核心设计思路与 Web 化改造文档
└── .github/               # Issue / PR 标准开源模板
```

### 架构流程
```mermaid
flowchart LR
    A["输入 4 位口令"] --> B["Wi-Fi Direct DNS-SD 发现"]
    B --> C{"比较时间戳"}
    C -->|较早发起| D["Host / Group Owner\nRTSP :7236 + WebSocket :9000"]
    C -->|较晚发起| E["Client\n拉流解码 + 时钟校准"]
    D -->|同步控制 & 时间戳| E
    D -->|RTSP 音频流| E
```

### 快速开始
#### 方式一：Android 客户端
- 环境要求：Android Studio（含 JDK 17+）、Android SDK 34
- 构建命令：
  ```bash
  ./gradlew assembleDebug
  ```
- 使用步骤：两台手机开启 Wi-Fi Direct，安装并打开应用，输入相同 4 位数字口令完成配对即可同步播放。

#### 方式二：Web / 纯前端版本
- 如果你希望通过浏览器或纯前端技术栈体验 ShareMe 的核心思路（含 **NTP 风格 RTT 时钟校准**、**`playbackRate` 平滑漂移校正** 与 **Web Audio API 独立左右声道**），请查看配套文档 [CORE_DESIGN.md](CORE_DESIGN.md) 及独立 Web 实现目录。

### 当前状态与已知局限
- 本项目源于 2017 年的 Android 实验工程，已完成部分关键 Bug 修复与开源规范化（移除重复空文件、清理多余权限、补充 Android 12–14 `PendingIntent` 兼容标志、修复 `CompositeDisposable` 状态判断与 `WifiDirect` 重复扫描问题）。
- 完整重构方向：建议逐步迁移至 Media3/ExoPlayer、NTP 双向 RTT 校准与 Kotlin 协程/Compose。
- 依赖 Wi-Fi Direct，部分 Android 机型兼容性存在差异。

### 参与贡献
欢迎提交 Issue 和 Pull Request！请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

---

## English

### Overview
**ShareMe** is a face-to-face synchronized music player designed for nearby devices. By entering the same **4-digit PIN**, devices automatically pair, elect a **Host** and **Client(s)**, and play the same track in sync. With **independent Left/Right stereo volume control**, two phones can act as a portable stereo speaker pair.

### Key Features
- **4-Digit PIN Pairing**: Dialpad-based discovery and automatic pairing; the earliest peer becomes the Host (Group Owner).
- **Synchronized Playback**: Shared play, pause, track switching, playlist sync, and timing beats over WebSocket.
- **Independent Stereo Volume**: Separate Left / Right channel gain sliders for dual-device stereo setups.
- **Web Migration Blueprint**: See [CORE_DESIGN.md](CORE_DESIGN.md) for the complete design breakdown, NTP-style clock calibration upgrade, and Android-to-Web mapping.

### Project Structure
- `app/` — Main Android application (Kotlin + Java)
- `libstreaming/` — RTSP / RTP audio streaming library
- `AndroidAsync/` — Asynchronous WebSocket / HTTP library
- `bouncyfastscroller/` — Bouncy fast-scroller RecyclerView widget
- `CORE_DESIGN.md` — Architecture & Web rewrite design notes
- `.github/` — Standard GitHub Issue & PR templates

### Quick Start
#### Android
- Prerequisites: Android Studio (JDK 17+), Android SDK 34
- Build:
  ```bash
  ./gradlew assembleDebug
  ```
- Run: Enable Wi-Fi Direct on two devices, launch ShareMe, enter the same 4-digit PIN to pair, then pick a song on the Host.

#### Sync Strategy
- Legacy Android uses periodic `[elapsedRealtime, playTime]` beats from the Host, with sleep/skip adjustments on Clients.
- The modernized design documented in [CORE_DESIGN.md](CORE_DESIGN.md) upgrades this to **NTP-style bidirectional RTT ping-pong calibration**, an **anchor playback timeline**, and **smooth `playbackRate` drift correction** to eliminate audio glitches.

### Contributing
Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening an issue or pull request.

### Acknowledgements
- [libstreaming](https://github.com/fyhertz/libstreaming)
- [AndroidAsync](https://github.com/koush/AndroidAsync)
- [ExoMedia](https://github.com/brianwernick/ExoMedia)

### License
Distributed under the **MIT License**. See [LICENSE](LICENSE) for details.
