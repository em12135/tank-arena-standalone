// 选手代码的运行环境：每个选手一个独立线程（Web Worker），主线程逐帧收集各自的决策。
// 某个选手死循环或算得太久，只会卡住它自己的线程；超过时限就结束这个线程，判它出局。
(function (global) {
  'use strict';
  const TA = global.TankArena;

  const DECIDE_TIMEOUT_MS = 1000; // 单帧 decide 的时限
  const INIT_TIMEOUT_MS = 3000;   // 加载代码（含顶层语句）的时限
  const MAX_TIMEOUTS = 3;         // 一场比赛里超时这么多次就取消资格
  const WATCH_MS = 100;
  const WATCH_CAP_MS = 250;       // 主线程自己卡顿或标签页被挂起的时间不算在选手头上

  // 调试视图用：把一个值写成一行简短的文字（深度、长度都有上限，循环引用也不怕）。
  // 会被原样拷进选手线程，不能引用外面的东西
  function briefValue(v, depth, box) {
    depth = depth || 0;
    box = box || { left: 400 };   // 还能写多少字。写够了就收尾，memory 再大也只花这点时间
    var t = typeof v, s;
    if (v === null) s = 'null';
    else if (t === 'undefined') s = 'undefined';
    else if (t === 'number') s = Number.isFinite(v) && !Number.isInteger(v) ? String(Math.round(v * 1000) / 1000) : String(v);
    else if (t === 'boolean') s = String(v);
    else if (t === 'string') s = JSON.stringify(v.length > 40 ? v.slice(0, 40) + '…' : v);
    else if (t === 'function') s = '[函数]';
    else if (t !== 'object') s = '[' + t + ']';
    if (s !== undefined) { box.left -= s.length; return s; }
    var isArr = Array.isArray(v);
    if (depth >= 3) { box.left -= 4; return isArr ? '[…' + v.length + ' 项]' : '{…}'; }
    if (!isArr && typeof Map === 'function' && v instanceof Map) { box.left -= 8; return '[Map ' + v.size + ' 项]'; }
    if (!isArr && typeof Set === 'function' && v instanceof Set) { box.left -= 8; return '[Set ' + v.size + ' 项]'; }
    // 只读对象自己身上的普通字段。访问器（getter）不去碰：看一眼不能让选手的代码多跑一次
    var keys = isArr ? null : Object.keys(v), n = isArr ? v.length : keys.length, max = isArr ? 6 : 12;
    var out = [], i, k, d;
    for (i = 0; i < n && i < max; i++) {
      if (box.left <= 0) { out.push('…'); break; }
      k = isArr ? i : keys[i];
      d = Object.getOwnPropertyDescriptor(v, k);
      s = !d ? 'undefined' : 'value' in d ? briefValue(d.value, depth + 1, box) : '[getter]';
      if (!isArr) { s = k + ': ' + s; box.left -= k.length + 2; }
      box.left -= 2;
      out.push(s);
    }
    if (i === max && n > max) out.push(isArr ? '…共 ' + n + ' 项' : '…共 ' + n + ' 个字段');
    return isArr ? '[' + out.join(', ') + ']' : '{' + out.join(', ') + '}';
  }
  // decide 的返回值有没有问题：0 正常；1 不是对象；2 对象里 move、turn、fire 一个都没有；3 move 或 turn 不是有效的数字。
  // 只是给调试视图一个说法，引擎怎么处理返回值不归它管。也会被拷进选手线程。
  // 和上面一样只看普通字段，不触发 getter，也不调用对象的 valueOf
  function judgeReturn(a) {
    if (!a || typeof a !== 'object') return 1;
    var names = ['move', 'turn', 'fire'], seen = 0, bad = false, i, d, x, t;
    for (i = 0; i < 3; i++) {
      d = Object.getOwnPropertyDescriptor(a, names[i]);
      if (!d) { if (names[i] in a) seen++; continue; }   // 在原型上：有这个字段，值就不去读了
      if (!('value' in d)) { seen++; continue; }
      x = d.value;
      if (x === undefined) continue;
      seen++;
      if (i === 2) continue;
      t = typeof x;
      if (t === 'number' ? !Number.isFinite(x) : t === 'string' ? !Number.isFinite(Number(x)) : (t !== 'boolean' && x !== null)) bad = true;
    }
    return seen ? (bad ? 3 : 0) : 2;
  }
  const BRIEF_MAX = 400;
  function briefText(v) {
    let s;
    try { s = briefValue(v, 0); } catch (e) { s = '[读不出来]'; }
    return s.length > BRIEF_MAX ? s.slice(0, BRIEF_MAX) + '…' : s;
  }

  // 这个函数的源码会被拼进线程脚本，在线程里执行。compileBot、deepFreeze、toUnit、unpackState、zoneRect、seededRandom、briefValue、judgeReturn 由下面拼进去
  function workerBody() {
    var send = self.postMessage.bind(self);
    var decide = null;
    var ctx = null;
    var matchMemory = {}; // 整场比赛保留，线程活着就一直在
    // 以前选手代码和页面在同一个环境里，写了 window.xxx 也能跑，这里保持兼容
    try { self.window = self; } catch (e) { /* 没有也不影响 */ }

    self.addEventListener('message', function (ev) {
      var m = ev.data;
      if (m instanceof Float64Array) {
        var out = { seq: m[0], move: 0, turn: 0, fire: false, ms: 0, failed: false, err: '' };
        var t0 = 0;
        try {
          var state = unpackState(m, ctx);
          t0 = performance.now();
          var a = decide(state);
          out.ms = performance.now() - t0;
          if (a && typeof a === 'object') {
            var mv = toUnit(a.move), tn = toUnit(a.turn);
            out.move = mv; out.turn = tn; out.fire = !!a.fire;
          }
          // 下面几项只给调试视图看。放在计时和取值之后，单独接住错误：调试信息出不来也不影响这一帧的决策
          try {
            out.bad = judgeReturn(a);
            out.raw = briefValue(a, 0).slice(0, 400);
            out.mem = briefValue(ctx.memory, 0).slice(0, 400);
          } catch (e2) { /* 不带就是了 */ }
        } catch (e) {
          if (t0) out.ms = performance.now() - t0;
          out.failed = true;
          out.err = String((e && e.message) || e).slice(0, 300);
        }
        send(out);
      } else if (m && m.type === 'round') {
        ctx = {
          meId: m.meId, names: m.names, shared: deepFreeze(m.shared), memory: {},
          random: seededRandom(m.seed, m.meId), matchMemory: matchMemory,
          round: m.round, totalRounds: m.totalRounds, lastResult: m.lastResult || null,
        };
        // 每局开始时把整场记忆抄一份给页面。线程因为超时被中止后，新线程从这份接着用
        try { send({ type: 'mem', data: matchMemory }); } catch (e) { /* 里面放了传不过去的东西（比如函数），那就没有备份 */ }
      } else if (m && m.type === 'init') {
        if (m.matchMemory && typeof m.matchMemory === 'object') matchMemory = m.matchMemory;
        try {
          decide = compileBot(m.code);
          send({ type: 'ready' });
        } catch (e) {
          send({ type: 'initError', message: String((e && e.message) || e).slice(0, 300) });
        }
      }
    });
  }

  let workerUrl = null;
  function getWorkerUrl() {
    if (!workerUrl) {
      // 用 Blob 而不是单独的 js 文件：双击打开（file://）时浏览器不让从文件创建线程，Blob 可以
      const src = "'use strict';\n" + [
        TA.deepFreeze, TA.toUnit, TA.compileBot, TA.unpackState, TA.zoneRect, TA.seededRandom, briefValue, judgeReturn,
      ].map(String).join('\n') + '\n(' + String(workerBody) + ')();\n';
      workerUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    }
    return workerUrl;
  }

  // 试着起一个最简单的线程，确认当前浏览器和打开方式支持。结果只测一次
  let probe = null;
  function probeWorkers() {
    if (probe) return probe;
    probe = new Promise(resolve => {
      let w = null, done = false;
      const finish = ok => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (w) { try { w.terminate(); } catch (e) { /* 忽略 */ } }
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), 4000);
      try {
        if (typeof Worker !== 'function' || typeof Blob !== 'function' || !global.URL || !URL.createObjectURL) return finish(false);
        w = new Worker(getWorkerUrl());
        w.onmessage = ev => finish(!!(ev.data && ev.data.type === 'ready'));
        w.onerror = ev => { if (ev && ev.preventDefault) ev.preventDefault(); finish(false); };
        w.postMessage({ type: 'init', code: 'function decide() { return null; }' });
      } catch (e) {
        finish(false);
      }
    });
    return probe;
  }

  const now = () => performance.now();

  // players: [{ id, name, code, stats, disqualified }]，stats 里会累计 calls / totalMs / maxMs / errors / lastError / timeouts
  function createBotPool(players) {
    const bots = players.map(p => ({ player: p, worker: null, wait: null, decide: null, savedMemory: null }));
    const byId = new Map(bots.map(b => [b.player.id, b]));
    const pool = { mode: 'worker', limits: { decideMs: DECIDE_TIMEOUT_MS, maxTimeouts: MAX_TIMEOUTS } };
    let seq = 0, timer = null, disposed = false, inflight = Promise.resolve();

    // 看看有没有等超时的。返回还有没有在等的
    function check() {
      if (disposed) return false;
      const t = now();
      let any = false;
      for (const bot of bots) {
        const w = bot.wait;
        if (!w) continue;
        w.waited += Math.min(t - w.seen, WATCH_CAP_MS);
        w.seen = t;
        if (w.waited >= w.limit) onTimeout(bot);
        else any = true;
      }
      return any;
    }

    function watch() {
      if (timer || disposed) return;
      timer = setInterval(() => {
        if (!check()) { clearInterval(timer); timer = null; }
      }, WATCH_MS);
    }
    // 页面在后台时浏览器会把定时器放慢，页面那边有不受影响的时钟，由它顺带来催一下
    pool.poll = check;

    function setWait(bot, kind, limit, resolve) {
      bot.wait = { kind, limit, waited: 0, seen: now(), seq, resolve };
      watch();
    }

    function settle(bot, value) {
      const w = bot.wait;
      bot.wait = null;
      if (w) w.resolve(value);
    }

    function kill(bot) {
      if (bot.worker) { try { bot.worker.terminate(); } catch (e) { /* 忽略 */ } }
      bot.worker = null;
    }

    function onTimeout(bot) {
      const kind = bot.wait.kind;
      kill(bot);
      if (kind === 'init') return settle(bot, '加载超时：顶层代码运行超过 ' + INIT_TIMEOUT_MS / 1000 + ' 秒，可能有死循环');
      const st = bot.player.stats;
      st.timeouts++;
      st.lastError = '单帧运行超过 ' + DECIDE_TIMEOUT_MS / 1000 + ' 秒（可能是死循环），已中止';
      if (st.timeouts >= MAX_TIMEOUTS) bot.player.disqualified = true;
      settle(bot, { timeout: true });
    }

    function onMessage(bot, w, m) {
      if (bot.worker !== w || !m) return;
      if (m.type === 'mem') { bot.savedMemory = m.data; return; }
      if (!bot.wait) return;
      if (bot.wait.kind === 'init') {
        if (m.type === 'ready') settle(bot, null);
        else if (m.type === 'initError') { kill(bot); settle(bot, m.message || '加载失败'); }
        return;
      }
      if (m.seq !== bot.wait.seq) return;
      const st = bot.player.stats;
      st.calls++;
      st.totalMs += m.ms;
      if (m.ms > st.maxMs) st.maxMs = m.ms;
      if (m.failed) { st.errors++; st.lastError = m.err; }
      // move / turn / fire 之外的几项只给调试视图看，引擎不读
      settle(bot, { move: m.move, turn: m.turn, fire: m.fire, ms: m.ms, err: m.failed ? m.err : '', bad: m.bad | 0, raw: m.raw, mem: m.mem });
    }

    // 起线程并加载代码。成功返回 null，失败返回原因
    function spawn(bot) {
      return new Promise(resolve => {
        let w;
        try { w = new Worker(getWorkerUrl()); } catch (e) { return resolve('无法创建线程：' + ((e && e.message) || e)); }
        bot.worker = w;
        w.onmessage = ev => onMessage(bot, w, ev.data);
        // 线程里没被接住的错误（比如选手自己设的定时器里抛的），加载阶段算加载失败，其余不管
        w.onerror = ev => {
          if (ev && ev.preventDefault) ev.preventDefault();
          if (bot.worker === w && bot.wait && bot.wait.kind === 'init') { kill(bot); settle(bot, '加载失败：' + ((ev && ev.message) || '线程出错')); }
        };
        setWait(bot, 'init', INIT_TIMEOUT_MS, resolve);
        w.postMessage({ type: 'init', code: bot.player.code, matchMemory: bot.savedMemory });
      });
    }

    // 加载所有选手的代码。返回和 players 一一对应的错误信息，null 表示成功
    pool.init = async function () {
      const ok = await probeWorkers();
      if (disposed) return bots.map(() => '已取消');
      if (!ok) {
        // 起不了线程就退回老办法：在页面主线程里直接跑，没有超时保护
        pool.mode = 'inline';
        return bots.map(bot => {
          try {
            const fn = TA.compileBot(bot.player.code);
            // 顺手留下最近一次的返回值，调试视图要看；对决策没有影响
            bot.player.decide = function (state) { bot.raw = undefined; return (bot.raw = fn(state)); };
            return null;
          } catch (e) { return String((e && e.message) || e); }
        });
      }
      const p = Promise.all(bots.map(spawn));
      inflight = p;
      return p;
    };

    // 每局开始前调用。返回这一局不能上场的选手 id（被取消资格，或线程重启失败）
    pool.beginRound = async function (round) {
      await inflight; // 上一局可能还有没等完的一帧（比如手动跳过时）
      if (disposed || pool.mode === 'inline') return [];
      const names = {};
      for (const t of round.tanks) names[t.id] = t.name;
      const out = [];
      const p = Promise.all(bots.map(async bot => {
        const pl = bot.player;
        if (pl.disqualified) { out.push(pl.id); return; }
        if (!bot.worker) {
          // 上一局超时被中止过，重新加载一份代码
          const err = await spawn(bot);
          if (disposed) return;
          if (err) { pl.stats.lastError = err; out.push(pl.id); return; }
        }
        bot.worker.postMessage({
          type: 'round', meId: pl.id, names, shared: round.shared, seed: round.seed,
          round: round.info.round, totalRounds: round.info.totalRounds,
          lastResult: (round.info.last && round.info.last[pl.id]) || null,
        });
      }));
      inflight = p;
      await p;
      return out;
    };

    // 让 alive 里的每辆坦克各决策一次。结果和 alive 一一对应：{ move, turn, fire } 或 { timeout: true }
    pool.decide = function (round, alive) {
      if (pool.mode === 'inline') {
        return Promise.resolve(alive.map(t => {
          const bot = byId.get(t.id), st = t.player.stats, ms0 = st.totalMs, e0 = st.errors;
          if (bot) bot.raw = undefined;
          const a = TA.callBot(round, t);
          a.ms = st.totalMs - ms0;
          a.err = st.errors > e0 ? st.lastError : '';
          a.bad = a.err || !bot || typeof t.player.decide !== 'function' ? 0 : judgeReturn(bot.raw);
          if (bot) { if (!a.err) a.raw = briefText(bot.raw); a.mem = briefText(t.memory); }
          return a;
        }));
      }
      const p = new Promise(resolve => {
        const results = new Array(alive.length);
        let left = alive.length;
        if (!left || disposed) return resolve(alive.map(() => ({ timeout: true, disposed: true })));
        const frame = TA.packTick(round, alive, ++seq);
        alive.forEach((t, i) => {
          const bot = byId.get(t.id);
          const done = r => { results[i] = r; if (--left === 0) resolve(results); };
          if (!bot || !bot.worker) return done({ timeout: true });
          setWait(bot, 'tick', DECIDE_TIMEOUT_MS, done);
          bot.worker.postMessage(frame);
        });
      });
      inflight = p;
      return p;
    };

    pool.dispose = function () {
      if (disposed) return;
      disposed = true;
      if (timer) { clearInterval(timer); timer = null; }
      for (const bot of bots) {
        kill(bot);
        if (bot.wait) settle(bot, bot.wait.kind === 'init' ? '已取消' : { timeout: true, disposed: true });
      }
    };

    return pool;
  }

  TA.createBotPool = createBotPool;
  TA.BOT_LIMITS = Object.freeze({ decideMs: DECIDE_TIMEOUT_MS, initMs: INIT_TIMEOUT_MS, maxTimeouts: MAX_TIMEOUTS });
})(typeof window !== 'undefined' ? window : globalThis);
