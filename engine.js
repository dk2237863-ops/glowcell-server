'use strict';
const WORLD_SIZE = 6400;
const FOOD_COUNT = 960;
const AI_START_MASSES = [
  1800, 1600, 1400, 1200, 1000, 900, 820, 740, 670, 600, 540, 480, 430, 380,
  340, 300, 270, 240, 220, 200, 180, 165, 150, 135, 120, 110, 100, 90, 80, 70,
  65, 60, 55, 50, 45, 40, 38, 36, 34, 32, 30, 28, 26, 25, 24, 23, 22, 21, 20,
];
const MAX_ENTITIES = 50; // 单房严格 50 人/球上限（含玩家与 AI）
const AI_FILL_THRESHOLD = 30;
const AI_FILL_MIN = 31;
const AI_FILL_MAX = 50;
const INITIAL_MASS = 20;

function boostCostPerSecond(mass, heat = 0) {
  return (
    Math.max(2.5, 0.42 * Math.sqrt(Math.max(0, mass))) *
    (1 + 0.6 * Math.max(0, Math.min(1, heat)))
  );
}

function getRadius(mass) {
  return Math.max(12, Math.sqrt(mass) * 3.6);
}

function movementSpeed(cell) {
  return Math.max(
    75,
    Math.min(240, 230 * Math.pow(20 / Math.max(20, cell.mass), 0.19)),
  );
}
function moveCell(cell, vx, vy, dt) {
  const oldX = cell.x,
    oldY = cell.y;
  cell.x = Math.max(0, Math.min(WORLD_SIZE, cell.x + vx * dt));
  cell.y = Math.max(0, Math.min(WORLD_SIZE, cell.y + vy * dt));
  cell.vx = dt > 0 ? (cell.x - oldX) / dt : 0;
  cell.vy = dt > 0 ? (cell.y - oldY) / dt : 0;
}
function decideBot(bot, cells, foods) {
  const sense = 520 + getRadius(bot.mass) * 1.25;
  let escapeX = 0,
    escapeY = 0,
    threatWeight = 0,
    prey = null,
    preyScore = 0,
    imminentThreat = false;
  bot.boostWanted = false;
  for (const other of cells) {
    if (other === bot) continue;
    const dx = other.x - bot.x,
      dy = other.y - bot.y,
      d = Math.max(1, Math.hypot(dx, dy));
    const gap = d - getRadius(bot.mass) - getRadius(other.mass);
    if (gap > sense) continue;
    if (other.mass > bot.mass * 1.04) {
      const w =
        Math.max(0, 1 - gap / (sense * 0.75)) *
        Math.min(3, Math.sqrt(other.mass / bot.mass));
      escapeX -= (dx / d) * w;
      escapeY -= (dy / d) * w;
      threatWeight += w;
      if (gap < 85 || (gap < 230 && movingToward(other, bot)))
        imminentThreat = true;
    } else if (bot.mass > other.mass * 1.12) {
      const score =
        (0.6 + Math.min(1.3, (other.mass / bot.mass) * 2.5)) /
        (1 + Math.max(0, gap) / 190);
      if (score > preyScore) {
        preyScore = score;
        prey = other;
      }
    }
  }
  const margin = 170 + Math.min(90, getRadius(bot.mass) * 0.4);
  const edgeX =
    (Math.max(0, margin - bot.x) - Math.max(0, bot.x - WORLD_SIZE + margin)) /
    margin;
  const edgeY =
    (Math.max(0, margin - bot.y) - Math.max(0, bot.y - WORLD_SIZE + margin)) /
    margin;
  let dx, dy;
  if (threatWeight > 0.5) {
    dx = escapeX + edgeX * 2.3;
    dy = escapeY + edgeY * 2.3;
    if (Math.hypot(dx, dy) < 0.03) {
      dx = -Math.sin(bot.angle);
      dy = Math.cos(bot.angle);
    }
    bot.intent = 'flee';
    bot.target = null;
    bot.boostWanted = imminentThreat;
  } else if (prey && preyScore > 0.42) {
    const lead = Math.min(
      0.6,
      (Math.hypot(prey.x - bot.x, prey.y - bot.y) /
        Math.max(1, movementSpeed(bot))) *
        0.3,
    );
    dx = prey.x + prey.vx * lead - bot.x;
    dy = prey.y + prey.vy * lead - bot.y;
    bot.intent = 'chase';
    bot.target = prey;
    const gap =
      Math.hypot(prey.x - bot.x, prey.y - bot.y) -
      getRadius(bot.mass) -
      getRadius(prey.mass);
    bot.boostWanted = gap < 200 && gap > -getRadius(prey.mass) * 0.85;
  } else {
    let nearest = null,
      best = Infinity;
    for (const food of foods) {
      const d = (food.x - bot.x) ** 2 + (food.y - bot.y) ** 2;
      if (d < best) {
        best = d;
        nearest = food;
      }
    }
    if (nearest && best < sense * sense * 1.6) {
      dx = nearest.x - bot.x;
      dy = nearest.y - bot.y;
      bot.intent = 'forage';
    } else {
      const a = bot.angle + (Math.random() - 0.5) * 1.7;
      dx = Math.cos(a);
      dy = Math.sin(a);
      bot.intent = 'wander';
    }
    bot.target = null;
  }
  const len = Math.hypot(dx, dy) || 1;
  const steerX = dx / len + (bot.intent === 'flee' ? 0 : edgeX * 0.9);
  const steerY = dy / len + (bot.intent === 'flee' ? 0 : edgeY * 0.9);
  bot.desiredAngle = Math.atan2(steerY, steerX);
}
function movingToward(from, to) {
  const d = Math.hypot(to.x - from.x, to.y - from.y),
    v = Math.hypot(from.vx, from.vy);
  if (d < 1 || v < 12) return false;
  return (
    ((to.x - from.x) * from.vx + (to.y - from.y) * from.vy) / (d * v) > 0.48
  );
}
function overlapFraction(bigR, smallR, d) {
  if (d >= bigR + smallR) return 0;
  if (d <= bigR - smallR) return 1;
  const clamp = (v) => Math.min(1, Math.max(-1, v));
  const a = Math.acos(
    clamp((d * d + smallR * smallR - bigR * bigR) / (2 * d * smallR)),
  );
  const b = Math.acos(
    clamp((d * d + bigR * bigR - smallR * smallR) / (2 * d * bigR)),
  );
  const lens =
    smallR * smallR * a +
    bigR * bigR * b -
    0.5 *
      Math.sqrt(
        Math.max(
          0,
          (-d + smallR + bigR) *
            (d + smallR - bigR) *
            (d - smallR + bigR) *
            (d + smallR + bigR),
        ),
      );
  return Math.min(1, Math.max(0, lens / (Math.PI * smallR * smallR)));
}
function canEat(big, small) {
  if (big.mass <= small.mass) return false;
  return (
    overlapFraction(
      getRadius(big.mass),
      getRadius(small.mass),
      Math.hypot(big.x - small.x, big.y - small.y),
    ) >=
    0.75 - 1e-10
  );
}
function spawnFood() {
  const palette = ['#38bdf8', '#a855f7', '#ec4899', '#34d399', '#fbbf24'];
  return {
    x: Math.random() * WORLD_SIZE,
    y: Math.random() * WORLD_SIZE,
    mass: 2 + Math.random() * 2,
    color: palette[Math.floor(Math.random() * palette.length)],
  };
}

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const COLORS = ['#38bdf8', '#34d399', '#f472b6', '#fbbf24'];
const round = (n) => Math.round(n * 10) / 10;
function packFood(f, i) {
  return [i, round(f.x), round(f.y), f.color];
}
function spawnPosition(cells) {
  let x, y;
  for (let i = 0; i < 40; i++) {
    x = 100 + Math.random() * (WORLD_SIZE - 200);
    y = 100 + Math.random() * (WORLD_SIZE - 200);
    if (
      cells.every((c) => Math.hypot(c.x - x, c.y - y) > getRadius(c.mass) + 120)
    )
      break;
  }
  return { x, y };
}
class Room {
  constructor(mode, code, secret) {
    this.mode = mode;
    this.code = code;
    this.secret = secret;
    this.players = new Map();
    this.bots = [];
    this.foods = Array.from({ length: FOOD_COUNT }, spawnFood);
    this.dirty = new Set();
    this.fill =
      AI_FILL_MIN + Math.floor(Math.random() * (AI_FILL_MAX - AI_FILL_MIN + 1));
    this.nextBot = 0;
    this.nextPlayer = 0;
    this.rosterChanged = true;
    this.emptySince = Date.now();
    this.tickCount = 0;
  }
  get cells() {
    return [...this.players.values(), ...this.bots];
  }
  makeBot(i, initial) {
    const id = this.nextBot++;
    const base = initial
      ? AI_START_MASSES[
          Math.round(
            (i * (AI_START_MASSES.length - 1)) / Math.max(1, this.fill - 2),
          )
        ] || 20
      : 20;
    const mass = Math.max(20, Math.round(base * (0.9 + Math.random() * 0.2)));
    return {
      id: 'b' + id,
      name:
        [
          'TitanX',
          'NovaKing',
          'ApexBot',
          'Orbit',
          'Pulse',
          'Vortex',
          'Echo',
          'Flux',
          'Drifter',
          'Zen',
        ][id % 10] + (id >= 10 ? id : ''),
      ...spawnPosition(this.cells),
      mass,
      pendingMass: 0,
      vx: 0,
      vy: 0,
      angle: Math.random() * Math.PI * 2,
      desiredAngle: 0,
      turnTimer: 0,
      intent: 'wander',
      target: null,
      boostWanted: false,
      boostHeat: 0,
      boosting: false,
      color: i < 5 && initial ? '#f43f5e' : COLORS[id % 4],
      ai: true,
    };
  }
  rebalance(previous, initial = false) {
    this.rosterChanged = true;
    if (this.mode === 'private') {
      this.bots = [];
      return;
    }
    const h = this.players.size;
    if (!h) {
      this.bots = [];
      return;
    }
    const wanted =
      h < 30
        ? Math.max(0, this.fill - h)
        : Math.max(
            0,
            Math.min(this.bots.length - Math.max(0, h - previous), 50 - h),
          );
    while (this.bots.length > wanted) this.bots.pop();
    while (this.bots.length < wanted)
      this.bots.push(this.makeBot(this.bots.length, initial));
  }
  join(name, appearance, peer) {
    if (this.players.size >= 50) return null;
    const previous = this.players.size;
    const p = {
      id: 'p' + ++this.nextPlayer,
      name,
      appearance,
      color: appearance.color,
      ...spawnPosition(this.cells),
      mass: 20,
      vx: 0,
      vy: 0,
      boosting: false,
      boostHeat: 0,
      angle: 0,
      input: { angle: 0, moving: false, boost: false },
      lastInput: Date.now(),
      eatenFood: 0,
      eatenCells: 0,
      best: 20,
      peer,
    };
    // Keep the first two friends within sight without spawning on top of each other.
    if (this.mode === 'private') {
      if (previous === 0) {
        p.x = WORLD_SIZE / 2 - 135;
        p.y = WORLD_SIZE / 2;
      } else if (previous === 1) {
        const friend = this.players.values().next().value;
        const gap = Math.max(270, getRadius(friend.mass) + 180);
        p.x = friend.x + (friend.x > WORLD_SIZE / 2 ? -gap : gap);
        p.y = friend.y;
      }
    }
    this.players.set(p.id, p);
    this.rebalance(previous, previous === 0);
    return p;
  }
  remove(id) {
    const previous = this.players.size;
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    this.rebalance(previous);
    if (!this.players.size) this.emptySince = Date.now();
    return p;
  }
  step(dt, onEat, onRecord) {
    if (!this.players.size) return;
    this.tickCount++;
    const cells = this.cells,
      now = Date.now();
    for (const p of this.players.values()) {
      const input = now - p.lastInput < 500 ? p.input : { moving: false };
      const requested = !!(input.moving && input.boost && p.mass > 30);
      const speed = input.moving ? movementSpeed(p) * (requested ? 1.7 : 1) : 0;
      if (input.moving) p.angle = input.angle;
      moveCell(p, Math.cos(p.angle) * speed, Math.sin(p.angle) * speed, dt);
      expense(p, requested, dt);
    }
    for (const bot of this.bots) {
      if (bot.pendingMass > 0) {
        const g = Math.min(
          bot.pendingMass,
          Math.max(0.5, bot.pendingMass * 2.5) * dt,
        );
        bot.mass += g;
        bot.pendingMass -= g;
        if (bot.pendingMass < 0.02) {
          bot.mass += bot.pendingMass;
          bot.pendingMass = 0;
        }
      }
      bot.turnTimer -= dt;
      if (bot.turnTimer <= 0) {
        decideBot(bot, cells, this.foods);
        bot.turnTimer = 0.11 + Math.random() * 0.18;
      }
      const d = Math.atan2(
        Math.sin(bot.desiredAngle - bot.angle),
        Math.cos(bot.desiredAngle - bot.angle),
      );
      bot.angle += clamp(d, -7 * dt, 7 * dt);
      const requested =
        bot.mass > 30 &&
        bot.boostWanted &&
        (bot.intent === 'flee' || bot.intent === 'chase');
      const speed =
        movementSpeed(bot) *
        (requested
          ? 1.7
          : bot.intent === 'flee'
            ? 1.07
            : bot.intent === 'chase'
              ? 1.01
              : 0.9);
      moveCell(
        bot,
        Math.cos(bot.angle) * speed,
        Math.sin(bot.angle) * speed,
        dt,
      );
      expense(bot, requested, dt);
    }
    const radii = cells.map((c) => getRadius(c.mass));
    for (let i = 0; i < this.foods.length; i++) {
      const f = this.foods[i];
      let best = 1,
        eater = null;
      let winner = -1;
      for (let k = 0; k < cells.length; k++) {
        const c = cells[k],
          r = radii[k],
          dx = f.x - c.x;
        if (Math.abs(dx) >= r) continue;
        const d = (dx * dx + (f.y - c.y) ** 2) / (r * r);
        if (d < best) {
          best = d;
          eater = c;
          winner = k;
        }
      }
      if (eater) {
        gain(eater, f.mass);
        if (!eater.ai) {
          eater.eatenFood++;
          radii[winner] = getRadius(eater.mass);
        }
        this.foods[i] = spawnFood();
        this.dirty.add(i);
      }
    }
    const eaten = new Set(),
      killers = new Map();
    cells.sort((a, b) => b.mass - a.mass);
    for (const big of cells) {
      if (eaten.has(big)) continue;
      for (const small of cells) {
        if (big === small || eaten.has(small) || !canEat(big, small)) continue;
        eaten.add(small);
        killers.set(small, big.name);
        gain(big, small.mass * 0.45);
        if (!big.ai) big.eatenCells++;
      }
    }
    if (this.mode === 'online')
      for (const p of this.players.values()) {
        p.best = Math.max(p.best, Math.floor(p.mass));
        onRecord(p);
      }
    for (const c of eaten) {
      if (!c.ai) {
        onEat(c, killers.get(c) || 'Cell');
        continue;
      }
      Object.assign(c, spawnPosition(this.cells), {
        mass: 20,
        pendingMass: 0,
        vx: 0,
        vy: 0,
        boosting: false,
        boostHeat: 0,
        turnTimer: 0,
        intent: 'wander',
        target: null,
        boostWanted: false,
      });
    }
  }
  snapshot(full = false) {
    const cells = this.cells;
    const food = full
      ? this.foods.map(packFood)
      : [...this.dirty].map((i) => packFood(this.foods[i], i));
    // Send names and cosmetics on membership changes, instead of 10 times a second.
    const roster =
      full || this.rosterChanged
        ? cells.map((c) => [
            c.id,
            c.name,
            c.color,
            c.appearance || null,
            !!c.ai,
          ])
        : undefined;
    const rows = cells.map((c) => [
      c.id,
      round(c.x),
      round(c.y),
      round(c.mass),
      Math.round(c.vx),
      Math.round(c.vy),
      c.boosting ? 1 : 0,
      c.intent === 'chase' ? 1 : c.intent === 'flee' ? 2 : 0,
      c.target?.id || null,
    ]);
    const scores = Object.fromEntries(
      [...this.players].map(([id, p]) => [
        id,
        [p.eatenFood, p.eatenCells, p.best],
      ]),
    );
    return {
      cells: rows,
      roster,
      scores,
      food,
      full,
      population: cells.length,
      humans: this.players.size,
    };
  }
}
function gain(c, amount) {
  if (c.ai) c.pendingMass += amount;
  else c.mass += amount;
}
function expense(c, requested, dt) {
  c.boosting = requested && Math.hypot(c.vx, c.vy) > 10;
  c.boostHeat = clamp(c.boostHeat + (c.boosting ? dt / 2.5 : -dt / 1.7), 0, 1);
  if (c.boosting)
    c.mass = Math.max(
      30,
      c.mass - boostCostPerSecond(c.mass, c.boostHeat) * dt,
    );
}
module.exports = {
  Room,
  canEat,
  overlapFraction,
  movementSpeed,
  expense,
  WORLD_SIZE,
};
