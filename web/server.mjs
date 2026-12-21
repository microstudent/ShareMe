import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 3000);
const MAX_UPLOAD_BYTES = 80 * 1024 * 1024; // 80 MB

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
};

// roomPin -> { clients: Set<WsClient>, hostId: string | null, state: object | null }
const rooms = new Map();
// fileId -> { buffer: Buffer, mime: string, name: string, roomPin: string, createdAt: number }
const uploadedFiles = new Map();

function getOrCreateRoom(pin) {
  let room = rooms.get(pin);
  if (!room) {
    room = { clients: new Set(), hostId: null, state: null };
    rooms.set(pin, room);
  }
  return room;
}

function getRoomPeers(room) {
  return Array.from(room.clients).map((c) => ({
    id: c.id,
    name: c.name,
    role: c.id === room.hostId ? 'host' : 'client',
  }));
}

function sendFrame(socket, text) {
  if (socket.destroyed || !socket.writable) return;
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81; // FIN + text frame
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

function sendJson(client, obj) {
  sendFrame(client.socket, JSON.stringify(obj));
}

function broadcast(room, obj, excludeId = null) {
  const text = JSON.stringify(obj);
  for (const client of room.clients) {
    if (excludeId && client.id === excludeId) continue;
    sendFrame(client.socket, text);
  }
}

function parseFrames(state, chunk, onMessage, onClose) {
  state.buffer = Buffer.concat([state.buffer, chunk]);
  while (state.buffer.length >= 2) {
    const first = state.buffer[0];
    const second = state.buffer[1];
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let payloadLen = second & 0x7f;
    let offset = 2;

    if (payloadLen === 126) {
      if (state.buffer.length < 4) return;
      payloadLen = state.buffer.readUInt16BE(2);
      offset = 4;
    } else if (payloadLen === 127) {
      if (state.buffer.length < 10) return;
      payloadLen = Number(state.buffer.readBigUInt64BE(2));
      offset = 10;
    }

    const maskLen = masked ? 4 : 0;
    if (state.buffer.length < offset + maskLen + payloadLen) return;

    const mask = masked ? state.buffer.subarray(offset, offset + 4) : null;
    offset += maskLen;
    const payload = Buffer.from(state.buffer.subarray(offset, offset + payloadLen));
    state.buffer = state.buffer.subarray(offset + payloadLen);

    if (masked && mask) {
      for (let i = 0; i < payload.length; i++) {
        payload[i] ^= mask[i % 4];
      }
    }

    if (opcode === 0x08) {
      onClose();
      return;
    }
    if (opcode === 0x09) {
      // Ping -> Pong
      const pongHeader = Buffer.from([0x8a, payload.length]);
      if (payload.length < 126) {
        state.socket.write(Buffer.concat([pongHeader, payload]));
      }
      continue;
    }
    if (opcode === 0x01) {
      onMessage(payload.toString('utf8'));
    }
  }
}

function removeClient(client) {
  if (!client.roomPin) return;
  const room = rooms.get(client.roomPin);
  if (!room) return;
  room.clients.delete(client);

  if (room.clients.size === 0) {
    rooms.delete(client.roomPin);
    for (const [fid, meta] of uploadedFiles.entries()) {
      if (meta.roomPin === client.roomPin) {
        uploadedFiles.delete(fid);
      }
    }
    return;
  }

  if (room.hostId === client.id) {
    const nextHost = room.clients.values().next().value;
    room.hostId = nextHost.id;
  }

  broadcast(room, {
    type: 'room_update',
    roomPin: client.roomPin,
    hostId: room.hostId,
    peers: getRoomPeers(room),
    state: room.state,
  });
}

function handleWsMessage(client, raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }

  if (msg.type === 'join') {
    const pin = String(msg.roomPin || '').trim();
    if (!/^\d{4}$/.test(pin)) {
      sendJson(client, { type: 'error', message: '口令必须是 4 位数字' });
      return;
    }
    if (client.roomPin) {
      removeClient(client);
    }
    client.roomPin = pin;
    client.name = String(msg.name || `Device-${client.id.slice(0, 4)}`).slice(0, 32);
    const room = getOrCreateRoom(pin);
    room.clients.add(client);
    if (!room.hostId) {
      room.hostId = client.id;
    }
    sendJson(client, {
      type: 'joined',
      id: client.id,
      roomPin: pin,
      role: client.id === room.hostId ? 'host' : 'client',
      hostId: room.hostId,
      peers: getRoomPeers(room),
      state: room.state,
      serverNow: performance.now(),
    });
    broadcast(
      room,
      {
        type: 'room_update',
        roomPin: pin,
        hostId: room.hostId,
        peers: getRoomPeers(room),
        state: room.state,
      },
      client.id
    );
    return;
  }

  if (msg.type === 'leave') {
    removeClient(client);
    client.roomPin = null;
    sendJson(client, { type: 'left' });
    return;
  }

  if (msg.type === 'ntp_ping') {
    const t1 = performance.now();
    sendJson(client, {
      type: 'ntp_pong',
      id: msg.id,
      t0: msg.t0,
      t1,
      t2: performance.now(),
    });
    return;
  }

  if (!client.roomPin) return;
  const room = rooms.get(client.roomPin);
  if (!room) return;

  if (msg.type === 'become_host') {
    room.hostId = client.id;
    broadcast(room, {
      type: 'room_update',
      roomPin: client.roomPin,
      hostId: room.hostId,
      peers: getRoomPeers(room),
      state: room.state,
    });
    return;
  }

  if (msg.type === 'sync_state') {
    const nextState = {
      ...msg.state,
      updatedBy: client.id,
      serverTime: performance.now(),
    };
    room.state = nextState;
    broadcast(room, { type: 'sync_state', state: nextState }, client.id);
    return;
  }

  if (msg.type === 'control') {
    // Allow clients to send control requests (play/pause/next/prev/seek) to the host
    broadcast(room, { ...msg, from: client.id, serverTime: performance.now() }, client.id);
  }
}

function getLanAddresses() {
  const ips = [];
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  // Health endpoint
  if (req.method === 'GET' && url.pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: true,
        rooms: rooms.size,
        serverNow: performance.now(),
        lanIps: getLanAddresses(),
      })
    );
    return;
  }

  // Host uploads an audio file to share across the LAN room
  if (req.method === 'POST' && url.pathname === '/api/audio') {
    const roomPin = url.searchParams.get('room') || '0000';
    const fileName = url.searchParams.get('name') || 'track.mp3';
    const mime = req.headers['content-type'] || 'audio/mpeg';
    const chunks = [];
    let total = 0;

    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_UPLOAD_BYTES) {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'File too large (max 80MB)' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (res.writableEnded) return;
      const id = crypto.randomBytes(8).toString('hex');
      uploadedFiles.set(id, {
        buffer: Buffer.concat(chunks),
        mime,
        name: fileName,
        roomPin,
        createdAt: Date.now(),
      });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ id, url: `/api/audio/${id}`, name: fileName }));
    });
    return;
  }

  // Stream uploaded audio with HTTP Range support (for seeking!)
  if (req.method === 'GET' && url.pathname.startsWith('/api/audio/')) {
    const id = url.pathname.slice('/api/audio/'.length);
    const entry = uploadedFiles.get(id);
    if (!entry) {
      res.writeHead(404);
      res.end('Audio not found');
      return;
    }
    const size = entry.buffer.length;
    const range = req.headers.range;
    if (range) {
      const match = /bytes=(\d+)-(\d*)/.exec(range);
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Content-Type': entry.mime,
        });
        res.end(entry.buffer.subarray(start, end + 1));
        return;
      }
    }
    res.writeHead(200, {
      'Accept-Ranges': 'bytes',
      'Content-Length': size,
      'Content-Type': entry.mime,
    });
    res.end(entry.buffer);
    return;
  }

  // Static files
  let reqPath = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  const resolved = path.normalize(path.join(PUBLIC_DIR, reqPath));
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(resolved, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95C7-0AB0DC85B11E')
    .digest('base64');

  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n',
    ].join('\r\n')
  );

  const client = {
    id: crypto.randomBytes(6).toString('hex'),
    name: '',
    roomPin: null,
    socket,
    buffer: Buffer.alloc(0),
  };

  socket.on('data', (chunk) => {
    parseFrames(
      client,
      chunk,
      (text) => handleWsMessage(client, text),
      () => {
        removeClient(client);
        socket.end();
      }
    );
  });

  socket.on('close', () => removeClient(client));
  socket.on('error', () => removeClient(client));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\nShareMe Web server running:`);
  console.log(`  Local:   http://localhost:${PORT}`);
  for (const ip of getLanAddresses()) {
    console.log(`  LAN:     http://${ip}:${PORT}`);
  }
  console.log('');
});
