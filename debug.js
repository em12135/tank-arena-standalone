// 调试视图：点一辆坦克，看它每一帧看到了什么、做了什么决定、算了多久。给办比赛的人查「这辆坦克为什么不开炮、老撞墙、超时」用。
// 这里只读比赛数据，不改任何东西，也不用随机数，所以开不开调试，对局结果和按种子重放都一样。
// 录像画的是另一张画面（recorder.js），这里往战场上加的标注不会进录像。
(function (global) {
  'use strict';
  const TA = global.TankArena;
  const WINDOW = 120;       // 「最近的情况」往回看多少帧（2 秒）
  const KEEP_TICKS = 240;   // 画面位置之前保留多少帧的记录
  const ME_KEYS = ['id', 'name', 'x', 'y', 'angle', 'cooldown', 'bulletsLeft', 'zoneTicks'];
  const DIRS = ['朝右', '朝右下', '朝下', '朝左下', '朝左', '朝左上', '朝上', '朝右上'];
  const CSS = [
    '.dbg-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }',
    '.dbg-bar select { font: inherit; max-width: 200px; padding: 2px 4px; }',
    '.dbg-bar button { padding: 3px 9px; }',
    '.dbg-bar button[hidden] { display: none; }',
    '.dbg-note { color: #666; font-size: 12px; margin-top: 6px; }',
    '.dbg-head { margin-top: 8px; font-size: 13px; font-weight: 600; }',
    '.dbg-head small { font-weight: 400; color: #666; margin-left: 6px; }',
    '.dbg-state { font-size: 13px; margin-top: 2px; }',
    '.dbg-sec { margin-top: 9px; }',
    '.dbg-sec h4 { margin: 0 0 3px; padding-bottom: 2px; font-size: 12px; font-weight: 600; color: #666; border-bottom: 1px solid #e3e3e0; }',
    '.dbg-sec h4 small { font-weight: 400; margin-left: 6px; }',
    '.dbg-list { margin: 0; padding: 0; list-style: none; font-size: 13px; }',
    '.dbg-list li { padding: 1px 0 1px 14px; position: relative; }',
    '.dbg-list li::before { content: ""; position: absolute; left: 3px; top: 8px; width: 6px; height: 6px; border-radius: 3px; background: #999; }',
    '.dbg-list li.bad { color: #b3261e; } .dbg-list li.bad::before { background: #b3261e; }',
    '.dbg-list li.warn { color: #8a4b00; } .dbg-list li.warn::before { background: #e0903a; }',
    '.dbg-list li.ok { color: #2f6f3e; } .dbg-list li.ok::before { background: #2f6f3e; }',
    '.dbg-kv { display: flex; flex-wrap: wrap; gap: 1px 14px; font-size: 13px; }',
    '.dbg-kv span b { font-weight: 600; font-size: 12px; color: #666; margin-right: 4px; font-family: Consolas, "Courier New", monospace; }',
    '.dbg-row { font-size: 13px; margin-top: 2px; }',
    '.dbg-row .k { display: inline-block; min-width: 58px; font-size: 12px; font-weight: 600; color: #666; font-family: Consolas, "Courier New", monospace; }',
    '.dbg-row.bad { color: #b3261e; } .dbg-row.warn { color: #8a4b00; }',
    '.dbg-enemy { font-size: 13px; padding: 1px 0; }',
    '.dbg-enemy .tagok { color: #2f6f3e; } .dbg-enemy .tagno { color: #888; }',
    '.dbg-act { display: grid; grid-template-columns: 44px 50px minmax(0, 1fr); align-items: center; gap: 2px 6px; font-size: 13px; }',
    '.dbg-act .k { font-size: 12px; font-weight: 600; color: #666; font-family: Consolas, "Courier New", monospace; }',
    '.dbg-act .v { text-align: right; font-variant-numeric: tabular-nums; }',
    '.dbg-meter { position: relative; height: 8px; border-radius: 4px; background: #eeede8; max-width: 220px; }',
    '.dbg-meter::after { content: ""; position: absolute; left: 50%; top: -2px; bottom: -2px; width: 1px; background: #999; }',
    '.dbg-meter i { position: absolute; top: 0; bottom: 0; border-radius: 4px; background: #2f6fb5; }',
    '.dbg-code { margin-top: 3px; padding: 3px 6px; border-radius: 4px; background: #f6f5f1; font: 12px/1.45 Consolas, "Courier New", monospace; white-space: pre-wrap; word-break: break-all; }',
    '.dbg-chart { display: block; width: 100%; height: 96px; margin-top: 4px; }',
    '.dbg-chart[hidden] { display: none; }',
    '.dbg-tail[hidden] { display: none; }',
  ].join('\n');

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : String(v));
  const deg = a => Math.round(a * 180 / Math.PI);
  const signed = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2);

  function circleHitsWalls(x, y, rad, walls) {
    for (const w of walls) {
      const cx = Math.max(w.x, Math.min(x, w.x + w.w)), cy = Math.max(w.y, Math.min(y, w.y + w.h));
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy < rad * rad) return true;
    }
    return false;
  }

  // 从 (ox, oy) 沿 (dx, dy) 方向（单位向量）走多远碰到第一面墙（墙按 pad 加粗）
  function rayToWall(ox, oy, dx, dy, walls, pad) {
    let best = 4000;
    for (const w of walls) {
      let t0 = -Infinity, t1 = Infinity, ok = true;
      const lo = [w.x - pad, w.y - pad], hi = [w.x + w.w + pad, w.y + w.h + pad], o = [ox, oy], d = [dx, dy];
      for (let i = 0; i < 2 && ok; i++) {
        if (Math.abs(d[i]) < 1e-9) { if (o[i] < lo[i] || o[i] > hi[i]) ok = false; continue; }
        let a = (lo[i] - o[i]) / d[i], b = (hi[i] - o[i]) / d[i];
        if (a > b) { const s = a; a = b; b = s; }
        if (a > t0) t0 = a;
        if (b < t1) t1 = b;
        if (t0 > t1) ok = false;
      }
      if (ok && t0 > 0 && t0 < best) best = t0;
    }
    return best;
  }

  function createDebug() {
    const d = {
      sel: null,            // 选中的坦克 id；没选就是没开调试
      frames: new Map(),    // 帧号 → 这一帧的记录（见 before）
      deaths: new Map(),    // 坦克 id → 它是怎么出局的
      pending: null,
      round: null, meKeys: ME_KEYS, exact: false,
    };
    let ui = null;

    // 每局开始时调用
    d.newRound = function () {
      d.frames.clear();
      d.deaths.clear();
      d.pending = null;
      d.round = null;
    };

    // 选手拿到的 state.me 里有哪些字段，以引擎自己拼的为准（以后规则加了字段，这里自动跟上）
    function learn(round, tank) {
      d.round = round;
      d.meKeys = ME_KEYS;
      d.exact = false;
      try {
        const me = TA.buildState(round, tank).me;
        d.meKeys = Object.keys(me);
        // 有的字段不是直接存在坦克上的（算出来的），那就每帧都让引擎来拼，慢一点但不会错
        d.exact = d.meKeys.some(k => k !== 'bulletsLeft' && !(k in tank));
      } catch (e) { /* 拼不出来就用已知的那几个字段 */ }
    }

    // 模拟每走一步之前调用：记下这一帧的局面，也就是各选手这一帧会看到的东西。
    // 不管开没开调试都记（很轻，和画面快照差不多），这样暂停以后再点坦克，马上就有东西看。
    // keepFrom：这个帧号之前的记录可以扔了
    d.before = function (round, alive, keepFrom) {
      if (!alive.length) return;
      if (d.round !== round) learn(round, alive[0]);
      const rules = round.shared.rules;
      const flying = new Map();
      const bullets = round.bullets.map(b => {
        flying.set(b.ownerId, (flying.get(b.ownerId) || 0) + 1);
        return { x: b.x, y: b.y, vx: b.vx, vy: b.vy, ownerId: b.ownerId, age: b.age };
      });
      const tanks = new Map();
      for (const t of alive) {
        let me = null;
        if (d.exact) { try { me = Object.assign({}, TA.buildState(round, t).me); } catch (e) { me = null; } }
        if (!me) {
          me = {};
          for (const k of d.meKeys) {
            if (k === 'bulletsLeft') me[k] = rules.maxBullets - (flying.get(t.id) || 0);
            else if (k in t) me[k] = t[k];
          }
        }
        tanks.set(t.id, { me, res: null, x1: t.x, y1: t.y, alive1: true, shot: false, f: null });
      }
      const rec = { tick: round.tick, tanks, bullets, nb0: round.nextBulletId };
      d.frames.set(round.tick, rec);
      d.pending = rec;
      for (const k of d.frames.keys()) {
        if (k >= keepFrom) break;
        d.frames.delete(k);
      }
    };

    // 模拟走完这一步之后调用：记下各选手的决定、耗时，以及这一步的实际结果（走没走成、炮打没打出去）
    d.after = function (round, alive, results) {
      for (const ev of round.events) {
        if ((ev.type === 'kill' || ev.type === 'zone' || ev.type === 'forfeit') && ev.victimId != null) {
          d.deaths.set(ev.victimId, { type: ev.type, tick: ev.tick, killerId: ev.killerId, reason: ev.reason });
        }
      }
      const rec = d.pending;
      d.pending = null;
      if (!rec || d.round !== round || rec.tick !== round.tick - 1) return;
      let fresh = null;
      if (typeof rec.nb0 === 'number') {
        for (const b of round.bullets) if (b.id >= rec.nb0) (fresh || (fresh = new Set())).add(b.ownerId);
      }
      alive.forEach((t, i) => {
        const e = rec.tanks.get(t.id);
        if (!e) return;
        const r = results[i] || {};
        e.res = r.timeout ? { timeout: true }
          : { move: Number(r.move) || 0, turn: Number(r.turn) || 0, fire: !!r.fire, ms: typeof r.ms === 'number' ? r.ms : null,
              err: r.err || '', bad: r.bad | 0, raw: r.raw, mem: r.mem };
        e.x1 = t.x; e.y1 = t.y; e.alive1 = t.alive;
        e.f = null;
        const cd0 = e.me.cooldown;
        // 开了一炮：冷却重新开始计，或者场上多了一发它的新子弹
        e.shot = (typeof cd0 === 'number' && typeof t.cooldown === 'number' && t.cooldown > cd0) || !!(fresh && fresh.has(t.id));
      });
    };

    // 这一帧里，从这辆坦克的角度算出来的东西：敌人在哪、看不看得见、炮口对没对上、有没有子弹冲着它来、走没走成。
    // 算一次就记在这条记录上
    function facts(rec, e, id, round) {
      if (e.f) return e.f;
      const rules = round.shared.rules, walls = round.walls, me = e.me;
      const f = { enemies: [], los: false, aimed: false, bullets: rec.bullets.length, own: 0, threats: 0, eta: Infinity, nearest: Infinity };
      for (const [oid, o] of rec.tanks) {
        if (oid === id) continue;
        const dx = o.me.x - me.x, dy = o.me.y - me.y, dist = Math.hypot(dx, dy);
        const rel = TA.normAngle(Math.atan2(dy, dx) - me.angle);
        const los = TA.segmentClear(me.x, me.y, o.me.x, o.me.y, walls, rules.bulletRadius);
        const aimed = los && Math.abs(rel) <= Math.asin(Math.min(1, (rules.tankRadius + rules.bulletRadius) / Math.max(dist, 1)));
        f.enemies.push({ id: oid, dist, rel, los, aimed });
        if (los) f.los = true;
        if (aimed) f.aimed = true;
      }
      f.enemies.sort((a, b) => a.dist - b.dist);
      const reach = rules.tankRadius + rules.bulletRadius;
      for (const b of rec.bullets) {
        const mine = b.ownerId === id;
        if (mine) f.own++;
        if (mine && b.age <= rules.ownBulletGrace) continue;
        const px = me.x - b.x, py = me.y - b.y, dist = Math.hypot(px, py);
        if (dist < f.nearest) f.nearest = dist;
        const vv = b.vx * b.vx + b.vy * b.vy;
        const t = vv > 0 ? (px * b.vx + py * b.vy) / vv : -1;
        if (t <= 0 || t > rules.bulletLife - b.age) continue;
        if (Math.hypot(px - b.vx * t, py - b.vy * t) < reach + 2) { f.threats++; if (t < f.eta) f.eta = t; }
      }
      const r = e.res;
      f.moveState = '';
      f.fireWhy = '';
      if (r && !r.timeout) {
        const want = Math.abs(r.move) * rules.tankSpeed;
        f.want = want;
        f.moved = Math.hypot(e.x1 - me.x, e.y1 - me.y);
        if (Math.abs(r.move) > 0.05) {
          const ang = me.angle + r.turn * rules.turnSpeed, sp = r.move * rules.tankSpeed;
          const wall = circleHitsWalls(me.x + Math.cos(ang) * sp, me.y + Math.sin(ang) * sp, rules.tankRadius, walls);
          if (wall) f.moveState = f.moved < want * 0.1 ? 'stuck' : f.moved < want * 0.95 ? 'slide' : 'free';
          else f.moveState = f.moved < want * 0.5 ? 'pushed' : 'free';
        }
        if (r.fire && !e.shot) f.fireWhy = me.cooldown > 1 ? 'cooling' : me.bulletsLeft <= 0 ? 'ammo' : 'other';
      }
      e.f = f;
      return f;
    }

    // 往回看 WINDOW 帧，数一数这辆坦克都遇到了什么
    function analyze(id, tick, round) {
      const A = { n: 0, timeouts: 0, errs: 0, lastErr: '', bad: [0, 0, 0, 0], wantFire: 0, shots: 0, cooling: 0, noAmmo: 0,
        los: 0, aimed: 0, aimedNoFire: 0, wantMove: 0, stuck: 0, slide: 0, pushed: 0, idle: 0, turnFlips: 0, moveFlips: 0,
        msSum: 0, msN: 0, msMax: 0, over1: 0, series: [] };
      let lastTurn = 0, lastMove = 0;
      for (let t = tick - WINDOW + 1; t <= tick; t++) {
        const rec = d.frames.get(t), e = rec && rec.tanks.get(id);
        if (!e || !e.res) { A.series.push(null); continue; }
        const r = e.res;
        A.n++;
        if (r.timeout) { A.timeouts++; A.series.push({ timeout: true }); continue; }
        const f = facts(rec, e, id, round);
        if (r.err) { A.errs++; A.lastErr = r.err; }
        else if (r.bad) A.bad[r.bad]++;
        if (f.los) A.los++;
        if (f.aimed) { A.aimed++; if (!r.fire) A.aimedNoFire++; }
        if (r.fire) A.wantFire++;
        if (e.shot) A.shots++;
        if (f.fireWhy === 'cooling') A.cooling++;
        if (f.fireWhy === 'ammo') A.noAmmo++;
        if (f.moveState) A.wantMove++;
        if (f.moveState === 'stuck') A.stuck++;
        if (f.moveState === 'slide') A.slide++;
        if (f.moveState === 'pushed') A.pushed++;
        if (!r.fire && Math.abs(r.move) <= 0.05 && Math.abs(r.turn) <= 0.05) A.idle++;
        const ts = Math.abs(r.turn) > 0.05 ? Math.sign(r.turn) : 0, ms = Math.abs(r.move) > 0.05 ? Math.sign(r.move) : 0;
        if (ts) { if (lastTurn && ts !== lastTurn) A.turnFlips++; lastTurn = ts; }
        if (ms) { if (lastMove && ms !== lastMove) A.moveFlips++; lastMove = ms; }
        if (r.ms != null) { A.msSum += r.ms; A.msN++; if (r.ms > A.msMax) A.msMax = r.ms; if (r.ms > 1) A.over1++; }
        A.series.push({ ms: r.ms, move: r.move, turn: r.turn, fire: r.fire, shot: e.shot, err: !!r.err || r.bad === 1 || r.bad === 2 });
      }
      return A;
    }

    function issues(A, rules, secs) {
      const out = [];
      const add = (level, text) => out.push({ level, text });
      if (A.timeouts) add('bad', '有一帧超过 ' + secs + ' 秒还没算完，被强制中止，这一局直接出局');
      if (A.errs) add('bad', '有 ' + A.errs + ' 帧运行时报错，这些帧坦克原地不动。最近一次：' + A.lastErr);
      if (A.bad[1]) add('bad', '有 ' + A.bad[1] + ' 帧 decide 没有返回对象（返回的是 undefined、null 之类），这些帧坦克原地不动');
      if (A.bad[2]) add('bad', '有 ' + A.bad[2] + ' 帧返回的对象里 move、turn、fire 一个都没有（多半是字段名写错了），这些帧坦克原地不动');
      if (A.bad[3]) add('warn', '有 ' + A.bad[3] + ' 帧返回的 move 或 turn 不是有效的数字，被当成 0');
      if (A.wantFire === 0 && A.aimed >= 15) add('bad', '炮口对准了看得见的敌人 ' + A.aimed + ' 帧，但一次也没有要求开火（fire 一直是 false）');
      else if (A.aimedNoFire >= 30) add('warn', '炮口对准了看得见的敌人 ' + A.aimed + ' 帧，其中 ' + A.aimedNoFire + ' 帧没有要求开火');
      else if (A.wantFire === 0 && A.los >= 60) add('warn', '敌人在直线上看得见 ' + A.los + ' 帧，但炮口没怎么对上，也没有要求过开火');
      if (A.noAmmo >= 20) add('bad', '要求开火 ' + A.wantFire + ' 帧，其中 ' + A.noAmmo + ' 帧打不出去：' + rules.maxBullets + ' 发子弹都还在场上飞，要等有子弹消失');
      if (A.stuck >= 30) add('bad', '想移动 ' + A.wantMove + ' 帧，其中 ' + A.stuck + ' 帧顶着墙一点没动');
      if (A.slide >= 45) add('warn', '有 ' + A.slide + ' 帧蹭着墙走，走不满速度');
      if (A.pushed >= 30) add('warn', '有 ' + A.pushed + ' 帧被别的坦克顶住，没怎么走动');
      if (A.turnFlips >= 16) add('warn', '左转右转来回切换了 ' + A.turnFlips + ' 次，看起来在原地抖动');
      if (A.moveFlips >= 12) add('warn', '前进后退来回切换了 ' + A.moveFlips + ' 次');
      if (A.idle >= 60 && !A.errs && !A.bad[1] && !A.bad[2]) add('warn', '有 ' + A.idle + ' 帧几乎什么都没做（move 和 turn 都接近 0，也没开火）');
      if (A.msMax >= 500) add('bad', '最慢的一帧算了 ' + A.msMax.toFixed(0) + ' 毫秒，离 ' + secs + ' 秒的超时上限很近');
      else if (A.msMax >= 50) add('warn', '最慢的一帧算了 ' + A.msMax.toFixed(0) + ' 毫秒，这种帧会让比赛画面卡一下');
      if (!out.length) add('ok', '没发现明显的问题');
      add('', '开火：要求了 ' + A.wantFire + ' 帧，打出 ' + A.shots + ' 发' + (A.cooling ? '（另有 ' + A.cooling + ' 帧在冷却，属正常）' : '') +
        '；移动：想走 ' + A.wantMove + ' 帧' + (A.stuck + A.slide ? '，被墙挡 ' + (A.stuck + A.slide) + ' 帧' : ''));
      return out;
    }

    function relText(rel) {
      const a = Math.abs(deg(rel));
      if (a <= 3) return '正前方';
      if (a >= 177) return '正后方';
      return (rel > 0 ? '右' : '左') + (a < 90 ? '前' : '后') + '方 ' + a + '°';
    }

    function deathText(death, nameOf, secs) {
      if (!death) return '已出局';
      if (death.type === 'kill') return death.killerId === d.sel ? '已出局：被自己的子弹击毁' : '已出局：被 ' + nameOf(death.killerId) + ' 击毁';
      if (death.type === 'zone') return '已出局：在安全区外待得太久，被缩圈淘汰';
      if (death.reason === 'timeout') return '已出局：有一帧超过 ' + secs + ' 秒没算完，被中止';
      return '本局没有上场（被取消资格，或代码重新加载失败）';
    }

    function meter(v) {
      const w = Math.min(50, Math.abs(v) * 50);
      return '<div class="dbg-meter"><i style="' + (v >= 0 ? 'left:50%' : 'right:50%') + ';width:' + w.toFixed(1) + '%"></i></div>';
    }

    // info: { round, tick, frame, players, roundNo, totalRounds, finished, ended, mode, limits }
    function build(info) {
      const round = info.round, rules = round.shared.rules, fps = rules.fps || 60;
      const secs = info.limits ? info.limits.decideMs / 1000 : 1;
      const idx = round.tanks.findIndex(t => t.id === d.sel), tank = round.tanks[idx];
      const nameOf = id => { const t = round.tanks.find(x => x.id === id); return t ? t.name : '?'; };
      const pose = info.frame && info.frame.tanks[idx];
      const aliveNow = pose ? pose.alive : tank.alive;
      const death = d.deaths.get(d.sel);
      // 要显示哪一帧的记录：活着就是画面上这一帧；这一帧没有记录（刚出局、一局刚打完）就往回找最近的一帧
      let showTick = info.tick, note = '';
      if (!aliveNow && death && death.tick < info.tick) showTick = death.tick;
      let rec = null, e = null;
      for (let t = showTick; t > showTick - 4 && !e; t--) {
        rec = d.frames.get(t);
        e = rec && rec.tanks.get(d.sel);
        if (e && !e.res && t !== info.tick) e = null;
        if (e) showTick = t;
      }
      if (!e) rec = null;
      if (e && showTick !== info.tick) note = aliveNow ? '下面是第 ' + showTick + ' 帧的记录（之后它没有再做决定）' : '下面是它出局前最后一帧（第 ' + showTick + ' 帧）的记录';

      const h = [];
      h.push('<div class="dbg-head"><span class="dot" style="background:' + esc(tank.color) + '"></span>' + esc(tank.name) +
        '<small>第 ' + info.roundNo + ' / ' + info.totalRounds + ' 局 · 第 ' + info.tick + ' 帧（' + (info.tick / fps).toFixed(1) + 's）</small></div>');
      h.push('<div class="dbg-state' + (aliveNow ? '' : ' warn-text') + '">' + esc(aliveNow ? (info.ended ? '本局已结束' : '存活') : deathText(death, nameOf, secs)) + '</div>');
      if (!e) {
        h.push('<div class="dbg-note">' + (aliveNow ? '这一帧还没有记录。比赛往下走一点就有了。' : '它出局已经有一阵了，出局前的记录没有留着。') + '</div>');
        return { html: h.join(''), tail: '', chart: null };
      }
      if (note) h.push('<div class="dbg-note">' + esc(note) + '</div>');

      const f = facts(rec, e, d.sel, round), me = e.me, r = e.res;
      const A = analyze(d.sel, showTick, round);

      // 最近的情况
      h.push('<div class="dbg-sec"><h4>最近 ' + A.n + ' 帧（' + (A.n / fps).toFixed(1) + ' 秒）的情况</h4><ul class="dbg-list">');
      for (const it of issues(A, rules, secs)) h.push('<li class="' + it.level + '">' + esc(it.text) + '</li>');
      h.push('</ul></div>');

      // 看到的
      h.push('<div class="dbg-sec"><h4>这一帧它看到的<small>（传给 decide 的 state）</small></h4>');
      h.push('<div class="dbg-row"><span class="k">me</span><span class="dbg-kv" style="display:inline-flex;vertical-align:top">');
      for (const k of Object.keys(me)) {
        if (k === 'id' || k === 'name') continue;
        const v = me[k];
        let text;
        if (k === 'angle' && typeof v === 'number') {
          const dg = deg(v);
          text = v.toFixed(2) + '（' + dg + '°，' + DIRS[((Math.round(dg / 45) % 8) + 8) % 8] + '）';
        } else if (typeof v === 'number') text = Number.isInteger(v) ? String(v) : v.toFixed(1);
        else if (v && typeof v === 'object') { try { text = JSON.stringify(v).slice(0, 60); } catch (er) { text = '[对象]'; } }
        else text = String(v);
        h.push('<span><b>' + esc(k) + '</b>' + esc(text) + '</span>');
      }
      h.push('</span></div>');
      h.push('<div class="dbg-row"><span class="k">enemies</span>' + (f.enemies.length ? f.enemies.length + ' 个还活着' : '没有了') + '</div>');
      for (const en of f.enemies.slice(0, 6)) {
        const t = round.tanks.find(x => x.id === en.id) || { name: '?', color: '#888' };
        h.push('<div class="dbg-enemy"><span class="dot" style="background:' + esc(t.color) + '"></span>' + esc(t.name) +
          ' · 距离 ' + Math.round(en.dist) + ' · ' + relText(en.rel) + ' · ' +
          (en.los ? '<span class="tagok">直线上没有墙' + (en.aimed ? '，炮口已对准' : '') + '</span>' : '<span class="tagno">隔着墙</span>') + '</div>');
      }
      if (f.enemies.length > 6) h.push('<div class="dbg-enemy tagno">……另外还有 ' + (f.enemies.length - 6) + ' 个更远的</div>');
      h.push('<div class="dbg-row"><span class="k">bullets</span>场上 ' + f.bullets + ' 发，自己的 ' + f.own + ' 发。' +
        (f.threats ? '<span class="warn-text">有 ' + f.threats + ' 发正冲着它飞来，最快约 ' + Math.ceil(f.eta) + ' 帧后到</span>' : '没有子弹正冲着它来') +
        '<span class="hint">（按直线算，不算反弹）</span></div>');
      let zoneText = '还没开始缩圈';
      if (rec.tick > rules.zoneStart) {
        const z = TA.zoneRect(rules, rec.tick);
        zoneText = TA.insideZone(z, me.x, me.y) ? '缩圈中，它在安全区里' : '缩圈中，它在安全区外';
      }
      if (typeof me.zoneTicks === 'number' && me.zoneTicks > 0) zoneText += '；圈外已累计 ' + me.zoneTicks + ' / ' + rules.zoneGrace + ' 帧';
      h.push('<div class="dbg-row"><span class="k">zone</span>' + zoneText + '</div></div>');

      // 决定
      h.push('<div class="dbg-sec"><h4>这一帧它的决定<small>（decide 的返回值）</small></h4>');
      if (!r) {
        h.push('<div class="dbg-note">这一帧的决定还没算出来。</div>');
      } else if (r.timeout) {
        h.push('<div class="dbg-row bad">这一帧超过 ' + secs + ' 秒没有返回，被强制中止。</div>');
      } else {
        h.push('<div class="dbg-act">' +
          '<span class="k">move</span><span class="v">' + signed(r.move) + '</span>' + meter(r.move) +
          '<span class="k">turn</span><span class="v">' + signed(r.turn) + '</span>' + meter(r.turn) +
          '<span class="k">fire</span><span class="v">' + (r.fire ? 'true' : 'false') + '</span><span></span></div>');
        if (r.err) h.push('<div class="dbg-row bad">运行报错，这一帧按原地不动处理：' + esc(r.err) + '</div>');
        else if (r.bad === 1) h.push('<div class="dbg-row bad">decide 没有返回对象，这一帧按原地不动处理。</div>');
        else if (r.bad === 2) h.push('<div class="dbg-row bad">返回的对象里没有 move、turn、fire，这一帧按原地不动处理。</div>');
        else if (r.bad === 3) h.push('<div class="dbg-row warn">move 或 turn 不是有效的数字，被当成 0。</div>');
        if (r.raw !== undefined) h.push('<div class="dbg-code">' + esc(r.raw) + '</div>');
        // 实际结果
        let mv;
        if (!f.moveState) mv = '没有要求移动';
        else if (f.moveState === 'stuck') mv = '<span class="warn-text">顶着墙，没动</span>';
        else if (f.moveState === 'slide') mv = '<span class="warn-text">蹭着墙，只走了 ' + f.moved.toFixed(2) + '（想走 ' + f.want.toFixed(2) + '）</span>';
        else if (f.moveState === 'pushed') mv = '<span class="warn-text">被别的坦克顶住，只走了 ' + f.moved.toFixed(2) + '（想走 ' + f.want.toFixed(2) + '）</span>';
        else mv = '走了 ' + f.moved.toFixed(2);
        let fr;
        if (e.shot) fr = '打出了一发';
        else if (!r.fire) fr = '没有要求开火';
        else if (f.fireWhy === 'cooling') fr = '要求开火，但还在冷却（cooldown ' + me.cooldown + '），没打出去';
        else if (f.fireWhy === 'ammo') fr = '<span class="warn-text">要求开火，但 ' + rules.maxBullets + ' 发子弹都还在场上，没打出去</span>';
        else fr = '要求开火，但没打出去';
        h.push('<div class="dbg-row"><span class="k">结果</span>移动：' + mv + '；开火：' + fr + '</div>');
      }
      h.push('</div>');

      // 耗时
      const st = (info.players.find(p => p.id === d.sel) || {}).stats;
      h.push('<div class="dbg-sec"><h4>它算了多久</h4><div class="dbg-row">这一帧 ' +
        (r && r.ms != null ? '<b>' + r.ms.toFixed(2) + '</b> 毫秒' : '没有数据') +
        ' · 最近 ' + (A.n / fps).toFixed(1) + ' 秒平均 ' + (A.msN ? (A.msSum / A.msN).toFixed(2) : '0') + '、最慢 ' + A.msMax.toFixed(1) +
        (A.over1 ? '，有 ' + A.over1 + ' 帧超过 1 毫秒' : '') + '</div>');
      if (st) {
        h.push('<div class="dbg-row' + (st.timeouts ? ' bad' : '') + '">整场平均 ' + (st.calls ? (st.totalMs / st.calls).toFixed(2) : '0') + '、最慢 ' + st.maxMs.toFixed(1) +
          ' 毫秒 · 超时 ' + st.timeouts + ' 次（上限 ' + (info.limits ? info.limits.maxTimeouts : 3) + '）· 报错 ' + st.errors + ' 次</div>');
      }
      h.push('</div>');

      let tail = '<div class="hint">上图从左到右是最近 2 秒，最右边是现在这一帧。耗时：灰色正常，橙色超过 1 毫秒，红色是超时或报错。' +
        'move：绿色前进，蓝色后退。turn：橙色右转，紫色左转。fire：浅红是要求开火，深红是真的打出了一发。</div>';
      if (r && r.mem !== undefined) {
        tail += '<div class="dbg-sec"><h4>它记在 state.memory 里的东西<small>（这一帧算完之后，只显示开头一部分）</small></h4><div class="dbg-code">' + esc(r.mem) + '</div></div>';
      }
      return { html: h.join(''), tail, chart: { series: A.series, key: showTick } };
    }

    function drawChart(cv, series) {
      const ctx = cv.getContext && cv.getContext('2d');
      if (!ctx) return;
      const dpr = global.devicePixelRatio || 1;
      const w = cv.clientWidth || 340, hh = 96;
      const pw = Math.round(w * dpr), ph = Math.round(hh * dpr);
      if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, hh);
      const left = 34, right = w - 2, n = series.length, bw = (right - left) / n;
      const msTop = 4, msBot = 46;
      let max = 1.25;
      for (const s of series) if (s && s.ms > max) max = s.ms;
      max *= 1.1;
      ctx.font = '10px "Segoe UI", "Microsoft YaHei", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#777';
      ctx.fillText('耗时', 2, (msTop + msBot) / 2);
      ctx.fillText('move', 2, 59);
      ctx.fillText('turn', 2, 73);
      ctx.fillText('fire', 2, 87);
      ctx.fillStyle = '#f6f5f1';
      ctx.fillRect(left, msTop, right - left, msBot - msTop);
      for (const y of [54, 68, 82]) ctx.fillRect(left, y, right - left, 10);
      series.forEach((s, i) => {
        if (!s) return;
        const x = left + i * bw, ww = Math.max(1, bw - 0.4);
        if (s.timeout) { ctx.fillStyle = '#b3261e'; ctx.fillRect(x, msTop, ww, msBot - msTop); return; }
        if (s.ms != null) {
          const bh = Math.max(1, (msBot - msTop) * Math.min(1, s.ms / max));
          ctx.fillStyle = s.err ? '#b3261e' : s.ms > 1 ? '#e0903a' : '#9a9891';
          ctx.fillRect(x, msBot - bh, ww, bh);
        }
        if (Math.abs(s.move) > 0.05) {
          ctx.globalAlpha = 0.35 + 0.65 * Math.min(1, Math.abs(s.move));
          ctx.fillStyle = s.move > 0 ? '#3a8a4a' : '#2f6fb5';
          ctx.fillRect(x, 54, ww, 10);
        }
        if (Math.abs(s.turn) > 0.05) {
          ctx.globalAlpha = 0.35 + 0.65 * Math.min(1, Math.abs(s.turn));
          ctx.fillStyle = s.turn > 0 ? '#d0632b' : '#7b4fc9';
          ctx.fillRect(x, 68, ww, 10);
        }
        ctx.globalAlpha = 1;
        if (s.shot) { ctx.fillStyle = '#b3261e'; ctx.fillRect(x, 82, Math.max(2, ww), 10); }
        else if (s.fire) { ctx.fillStyle = '#f0b9b3'; ctx.fillRect(x, 82, ww, 10); }
      });
      // 1 毫秒的线：提示词里要求单帧尽量在这以内
      const y1 = msBot - (msBot - msTop) * (1 / max);
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(left, y1); ctx.lineTo(right, y1); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#555';
      ctx.textAlign = 'right';
      ctx.fillText('1ms', right - 2, y1 - 6 < msTop + 4 ? y1 + 7 : y1 - 6);
      ctx.textAlign = 'left';
    }

    // 在 root 里搭好面板。handlers: { onSelect(id 或 null), onStep() }
    d.mount = function (root, handlers) {
      const doc = root.ownerDocument;
      if (!doc.getElementById('dbg-style')) {
        const st = doc.createElement('style');
        st.id = 'dbg-style';
        st.textContent = CSS;
        doc.head.appendChild(st);
      }
      root.innerHTML =
        '<div class="dbg-bar">' +
          '<select class="dbg-sel" title="选一辆坦克来看。也可以直接点战场上的坦克"></select>' +
          '<button class="dbg-step" title="先暂停比赛，再往前走一帧。配合上面的选手，可以一帧一帧地看它在干什么">下一帧</button>' +
          '<button class="dbg-off" title="不再标出这辆坦克，面板收起">关闭调试</button>' +
        '</div>' +
        '<div class="dbg-main"></div><canvas class="dbg-chart" hidden></canvas><div class="dbg-tail" hidden></div>';
      const q = s => root.querySelector(s);
      ui = { sel: q('.dbg-sel'), step: q('.dbg-step'), off: q('.dbg-off'), main: q('.dbg-main'), chart: q('.dbg-chart'), tail: q('.dbg-tail'),
        optSig: null, html: null, tailHtml: null, chartKey: null };
      ui.sel.onchange = () => handlers.onSelect(ui.sel.value === '' ? null : Number(ui.sel.value));
      ui.step.onclick = () => handlers.onStep();
      ui.off.onclick = () => handlers.onSelect(null);
    };

    // 刷新面板。info 见 build()；还没开赛时给 null
    d.render = function (info) {
      if (!ui) return;
      const tanks = info ? info.round.tanks : [];
      if (d.sel != null && info && !tanks.some(t => t.id === d.sel)) d.sel = null;
      const sig = tanks.map(t => t.id + '\u0001' + t.name).join('\u0002');
      if (sig !== ui.optSig) {
        ui.optSig = sig;
        ui.sel.replaceChildren();
        const add = (value, text) => { const o = ui.sel.ownerDocument.createElement('option'); o.value = value; o.textContent = text; ui.sel.appendChild(o); };
        add('', tanks.length ? '选一辆坦克…' : '比赛开始后再选');
        for (const t of tanks) add(String(t.id), t.name);
      }
      const want = d.sel == null ? '' : String(d.sel);
      if (ui.sel.value !== want) ui.sel.value = want;
      ui.sel.disabled = !tanks.length;
      ui.off.hidden = d.sel == null;
      ui.step.disabled = !info || !!info.finished;
      let out;
      if (!info) out = { html: '<div class="dbg-note">比赛开始以后，点战场上的一辆坦克，或者在上面选一个选手，这里会显示它每一帧看到了什么、做了什么决定、算了多久。</div>', tail: '', chart: null };
      else if (d.sel == null) out = { html: '<div class="dbg-note">点战场上的一辆坦克，或者在上面选一个选手，这里会显示它每一帧看到了什么、做了什么决定、算了多久。想慢慢看就先点「暂停」，再用「下一帧」一帧一帧走。调试不影响比赛结果，录像里也不会出现调试的标注。</div>', tail: '', chart: null };
      else out = build(info);
      if (out.html !== ui.html) { ui.html = out.html; ui.main.innerHTML = out.html; }
      if (out.tail !== ui.tailHtml) { ui.tailHtml = out.tail; ui.tail.innerHTML = out.tail; ui.tail.hidden = !out.tail; }
      ui.chart.hidden = !out.chart;
      if (out.chart) {
        const key = d.sel + ':' + out.chart.key + ':' + info.roundNo + ':' + (ui.chart.clientWidth || 0);
        if (key !== ui.chartKey) { ui.chartKey = key; drawChart(ui.chart, out.chart.series); }
      } else ui.chartKey = null;
    };

    // 鼠标点在哪辆坦克上。x、y 是地图坐标，radius 是多近算点中。frame 是画面上这一帧的快照
    d.pick = function (round, frame, x, y, radius) {
      let best = null, bd = radius;
      if (!frame) return null;
      round.tanks.forEach((t, i) => {
        const p = frame.tanks[i];
        if (!p) return;
        const dist = Math.hypot(p.x - x, p.y - y) + (p.alive ? 0 : radius * 0.3); // 活着的优先
        if (dist <= bd) { bd = dist; best = t.id; }
      });
      return best;
    };

    // 在战场上标出选中的坦克：一个虚线圈、炮口指向（画到第一面墙为止）、到每个敌人的连线（绿色实线是直线上没有墙，灰色虚线是隔着墙）。
    // scene 就是交给 drawScene 的那个。只往页面上的画布画，录像不经过这里
    d.draw = function (ctx, scene, margin) {
      if (d.sel == null || !scene || !scene.a) return;
      const i = scene.tanks.findIndex(t => t.id === d.sel);
      if (i < 0) return;
      const R = TA.RULES, a = scene.a, b = scene.b, k = b ? scene.k : 0, px = scene.pxScale || 1;
      const pose = j => {
        const ta = a.tanks[j], tb = b && b.tanks[j];
        if (!tb || k === 0) return ta;
        return { x: ta.x + (tb.x - ta.x) * k, y: ta.y + (tb.y - ta.y) * k, angle: ta.angle + TA.normAngle(tb.angle - ta.angle) * k, alive: ta.alive };
      };
      const p = pose(i);
      if (!p) return;
      ctx.save();
      ctx.translate(margin, margin);
      ctx.lineCap = 'round';
      if (p.alive) {
        scene.tanks.forEach((t, j) => {
          if (j === i) return;
          const q = pose(j);
          if (!q || !q.alive) return;
          const clear = TA.segmentClear(p.x, p.y, q.x, q.y, scene.walls, R.bulletRadius);
          ctx.strokeStyle = clear ? 'rgba(46,125,50,0.75)' : 'rgba(60,60,60,0.32)';
          ctx.lineWidth = (clear ? 1.4 : 1) * px;
          ctx.setLineDash(clear ? [] : [4 * px, 5 * px]);
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
        });
        const dx = Math.cos(p.angle), dy = Math.sin(p.angle);
        const reach = rayToWall(p.x, p.y, dx, dy, scene.walls, R.bulletRadius);
        if (reach > 20) {
          ctx.setLineDash([]);
          ctx.strokeStyle = scene.tanks[i].color;
          ctx.globalAlpha = 0.6;
          ctx.lineWidth = 1.6 * px;
          ctx.beginPath(); ctx.moveTo(p.x + dx * 20, p.y + dy * 20); ctx.lineTo(p.x + dx * reach, p.y + dy * reach); ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
      ctx.setLineDash([5 * px, 4 * px]);
      ctx.strokeStyle = p.alive ? '#111' : '#888';
      ctx.lineWidth = 1.6 * px;
      ctx.beginPath(); ctx.arc(p.x, p.y, 22, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    };

    return d;
  }

  TA.createDebug = createDebug;
  TA.DEBUG_KEEP = KEEP_TICKS;
})(typeof window !== 'undefined' ? window : globalThis);
