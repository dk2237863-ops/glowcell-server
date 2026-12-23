'use strict';
const express = require('express');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { Server } = require('socket.io');
const { Room } = require('./engine');

const app = express();
app.disable('x-powered-by');
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 4096,
  allowRequest(req, done) {
    const origin = req.headers.origin;
    if (!origin) return done(null, true);
    try {
      return done(null, new URL(origin).host === req.headers.host);
    } catch {
      return done(null, false);
    }
  },
});
const rooms = new Map();
const roomLimit = Math.min(
  50,
  Math.max(1, Math.floor(Number(process.env.MAX_ROOMS) || 6)),
);
let publicId = 0;
const recordFile = path.join(
  process.env.DATA_DIR || path.join(__dirname, 'data'),
  'world_record.json',
);
let world = { mass: 20, holder: '---' },
  dirty = false;
try {
  const saved = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
  if (Number.isSafeInteger(saved.mass) && saved.mass >= 20)
    world = {
      mass: saved.mass,
      holder: String(saved.holder || '---').slice(0, 24),
    };
} catch (err) {
  if (err.code !== 'ENOENT') console.error('Record load failed', err.message);
}
function saveRecord() {
  if (!dirty) return;
  try {
    fs.mkdirSync(path.dirname(recordFile), { recursive: true });
    fs.writeFileSync(recordFile + '.tmp', JSON.stringify(world));
    fs.renameSync(recordFile + '.tmp', recordFile);
    dirty = false;
  } catch (err) {
    console.error('Record save failed', err.message);
  }
}
function updateRecord(p) {
  if (p.best > world.mass) {
    world = { mass: p.best, holder: p.name };
    dirty = true;
  }
}
app.get('/health', (_req, res) => {
  const onlinePlayers = [...rooms.values()].reduce(
    (n, r) => n + r.players.size,
    0,
  );
  res
    .set('Cache-Control', 'no-store')
    .json({
      ok: true,
      rooms: rooms.size,
      onlinePlayers,
      uptimeSec: Math.floor(process.uptime()),
    });
});
app.get('/record', (_req, res) =>
  res
    .set('Cache-Control', 'no-store')
    .json({ record: world.mass, holder: world.holder }),
);
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0 }));
const palette = new Set([
  '#38bdf8',
  '#34d399',
  '#f472b6',
  '#fbbf24',
  '#f8c49b',
]);
const cloth = new Set(
  'none_cloth cape_neon ring_nova santa_cloth elf_cloth snow_coat reindeer_coat gift_coat ginger_coat frost_coat astro_coat'.split(
    ' ',
  ),
);
const hat = new Set(
  'none_hat crown_gold visor_rx santa_hat elf_hat snow_hat antler_hat gift_hat ginger_hat frost_hat astro_hat'.split(
    ' ',
  ),
);
const trail = new Set(['classic_trail', 'gift_trail', 'reindeer_trail']);
function appearance(a) {
  a = a && typeof a === 'object' ? a : {};
  return {
    color: palette.has(a.color) ? a.color : '#38bdf8',
    cloth: cloth.has(a.cloth) ? a.cloth : 'none_cloth',
    hat: hat.has(a.hat) ? a.hat : 'none_hat',
    trail: trail.has(a.trail) ? a.trail : 'classic_trail',
    santa: a.santa === true && a.color === '#f8c49b',
  };
}

const validCode = (s) =>
  typeof s === 'string' && /^[0-9]{7}$/.test(s) && +s >= 1 && +s <= 3333333;
const validPass = (s) =>
  typeof s === 'string' && (s === '' || /^[0-9]{5}$/.test(s));
// Short-lived room codes. Keep the key and verification tags only in this process.
const roomKey = crypto.randomBytes(32);
function tag(code, pass) {
  return crypto
    .createHmac('sha256', roomKey)
    .update(code + '|' + pass)
    .digest();
}
const limits = new Map();
function allow(key, max) {
  const now = Date.now();
  let x = limits.get(key);
  if (!x || now >= x.until) {
    x = { n: 0, until: now + 60000 };
    limits.set(key, x);
  }
  return ++x.n <= max;
}
function pickRoom(msg, ip) {
  if (msg.mode === 'online') {
    for (const room of rooms.values())
      if (room.mode === 'online' && room.players.size < 50) return { room };
    if (rooms.size >= roomLimit) return { key: 'serverFull' };
    const code = 'public-' + ++publicId,
      room = new Room('online', code, null);
    rooms.set(code, room);
    return { room };
  }
  if (msg.mode !== 'private' || !validCode(msg.roomCode))
    return { key: 'invalidCode' };
  const code = msg.roomCode,
    pw = msg.password ?? '';
  if (!validPass(pw)) return { key: 'invalidPass' };
  if (!allow('join:' + ip, 50)) return { key: 'tryAgain' };
  const room = rooms.get(code);
  if (msg.action === 'create') {
    if (room) return { key: 'roomExists' };
    if (rooms.size >= roomLimit) return { key: 'serverFull' };
    const created = new Room('private', code, pw ? tag(code, pw) : null);
    rooms.set(code, created);
    return { room: created };
  }
  if (msg.action !== 'join' || !room || room.mode !== 'private')
    return { key: 'notFound' };
  if (room.secret) {
    if (!pw) return { needPassword: true, code };
    if (!allow('pass:' + ip + ':' + code, 10)) return { key: 'tryAgain' };
    if (!crypto.timingSafeEqual(tag(code, pw), room.secret))
      return { key: 'wrongPass' };
  }
  return { room };
}
function leave(socket, reason = 'exited', killer = '') {
  const { room, player } = socket.data;
  if (!room || !player) return;
  room.remove(player.id);
  socket.data.room = null;
  socket.data.player = null;
  socket.leave(room.code);
  if (!room.players.size) rooms.delete(room.code);
  if (socket.connected)
    socket.emit('end', {
      reason,
      killer,
      record: world.mass,
      best: player.best,
      eatenFood: player.eatenFood,
      eatenCells: player.eatenCells,
    });
}
io.on('connection', (socket) => {
  let count = 0,
    windowStart = Date.now();
  const timeout = setTimeout(() => {
    if (!socket.data.player) socket.disconnect(true);
  }, 20000);
  socket.use((packet, next) => {
    const now = Date.now();
    if (now - windowStart >= 1000) {
      count = 0;
      windowStart = now;
    }
    if (++count > 70) return socket.disconnect(true);
    next();
  });
  socket.on('joinRoom', (msg) => {
    if (!msg || typeof msg !== 'object' || socket.data.player) return;
    const result = pickRoom(msg, socket.handshake.address);
    if (!result.room) return socket.emit('joinIssue', result);
    const room = result.room;
    const name =
      Array.from(
        String(typeof msg.name === 'string' ? msg.name : '')
          .replace(/[\u0000-\u001f\u007f]/g, '')
          .trim(),
      )
        .slice(0, 12)
        .join('') || 'Glow' + crypto.randomInt(100000, 1000000);
    const p = room.join(name, appearance(msg.appearance), socket);
    if (!p) return socket.emit('joinIssue', { key: 'roomFull' });
    clearTimeout(timeout);
    socket.data.room = room;
    socket.data.player = p;
    socket.join(room.code);
    socket.emit('joined', {
      id: p.id,
      mode: room.mode,
      code: room.mode === 'private' ? room.code : '',
      record: world.mass,
      ...room.snapshot(true),
    });
  });
  socket.on('input', (msg) => {
    const p = socket.data.player;
    if (!p || !Number.isFinite(msg?.angle)) return;
    p.input = {
      moving: msg.moving === true,
      boost: msg.boost === true,
      angle: msg.angle % (2 * Math.PI),
    };
    p.lastInput = Date.now();
  });
  socket.on('appearance', (msg) => {
    const { room, player } = socket.data;
    if (player && room.mode === 'private') {
      player.appearance = appearance(msg?.appearance);
      player.color = player.appearance.color;
      room.rosterChanged = true;
    }
  });
  socket.on('privateGrow', () => {
  const { room, player } = socket.data;
  if (room?.mode !== 'private' || !player) return;
  player.mass += 1000;
});
  socket.on('leaveRoom', () => leave(socket));
  socket.on('disconnect', () => {
    clearTimeout(timeout);
    leave(socket);
  });
});
const tick = setInterval(() => {
  for (const room of rooms.values()) {
    room.step(
      0.05,
      (p, killer) => leave(p.peer, 'eaten', killer),
      updateRecord,
    );
    if (room.tickCount % 2 || !room.players.size) continue;
    const snapshot = room.snapshot(room.tickCount % 300 === 0);
    io.to(room.code).emit('state', { record: world.mass, ...snapshot });
    room.dirty.clear();
    room.rosterChanged = false;
  }
}, 50);
const flush = setInterval(() => {
  saveRecord();
  for (const [key, x] of limits) if (Date.now() >= x.until) limits.delete(key);
  for (const socket of io.sockets.sockets.values()) {
    if (socket.conn.writeBuffer.length > 45) socket.disconnect(true);
  }
}, 2000);
function stop() {
  clearInterval(tick);
  clearInterval(flush);
  saveRecord();
  io.close();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
server.listen(Number(process.env.PORT || 3000), () =>
  console.log('GlowCell listening on port ' + server.address().port),
);
