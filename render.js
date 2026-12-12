// 画面：迷宫、安全区、坦克、带拖尾的子弹、爆炸、击杀提示、决胜慢放的遮罩。
// 这里的一切只影响显示，不碰模拟数据，随机数也是自己的，不会改变对局结果。
(function (global) {
  'use strict';
  const TA = global.TankArena;
  const RULES = TA.RULES;
  const FONT = '"Segoe UI", "Microsoft YaHei", sans-serif';
  const TRAIL = 9;              // 拖尾回看多少步
  const FEED_MS = 4200;         // 一条击杀提示显示多久
  const FEED_MAX = 4;
  const FIRE = ['#fff6d6', '#ffd166', '#ff9f1c', '#f25c05'];

  function shade(hex, amt) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    const f = v => Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt);
    const r = f(n >> 16), g = f((n >> 8) & 255), b = f(n & 255);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  const lerp = (a, b, k) => a + (b - a) * k;

  // 特效的状态。时间用自己的时钟（毫秒），慢放时走得慢，暂停时不走
  function createFx() {
    let rs = 12345;
    const rnd = () => { rs = (Math.imul(rs, 1664525) + 1013904223) >>> 0; return rs / 4294967296; };
    const fx = { clock: 0, booms: [], scorch: [], feed: [], banner: null, shakeT0: -1e9, shakeMag: 0, slowAmt: 0 };

    fx.reset = function () {
      fx.booms.length = 0; fx.scorch.length = 0; fx.feed.length = 0;
      fx.banner = null; fx.shakeT0 = -1e9; fx.slowAmt = 0;
    };

    // dt：真实经过的毫秒；scale：特效时钟的快慢；slow：现在是不是在慢放
    fx.advance = function (dt, scale, slow) {
      fx.clock += dt * scale;
      fx.slowAmt += ((slow ? 1 : 0) - fx.slowAmt) * Math.min(1, dt / 180);
      while (fx.booms.length && fx.clock - fx.booms[0].t0 > 1300) fx.booms.shift();
      while (fx.feed.length && (fx.clock - fx.feed[0].t0 > FEED_MS || fx.feed.length > FEED_MAX)) fx.feed.shift();
    };

    fx.explode = function (x, y, color, big) {
      const parts = [];
      const add = (kind, n, make) => { for (let i = 0; i < n; i++) parts.push(Object.assign({ kind, a: rnd() * Math.PI * 2 }, make())); };
      add('debris', big ? 16 : 12, () => ({ dist: 22 + rnd() * 34, size: 2.5 + rnd() * 3.5, life: 480 + rnd() * 420, spin: (rnd() - 0.5) * 14, col: rnd() < 0.6 ? color : shade(color, -0.45) }));
      add('spark', big ? 18 : 12, () => ({ dist: 30 + rnd() * 48, size: 1.2 + rnd() * 1.2, life: 240 + rnd() * 260, col: FIRE[1 + Math.floor(rnd() * 3)] }));
      add('smoke', 6, () => ({ dist: 6 + rnd() * 16, size: 7 + rnd() * 7, life: 700 + rnd() * 450 }));
      fx.booms.push({ x, y, t0: fx.clock, big: !!big, parts });
      fx.scorch.push({ x, y });
      fx.shakeT0 = fx.clock;
      fx.shakeMag = big ? 5 : 3;
    };

    // 超时出局：只冒一团烟，不炸
    fx.fizzle = function (x, y) {
      const parts = [];
      for (let i = 0; i < 8; i++) parts.push({ kind: 'smoke', a: rnd() * Math.PI * 2, dist: 4 + rnd() * 14, size: 6 + rnd() * 6, life: 700 + rnd() * 450 });
      fx.booms.push({ x, y, t0: fx.clock, big: false, quiet: true, parts });
    };

    // 血量模式里中弹但没被击毁：命中点溅几点火星，不炸、不留焦痕、不抖画面
    fx.hit = function (x, y) {
      const parts = [];
      for (let i = 0; i < 9; i++) parts.push({ kind: 'spark', a: rnd() * Math.PI * 2, dist: 12 + rnd() * 20, size: 1.2 + rnd() * 1.1, life: 200 + rnd() * 220, col: FIRE[1 + Math.floor(rnd() * 3)] });
      fx.booms.push({ x, y, t0: fx.clock, big: false, quiet: true, parts });
    };

    // parts: [{ text, color? }]
    fx.notify = function (parts) { fx.feed.push({ parts, t0: fx.clock }); };
    fx.setBanner = function (parts) { fx.banner = parts ? { parts, t0: fx.clock } : null; };
    return fx;
  }

  // danger：0 到 1，圈外计时用掉了多少。大于 0 时在坦克外面画一圈红色倒计时。
  // ammo：还能再打几发（场上最多同时有 RULES.maxBullets 发自己的子弹）；不给就不画。px：1 个 CSS 像素等于多少地图单位
  function drawTank(ctx, info, x, y, angle, alive, nameSize, danger, minX, maxX, ammo, px) {
    if (alive && danger > 0) {
      ctx.save();
      ctx.strokeStyle = '#c62828';
      ctx.globalAlpha = 0.25;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(x, y, 17, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 0.95;
      ctx.beginPath();
      ctx.arc(x, y, 17, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0, 1 - danger));
      ctx.stroke();
      ctx.restore();
    }
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    if (alive) {
      ctx.fillStyle = shade(info.color, -0.4);
      ctx.fillRect(-12, -11, 24, 5);
      ctx.fillRect(-12, 6, 24, 5);
      ctx.fillStyle = info.color;
      ctx.fillRect(-11, -7, 22, 14);
      ctx.fillStyle = shade(info.color, -0.25);
      ctx.fillRect(0, -2.5, 19, 5);
      ctx.beginPath();
      ctx.arc(0, 0, 6, 0, Math.PI * 2);
      ctx.fillStyle = shade(info.color, 0.15);
      ctx.fill();
      ctx.strokeStyle = shade(info.color, -0.4);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else {
      // 残骸：烧黑的车体，留一点原来的颜色好认是谁
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = '#3a3633';
      ctx.fillRect(-12, -11, 24, 5);
      ctx.fillRect(-12, 6, 24, 5);
      ctx.fillStyle = shade(info.color, -0.62);
      ctx.fillRect(-11, -7, 22, 14);
      ctx.fillStyle = '#2b2826';
      ctx.fillRect(2, -2, 13, 4);
      ctx.beginPath();
      ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = alive ? 0.9 : 0.35;
    ctx.fillStyle = '#222';
    ctx.font = nameSize + 'px ' + FONT;
    ctx.textAlign = 'center';
    // 名字长、坦克又贴着地图边的时候，把名字往里挪，不让它伸出画面
    let nx = x;
    if (maxX > minX) {
      const half = ctx.measureText(info.name).width / 2;
      if (half * 2 < maxX - minX) nx = Math.max(minX + half, Math.min(maxX - half, x));
    }
    ctx.fillText(info.name, nx, y - 13 - nameSize * 0.5);
    ctx.restore();

    // 余弹：坦克下方一排小圆点，实心的是还能打的，空心的是已经打出去、还在场上飞的。
    // 一发都不剩时整排变红，一眼能看出这辆车现在开不了炮
    if (alive && ammo !== undefined) {
      const n = RULES.maxBullets, r = Math.max(2.1, 1.8 * (px || 1)), step = r * 3;
      const empty = ammo <= 0;
      ctx.save();
      ctx.lineWidth = Math.max(0.8, r * 0.45);
      for (let i = 0; i < n; i++) {
        ctx.beginPath();
        ctx.arc(x + (i - (n - 1) / 2) * step, y + 21 + r, r, 0, Math.PI * 2);
        if (i < ammo) {
          ctx.globalAlpha = 0.95;
          ctx.fillStyle = shade(info.color, -0.3);
          ctx.fill();
        } else {
          ctx.globalAlpha = empty ? 0.9 : 0.55;
          ctx.strokeStyle = empty ? '#c62828' : '#6b6862';
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  }

  // 血量模式（每辆坦克不止 1 点血）：余弹圆点下面再画一排小方格，实心的是还剩的血。只剩 1 点时变红
  function drawHp(ctx, x, y, hp, max, px) {
    const r = Math.max(2.1, 1.8 * (px || 1));
    const w = r * 2.4, h = r * 1.5, gap = r * 0.6, top = y + 21 + r * 2 + r * 1.2;
    const left = x - (max * w + (max - 1) * gap) / 2;
    ctx.save();
    ctx.lineWidth = Math.max(0.8, r * 0.4);
    for (let i = 0; i < max; i++) {
      const sx = left + i * (w + gap);
      if (i < hp) {
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = hp <= 1 ? '#c62828' : '#2e8b4a';
        ctx.fillRect(sx, top, w, h);
      } else {
        ctx.globalAlpha = 0.6;
        ctx.strokeStyle = '#6b6862';
        ctx.strokeRect(sx, top, w, h);
      }
    }
    ctx.restore();
  }

  function findBullet(snap, id) {
    if (!snap) return null;
    const bs = snap.bullets;
    for (let i = 0; i < bs.length; i++) if (bs[i].id === id) return bs[i];
    return null;
  }

  function drawBullets(ctx, scene, colorOf) {
    const a = scene.a, b = scene.b, k = b ? scene.k : 0;
    const br = RULES.bulletRadius;
    ctx.lineCap = 'round';
    for (const cur of a.bullets) {
      // 这一步里的位置：还在就插值；打中坦克就飞到命中点；到寿命的直接消失
      let x = cur.x, y = cur.y;
      if (k > 0) {
        const nb = findBullet(b, cur.id);
        const hit = nb ? null : scene.hits && scene.hits.get(cur.id);
        if (nb) { x = lerp(cur.x, nb.x, k); y = lerp(cur.y, nb.y, k); }
        else if (hit) { x = lerp(cur.x, hit.x, k); y = lerp(cur.y, hit.y, k); }
        else continue;
      }
      const color = colorOf(cur.ownerId);
      // 拖尾：往回找这颗子弹前几步的位置，越旧越细越淡。反弹的折线自然就出来了
      const pts = [[x, y]];
      if (k > 0) pts.push([cur.x, cur.y]);
      for (let i = 1; i <= TRAIL && scene.frameAt; i++) {
        const old = findBullet(scene.frameAt(a.tick - i), cur.id);
        if (!old) break;
        pts.push([old.x, old.y]);
      }
      const n = pts.length - 1;
      ctx.strokeStyle = color;
      for (let i = 0; i < n; i++) {
        const f = 1 - i / (TRAIL + 1);
        ctx.globalAlpha = 0.62 * f * f;
        ctx.lineWidth = 0.8 + br * 1.5 * f;
        ctx.beginPath();
        ctx.moveTo(pts[i][0], pts[i][1]);
        ctx.lineTo(pts[i + 1][0], pts[i + 1][1]);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(x, y, br, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = shade(color, -0.55);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x - 0.8, y - 0.8, 1, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fill();
      // 慢放时把决定胜负的那颗子弹圈出来
      if (scene.lethal && scene.lethal.has(cur.id) && scene.fx && scene.fx.slowAmt > 0.05) {
        ctx.globalAlpha = 0.85 * scene.fx.slowAmt;
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, 8 + 1.5 * Math.sin(scene.fx.clock / 45), 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
    ctx.globalAlpha = 1;
  }

  function drawBooms(ctx, fx) {
    for (const boom of fx.booms) {
      const age = fx.clock - boom.t0;
      const scale = boom.big ? 1.25 : 1;
      if (!boom.quiet) {
        // 冲击波
        const ru = age / 420;
        if (ru < 1) {
          ctx.globalAlpha = 0.55 * (1 - ru);
          ctx.strokeStyle = FIRE[2];
          ctx.lineWidth = 4 * (1 - ru) + 0.5;
          ctx.beginPath();
          ctx.arc(boom.x, boom.y, (10 + 50 * (1 - (1 - ru) * (1 - ru))) * scale, 0, Math.PI * 2);
          ctx.stroke();
        }
        // 火球
        const fu = age / 260;
        if (fu < 1) {
          const rad = (14 + 22 * fu) * scale;
          const g = ctx.createRadialGradient(boom.x, boom.y, 0, boom.x, boom.y, rad);
          g.addColorStop(0, 'rgba(255,246,214,' + (1 - fu) + ')');
          g.addColorStop(0.45, 'rgba(255,177,60,' + 0.85 * (1 - fu) + ')');
          g.addColorStop(1, 'rgba(242,92,5,0)');
          ctx.globalAlpha = 1;
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(boom.x, boom.y, rad, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      for (const p of boom.parts) {
        const u = age / p.life;
        if (u >= 1) continue;
        const e = 1 - (1 - u) * (1 - u);
        const px = boom.x + Math.cos(p.a) * p.dist * e * scale, py = boom.y + Math.sin(p.a) * p.dist * e * scale;
        if (p.kind === 'smoke') {
          ctx.globalAlpha = 0.28 * (1 - u);
          ctx.fillStyle = '#4a4744';
          ctx.beginPath();
          ctx.arc(px, py - 10 * u, p.size * (0.6 + 0.9 * u), 0, Math.PI * 2);
          ctx.fill();
        } else if (p.kind === 'spark') {
          ctx.globalAlpha = 1 - u;
          ctx.strokeStyle = p.col;
          ctx.lineWidth = p.size;
          const tail = 7 * (1 - u);
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px - Math.cos(p.a) * tail, py - Math.sin(p.a) * tail);
          ctx.stroke();
        } else {
          ctx.save();
          ctx.globalAlpha = Math.min(1, 1.6 * (1 - u));
          ctx.translate(px, py);
          ctx.rotate(p.a + p.spin * u);
          ctx.fillStyle = p.col;
          const s = p.size * (1 - 0.4 * u);
          ctx.fillRect(-s / 2, -s / 2, s, s);
          ctx.restore();
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  // 一行带颜色的字，画在圆角底板上。align：'right' 时 x 是右边界，'center' 时 x 是中点
  function drawPill(ctx, parts, x, y, size, align, alpha) {
    ctx.font = '600 ' + size + 'px ' + FONT;
    const dot = size * 0.72, gap = size * 0.38;
    let w = 0;
    const widths = parts.map(p => {
      const tw = ctx.measureText(p.text).width + (p.dot ? dot + gap * 0.6 : 0);
      w += tw;
      return tw;
    });
    w += gap * (parts.length - 1);
    const padX = size * 0.7, h = size * 1.75;
    const left = align === 'right' ? x - w - padX * 2 : x - w / 2 - padX;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.strokeStyle = 'rgba(0,0,0,0.14)';
    ctx.lineWidth = Math.max(1, size / 13);
    const r = h / 2;
    ctx.beginPath();
    ctx.moveTo(left + r, y);
    ctx.lineTo(left + w + padX * 2 - r, y);
    ctx.arc(left + w + padX * 2 - r, y + r, r, -Math.PI / 2, Math.PI / 2);
    ctx.lineTo(left + r, y + h);
    ctx.arc(left + r, y + r, r, Math.PI / 2, Math.PI * 1.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    let cx = left + padX;
    parts.forEach((p, i) => {
      if (p.dot) {
        ctx.fillStyle = p.dot;
        ctx.fillRect(cx, y + h / 2 - dot / 2, dot, dot);
        cx += dot + gap * 0.6;
      }
      ctx.fillStyle = p.color || '#333';
      ctx.fillText(p.text, cx, y + h / 2 + size * 0.04);
      cx += widths[i] - (p.dot ? dot + gap * 0.6 : 0) + gap;
    });
    ctx.textBaseline = 'alphabetic';
    ctx.globalAlpha = 1;
    return h;
  }

  // scene: {
  //   cols, rows, walls, tanks: [{ id, name, color }],   // 不变的部分
  //   a, b, k,              // 两帧快照和插值位置（0 到 1）；b 可以没有
  //   frameAt(tick),        // 取更早的快照，画拖尾用，可以没有
  //   hits,                 // Map：这一步里打中坦克的子弹 id → 命中点，可以没有
  //   lethal,               // Set：决定胜负的子弹 id，可以没有
  //   zone,                 // { x, y, w, h, grace }：已经开始收缩的安全区，没开始缩就不给
  //   fx,                   // createFx() 的结果，可以没有
  //   pxScale,              // 画布上 1 个 CSS 像素等于多少地图单位，用来让文字大小不随地图缩放变化
  //   hp,                   // 这一局每辆坦克开局几点血。大于 1 才画血量，可以没有
  // }
  function drawScene(ctx, scene, margin) {
    const cs = RULES.cellSize;
    const W = scene.cols * cs, H = scene.rows * cs;
    const fx = scene.fx || null;
    const px = scene.pxScale || 1;
    const a = scene.a, b = scene.b, k = b ? scene.k : 0;

    ctx.save();
    ctx.fillStyle = '#f4f3ee';
    ctx.fillRect(0, 0, W + margin * 2, H + margin * 2);
    ctx.translate(margin, margin);

    // 爆炸时画面抖一下
    if (fx) {
      const su = (fx.clock - fx.shakeT0) / 260;
      if (su >= 0 && su < 1) {
        const m = fx.shakeMag * (1 - su);
        ctx.translate(Math.sin(fx.clock * 0.11) * m, Math.cos(fx.clock * 0.17) * m);
      }
    }

    ctx.strokeStyle = 'rgba(0,0,0,0.04)';
    ctx.lineWidth = 1;
    for (let c = 1; c < scene.cols; c++) { ctx.beginPath(); ctx.moveTo(c * cs, 0); ctx.lineTo(c * cs, H); ctx.stroke(); }
    for (let r = 1; r < scene.rows; r++) { ctx.beginPath(); ctx.moveTo(0, r * cs); ctx.lineTo(W, r * cs); ctx.stroke(); }

    if (fx) {
      for (const s of fx.scorch) {
        const g = ctx.createRadialGradient(s.x, s.y, 2, s.x, s.y, 27);
        g.addColorStop(0, 'rgba(30,26,22,0.30)');
        g.addColorStop(1, 'rgba(30,26,22,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(s.x, s.y, 27, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.fillStyle = '#34342f';
    for (const w of scene.walls) ctx.fillRect(w.x, w.y, w.w, w.h);

    // 安全区：圈外罩一层红，圈边画一条会动的虚线
    const zone = scene.zone || null;
    if (zone) {
      ctx.save();
      ctx.fillStyle = 'rgba(198,40,40,0.16)';
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      if (zone.w > 0 && zone.h > 0) ctx.rect(zone.x, zone.y, zone.w, zone.h);
      ctx.fill('evenodd');
      if (zone.w > 0 && zone.h > 0) {
        ctx.strokeStyle = 'rgba(198,40,40,0.85)';
        ctx.lineWidth = 2;
        ctx.setLineDash([10, 7]);
        ctx.lineDashOffset = fx ? -fx.clock / 40 : 0;
        ctx.strokeRect(zone.x, zone.y, zone.w, zone.h);
      }
      ctx.restore();
    }

    const colors = new Map(scene.tanks.map(t => [t.id, t.color]));
    const colorOf = id => colors.get(id) || '#1d1d1b';
    const nameSize = Math.max(12, 11 * px);
    const pose = i => {
      const ta = a.tanks[i], tb = b && b.tanks[i];
      if (!tb || k === 0) return ta;
      return { x: lerp(ta.x, tb.x, k), y: lerp(ta.y, tb.y, k), angle: ta.angle + TA.normAngle(tb.angle - ta.angle) * k, alive: ta.alive, zoneTicks: ta.zoneTicks, hp: ta.hp };
    };
    const danger = p => (zone && zone.grace && p.zoneTicks > 0 ? Math.min(1, p.zoneTicks / zone.grace) : 0);
    // 每辆坦克的余弹，按这一帧场上的子弹数出来
    const flying = new Map();
    for (const bl of a.bullets) flying.set(bl.ownerId, (flying.get(bl.ownerId) || 0) + 1);
    const ammo = t => Math.max(0, RULES.maxBullets - (flying.get(t.id) || 0));
    scene.tanks.forEach((t, i) => { const p = pose(i); if (!p.alive) drawTank(ctx, t, p.x, p.y, p.angle, false, nameSize, 0, 2 - margin, W + margin - 2); });
    drawBullets(ctx, scene, colorOf);
    scene.tanks.forEach((t, i) => {
      const p = pose(i);
      if (!p.alive) return;
      drawTank(ctx, t, p.x, p.y, p.angle, true, nameSize, danger(p), 2 - margin, W + margin - 2, ammo(t), px);
      if (scene.hp > 1 && p.hp > 0) drawHp(ctx, p.x, p.y, p.hp, scene.hp, px);
    });
    if (fx) drawBooms(ctx, fx);
    ctx.restore();

    if (!fx) return;
    const CW = W + margin * 2, CH = H + margin * 2;

    // 慢放时四周压暗一点
    if (fx.slowAmt > 0.01) {
      const g = ctx.createRadialGradient(CW / 2, CH / 2, Math.min(CW, CH) * 0.35, CW / 2, CH / 2, Math.hypot(CW, CH) * 0.55);
      g.addColorStop(0, 'rgba(24,22,30,0)');
      g.addColorStop(1, 'rgba(24,22,30,' + 0.34 * fx.slowAmt + ')');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, CW, CH);
    }

    // 右上角的击杀提示，新的在下面
    const fs = 12.5 * px;
    let y = 8 * px;
    for (const item of fx.feed) {
      const age = fx.clock - item.t0;
      const alpha = Math.min(1, age / 120) * Math.min(1, (FEED_MS - age) / 600);
      if (alpha <= 0) continue;
      y += drawPill(ctx, item.parts, CW - 8 * px, y, fs, 'right', alpha) + 4 * px;
    }

    // 底部正中的横幅：决胜一击 / 谁赢了
    if (fx.banner) {
      const age = fx.clock - fx.banner.t0;
      const bs = 15 * px;
      drawPill(ctx, fx.banner.parts, CW / 2, CH - bs * 1.75 - 10 * px, bs, 'center', Math.min(1, age / 150));
    }
  }

  TA.createFx = createFx;
  TA.drawScene = drawScene;
})(typeof window !== 'undefined' ? window : globalThis);
