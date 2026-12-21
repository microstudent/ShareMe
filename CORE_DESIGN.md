# ShareMe 核心设计思路与 Web 化架构文档

> 本文档整理自对 [ShareMe](https://github.com/microstudent/ShareMe) Android 工程的源码分析，记录其核心产品能力、技术原理、已知局限，以及如何用纯前端 / Web 技术栈等价重构。

---

## 1. 产品定位与核心目标

ShareMe 解决的问题非常简单而明确：

> **在没有路由器/外网或弱网的面对面场景下，让多台手机零配置地组成局域网，把同一首歌同步播放出来；并通过左右声道独立调节音量，让两台设备可以组成双声道立体声音箱。**

拆解成 4 个核心能力：

1. **零配置近场配对**：用户输入相同的 4 位数字口令即可配对，无需手动输入 IP 或扫码。
2. **自动角色分配（Host / Client）**：先发起配对的一方成为 Host（服务端/群主），后加入的一方成为 Client（客户端）。
3. **音频共享与同步播放**：Host 选择一首歌并控制播放/暂停/切歌，所有设备在同一个时间基准上同步出声。
4. **独立双声道音量控制**：每台设备可以单独调整左声道（L）和右声道（R）的音量，例如左机 `L=100%, R=0%`、右机 `L=0%, R=100%`。

---

## 2. 原 Android 端核心实现思路

### 2.1 设备发现与口令配对
- 使用 **Wi-Fi Direct DNS-SD** 广播本机服务。
- TXT Record 中携带两个字段：`password`（4 位数字口令）和 `timestamp`（发起扫描时的本地时间戳）。
- 发现口令相同的设备后，比较时间戳：**启动较晚的设备主动发起连接**，并以较低的 `groupOwnerIntent`（`1` vs `14`）倾向让启动较早的设备成为 **Group Owner（Host）**。

### 2.2 角色与双通道通信
- **控制与同步通道（WebSocket, 端口 9000）**：
  - 下发播放列表（`TYPE_LIST`）、当前媒体元数据（`TYPE_MEDIA`）
  - 双向控制事件：`TYPE_PLAY` / `TYPE_PAUSE` / `TYPE_RESUME` / `TYPE_NEXT` / `TYPE_PREV`
  - 周期性同步信号（`TYPE_SYNC`）：每 `500ms` 发送 `[elapsedRealtime, currentPlayTime]`
  - HTTP 接口 `/cover` 提供专辑封面
- **音频流通道（RTSP/RTP, 端口 7236）**：
  - Host 用 `libstreaming` 将本地 MP3 通过 RTSP 推出
  - Client 拉流解码为 PCM 放入 `ConcurrentLinkedQueue<Frame>`，由独立 `PlayThread` 写入 `AudioTrack`

### 2.3 原版同步策略与局限
原版客户端收到 `[serverElapsed, serverPlayTime]` 后：
- 只用**第一包单向时间差**计算 `mInitDelay = localElapsed - serverElapsed`（**没有测 RTT**）。
- 计算本地与服务端的播放偏差 `mPlayDelay = localPos - serverPos`。
- 进度超前：直接 `Thread.sleep(mPlayDelay)`；进度落后：直接丢弃队列中的 PCM 帧。

**核心缺陷**：
1. 单向差值无法剔除网络 RTT，抖动会变成永久偏差。
2. `Thread.sleep` 与粗暴丢帧容易导致 `AudioTrack` 欠载爆音。
3. 服务端使用 `mAudioPlayer.setVolume((left + right) / 2f)`，并没有真正实现独立左右声道音量。

---

## 3. 改进后的同步算法（NTP 风格 + 平滑漂移校正）

无论在 Android 还是 Web 端，都可以用同一套更严谨的算法替换原版逻辑：

### 3.1 双向时钟校准（NTP 风格 Ping-Pong）
Client 定期发送 `ping(t0)`，Host 收到记为 `t1`、回复时记为 `t2`，Client 收到记为 `t3`：

```text
RTT    = (t3 - t0) - (t2 - t1)
offset = ((t1 - t0) + (t2 - t3)) / 2
```

- 维护最近 N（例如 8~12）次采样窗口。
- 丢弃 RTT 过大的离群样本，取 **RTT 最小的样本**（或最小 3 个样本的中位数）作为当前可信 `clockOffset`。
- 之后任意时刻，Client 估算的 Host 当前单调时钟为：
  ```text
  estimatedServerNow = performance.now() + clockOffset
  ```

### 3.2 统一播放时间线（Anchor 模型）
Host 每次开始/恢复/拖动时广播一个锚点：
```json
{
  "trackId": "...",
  "isPlaying": true,
  "anchorServerTime": 123456.7,
  "anchorTrackPos": 12.34,
  "playbackRate": 1.0
}
```
任意时刻各端应处的目标播放位置为：
```text
expectedPos = isPlaying
  ? anchorTrackPos + (estimatedServerNow - anchorServerTime) / 1000
  : anchorTrackPos
```

### 3.3 分级漂移校正（告别爆音）
计算偏差 `driftMs = (localPos - expectedPos) * 1000`：
- `|driftMs| <= 20ms`：在人耳可接受误差内，保持 `playbackRate = 1.0`。
- `20ms < |driftMs| <= 250ms`：**平滑微调速率**（例如 `playbackRate = 1.0 ± clamp(driftMs / 1000, 0.01, 0.05)`），听感无卡顿、无爆音。
- `|driftMs| > 250ms`：直接 `seek` 到 `expectedPos`（冷启动或网络断连恢复）。

### 3.4 真正的独立左右声道音量
在 Web 端，使用 **Web Audio API** 的声道分离管线即可实现真正的独立 L/R 控制（Host 和 Client 完全一致）：

```text
MediaElementSource / AudioBufferSource
  └─▶ ChannelSplitterNode(2)
        ├─ ch0 (Left)  ──▶ GainNode(leftVolume)  ──┐
        └─ ch1 (Right) ──▶ GainNode(rightVolume) ──┴─▶ ChannelMergerNode(2) ──▶ AudioContext.destination
```

---

## 4. Android 原生能力 → 纯前端 / Web 技术栈映射

| ShareMe 能力 | Android 原生实现 | 纯前端 / Web 等价实现 |
| :--- | :--- | :--- |
| 近场发现与配对 | Wi-Fi Direct DNS-SD + 4 位口令 | 4 位房间口令 + 局域网 WebSocket（同 Wi-Fi/热点）或 `BroadcastChannel`（纯前端零后端同机多标签页） |
| 角色分配 | 比较时间戳 + `groupOwnerIntent` | 第一个进入房间的设备自动成为 Host，后续加入为 Client（支持手动切换） |
| 控制与同步信令 | `AndroidAsync` WebSocket (9000) | 原生浏览器 `WebSocket` / `BroadcastChannel` |
| 音频传输 | `libstreaming` RTSP/RTP (7236) | 局域网 HTTP 音频流 / Host 上传文件分片广播 / 内置 Web Audio 合成演示音轨 |
| 解码与播放 | `ExoMedia` / `MediaCodec` + `AudioTrack` | `HTMLAudioElement` / `AudioBuffer` + **Web Audio API** |
| 时钟基准 | `SystemClock.elapsedRealtime()` | `performance.now()`（单调高精度时钟） |
| 同步校正 | 单向差值 + `Thread.sleep` / 丢帧 | NTP 风格 RTT 滤波 + Anchor 时间线 + `playbackRate` 平滑微调 |
| 独立左右声道 | `AudioTrack.setStereoVolume`（服务端缺失） | `ChannelSplitterNode` + 独立 `GainNode(L/R)` + `ChannelMergerNode` |
| 本地媒体库 | `MediaStore` + `Realm` | 文件拖拽/选择器（`File` / `Blob URL`）+ 内置免依赖演示曲目 |
| 状态可视化 | 简陋 Toast 提示 | 实时显示 RTT、时钟偏移、播放漂移（ms）、声道角色预设、连接设备数 |

### 关于“纯前端”的边界说明
浏览器出于安全沙盒限制，**无法直接调用 Wi-Fi Direct / mDNS 广播**，因此 Web 版提供两种运行模式：
1. **纯前端零后端模式（`BroadcastChannel`）**：无需任何服务端，直接打开静态页面（两个浏览器标签页或窗口）即可完整体验口令配对、Host/Client 角色、NTP 时钟同步、播放控制和独立双声道音量。
2. **局域网多手机模式（零依赖 Node.js 信令 + 音频托管）**：在同一 Wi-Fi 或手机热点下运行 `node server.mjs`，两台手机打开 `http://<局域网IP>:3000` 并输入相同 4 位口令即可跨设备同步听歌（且无需安装任何 npm 依赖）。
