/**
 * Unified dual-mode transport layer:
 * 1. "lan" (WebSocket): Multi-device LAN sync via server.mjs (same Wi-Fi / hotspot).
 * 2. "browser" (BroadcastChannel): Pure frontend zero-backend mode across browser tabs/windows.
 */
export class SyncTransport {
  constructor(onMessage) {
    this.onMessage = onMessage;
    this.mode = 'browser';
    this.ws = null;
    this.bc = null;
    this.selfId = Math.random().toString(16).slice(2, 10);
    this.roomPin = null;
    this.peers = new Map();
    this.hostId = null;
  }

  connect(mode, roomPin, name, remoteWsUrl = '') {
    this.disconnect();
    this.mode = mode;
    this.roomPin = roomPin;

    if (mode === 'lan') {
      return new Promise((resolve, reject) => {
        let wsUrl;
        if (remoteWsUrl && /^wss?:\/\//i.test(remoteWsUrl)) {
          const u = new URL(remoteWsUrl);
          u.searchParams.set('room', roomPin);
          wsUrl = u.toString();
        } else {
          const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
          wsUrl = `${proto}//${location.host}`;
        }
        const ws = new WebSocket(wsUrl);
        this.ws = ws;
        const timer = setTimeout(() => reject(new Error('WebSocket 连接超时')), 6000);

        ws.addEventListener('open', () => {
          ws.send(JSON.stringify({ type: 'join', roomPin, name }));
        });
        ws.addEventListener('message', (event) => {
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === 'joined') {
              clearTimeout(timer);
              this.selfId = msg.id;
              this.hostId = msg.hostId;
              resolve(msg);
            }
            this.onMessage(msg);
          } catch {
            // ignore malformed message
          }
        });
        ws.addEventListener('error', () => {
          clearTimeout(timer);
          reject(
            new Error(
              remoteWsUrl
                ? `无法连接到远程信令服务：${remoteWsUrl}`
                : '无法连接到局域网信令服务（请先运行 node server.mjs，或配置 Cloudflare Workers wss:// 地址）'
            )
          );
        });
        ws.addEventListener('close', () => {
          this.onMessage({ type: 'disconnected' });
        });
      });
    }

    // Pure frontend zero-backend mode using BroadcastChannel
    return new Promise((resolve) => {
      const channelName = `shareme-room-${roomPin}`;
      const bc = new BroadcastChannel(channelName);
      this.bc = bc;
      this.peers.clear();
      const joinedAt = performance.now();
      this.peers.set(this.selfId, { id: this.selfId, name, joinedAt });
      this.hostId = this.selfId;

      const emitRoomUpdate = () => {
        const list = Array.from(this.peers.values()).sort((a, b) => a.joinedAt - b.joinedAt);
        this.hostId = list[0]?.id || this.selfId;
        const peers = list.map((p) => ({
          id: p.id,
          name: p.name,
          role: p.id === this.hostId ? 'host' : 'client',
        }));
        this.onMessage({
          type: 'room_update',
          roomPin,
          hostId: this.hostId,
          peers,
        });
      };

      bc.onmessage = (event) => {
        const msg = event.data;
        if (!msg || msg.from === this.selfId) return;

        if (msg.type === 'bc_hello') {
          this.peers.set(msg.from, { id: msg.from, name: msg.name, joinedAt: msg.joinedAt });
          bc.postMessage({
            type: 'bc_welcome',
            from: this.selfId,
            to: msg.from,
            name,
            joinedAt,
            state: msg.wantState ? window.__sharemeLastState || null : null,
          });
          emitRoomUpdate();
          return;
        }
        if (msg.type === 'bc_welcome') {
          this.peers.set(msg.from, { id: msg.from, name: msg.name, joinedAt: msg.joinedAt });
          emitRoomUpdate();
          if (msg.state && msg.to === this.selfId) {
            this.onMessage({ type: 'sync_state', state: msg.state });
          }
          return;
        }
        if (msg.type === 'bc_bye') {
          this.peers.delete(msg.from);
          emitRoomUpdate();
          return;
        }
        if (msg.type === 'ntp_ping' && this.selfId === this.hostId) {
          const t1 = performance.now();
          bc.postMessage({
            type: 'ntp_pong',
            from: this.selfId,
            to: msg.from,
            id: msg.id,
            t0: msg.t0,
            t1,
            t2: performance.now(),
          });
          return;
        }
        if (msg.type === 'ntp_pong' && msg.to !== this.selfId) {
          return;
        }
        if (msg.type === 'become_host') {
          const p = this.peers.get(msg.from);
          if (p) {
            p.joinedAt = 0;
          }
          emitRoomUpdate();
          return;
        }
        this.onMessage(msg);
      };

      bc.postMessage({ type: 'bc_hello', from: this.selfId, name, joinedAt, wantState: true });

      setTimeout(() => {
        const list = Array.from(this.peers.values()).sort((a, b) => a.joinedAt - b.joinedAt);
        this.hostId = list[0]?.id || this.selfId;
        const peers = list.map((p) => ({
          id: p.id,
          name: p.name,
          role: p.id === this.hostId ? 'host' : 'client',
        }));
        const joinedMsg = {
          type: 'joined',
          id: this.selfId,
          roomPin,
          role: this.selfId === this.hostId ? 'host' : 'client',
          hostId: this.hostId,
          peers,
          state: null,
        };
        this.onMessage(joinedMsg);
        resolve(joinedMsg);
      }, 120);
    });
  }

  send(msg) {
    if (this.mode === 'lan' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    } else if (this.mode === 'browser' && this.bc) {
      this.bc.postMessage({ ...msg, from: this.selfId });
    }
  }

  disconnect() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    if (this.bc) {
      try {
        this.bc.postMessage({ type: 'bc_bye', from: this.selfId });
        this.bc.close();
      } catch {
        // ignore
      }
      this.bc = null;
    }
    this.peers.clear();
    this.roomPin = null;
  }
}
