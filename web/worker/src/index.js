const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function pinOrDefault(pin) {
  return pin || '0000';
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === '/health' || url.pathname === '/') {
      return jsonResponse({
        ok: true,
        service: 'shareme-sync',
        wsEndpoint: `${url.origin.replace(/^http/, 'ws')}/ws`,
        now: Date.now(),
      });
    }

    if (url.pathname === '/ws') {
      const upgrade = request.headers.get('Upgrade');
      if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
        return jsonResponse({ error: 'Expected WebSocket upgrade' }, 426);
      }

      const roomPin = (url.searchParams.get('room') || '').trim();
      if (!/^\d{4}$/.test(roomPin)) {
        return jsonResponse({ error: 'Query param ?room=XXXX must be 4 digits' }, 400);
      }

      const stub = env.SHAREME_ROOM.get(env.SHAREME_ROOM.idFromName(pinOrDefault(roomPin)), {
        locationHint: 'apac',
      });
      return stub.fetch(request);
    }

    return jsonResponse({ error: 'Not found' }, 404);
  },
};

export class ShareMeRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.hostId = null;
    this.state = null;
    this.roomPin = null;
  }

  async ensureLoaded() {
    if (this.state === null) {
      this.state = (await this.ctx.storage.get('state')) || null;
    }
    if (this.hostId === null) {
      this.hostId = (await this.ctx.storage.get('hostId')) || null;
    }
  }

  getActiveClients() {
    const sockets = this.ctx.getWebSockets();
    const clients = [];
    for (const ws of sockets) {
      const meta = ws.deserializeAttachment();
      if (meta && meta.id) {
        clients.push({ ws, meta });
      }
    }
    clients.sort((a, b) => (a.meta.joinedAt || 0) - (b.meta.joinedAt || 0));
    return clients;
  }

  ensureHost(clients) {
    if (clients.length === 0) {
      this.hostId = null;
      return null;
    }
    if (!this.hostId || !clients.some((c) => c.meta.id === this.hostId)) {
      this.hostId = clients[0].meta.id;
    }
    return this.hostId;
  }

  buildPeers(clients) {
    const hostId = this.ensureHost(clients);
    return clients.map(({ meta }) => ({
      id: meta.id,
      name: meta.name,
      role: meta.id === hostId ? 'host' : 'client',
    }));
  }

  sendJson(ws, payload) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // socket already closed
    }
  }

  broadcast(payload, excludeId = null) {
    const text = JSON.stringify(payload);
    for (const { ws, meta } of this.getActiveClients()) {
      if (excludeId && meta.id === excludeId) continue;
      try {
        ws.send(text);
      } catch {
        // ignore closed sockets
      }
    }
  }

  async fetch(request) {
    await this.ensureLoaded();
    const url = new URL(request.url);
    this.roomPin = (url.searchParams.get('room') || '').trim();

    const pair = new WebSocketPair();
    const [clientSocket, serverSocket] = Object.values(pair);

    this.ctx.acceptWebSocket(serverSocket);

    const id = crypto.randomUUID().slice(0, 12);
    serverSocket.serializeAttachment({
      id,
      name: `Device-${id.slice(0, 4)}`,
      roomPin: this.roomPin,
      joinedAt: Date.now(),
      joined: false,
    });

    return new Response(null, { status: 101, webSocket: clientSocket });
  }

  async webSocketMessage(ws, rawMessage) {
    await this.ensureLoaded();
    let msg;
    try {
      msg = JSON.parse(typeof rawMessage === 'string' ? rawMessage : new TextDecoder().decode(rawMessage));
    } catch {
      return;
    }

    const meta = ws.deserializeAttachment();
    if (!meta) return;

    if (msg.type === 'ntp_ping') {
      const t1 = Date.now();
      this.sendJson(ws, {
        type: 'ntp_pong',
        id: msg.id,
        t0: msg.t0,
        t1,
        t2: Date.now(),
      });
      return;
    }

    if (msg.type === 'join') {
      const roomPin = String(msg.roomPin || meta.roomPin || '').trim();
      const updated = {
        ...meta,
        roomPin,
        name: String(msg.name || meta.name).slice(0, 32),
        joinedAt: meta.joinedAt || Date.now(),
        joined: true,
      };
      ws.serializeAttachment(updated);
      this.roomPin = roomPin;

      const clients = this.getActiveClients().filter((c) => c.meta.joined);
      const hostId = this.ensureHost(clients);
      await this.ctx.storage.put('hostId', hostId);
      const peers = this.buildPeers(clients);

      this.sendJson(ws, {
        type: 'joined',
        id: updated.id,
        roomPin,
        role: updated.id === hostId ? 'host' : 'client',
        hostId,
        peers,
        state: this.state,
        serverNow: Date.now(),
      });

      this.broadcast(
        {
          type: 'room_update',
          roomPin,
          hostId,
          peers,
          state: this.state,
        },
        updated.id
      );
      return;
    }

    if (msg.type === 'leave') {
      await this.handleDisconnect(ws);
      try {
        ws.close(1000, 'left');
      } catch {
        // ignore
      }
      return;
    }

    if (msg.type === 'become_host') {
      this.hostId = meta.id;
      await this.ctx.storage.put('hostId', this.hostId);
      const clients = this.getActiveClients().filter((c) => c.meta.joined);
      this.broadcast({
        type: 'room_update',
        roomPin: meta.roomPin,
        hostId: this.hostId,
        peers: this.buildPeers(clients),
        state: this.state,
      });
      return;
    }

    if (msg.type === 'sync_state') {
      const now = Date.now();
      const leadMs = Number.isFinite(msg.state?.leadMs)
        ? Math.max(0, Math.min(800, msg.state.leadMs))
        : 0;
      const startAt = msg.state?.isPlaying && leadMs > 0
        ? now + leadMs
        : (Number.isFinite(msg.state?.anchorServerTime) ? msg.state.anchorServerTime : now);
      const nextState = {
        ...msg.state,
        anchorServerTime: startAt,
        updatedBy: meta.id,
        serverTime: now,
      };
      this.state = nextState;
      await this.ctx.storage.put('state', nextState);
      // Broadcast to ALL clients (including Host!) so every device plays at the exact same future timestamp.
      this.broadcast({ type: 'sync_state', state: nextState });
      return;
    }

    if (msg.type === 'control') {
      this.broadcast({ ...msg, from: meta.id, serverTime: Date.now() }, meta.id);
    }
  }

  async handleDisconnect(ws) {
    await this.ensureLoaded();
    const meta = ws.deserializeAttachment();
    if (!meta) return;

    const remaining = this.getActiveClients().filter(
      (c) => c.meta.id !== meta.id && c.meta.joined
    );

    if (remaining.length === 0) {
      this.hostId = null;
      this.state = null;
      await this.ctx.storage.deleteAll();
      return;
    }

    const hostId = this.ensureHost(remaining);
    await this.ctx.storage.put('hostId', hostId);
    this.broadcast({
      type: 'room_update',
      roomPin: meta.roomPin,
      hostId,
      peers: this.buildPeers(remaining),
      state: this.state,
    });
  }

  async webSocketClose(ws) {
    await this.handleDisconnect(ws);
  }

  async webSocketError(ws) {
    await this.handleDisconnect(ws);
  }
}
