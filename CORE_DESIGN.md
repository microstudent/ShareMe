# ShareMe 技术方案（Android & Web 统一版）

> 目标：让多台设备在输入同一个 **4 位口令** 后，稳定、无卡顿地同步播放同一首歌，并支持独立左右声道音量控制。

## 1. 核心原理

两个设备要听起来「完全同步」，只需要解决 3 件事：

1. **对齐时钟（NTP 双向校时）**
   - 进房时快速发 6 次 `ping/pong`，记录 `t0`（发出）、`t1`（服务端收到）、`t2`（服务端发出）、`t3`（客户端收到）：
     ```text
     RTT    = (t3 - t0) - (t2 - t1)
     offset = ((t1 - t0) + (t2 - t3)) / 2
     ```
   - 丢弃 RTT 大的抖动包，取 RTT 最小一半样本的中位数作为 `clockOffsetMs`。
   - 之后任意时刻用 `localNow + clockOffsetMs` 换算到服务端时间。

2. **预约同一时刻起播（Anchor 模型）**
   - Host 不直接「自己先放再通知」，而是发布未来的播放锚点 `[startAt, trackPos]`。
   - 所有设备（包括 Host）等到 `startAt` 这一刻同时起播。
   - Web 端直接用 **`AudioBufferSourceNode.start(ctx.currentTime + delaySec, offsetSec)`** 调度到声卡硬件时钟（精度亚毫秒级），不用 `setTimeout` 或 `HTMLAudioElement.currentTime` 做频繁 `seek`。

3. **温和健康检查（避免震荡断续）**
   - 设备晶振误差只有 `10–50 ppm`（一首 3 分钟的歌自然漂移仅几毫秒），起播对齐后放手让声卡自己跑。
   - 每秒检查一次偏差：**只有连续 3 秒漂移都超过 `150ms`（例如切后台休眠唤醒）才重新对齐**。

## 2. 物理边界与补偿

不同手机、扬声器或蓝牙耳机的硬件输出延迟不一样（从 `20ms` 到 `200ms+`），网络协议无法自动感知声音离开喇叭的时刻。因此在 Web 端提供 **本机延迟补偿滑块（`-200ms ~ +200ms`）**，配合内置 `Precision Click Track (120 BPM)` 即可手动微调到听感完全重合。

## 3. 双端实现对照

| 模块 | Android (`app/`) | Web (`web/`) |
| :--- | :--- | :--- |
| 配对发现 | Wi-Fi Direct DNS-SD + 4 位口令 | 4 位口令（Cloudflare Workers / LAN / `BroadcastChannel`） |
| 角色分配 | 最早发起者成为 Group Owner (Host) | 最早加入者成为 Host（支持切换） |
| 时钟校准 | `SyncClock.java` | `public/sync-engine.js` |
| 音频播放 | `ExoMedia` / `AudioTrack` + RTSP | `AudioBufferSourceNode`（纯内存解码） |
| 双声道控制 | `AudioTrack` 立体声调节 | `ChannelSplitterNode` → `GainNode(L/R)` → `ChannelMergerNode` |
| 信令通道 | WebSocket (`:9000`) | Cloudflare Workers + Durable Objects / `server.mjs` / `BroadcastChannel` |
