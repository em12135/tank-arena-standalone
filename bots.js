// 示例 bot 源码。页面里以字符串形式贴进代码框，和模型生成的代码走同一条加载路径
window.SAMPLE_BOTS = {
  hunter: String.raw`// 示例：追踪者。沿迷宫 BFS 找最近的敌人，看得见就瞄准开火；缩圈后会回圈里
function decide(state) {
  const { me, enemies, maze, walls, rules, memory: m } = state;
  if (!enemies.length) return { move: 0, turn: 0, fire: false };

  // 卡住了就倒车转一会儿
  if (m.lastX !== undefined && Math.hypot(me.x - m.lastX, me.y - m.lastY) < 0.2 && m.wantMove) m.stuck = (m.stuck || 0) + 1;
  else m.stuck = 0;
  m.lastX = me.x; m.lastY = me.y;
  if (m.stuck > 20) m.backoff = 15;
  if (m.backoff > 0) { m.backoff--; m.wantMove = false; return { move: -1, turn: 1, fire: false }; }

  let target = enemies[0], best = Infinity;
  for (const e of enemies) {
    const d = Math.hypot(e.x - me.x, e.y - me.y);
    if (d < best) { best = d; target = e; }
  }

  // 安全区开始收缩后，人在圈外或贴着圈边就该往地图中心撤
  const z = state.zone;
  let retreat = false;
  if (z && state.tick >= rules.zoneStart) {
    const pad = Math.min(30, z.w / 4, z.h / 4);
    retreat = me.x < z.x + pad || me.x > z.x + z.w - pad || me.y < z.y + pad || me.y > z.y + z.h - pad;
  }

  // 视线判断多留 2px，贴着墙角的弹道容易被弹走
  const sees = clearLine(me.x, me.y, target.x, target.y, rules.bulletRadius + 2, walls);
  const aim = angleTo(me, target.x, target.y);
  const tol = Math.atan2(rules.tankRadius * 0.6, best);
  // 看得见就停下来瞄准开火。要撤的时候，圈外计时用掉一半以后就不再停下来打了
  if (sees && (!retreat || me.zoneTicks < rules.zoneGrace / 2)) {
    m.wantMove = false;
    return { move: 0, turn: clamp(aim / rules.turnSpeed), fire: Math.abs(aim) < tol };
  }

  const cs = maze.cellSize;
  const cur = cellOf(me.x, me.y, maze);
  const cx = rules.width / 2, cy = rules.height / 2;
  let tx, ty;
  if (retreat && clearLine(me.x, me.y, cx, cy, rules.tankRadius + 1, walls)) {
    tx = cx; ty = cy;
  } else {
    const goal = retreat ? cellOf(cx, cy, maze) : cellOf(target.x, target.y, maze);
    const path = bfs(cur, goal, maze);
    const next = path.length > 1 ? path[1] : path[0];
    tx = (next[1] + 0.5) * cs; ty = (next[0] + 0.5) * cs;
    // 直线去下一格会擦到墙角，就先回到当前格中心
    if (!clearLine(me.x, me.y, tx, ty, rules.tankRadius + 1, walls)) {
      tx = (cur[1] + 0.5) * cs; ty = (cur[0] + 0.5) * cs;
    }
  }
  const diff = angleTo(me, tx, ty);
  m.wantMove = Math.abs(diff) < 0.5;
  return { move: m.wantMove ? 1 : 0, turn: clamp(diff / rules.turnSpeed), fire: sees && Math.abs(aim) < tol };
}

function angleTo(me, x, y) {
  let d = Math.atan2(y - me.y, x - me.x) - me.angle;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function clamp(v) { return Math.max(-1, Math.min(1, v)); }

function cellOf(x, y, maze) {
  const r = Math.min(maze.rows - 1, Math.max(0, Math.floor(y / maze.cellSize)));
  const c = Math.min(maze.cols - 1, Math.max(0, Math.floor(x / maze.cellSize)));
  return [r, c];
}

function clearLine(x1, y1, x2, y2, rad, walls) {
  const len = Math.hypot(x2 - x1, y2 - y1);
  const n = Math.max(1, Math.ceil(len / 3));
  for (let i = 0; i <= n; i++) {
    const x = x1 + (x2 - x1) * i / n, y = y1 + (y2 - y1) * i / n;
    for (const w of walls) {
      if (x > w.x - rad && x < w.x + w.w + rad && y > w.y - rad && y < w.y + w.h + rad) return false;
    }
  }
  return true;
}

function bfs(start, goal, maze) {
  const key = (r, c) => r * maze.cols + c;
  const prev = new Map([[key(start[0], start[1]), null]]);
  const q = [start];
  while (q.length) {
    const [r, c] = q.shift();
    if (r === goal[0] && c === goal[1]) break;
    const cell = maze.cells[r][c];
    const nbs = [];
    if (!cell.top) nbs.push([r - 1, c]);
    if (!cell.bottom) nbs.push([r + 1, c]);
    if (!cell.left) nbs.push([r, c - 1]);
    if (!cell.right) nbs.push([r, c + 1]);
    for (const nb of nbs) {
      const k = key(nb[0], nb[1]);
      if (!prev.has(k)) { prev.set(k, [r, c]); q.push(nb); }
    }
  }
  const path = [];
  let cur = goal;
  while (cur) { path.unshift(cur); cur = prev.get(key(cur[0], cur[1])); }
  return path;
}
`,

  wanderer: String.raw`// 示例：游荡者。随机乱逛，敌人在视线里且大致在正前方就开火；缩圈后在圈外会朝地图中心开
function decide(state) {
  const { me, enemies, walls, rules, memory: m } = state;
  // 随机数用 state.random()，它跟着比赛种子走，同一个种子重开能得到一模一样的对局
  const rnd = state.random || Math.random;
  if (m.turnLeft === undefined) { m.turnLeft = 0; m.turnDir = 1; m.lastX = me.x; m.lastY = me.y; }
  const moved = Math.hypot(me.x - m.lastX, me.y - m.lastY);
  m.lastX = me.x; m.lastY = me.y;

  if (m.turnLeft <= 0 && (moved < 0.3 || rnd() < 0.01)) {
    m.turnLeft = 10 + Math.floor(rnd() * 30);
    m.turnDir = rnd() < 0.5 ? -1 : 1;
  }
  let move = 1, turn = 0;
  if (m.turnLeft > 0) { m.turnLeft--; turn = m.turnDir; move = 0.2; }
  else {
    const z = state.zone;
    if (z && state.tick >= rules.zoneStart && (me.x < z.x || me.x > z.x + z.w || me.y < z.y || me.y > z.y + z.h)) {
      let d = Math.atan2(rules.height / 2 - me.y, rules.width / 2 - me.x) - me.angle;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      turn = Math.max(-1, Math.min(1, d / rules.turnSpeed));
      move = Math.abs(d) < 0.6 ? 1 : 0.2;
    }
  }

  let fire = false;
  for (const e of enemies) {
    let d = Math.atan2(e.y - me.y, e.x - me.x) - me.angle;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    if (Math.abs(d) < 0.15 && visible(me, e, walls, rules.bulletRadius)) fire = true;
  }
  return { move, turn, fire };
}

function visible(a, b, walls, rad) {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const n = Math.max(1, Math.ceil(len / 4));
  for (let i = 0; i <= n; i++) {
    const x = a.x + (b.x - a.x) * i / n, y = a.y + (b.y - a.y) * i / n;
    for (const w of walls) {
      if (x > w.x - rad && x < w.x + w.w + rad && y > w.y - rad && y < w.y + w.h + rad) return false;
    }
  }
  return true;
}
`,

  empty: String.raw`// 把模型生成的代码整个贴进来，需要有 function decide(state)
function decide(state) {
  return { move: 0, turn: 0, fire: false };
}
`,
};

// 以前版本的示例（按内容指纹认）。浏览器里存着的旧示例不认识缩圈，页面打开时会自动换成上面的新版
window.SAMPLE_BOTS_OLD = { '6do1x7:3185': 'hunter', '1qpj2p0:1286': 'wanderer' };
