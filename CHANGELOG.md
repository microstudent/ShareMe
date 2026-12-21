# 更新日志 / Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]
### Added / 新增
- 新增核心设计文档 [CORE_DESIGN.md](CORE_DESIGN.md)，完整记录 Wi-Fi Direct 配对、双通道架构、NTP 时钟校准方案与 Web 化映射。
- 补充 GitHub 开源标准模板：中英双语 `README.md`、`LICENSE`（MIT）、`CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、`CHANGELOG.md` 及 `.github/` 下的 Issue/PR 模板。

### Fixed / 修复
- 移除空的重复文件 `MainActivity.java`。
- 清理 `AndroidManifest.xml` 重复及无关权限，补充 Android 12–14 所需的 `READ_MEDIA_AUDIO`、`NEARBY_WIFI_DEVICES`、`POST_NOTIFICATIONS` 与 `foregroundServiceType`。
- 为 `PendingIntent` 补充 `FLAG_IMMUTABLE` 标志，避免 Android 12+ 崩溃。
- 修复 `MusicServerService` 中 `mCompositeDisposable` 判断反转与 `/cover` 空指针风险。
- 修复 `MusicClientService` 主线程消息派发与 `sleep` 无上限问题。
- 修复 `WifiDirect.stopDiscover()` 释放 `CompositeDisposable` 后未重建导致无法二次扫描的问题。
- 修复 `MainActivity.kt` 中 `AudioListFragment` 容器 ID 误传为 `0` 及退出方式问题。

## [1.0.0]
- Initial release supporting Wi-Fi Direct discovery, RTSP audio streaming, WebSocket playback sync, and dual-channel volume control.
