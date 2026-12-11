// 迷宫坦克对战引擎：迷宫生成、移动碰撞、子弹反弹、调用 bot、绘制
(function (global) {
  'use strict';

  const MAX_PLAYERS = 12;

  const RULES = Object.freeze({
    fps: 60,
    cellSize: 80,
    wallThickness: 4,
    tankRadius: 12,
    tankSpeed: 1.6,       // 像素/帧，move=1 时
    turnSpeed: 0.06,      // 弧度/帧，turn=1 时
    bulletSpeed: 4,
    bulletRadius: 3,
    bulletLife: 480,      // 帧
    fireCooldown: 20,
    maxBullets: 5,
    ownBulletGrace: 10,   // 发射后这么多帧内不会打中自己
    maxTicks: 60 * 60,    // 9×6 地图一局最长 60 秒，超时算平局；地图变大按面积加时
    extraOpenRatio: 0.12, // 生成迷宫后额外拆墙的比例，制造环路
  });

  // 4 人以内 9×6，之后每多 2 人加 2 列 1 行，12 人时 17×10
  function mapSizeFor(n) {
    const extra = Math.ceil(Math.max(0, n - 4) / 2);
    const cols = 9 + extra * 2, rows = 6 + extra;
    const secs = Math.min(180, Math.round(60 * cols * rows / 54));
    return { cols, rows, maxTicks: secs * RULES.fps };
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const OPP = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
  const DELTA = { top: [-1, 0], bottom: [1, 0], left: [0, -1], right: [0, 1] };
  const DIR_ANGLE = { top: -Math.PI / 2, right: 0, bottom: Math.PI / 2, left: Math.PI };

  function openWall(cells, r, c, dir) {
    cells[r][c][dir] = false;
    const [dr, dc] = DELTA[dir];
    cells[r + dr][c + dc][OPP[dir]] = false;
  }

  // cells[r][c] = { top, right, bottom, left }，true 表示这一侧有墙
  function generateMaze(cols, rows, rng, extraOpenRatio) {
    const cells = [];
    for (let r = 0; r < rows; r++) {
      const row = [];
      for (let c = 0; c < cols; c++) row.push({ top: true, right: true, bottom: true, left: true });
      cells.push(row);
    }
    const visited = cells.map(row => row.map(() => false));
    const sr = Math.floor(rng() * rows), sc = Math.floor(rng() * cols);
    const stack = [[sr, sc]];
    visited[sr][sc] = true;
    while (stack.length) {
      const [r, c] = stack[stack.length - 1];
      const nbs = [];
      for (const dir of ['top', 'right', 'bottom', 'left']) {
        const nr = r + DELTA[dir][0], nc = c + DELTA[dir][1];
        if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && !visited[nr][nc]) nbs.push([nr, nc, dir]);
      }
      if (!nbs.length) { stack.pop(); continue; }
      const [nr, nc, dir] = nbs[Math.floor(rng() * nbs.length)];
      openWall(cells, r, c, dir);
      visited[nr][nc] = true;
      stack.push([nr, nc]);
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (c < cols - 1 && cells[r][c].right && rng() < extraOpenRatio) openWall(cells, r, c, 'right');
        if (r < rows - 1 && cells[r][c].bottom && rng() < extraOpenRatio) openWall(cells, r, c, 'bottom');
      }
    }
    return cells;
  }

  // 把格子墙合并成轴对齐矩形，连续的同一行/列墙合成一段
  function buildWallRects(cells, cs, t) {
    const rows = cells.length, cols = cells[0].length, h = t / 2;
    const rects = [];
    for (let r = 0; r <= rows; r++) {
      let start = -1;
      for (let c = 0; c <= cols; c++) {
        const wall = c < cols && (r === rows ? cells[rows - 1][c].bottom : cells[r][c].top);
        if (wall && start < 0) start = c;
        if (!wall && start >= 0) {
          rects.push({ x: start * cs - h, y: r * cs - h, w: (c - start) * cs + t, h: t });
          start = -1;
        }
      }
    }
    for (let c = 0; c <= cols; c++) {
      let start = -1;
      for (let r = 0; r <= rows; r++) {
        const wall = r < rows && (c === cols ? cells[r][cols - 1].right : cells[r][c].left);
        if (wall && start < 0) start = r;
        if (!wall && start >= 0) {
          rects.push({ x: c * cs - h, y: start * cs - h, w: t, h: (r - start) * cs + t });
          start = -1;
        }
      }
    }
    return rects;
  }

  function circleHitsRect(x, y, rad, R) {
    const cx = Math.max(R.x, Math.min(x, R.x + R.w));
    const cy = Math.max(R.y, Math.min(y, R.y + R.h));
    const dx = x - cx, dy = y - cy;
    return dx * dx + dy * dy < rad * rad;
  }

  function hitsAnyWall(x, y, rad, walls) {
    for (const w of walls) if (circleHitsRect(x, y, rad, w)) return true;
    return false;
  }

  function normAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a <= -Math.PI) a += Math.PI * 2;
    return a;
  }

  function deepFreeze(o) {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      for (const k of Object.keys(o)) deepFreeze(o[k]);
    }
    return o;
  }

  function pickSpawns(n, cols, rows, rng) {
    const all = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) all.push([r, c]);
    const chosen = [all[Math.floor(rng() * all.length)]];
    while (chosen.length < n) {
      let best = null, bestScore = -1;
      for (const cell of all) {
        let d = Infinity;
        for (const ch of chosen) d = Math.min(d, Math.abs(ch[0] - cell[0]) + Math.abs(ch[1] - cell[1]));
        const score = d + rng() * 0.5;
        if (score > bestScore) { bestScore = score; best = cell; }
      }
      chosen.push(best);
    }
    // 打乱，避免某个槽位总拿到第一个出生点
    for (let i = chosen.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [chosen[i], chosen[j]] = [chosen[j], chosen[i]];
    }
    return chosen;
  }

  // players: [{ id, name, color, decide, stats }]
  function createRound(players, seed) {
    const R = RULES;
    const { cols, rows, maxTicks } = mapSizeFor(players.length);
    const rng = mulberry32(seed);
    const cells = generateMaze(cols, rows, rng, R.extraOpenRatio);
    const walls = buildWallRects(cells, R.cellSize, R.wallThickness);
    const spawns = pickSpawns(players.length, cols, rows, rng);
    const tanks = players.map((p, i) => {
      const [r, c] = spawns[i];
      const open = ['top', 'right', 'bottom', 'left'].filter(d => !cells[r][c][d]);
      const dir = open.length ? open[Math.floor(rng() * open.length)] : 'right';
      return {
        id: p.id, name: p.name, color: p.color, player: p,
        x: (c + 0.5) * R.cellSize, y: (r + 0.5) * R.cellSize,
        angle: DIR_ANGLE[dir], alive: true, cooldown: 0, memory: {},
      };
    });
    const shared = deepFreeze({
      walls: walls.map(w => ({ ...w })),
      maze: { cols, rows, cellSize: R.cellSize, cells: JSON.parse(JSON.stringify(cells)) },
      rules: { ...R, cols, rows, maxTicks, width: cols * R.cellSize, height: rows * R.cellSize },
    });
    return { seed, tick: 0, maxTicks, cols, rows, cells, walls, tanks, bullets: [], events: [], over: false, winnerId: null, shared };
  }

  function buildState(round, me) {
    const own = round.bullets.filter(b => b.ownerId === me.id).length;
    return {
      tick: round.tick,
      maxTicks: round.maxTicks,
      me: {
        id: me.id, name: me.name, x: me.x, y: me.y, angle: me.angle,
        cooldown: me.cooldown, bulletsLeft: RULES.maxBullets - own,
      },
      enemies: round.tanks.filter(t => t.alive && t !== me)
        .map(t => ({ id: t.id, name: t.name, x: t.x, y: t.y, angle: t.angle })),
      bullets: round.bullets.map(b => ({
        x: b.x, y: b.y, vx: b.vx, vy: b.vy, ownerId: b.ownerId, age: b.age, ttl: RULES.bulletLife - b.age,
      })),
      walls: round.shared.walls,
      maze: round.shared.maze,
      rules: round.shared.rules,
      memory: me.memory,
    };
  }

  function toUnit(v) {
    v = Number(v);
    if (!Number.isFinite(v)) return 0;
    return Math.max(-1, Math.min(1, v));
  }

  function callBot(round, tank) {
    const p = tank.player;
    const idle = { move: 0, turn: 0, fire: false };
    if (typeof p.decide !== 'function') return idle;
    const state = buildState(round, tank);
    const t0 = performance.now();
    let a = null;
    try {
      a = p.decide(state);
    } catch (e) {
      p.stats.errors++;
      p.stats.lastError = String((e && e.message) || e);
    }
    const dt = performance.now() - t0;
    p.stats.calls++;
    p.stats.totalMs += dt;
    if (dt > p.stats.maxMs) p.stats.maxMs = dt;
    if (!a || typeof a !== 'object') return idle;
    return { move: toUnit(a.move), turn: toUnit(a.turn), fire: !!a.fire };
  }

  function stepRound(round) {
    if (round.over) return;
    const R = RULES;
    const alive = round.tanks.filter(t => t.alive);

    // 留一份上一步的位置，慢放时画面在两步之间插值
    for (const t of round.tanks) { t.px = t.x; t.py = t.y; t.pa = t.angle; }
    for (const b of round.bullets) { b.px = b.x; b.py = b.y; }

    // 所有 bot 基于同一帧快照决策，没有先后手
    const actions = alive.map(t => callBot(round, t));

    alive.forEach((t, i) => {
      const a = actions[i];
      if (t.cooldown > 0) t.cooldown--;
      t.angle = normAngle(t.angle + a.turn * R.turnSpeed);
      const sp = a.move * R.tankSpeed;
      const nx = t.x + Math.cos(t.angle) * sp, ny = t.y + Math.sin(t.angle) * sp;
      if (!hitsAnyWall(nx, ny, R.tankRadius, round.walls)) { t.x = nx; t.y = ny; }
      else if (!hitsAnyWall(nx, t.y, R.tankRadius, round.walls)) t.x = nx;
      else if (!hitsAnyWall(t.x, ny, R.tankRadius, round.walls)) t.y = ny;

      if (a.fire && t.cooldown === 0) {
        const own = round.bullets.filter(b => b.ownerId === t.id).length;
        if (own < R.maxBullets) {
          // 从坦克中心发射，贴墙开火也不会穿墙
          round.bullets.push({
            x: t.x, y: t.y,
            vx: Math.cos(t.angle) * R.bulletSpeed, vy: Math.sin(t.angle) * R.bulletSpeed,
            ownerId: t.id, age: 0,
          });
          t.cooldown = R.fireCooldown;
        }
      }
    });

    // 坦克之间互相推开
    for (let i = 0; i < alive.length; i++) {
      for (let j = i + 1; j < alive.length; j++) {
        const a = alive[i], b = alive[j];
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 0.001;
        const overlap = R.tankRadius * 2 - d;
        if (overlap > 0) {
          const ux = dx / d * overlap / 2, uy = dy / d * overlap / 2;
          if (!hitsAnyWall(a.x - ux, a.y - uy, R.tankRadius, round.walls)) { a.x -= ux; a.y -= uy; }
          if (!hitsAnyWall(b.x + ux, b.y + uy, R.tankRadius, round.walls)) { b.x += ux; b.y += uy; }
        }
      }
    }

    // 子弹分小步移动，每小步检测命中。整步走不通时再看是哪条轴撞的，
    // 不先 x 后 y 地走，免得锯齿轨迹擦到本来躲得开的墙角
    const steps = Math.ceil(R.bulletSpeed / 1.5);
    const br = R.bulletRadius;
    const survivors = [];
    for (const b of round.bullets) {
      b.age++;
      if (b.age > R.bulletLife) continue;
      let gone = false;
      for (let s = 0; s < steps && !gone; s++) {
        const nx = b.x + b.vx / steps, ny = b.y + b.vy / steps;
        if (!hitsAnyWall(nx, ny, br, round.walls)) { b.x = nx; b.y = ny; }
        else {
          const hitX = hitsAnyWall(nx, b.y, br, round.walls);
          const hitY = hitsAnyWall(b.x, ny, br, round.walls);
          if (hitX && !hitY) { b.vx = -b.vx; b.y = ny; }
          else if (hitY && !hitX) { b.vy = -b.vy; b.x = nx; }
          else { b.vx = -b.vx; b.vy = -b.vy; } // 正撞墙角，原路弹回
        }
        for (const t of round.tanks) {
          if (!t.alive) continue;
          if (t.id === b.ownerId && b.age <= R.ownBulletGrace) continue;
          if (Math.hypot(t.x - b.x, t.y - b.y) < R.tankRadius + R.bulletRadius) {
            t.alive = false;
            round.events.push({ type: 'kill', tick: round.tick, killerId: b.ownerId, victimId: t.id });
            gone = true;
            break;
          }
        }
      }
      if (!gone) survivors.push(b);
    }
    round.bullets = survivors;
    round.tick++;

    const left = round.tanks.filter(t => t.alive);
    if (left.length <= 1) {
      round.over = true;
      round.winnerId = left.length === 1 ? left[0].id : null;
      round.events.push({ type: 'end', tick: round.tick, winnerId: round.winnerId, reason: 'elimination' });
    } else if (round.tick >= round.maxTicks) {
      round.over = true;
      round.events.push({ type: 'end', tick: round.tick, winnerId: null, reason: 'timeout' });
    }
  }

  // 兼容模型常见的输出习惯：带 markdown 围栏、带 export
  function compileBot(code) {
    const cleaned = String(code)
      .replace(/^\s*```[a-zA-Z]*\s*$/gm, '')
      .replace(/^(\s*)export\s+default\s+/gm, '$1')
      .replace(/^(\s*)export\s+/gm, '$1');
    const factory = new Function(cleaned + '\n;return typeof decide === "function" ? decide : null;');
    const fn = factory();
    if (!fn) throw new Error('代码里没有找到 decide(state) 函数');
    return fn;
  }

  function shade(hex, amt) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    const f = v => Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt);
    const r = f(n >> 16), g = f((n >> 8) & 255), b = f(n & 255);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  function mix(prev, cur, k) {
    return prev === undefined ? cur : prev + (cur - prev) * k;
  }

  function drawTank(ctx, t, k) {
    const x = mix(t.px, t.x, k), y = mix(t.py, t.y, k);
    const angle = t.pa === undefined ? t.angle : t.pa + normAngle(t.angle - t.pa) * k;
    ctx.save();
    ctx.globalAlpha = t.alive ? 1 : 0.2;
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.fillStyle = shade(t.color, -0.4);
    ctx.fillRect(-12, -11, 24, 5);
    ctx.fillRect(-12, 6, 24, 5);
    ctx.fillStyle = t.color;
    ctx.fillRect(-11, -7, 22, 14);
    ctx.fillStyle = shade(t.color, -0.25);
    ctx.fillRect(0, -2.5, 19, 5);
    ctx.beginPath();
    ctx.arc(0, 0, 6, 0, Math.PI * 2);
    ctx.fillStyle = shade(t.color, 0.15);
    ctx.fill();
    ctx.strokeStyle = shade(t.color, -0.4);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = t.alive ? 0.9 : 0.3;
    ctx.fillStyle = '#222';
    ctx.font = '12px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(t.name, x, y - 19);
    ctx.restore();
  }

  // k：0 到 1，画在上一步和当前步之间的哪个位置，不传就画当前步
  function drawRound(ctx, round, margin, k) {
    if (k === undefined) k = 1;
    const R = { ...RULES, cols: round.cols, rows: round.rows };
    const W = R.cols * R.cellSize, H = R.rows * R.cellSize;
    ctx.save();
    ctx.fillStyle = '#f4f3ee';
    ctx.fillRect(0, 0, W + margin * 2, H + margin * 2);
    ctx.translate(margin, margin);

    ctx.strokeStyle = 'rgba(0,0,0,0.04)';
    ctx.lineWidth = 1;
    for (let c = 1; c < R.cols; c++) { ctx.beginPath(); ctx.moveTo(c * R.cellSize, 0); ctx.lineTo(c * R.cellSize, H); ctx.stroke(); }
    for (let r = 1; r < R.rows; r++) { ctx.beginPath(); ctx.moveTo(0, r * R.cellSize); ctx.lineTo(W, r * R.cellSize); ctx.stroke(); }

    ctx.fillStyle = '#34342f';
    for (const w of round.walls) ctx.fillRect(w.x, w.y, w.w, w.h);

    for (const t of round.tanks) if (!t.alive) drawTank(ctx, t, k);
    for (const t of round.tanks) if (t.alive) drawTank(ctx, t, k);

    ctx.fillStyle = '#1d1d1b';
    for (const b of round.bullets) {
      ctx.beginPath();
      ctx.arc(mix(b.px, b.x, k), mix(b.py, b.y, k), R.bulletRadius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  global.TankArena = { RULES, MAX_PLAYERS, mapSizeFor, compileBot, createRound, stepRound, drawRound };
})(typeof window !== 'undefined' ? window : globalThis);
