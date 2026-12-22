'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { io } = require('socket.io-client');
const { Room, canEat, expense, overlapFraction } = require('../engine');
const color = { color: '#38bdf8' };
test('75 percent of the smaller disc, strict size ordering', () => {
  const big = { mass: 100, x: 0, y: 0 },
    small = { mass: 25, x: 0, y: 0 };
  assert.equal(canEat(big, big), false);
  let lo = 0,
    hi = 54;
  for (let i = 0; i < 48; i++) {
    const d = (lo + hi) / 2;
    if (overlapFraction(36, 18, d) > 0.75) lo = d;
    else hi = d;
  }
  assert(canEat(big, { ...small, x: lo - 0.001 }));
  assert(!canEat(big, { ...small, x: hi + 0.001 }));
});
test('private simulation handles food, elimination and no records', () => {
  const r = new Room('private', '0000001', null);
  const a = r.join('A', color, {}),
    b = r.join('B', color, {});
  assert.equal(r.cells.length, 2);
  r.foods = [{ x: a.x, y: a.y, mass: 3, color: 'red' }];
  b.x = a.x;
  b.y = a.y;
  const dead = [];
  r.step(
    0.05,
    (p, k) => {
      dead.push([p.name, k]);
      r.remove(p.id);
    },
    () => assert.fail('private record'),
  );
  assert.equal(a.eatenFood, 1);
  assert.equal(a.eatenCells, 1);
  assert.deepEqual(dead, [['B', 'A']]);
  assert.equal(r.players.size, 1);
  assert.equal(r.snapshot().food.length, 1);
});
test('boost floor and instant reuse with more mass', () => {
  const p = { mass: 30.01, vx: 150, vy: 0, boostHeat: 0 };
  expense(p, true, 0.05);
  assert.equal(p.mass, 30);
  p.mass = 42;
  expense(p, true, 0.05);
  assert(p.mass < 42);
});
test('humans replace AI up to 50 and AI repopulate below 30', () => {
  const r = new Room('online', 'public-1', null);
  r.join('test', color, {});
  assert(r.cells.length >= 31 && r.cells.length <= 50);
  for (let i = 1; i < 50; i++) {
    assert(r.join('a', color, {}));
    assert(r.cells.length <= 50);
  }
  assert.equal(r.bots.length, 0);
  assert(!r.join('full', color, {}));
  for (const id of [...r.players.keys()].slice(0, 21)) r.remove(id);
  assert.equal(r.players.size, 29);
  assert(r.cells.length > 30 && r.cells.length <= 50);
});
test('online record is calculated by the engine', () => {
  const r = new Room('online', 'public', null),
    p = r.join('A', color, {});
  r.bots = [];
  r.foods = [{ x: p.x, y: p.y, mass: 3, color: 'red' }];
  let score = 0;
  r.step(
    0.05,
    () => {},
    (user) => (score = user.best),
  );
  assert.equal(score, 23);
});
function next(s, event, ok = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      s.off(event, handle);
      reject(new Error('Timeout: ' + event));
    }, 5000);
    function handle(m) {
      if (ok(m)) {
        clearTimeout(timer);
        s.off(event, handle);
        resolve(m);
      }
    }
    s.on(event, handle);
  });
}
test('Socket.IO clients share positions and food, private password, records, room cleanup', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'glowcell-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, DATA_DIR: dir, PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const clients = [];
  t.after(async () => {
    for (const s of clients) s.disconnect();
    if (child.exitCode === null) {
      const closed = once(child, 'exit');
      child.kill();
      await closed;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const [data] = await once(child.stdout, 'data');
  const url = 'http://127.0.0.1:' + String(data).trim().split(' ').pop();
  const get = async (route) => (await fetch(url + route)).json();
  assert((await fetch(url + '/')).ok);
  assert((await fetch(url + '/socket.io/socket.io.js')).ok);
  const open = async () => {
    const s = io(url, {
      forceNew: true,
      reconnection: false,
      transports: ['websocket'],
    });
    clients.push(s);
    await next(s, 'connect');
    return s;
  };
  const a = await open(),
    b = await open();
  const request = (s, p, event = 'joined') => {
    const promise = next(s, event);
    s.emit('joinRoom', p);
    return promise;
  };
  const base = {
    mode: 'private',
    roomCode: '0000001',
    password: '00345',
    action: 'create',
    name: 'A',
  };
  for (const roomCode of ['0000000', '3333334', '1234', 'public-1']) {
    assert.equal(
      (await request(a, { ...base, roomCode }, 'joinIssue')).key,
      'invalidCode',
    );
  }
  assert.equal(
    (await request(a, { ...base, password: '1234' }, 'joinIssue')).key,
    'invalidPass',
  );
  const first = await request(a, base);
  assert.equal(first.food.length, 960);
  assert.equal((await request(b, base, 'joinIssue')).key, 'roomExists');
  const join = { ...base, action: 'join', name: 'B' };
  assert(
    (await request(b, { ...join, password: '' }, 'joinIssue')).needPassword,
  );
  assert.equal(
    (await request(b, { ...join, password: '00344' }, 'joinIssue')).key,
    'wrongPass',
  );
  const second = await request(b, join);
  assert.equal(second.population, 2);
  const both = await next(a, 'state', (m) => m.humans === 2);
  const original = both.cells.find((x) => x[0] === first.id);
  assert.equal(second.cells.find((x) => x[0] === first.id)[1], original[1]);
  const foods = new Map(first.food.map((f) => [f[0], f]));
  for (const f of both.food) foods.set(f[0], f);
  assert.equal(foods.size, 960);
  assert(
    second.food.filter(
      (f) => JSON.stringify(foods.get(f[0])) === JSON.stringify(f),
    ).length > 950,
  );
  a.emit('input', { moving: true, angle: 0, mass: 100000, x: 0, boost: false });
  const moved = await next(b, 'state', (m) =>
    m.cells.some((c) => c[0] === first.id && c[1] > original[1] + 5),
  );
  assert(moved.cells.find((c) => c[0] === first.id)[3] < 100);
  assert.equal((await get('/record')).record, 20);
  const leave = async (s) => {
    const done = next(s, 'end');
    s.emit('leaveRoom');
    await done;
  };
  await leave(a);
  await leave(b);
  assert.equal((await get('/health')).rooms, 0);
  const plain = { ...base, password: '', roomCode: '3333333' };
  await request(a, plain);
  assert.equal((await request(b, { ...plain, action: 'join' })).humans, 2);
  await leave(a);
  await leave(b);
  const online = await request(a, { mode: 'online', name: 'Alpha' });
  assert(online.population >= 31 && online.population <= 50);
  const online2 = await request(b, { mode: 'online', name: 'Beta' });
  assert.equal(online2.humans, 2);
  assert.equal((await get('/health')).rooms, 1);
});
