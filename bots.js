// 示例 bot 源码。页面里以字符串形式贴进代码框，和模型生成的代码走同一条加载路径
window.SAMPLE_BOTS = {
  hunter: String.raw`// 示例：追踪者。沿迷宫 BFS 找最近的敌人，看得见就瞄准开火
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

  // 视线判断多留 2px，贴着墙角的弹道容易被弹走
  if (clearLine(me.x, me.y, target.x, target.y, rules.bulletRadius + 2, walls)) {
    const diff = angleTo(me, target.x, target.y);
    const tol = Math.atan2(rules.tankRadius * 0.6, best);
    m.wantMove = false;
    return { move: 0, turn: clamp(diff / rules.turnSpeed), fire: Math.abs(diff) < tol };
  }

  const cs = maze.cellSize;
  const cur = cellOf(me.x, me.y, maze);
  const path = bfs(cur, cellOf(target.x, target.y, maze), maze);
  const next = path.length > 1 ? path[1] : path[0];
  let tx = (next[1] + 0.5) * cs, ty = (next[0] + 0.5) * cs;
  // 直线去下一格会擦到墙角，就先回到当前格中心
  if (!clearLine(me.x, me.y, tx, ty, rules.tankRadius + 1, walls)) {
    tx = (cur[1] + 0.5) * cs; ty = (cur[0] + 0.5) * cs;
  }
  const diff = angleTo(me, tx, ty);
  m.wantMove = Math.abs(diff) < 0.5;
  return { move: m.wantMove ? 1 : 0, turn: clamp(diff / rules.turnSpeed), fire: false };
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

  wanderer: String.raw`// 示例：游荡者。随机乱逛，敌人在视线里且大致在正前方就开火
function decide(state) {
  const { me, enemies, walls, rules, memory: m } = state;
  if (m.turnLeft === undefined) { m.turnLeft = 0; m.turnDir = 1; m.lastX = me.x; m.lastY = me.y; }
  const moved = Math.hypot(me.x - m.lastX, me.y - m.lastY);
  m.lastX = me.x; m.lastY = me.y;

  if (m.turnLeft <= 0 && (moved < 0.3 || Math.random() < 0.01)) {
    m.turnLeft = 10 + Math.floor(Math.random() * 30);
    m.turnDir = Math.random() < 0.5 ? -1 : 1;
  }
  let move = 1, turn = 0;
  if (m.turnLeft > 0) { m.turnLeft--; turn = m.turnDir; move = 0.2; }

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
