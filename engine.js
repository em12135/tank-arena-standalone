// 迷宫坦克对战引擎：对称地图生成、移动碰撞、子弹反弹、缩圈、调用 bot。画面在 render.js，选手线程在 runner.js
(function (global) {
  'use strict';

  const MAX_PLAYERS = 12;
  const MAX_HP = 9;          // 血量模式最多给到几点血
  const SPAWN_MAP_TRIES = 40; // 摆不出「出生点互相看不见」时最多重新生成几次地图

  const RULES = Object.freeze({
    fps: 60,
    cellSize: 80,
    wallThickness: 4,
    tankRadius: 12,
    tankSpeed: 1.6,       // 像素/帧，move=1 时
    turnSpeed: 0.06,      // 弧度/帧，turn=1 时
    bulletSpeed: 4,
    bulletRadius: 3,
    bulletLife: 300,      // 帧（5 秒）。以前是 480：子弹飞得太久，两边都把 5 发打光后贴身也开不了炮
    fireCooldown: 20,
    maxBullets: 5,
    tankHp: 1,            // 每辆坦克几点血，中一发扣 1 点。默认 1（一发就死）；开一局时可以另外指定，见 createRound
    ownBulletGrace: 10,   // 发射后这么多帧内不会打中自己
    maxTicks: 60 * 60,    // 9×6 地图一局最长 60 秒；地图变大按面积加时。安全区会在这之前收拢，所以到不了超时平局
    extraOpenRatio: 0.12, // 生成迷宫后额外拆墙的比例，制造环路
    plazaMaxRatio: 0.3,   // 开阔区最多占全图格子的比例
    zoneStartRatio: 0.4,  // 一局过了这个比例的时间后，安全区开始收缩
    zoneGrace: 180,       // 在安全区外累计停留这么多帧就被淘汰
  });

  // 地图风格。maze 是原来的迷宫，数值就是上面 RULES 里的两个比例；open 是「开阔」：墙拆得多、空地大，
  // 坦克更容易撞到一起，混战时第三辆更常卷进别人的交火。开一局时用 info.mapStyle 指定，见 createRound。
  // 同一个种子在 maze 下生成的地图和加这个开关之前一模一样
  const MAP_STYLES = Object.freeze({
    maze: Object.freeze({ extraOpenRatio: RULES.extraOpenRatio, plazaMaxRatio: RULES.plazaMaxRatio, open: false }),
    open: Object.freeze({ extraOpenRatio: 0.5, plazaMaxRatio: 0.5, open: true }),
  });

  // 4 人以内 9×6，之后每多 2 人加 2 列 1 行，12 人时 17×10
  function mapSizeFor(n) {
    const extra = Math.ceil(Math.max(0, n - 4) / 2);
    const cols = 9 + extra * 2, rows = 6 + extra;
    const secs = Math.min(180, Math.round(60 * cols * rows / 54));
    const maxTicks = secs * RULES.fps;
    // 安全区从 zoneStart 开始收缩，zoneClose 时缩成一个点；之后所有人都在圈外，最多再过 zoneGrace 帧就全部出局
    return {
      cols, rows, maxTicks,
      zoneStart: Math.round(maxTicks * RULES.zoneStartRatio),
      zoneClose: maxTicks - RULES.zoneGrace,
    };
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

  // 给选手用的随机数：由本局种子和选手 id 决定，每个选手一条独立的序列。
  // 这个函数和下面的 zoneRect 会被原样拷进选手线程，不能引用外面的变量
  function seededRandom(seed, id) {
    let a = ((seed >>> 0) ^ Math.imul((id | 0) + 1, 0x9E3779B1)) >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // 第 tick 帧的安全区：zoneStart 之前是整张地图，之后朝地图中心匀速收缩，zoneClose 时缩成一个点。
  // tick 可以是小数（画面插值用）
  function zoneRect(rules, tick) {
    let k = 0;
    if (tick > rules.zoneStart) k = Math.min(1, (tick - rules.zoneStart) / (rules.zoneClose - rules.zoneStart));
    const hw = rules.width / 2 * (1 - k), hh = rules.height / 2 * (1 - k);
    return { x: rules.width / 2 - hw, y: rules.height / 2 - hh, w: hw * 2, h: hh * 2 };
  }

  function insideZone(z, x, y) {
    return z.w > 0 && z.h > 0 && x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h;
  }

  const OPP = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
  const DELTA = { top: [-1, 0], bottom: [1, 0], left: [0, -1], right: [0, 1] };

  function openWall(cells, r, c, dir) {
    cells[r][c][dir] = false;
    const [dr, dc] = DELTA[dir];
    cells[r + dr][c + dc][OPP[dir]] = false;
  }

  // ---- 对称 ----
  // 地图上下、左右都镜像对称（所以绕中心转 180° 也一样）。四个变换依次是：不动、左右翻、上下翻、两个都翻
  function symOps(cols, rows) {
    return [
      (r, c) => [r, c],
      (r, c) => [r, cols - 1 - c],
      (r, c) => [rows - 1 - r, c],
      (r, c) => [rows - 1 - r, cols - 1 - c],
    ];
  }

  // 一面内墙用「左/上那一格 + right/bottom」表示。返回它和它所有镜像组成的一组（1、2 或 4 面）
  function edgeOrbit(r, c, dir, ops, cols) {
    const r2 = r + (dir === 'bottom' ? 1 : 0), c2 = c + (dir === 'right' ? 1 : 0);
    const seen = new Set(), out = [];
    for (const op of ops) {
      const [ar, ac] = op(r, c), [br, bc] = op(r2, c2);
      const e = ar === br ? { r: ar, c: Math.min(ac, bc), dir: 'right' } : { r: Math.min(ar, br), c: ac, dir: 'bottom' };
      const key = (e.r * cols + e.c) * 2 + (e.dir === 'bottom' ? 1 : 0);
      if (!seen.has(key)) { seen.add(key); out.push(e); }
    }
    return out;
  }

  function shuffle(list, rng) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
  }

  // cells[r][c] = { top, right, bottom, left }，true 表示这一侧有墙。
  // 先挖开阔区，再用「成组拆墙」的办法把全图连通（每次拆一面墙连同它的镜像），最后再随机多拆几组制造环路。
  // 返回 { cells, plaza }，plaza[r][c] 为 true 表示这一格在开阔区里。
  // S 是 MAP_STYLES 里的一项：额外拆墙的比例、开阔区的面积上限，open 为 true 时中央那块更大、别处的空地也多放一块
  function generateMaze(cols, rows, rng, S) {
    const cells = [], plaza = [];
    for (let r = 0; r < rows; r++) {
      const row = [];
      for (let c = 0; c < cols; c++) row.push({ top: true, right: true, bottom: true, left: true });
      cells.push(row);
      plaza.push(new Array(cols).fill(false));
    }
    const ops = symOps(cols, rows);

    const parent = [];
    for (let i = 0; i < cols * rows; i++) parent.push(i);
    const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const ends = e => [e.r * cols + e.c, (e.r + (e.dir === 'bottom' ? 1 : 0)) * cols + e.c + (e.dir === 'right' ? 1 : 0)];
    const open = e => {
      if (cells[e.r][e.c][e.dir]) openWall(cells, e.r, e.c, e.dir);
      const [a, b] = ends(e);
      parent[find(a)] = find(b);
    };

    // 开阔区：一个矩形范围内的墙全拆掉。连同镜像一起放，放不下（越界、和已有的重叠、超过面积上限）就不放
    let plazaCells = 0;
    const maxPlaza = Math.floor(cols * rows * S.plazaMaxRatio);
    function addPlaza(r0, c0, h, w) {
      const rects = [], seen = new Set();
      for (let k = 0; k < 4; k++) {
        const rr = k & 2 ? rows - r0 - h : r0, cc = k & 1 ? cols - c0 - w : c0;
        const key = rr * cols + cc;
        if (!seen.has(key)) { seen.add(key); rects.push([rr, cc]); }
      }
      const mark = new Set();
      for (const [rr, cc] of rects) {
        for (let r = rr; r < rr + h; r++) for (let c = cc; c < cc + w; c++) {
          const key = r * cols + c;
          if (plaza[r][c] || mark.has(key)) return false;
          mark.add(key);
        }
      }
      if (plazaCells + mark.size > maxPlaza) return false;
      for (const [rr, cc] of rects) {
        for (let r = rr; r < rr + h; r++) for (let c = cc; c < cc + w; c++) {
          plaza[r][c] = true;
          if (c < cc + w - 1) open({ r, c, dir: 'right' });
          if (r < rr + h - 1) open({ r, c, dir: 'bottom' });
        }
      }
      plazaCells += mark.size;
      return true;
    }

    // 正中央一定有一块：最后的缩圈决战在这里，圈心也就不会落在墙上
    let cw = cols % 2 ? 3 : 2, ch = rows % 2 ? 3 : 2;
    if (S.open) { cw += 2; ch += 2; }
    else {
      if (cols >= 13 && rng() < 0.4) cw += 2;
      if (rows >= 9 && rng() < 0.3) ch += 2;
    }
    if (!addPlaza((rows - ch) / 2, (cols - cw) / 2, ch, cw)) addPlaza(Math.floor((rows - 2) / 2), Math.floor((cols - 2) / 2), rows % 2 ? 3 : 2, cols % 2 ? 3 : 2);
    // 其他位置再随机放几块
    const want = S.open ? 2 + Math.floor(rng() * 2) : 1 + Math.floor(rng() * 2) + (cols >= 13 ? 1 : 0);
    for (let n = 0, tries = 0; n < want && tries < 24; tries++) {
      const w = rng() < 0.3 ? 3 : 2, h = rng() < 0.3 ? 3 : 2;
      const r0 = Math.floor(rng() * (rows - h + 1)), c0 = Math.floor(rng() * (cols - w + 1));
      if (addPlaza(r0, c0, h, w)) n++;
    }

    // 所有内墙按镜像分组，打乱顺序
    const orbits = [], done = new Set();
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        for (const dir of ['right', 'bottom']) {
          if (dir === 'right' ? c >= cols - 1 : r >= rows - 1) continue;
          const key = (r * cols + c) * 2 + (dir === 'bottom' ? 1 : 0);
          if (done.has(key)) continue;
          const orbit = edgeOrbit(r, c, dir, ops, cols);
          for (const e of orbit) done.add((e.r * cols + e.c) * 2 + (e.dir === 'bottom' ? 1 : 0));
          orbits.push(orbit);
        }
      }
    }
    shuffle(orbits, rng);
    // 这组墙两边还没连通就整组拆掉。已拆的墙始终是对称的，所以看一面就够了，拆完全图一定连通
    for (const orbit of orbits) {
      const [a, b] = ends(orbit[0]);
      if (find(a) !== find(b)) orbit.forEach(open);
    }
    for (const orbit of orbits) {
      const e = orbit[0];
      if (cells[e.r][e.c][e.dir] && rng() < S.extraOpenRatio) orbit.forEach(open);
    }
    return { cells, plaza };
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

  // 线段 (x1,y1)-(x2,y2) 是否不碰任何墙（墙按 pad 加粗）
  function segmentClear(x1, y1, x2, y2, walls, pad) {
    const dx = x2 - x1, dy = y2 - y1;
    for (const w of walls) {
      let t0 = 0, t1 = 1, hit = true;
      const lo = [w.x - pad, w.y - pad], hi = [w.x + w.w + pad, w.y + w.h + pad];
      const p = [x1, y1], d = [dx, dy];
      for (let i = 0; i < 2 && hit; i++) {
        if (Math.abs(d[i]) < 1e-9) { if (p[i] < lo[i] || p[i] > hi[i]) hit = false; continue; }
        let a = (lo[i] - p[i]) / d[i], b = (hi[i] - p[i]) / d[i];
        if (a > b) { const s = a; a = b; b = s; }
        if (a > t0) t0 = a;
        if (b < t1) t1 = b;
        if (t0 > t1) hit = false;
      }
      if (hit) return false;
    }
    return true;
  }

  // 从 (sr, sc) 出发沿迷宫走到每一格要几步
  function cellDistances(cells, sr, sc) {
    const rows = cells.length, cols = cells[0].length;
    const dist = new Array(rows * cols).fill(-1);
    const q = [sr * cols + sc];
    dist[q[0]] = 0;
    for (let i = 0; i < q.length; i++) {
      const k = q[i], r = Math.floor(k / cols), c = k % cols, cell = cells[r][c];
      for (const dir of ['top', 'right', 'bottom', 'left']) {
        if (cell[dir]) continue;
        const nk = (r + DELTA[dir][0]) * cols + c + DELTA[dir][1];
        if (dist[nk] < 0) { dist[nk] = dist[k] + 1; q.push(nk); }
      }
    }
    return dist;
  }

  // 出生点按对称成组摆：4 个一组（一格和它的三个镜像），人数除 4 余 2 时再加一对。
  // 人数是奇数时按多一个人摆，空出一个位子。同一组里的位子条件完全一样。
  // 随机试若干种摆法：先挑开局互相看不见的，再挑彼此离得最远的。
  // 返回 { spots: [{ r, c }]（所有位子，含奇数人数时空出的那个，按固定顺序排：外圈的组在前，同组按镜像顺序）, sees: 还有几对互相看得见 }
  function pickSpawns(n, cols, rows, cells, plaza, walls, rng) {
    const ops = symOps(cols, rows);
    const seats = n + (n % 2);
    const quads = Math.floor(seats / 4), pair = seats % 4 === 2;
    const cs = RULES.cellSize;
    const prefer = list => { const f = list.filter(([r, c]) => !plaza[r][c]); return f.length ? f : list; };
    const quadCells = [];
    for (let r = 0; r < Math.floor(rows / 2); r++) for (let c = 0; c < Math.floor(cols / 2); c++) quadCells.push([r, c]);
    const allCells = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) allCells.push([r, c]);
    const quadPool = prefer(quadCells), pairPool = prefer(allCells);
    const pick = list => list[Math.floor(rng() * list.length)];

    let best = null, bestScore = -Infinity, bestSees = Infinity;
    for (let trial = 0; trial < 80; trial++) {
      const spots = [], used = new Set();
      let ok = true;
      const put = (r, c, k) => {
        const [rr, cc] = ops[k](r, c);
        if (used.has(rr * cols + cc)) { ok = false; return; }
        used.add(rr * cols + cc);
        spots.push({ r: rr, c: cc, rep: [r, c], op: k });
      };
      // 每组先随便抽几个候选，留下离已有位子（包括自己的镜像）最远的那个
      const farthest = (pool, kinds) => {
        let got = null, gotD = -1;
        for (let i = 0; i < 5; i++) {
          const [r, c] = pick(pool);
          const mine = kinds.map(k => ops[k](r, c));
          let d = Infinity;
          mine.forEach((a, x) => {
            for (const s of spots) d = Math.min(d, Math.abs(s.r - a[0]) + Math.abs(s.c - a[1]));
            for (let y = x + 1; y < mine.length; y++) d = Math.min(d, Math.abs(mine[y][0] - a[0]) + Math.abs(mine[y][1] - a[1]));
          });
          if (d > gotD) { gotD = d; got = [r, c]; }
        }
        return got;
      };
      for (let q = 0; q < quads && ok; q++) {
        const [r, c] = farthest(quadPool, [0, 1, 2, 3]);
        for (let k = 0; k < 4 && ok; k++) put(r, c, k);
      }
      if (pair && ok) {
        const k = 1 + Math.floor(rng() * 3);
        const [r, c] = farthest(pairPool, [0, k]);
        put(r, c, 0);
        if (ok) put(r, c, k);
      }
      if (!ok) continue;
      // 先比有几对开局互相看得见（越少越好，0 才算合格）；一样多再比评分：
      // 最近的两个位子沿迷宫要走几步，加上直线隔几格（隔一堵墙贴着出生也不好）
      let minPath = Infinity, minLine = Infinity, sees = 0;
      for (let i = 0; i < spots.length; i++) {
        const a = spots[i], dist = cellDistances(cells, a.r, a.c);
        for (let j = i + 1; j < spots.length; j++) {
          const b = spots[j];
          minPath = Math.min(minPath, dist[b.r * cols + b.c]);
          minLine = Math.min(minLine, Math.abs(a.r - b.r) + Math.abs(a.c - b.c));
          if (segmentClear((a.c + 0.5) * cs, (a.r + 0.5) * cs, (b.c + 0.5) * cs, (b.r + 0.5) * cs, walls, RULES.bulletRadius)) sees++;
        }
      }
      const score = minPath + minLine * 3;
      if (sees < bestSees || (sees === bestSees && score > bestScore)) { bestSees = sees; bestScore = score; best = spots; }
    }
    if (!best) {
      // 几乎不会发生：试的摆法全都撞了位子。退回逐格摆，算作不合格
      return { spots: allCells.slice(0, seats).map(([r, c]) => ({ r, c })), sees: Infinity };
    }
    // 位子排个固定的顺序：四个一组的按离地图中心从远到近，最后是那一对；同组里按镜像顺序。
    // 这样「第几号位子」在不同地图上大致是同一类位置，轮换才有意义
    const far = s => (rows / 2 - s.rep[0]) + (cols / 2 - s.rep[1]);
    const groups = [];
    for (let i = 0; i < quads; i++) groups.push(best.slice(i * 4, i * 4 + 4));
    groups.sort((a, b) => far(b[0]) - far(a[0]));
    if (pair) groups.push(best.slice(quads * 4));
    return { spots: [].concat(...groups).map(s => ({ r: s.r, c: s.c })), sees: bestSees };
  }

  // 谁坐哪个位子。返回和 players 一一对应的位子号。
  // 给了 rotateSeed（整场比赛的种子）就轮换：每 seats 局为一轮，一轮里每个选手把每个位子各坐一次（人数是奇数时，空位也跟着轮）；
  // 每一轮换一种排法，免得同两个人老是挨着。没给就每局随机
  function assignSeats(n, seats, info, rng) {
    const order = [];
    for (let i = 0; i < seats; i++) order.push(i);
    if (info.rotateSeed === undefined || info.rotateSeed === null) return shuffle(order, rng).slice(0, n);
    const r = Math.max(0, (info.round || 1) - 1), block = Math.floor(r / seats);
    shuffle(order, mulberry32((Math.imul(info.rotateSeed | 0, 0x9E3779B1) ^ Math.imul(block + 1, 0x85EBCA6B)) >>> 0));
    return order.slice(0, n).map(k => (k + r) % seats);
  }

  // players: [{ id, name, color, decide, stats }]
  // info（可以不给）: {
  //   round: 第几局（从 1 开始）, totalRounds, last: 上一局的 roundResults(),
  //   hp: 每辆坦克几点血（1 到 MAX_HP，不给就是 RULES.tankHp，也就是一发就死）,
  //   rotateSeed: 整场比赛的种子。给了就按局数轮换出生点，见 assignSeats；不给就每局随机坐,
  //   mapStyle: 地图风格，'maze'（默认，原来的迷宫）或 'open'（开阔），见 MAP_STYLES
  // }
  function createRound(players, seed, info) {
    const R = RULES;
    info = info || {};
    const hp = Math.max(1, Math.min(MAX_HP, Math.floor(Number(info.hp)) || R.tankHp));
    const mapStyle = Object.prototype.hasOwnProperty.call(MAP_STYLES, info.mapStyle) ? info.mapStyle : 'maze';
    const S = MAP_STYLES[mapStyle];
    const { cols, rows, maxTicks, zoneStart, zoneClose } = mapSizeFor(players.length);
    const rng = mulberry32(seed);
    // 地图和出生点一起定：任意两个出生点之间开局不能有直线视野。这张地图摆不出来就换一张再试，
    // 试到上限还不行（实测几乎碰不到）就用看得见的对数最少的那张
    let cells, plaza, walls, spawns = null;
    for (let i = 0; i < SPAWN_MAP_TRIES && !(spawns && spawns.sees === 0); i++) {
      const m = generateMaze(cols, rows, rng, S);
      const w = buildWallRects(m.cells, R.cellSize, R.wallThickness);
      const s = pickSpawns(players.length, cols, rows, m.cells, m.plaza, w, rng);
      if (!spawns || s.sees < spawns.sees) { cells = m.cells; plaza = m.plaza; walls = w; spawns = s; }
    }
    // 初始朝向：每个位子各自随机，跟着本局种子走。地图和出生点是镜像对称的，朝向要是也镜像，
    // 两份一样的代码会走出完全镜像的动作，最后同一帧互相打死；朝向错开以后就不会了
    const angles = spawns.spots.map(() => normAngle((rng() * 2 - 1) * Math.PI));
    const seatOf = assignSeats(players.length, spawns.spots.length, info, rng);
    const tanks = players.map((p, i) => {
      const s = spawns.spots[seatOf[i]];
      return {
        id: p.id, name: p.name, color: p.color, player: p,
        x: (s.c + 0.5) * R.cellSize, y: (s.r + 0.5) * R.cellSize,
        angle: angles[seatOf[i]], alive: true, hp, cooldown: 0, memory: {},
        zoneTicks: 0, kills: 0, killedBy: null, random: seededRandom(seed, p.id), seat: seatOf[i],
      };
    });
    const shared = deepFreeze({
      walls: walls.map(w => ({ ...w })),
      maze: { cols, rows, cellSize: R.cellSize, cells: JSON.parse(JSON.stringify(cells)) },
      rules: {
        ...R, tankHp: hp, mapStyle, extraOpenRatio: S.extraOpenRatio, plazaMaxRatio: S.plazaMaxRatio,
        cols, rows, maxTicks, zoneStart, zoneClose, width: cols * R.cellSize, height: rows * R.cellSize,
      },
    });
    return {
      seed, tick: 0, maxTicks, cols, rows, cells, plaza, walls, tanks, bullets: [], nextBulletId: 1, events: [],
      over: false, winnerId: null, shared, spawnSees: spawns.sees, mapStyle,
      info: { round: info.round || 1, totalRounds: info.totalRounds || 1, last: info.last || null },
    };
  }

  // 这一局每个选手的结果，下一局通过 state.lastResult 告诉选手。skipped 为 true 时按没发生过算（手动跳过的局）
  function roundResults(round, skipped) {
    const out = {};
    for (const t of round.tanks) {
      out[t.id] = skipped
        ? { winnerId: null, survived: true, killerId: null, kills: 0 }
        : { winnerId: round.winnerId, survived: t.alive, killerId: t.killedBy, kills: t.kills };
    }
    return out;
  }

  function buildState(round, me) {
    const own = round.bullets.filter(b => b.ownerId === me.id).length;
    const p = me.player, info = round.info;
    return {
      tick: round.tick,
      maxTicks: round.maxTicks,
      me: {
        id: me.id, name: me.name, x: me.x, y: me.y, angle: me.angle,
        cooldown: me.cooldown, bulletsLeft: RULES.maxBullets - own, zoneTicks: me.zoneTicks, hp: me.hp,
      },
      enemies: round.tanks.filter(t => t.alive && t !== me)
        .map(t => ({ id: t.id, name: t.name, x: t.x, y: t.y, angle: t.angle, zoneTicks: t.zoneTicks, hp: t.hp })),
      bullets: round.bullets.map(b => ({
        x: b.x, y: b.y, vx: b.vx, vy: b.vy, ownerId: b.ownerId, age: b.age, ttl: RULES.bulletLife - b.age,
      })),
      walls: round.shared.walls,
      maze: round.shared.maze,
      rules: round.shared.rules,
      memory: me.memory,
      zone: zoneRect(round.shared.rules, round.tick),
      random: me.random,
      matchMemory: p.matchMemory || (p.matchMemory = {}),
      round: info.round,
      totalRounds: info.totalRounds,
      lastResult: (info.last && info.last[me.id]) || null,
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

  // ---- 选手线程用：把一帧的动态数据压成一个 Float64Array，线程里再还原成 state ----
  // 布局：seq, tick, 坦克数, [id, x, y, angle, cooldown, zoneTicks, hp]..., 子弹数, [x, y, vx, vy, ownerId, age]...
  function packTick(round, alive, seq) {
    const nb = round.bullets.length;
    const f = new Float64Array(4 + alive.length * 7 + nb * 6);
    let o = 0;
    f[o++] = seq; f[o++] = round.tick; f[o++] = alive.length;
    for (const t of alive) { f[o++] = t.id; f[o++] = t.x; f[o++] = t.y; f[o++] = t.angle; f[o++] = t.cooldown; f[o++] = t.zoneTicks; f[o++] = t.hp; }
    f[o++] = nb;
    for (const b of round.bullets) { f[o++] = b.x; f[o++] = b.y; f[o++] = b.vx; f[o++] = b.vy; f[o++] = b.ownerId; f[o++] = b.age; }
    return f;
  }

  // 结果要和 buildState 完全一样（字段、顺序、数值）。这个函数会被原样拷进选手线程，除了 zoneRect 不能引用外面的东西
  // c: { meId, names: { id: name }, shared: { walls, maze, rules }, memory, random, matchMemory, round, totalRounds, lastResult }
  function unpackState(f, c) {
    const rules = c.shared.rules;
    let o = 1;
    const tick = f[o++], nt = f[o++];
    let me = null;
    const enemies = [];
    for (let i = 0; i < nt; i++, o += 7) {
      const id = f[o];
      if (id === c.meId) me = { id, name: c.names[id], x: f[o + 1], y: f[o + 2], angle: f[o + 3], cooldown: f[o + 4], bulletsLeft: 0, zoneTicks: f[o + 5], hp: f[o + 6] };
      else enemies.push({ id, name: c.names[id], x: f[o + 1], y: f[o + 2], angle: f[o + 3], zoneTicks: f[o + 5], hp: f[o + 6] });
    }
    const nb = f[o++];
    const bullets = [];
    let own = 0;
    for (let i = 0; i < nb; i++, o += 6) {
      const ownerId = f[o + 4], age = f[o + 5];
      if (ownerId === c.meId) own++;
      bullets.push({ x: f[o], y: f[o + 1], vx: f[o + 2], vy: f[o + 3], ownerId, age, ttl: rules.bulletLife - age });
    }
    me.bulletsLeft = rules.maxBullets - own;
    return {
      tick, maxTicks: rules.maxTicks, me, enemies, bullets,
      walls: c.shared.walls, maze: c.shared.maze, rules, memory: c.memory,
      zone: zoneRect(rules, tick), random: c.random, matchMemory: c.matchMemory,
      round: c.round, totalRounds: c.totalRounds, lastResult: c.lastResult,
    };
  }

  // 在主线程里同步跑一步（不支持独立线程时的后备方式，也方便脱离页面测试）
  function stepRound(round) {
    if (round.over) return;
    const alive = round.tanks.filter(t => t.alive);
    // 所有 bot 基于同一帧快照决策，没有先后手
    const actions = alive.map(t => callBot(round, t));
    advanceRound(round, alive, actions);
  }

  // 选手超时等情况：坦克直接出局，不算任何人的击杀。在这一步 advanceRound 之前调用
  function forfeitTank(round, tank, reason) {
    if (round.over || !tank.alive) return;
    tank.alive = false;
    round.events.push({ type: 'forfeit', tick: round.tick, victimId: tank.id, reason });
  }

  // alive：这一步开始时存活的坦克；actions：和 alive 一一对应的 { move, turn, fire }
  function advanceRound(round, alive, actions) {
    if (round.over) return;
    const R = RULES;

    alive.forEach((t, i) => {
      if (!t.alive) return; // 这一步刚被判出局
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
            id: round.nextBulletId++,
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
      if (!alive[i].alive) continue;
      for (let j = i + 1; j < alive.length; j++) {
        if (!alive[j].alive) continue;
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
            // 中一发扣 1 点血，子弹消失。血量是 1（一发就死）时这里直接就是击毁
            // bulletId、x、y 只给画面用（子弹飞到哪里打中的）
            if (--t.hp > 0) {
              round.events.push({ type: 'hit', tick: round.tick, attackerId: b.ownerId, victimId: t.id, hp: t.hp, bulletId: b.id, x: b.x, y: b.y });
            } else {
              t.alive = false;
              t.killedBy = b.ownerId;
              if (b.ownerId !== t.id) { const k = round.tanks.find(o => o.id === b.ownerId); if (k) k.kills++; }
              round.events.push({ type: 'kill', tick: round.tick, killerId: b.ownerId, victimId: t.id, bulletId: b.id, x: b.x, y: b.y });
            }
            gone = true;
            break;
          }
        }
      }
      if (!gone) survivors.push(b);
    }
    round.bullets = survivors;
    round.tick++;

    // 缩圈：这一帧结束时还在安全区外的，圈外计时加一；累计到上限就淘汰，不算任何人的击杀。
    // 用的是下一帧选手会看到的那个圈，所以选手看到自己在 state.zone 外时，计时确实正在涨
    let zoned = false;
    if (round.tick > round.shared.rules.zoneStart) {
      const zone = zoneRect(round.shared.rules, round.tick);
      for (const t of round.tanks) {
        if (!t.alive || insideZone(zone, t.x, t.y)) continue;
        if (++t.zoneTicks >= R.zoneGrace) {
          t.alive = false;
          zoned = true;
          round.events.push({ type: 'zone', tick: round.tick - 1, victimId: t.id });
        }
      }
    }

    const left = round.tanks.filter(t => t.alive);
    if (left.length <= 1) {
      round.over = true;
      round.winnerId = left.length === 1 ? left[0].id : null;
      // 没人活下来：最后是被圈一起收走的记 zone，否则是同归于尽
      round.events.push({ type: 'end', tick: round.tick, winnerId: round.winnerId, reason: left.length === 0 && zoned ? 'zone' : 'elimination' });
    } else if (round.tick >= round.maxTicks) {
      round.over = true;
      round.events.push({ type: 'end', tick: round.tick, winnerId: null, reason: 'timeout' });
    }
  }

  // 画面用的一帧快照，和模拟用的对象分开，画面可以比模拟慢几步
  function snapshot(round) {
    return {
      tick: round.tick,
      tanks: round.tanks.map(t => ({ x: t.x, y: t.y, angle: t.angle, alive: t.alive, zoneTicks: t.zoneTicks, hp: t.hp })),
      bullets: round.bullets.map(b => ({ id: b.id, x: b.x, y: b.y, ownerId: b.ownerId })),
    };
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

  global.TankArena = {
    RULES, MAX_PLAYERS, MAX_HP, MAP_STYLES, mapSizeFor, compileBot, createRound, stepRound, advanceRound, forfeitTank,
    snapshot, packTick, unpackState, buildState, callBot, deepFreeze, toUnit, normAngle,
    zoneRect, insideZone, seededRandom, roundResults, segmentClear, cellDistances,
  };
})(typeof window !== 'undefined' ? window : globalThis);
