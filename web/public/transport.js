/**
 * WebSocket transport layer (Cloudflare Workers WSS or local LAN server.mjs).
 */
export class SyncTransport {
  constructor(onMessage) {
    this.onMessage = onMessage;
    this.ws = null;
    this.selfId = Math.random().toString(16).slice(2, 10);
    this.roomPin = null;
    this.hostId = null;
  }

  connect(roomPin, name, remoteWsUrl = '') {
    this.disconnect();
    this.roomPin = roomPin;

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
              ? `无法连接到信令服务：${remoteWsUrl}`
              : '无法连接到局域网信令服务（请先运行 node server.mjs）'
          )
        );
      });
      ws.addEventListener('close', () => {
        this.onMessage({ type: 'disconnected' });
      });
    });
  }

  send(msg) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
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
    this.roomPin = null;
  }
}
