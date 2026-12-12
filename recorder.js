// 录制比赛：把战场、排行榜、战报拼成一张固定版式的画面，用浏览器自带的 H.264 编码器压缩，封装成 mp4。
// 不用屏幕共享，所以不弹"选择要共享的窗口"；画面版式是这里自己排的，和页面不完全一样。
// 这里的一切只读比赛数据，不改它，不影响对局结果。
(function (global) {
  'use strict';
  const TA = global.TankArena;
  const FONT = '"Segoe UI", "Microsoft YaHei", sans-serif';
  const VIDEO_W = 1920, VIDEO_H = 1080;
  const NO_MP4 = '这个浏览器录不了 mp4（需要较新的 Chrome 或 Edge）';

  // ---------- mp4 封装 ----------
  // 文件结构：ftyp，mdat（所有画面数据，边录边写），moov（索引，录完才写）。
  // mdat 的长度一开始不知道，先空着，录完回填（patches）。
  const u16 = n => [(n >> 8) & 255, n & 255];
  const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const u64 = n => u32(Math.floor(n / 4294967296)).concat(u32(n % 4294967296));
  const str = s => Array.from(s, c => c.charCodeAt(0));
  const zeros = n => new Uint8Array(n);

  function box(type) {
    let len = 8;
    for (let i = 1; i < arguments.length; i++) len += arguments[i].length;
    const out = new Uint8Array(len);
    out.set(u32(len), 0);
    out.set(str(type), 4);
    let o = 8;
    for (let i = 1; i < arguments.length; i++) { out.set(arguments[i], o); o += arguments[i].length; }
    return out;
  }
  function fullBox(type, version, flags) {
    const rest = Array.prototype.slice.call(arguments, 3);
    return box.apply(null, [type, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]].concat(rest));
  }
  // 一长串 32 位或 64 位整数
  function table(values, wide) {
    const size = wide ? 8 : 4;
    const out = new Uint8Array(values.length * size);
    const dv = new DataView(out.buffer);
    values.forEach((v, i) => {
      if (wide) { dv.setUint32(i * 8, Math.floor(v / 4294967296)); dv.setUint32(i * 8 + 4, v % 4294967296); }
      else dv.setUint32(i * 4, v);
    });
    return out;
  }
  const MATRIX = [].concat(u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000));

  // opts: { width, height, fps }
  function createMp4Muxer(opts) {
    const TS = 90000;                       // 时间刻度：一秒分成多少份
    const frameDur = Math.round(TS / opts.fps);
    const ftyp = box('ftyp', str('isom'), u32(0x200), str('isomiso2avc1mp41'));
    const header = new Uint8Array(ftyp.length + 16);
    header.set(ftyp, 0);
    header.set(u32(1), ftyp.length);        // 长度写 1 表示"真正的长度在后面 8 个字节里"
    header.set(str('mdat'), ftyp.length + 4);
    const sizes = [], times = [], keys = [];
    let dataBytes = 0;

    return {
      header: () => header.slice(),
      get count() { return sizes.length; },
      get bytes() { return header.length + dataBytes; },
      // 每来一帧压缩好的画面记一笔。数据本身由调用的人按顺序写进文件
      addSample(size, timestampUs, isKey) {
        let t = Math.round(timestampUs * TS / 1e6);
        if (times.length && t <= times[times.length - 1]) t = times[times.length - 1] + 1;
        sizes.push(size); times.push(t); keys.push(!!isKey);
        dataBytes += size;
      },
      seconds() { return sizes.length ? (times[times.length - 1] - times[0] + frameDur) / TS : 0; },
      // 录完以后要改写的地方：mdat 的真实长度
      patches() { return [{ position: ftyp.length + 8, data: new Uint8Array(u64(16 + dataBytes)) }]; },
      // description：编码器给的 avcC（解码要用的参数）。返回 moov，接在所有画面数据后面
      finish(description) {
        const n = sizes.length;
        const durs = times.map((t, i) => (i + 1 < n ? times[i + 1] - t : frameDur));
        const total = durs.reduce((a, b) => a + b, 0);
        const runs = [];
        durs.forEach(d => {
          if (runs.length && runs[runs.length - 1] === d) runs[runs.length - 2]++;
          else runs.push(1, d);
        });
        const offsets = [];
        let pos = header.length;
        sizes.forEach(s => { offsets.push(pos); pos += s; });
        const wide = pos > 0xffffffff;
        const sync = [];
        keys.forEach((k, i) => { if (k) sync.push(i + 1); });
        const w = opts.width, h = opts.height;

        const avc1 = box('avc1', zeros(6), u16(1), zeros(16), u16(w), u16(h), u32(0x480000), u32(0x480000), zeros(4), u16(1),
          zeros(32), u16(0x18), [0xff, 0xff], box('avcC', description));
        const stbl = box('stbl',
          fullBox('stsd', 0, 0, u32(1), avc1),
          fullBox('stts', 0, 0, u32(runs.length / 2), table(runs)),
          fullBox('stss', 0, 0, u32(sync.length), table(sync)),
          fullBox('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1)),
          fullBox('stsz', 0, 0, u32(0), u32(n), table(sizes)),
          fullBox(wide ? 'co64' : 'stco', 0, 0, u32(n), table(offsets, wide)));
        const minf = box('minf',
          fullBox('vmhd', 0, 1, zeros(8)),
          box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1))),
          stbl);
        const mdia = box('mdia',
          fullBox('mdhd', 0, 0, u32(0), u32(0), u32(TS), u32(total), u16(0x55c4), u16(0)),
          fullBox('hdlr', 0, 0, u32(0), str('vide'), zeros(12), str('VideoHandler\0')),
          minf);
        const movieDur = Math.round(total * 1000 / TS);
        const trak = box('trak',
          fullBox('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(movieDur), zeros(8), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(w * 65536), u32(h * 65536)),
          mdia);
        return box('moov',
          fullBox('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(movieDur), u32(0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(2)),
          trak);
      },
    };
  }

  // ---------- 存到哪 ----------
  // 选好的文件夹存在浏览器的 IndexedDB 里，下次打开页面还在（浏览器可能会再问一次要不要允许写入）
  const recStore = (function () {
    const open = () => new Promise((resolve, reject) => {
      const req = indexedDB.open('tank-arena', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const run = (mode, fn) => open().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction('kv', mode);
      const req = fn(tx.objectStore('kv'));
      tx.oncomplete = () => { db.close(); resolve(req.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    }));
    const quiet = p => { try { return p().catch(() => null); } catch (e) { return Promise.resolve(null); } };
    return {
      get: () => quiet(() => run('readonly', s => s.get('recDir'))),
      set: h => quiet(() => run('readwrite', s => s.put(h, 'recDir'))),
      clear: () => quiet(() => run('readwrite', s => s.delete('recDir'))),
    };
  })();

  // 写进选好的文件夹：边录边写，不占内存。浏览器先写在一个临时文件里，录完才变成正式文件
  async function folderSink(dir, name) {
    const fh = await dir.getFileHandle(name, { create: true });
    const out = await fh.createWritable();
    let pending = [], pendingBytes = 0, failed = null;
    let chain = Promise.resolve();
    const queue = job => { chain = chain.then(() => (failed ? null : job())).catch(e => { failed = failed || e; }); };
    const flush = () => {
      if (!pending.length) return;
      const blob = new Blob(pending);
      pending = []; pendingBytes = 0;
      queue(() => out.write(blob));
    };
    return {
      kind: 'folder', name, where: dir.name,
      error: () => failed,
      append(data) { pending.push(data); pendingBytes += data.byteLength; if (pendingBytes >= 1048576) flush(); },
      async close(patches) {
        flush();
        patches.forEach(p => queue(() => out.write({ type: 'write', position: p.position, data: p.data })));
        await chain;
        if (failed) throw failed;
        await out.close();
      },
      async abort() {
        try { await chain; await out.abort(); } catch (e) { /* 忽略 */ }
        try { await dir.removeEntry(name); } catch (e) { /* 忽略 */ }
      },
    };
  }

  // 没有文件夹可写：先攒在内存里，录完当成一次下载，存到浏览器的下载文件夹
  function downloadSink(name) {
    let head = null, pending = [], pendingBytes = 0;
    const blobs = [];
    return {
      kind: 'download', name, where: '',
      error: () => null,
      append(data) {
        if (!head) { head = data; return; }
        pending.push(data); pendingBytes += data.byteLength;
        // 攒够一批就交给浏览器管，它可以把大块数据放到磁盘上，不一直占内存
        if (pendingBytes >= 4194304) { blobs.push(new Blob(pending)); pending = []; pendingBytes = 0; }
      },
      async close(patches) {
        patches.forEach(p => head.set(p.data, p.position));
        const url = URL.createObjectURL(new Blob([head].concat(blobs, pending), { type: 'video/mp4' }));
        const a = document.createElement('a');
        a.href = url; a.download = name; a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 120000);
      },
      async abort() { head = null; pending = []; blobs.length = 0; },
    };
  }

  // dir：选好的文件夹，没有就传 null。返回 { sink, note }，note 不为空表示本来想写文件夹但没写成，退回了下载
  async function openRecSink(dir, name) {
    let note = '';
    if (dir) {
      try {
        let perm = dir.queryPermission ? await dir.queryPermission({ mode: 'readwrite' }) : 'granted';
        if (perm !== 'granted' && dir.requestPermission) perm = await dir.requestPermission({ mode: 'readwrite' });
        if (perm === 'granted') return { sink: await folderSink(dir, name), note };
        note = '没有拿到「' + dir.name + '」文件夹的写入许可';
      } catch (e) {
        note = '「' + dir.name + '」文件夹写不进去';
      }
    }
    return { sink: downloadSink(name), note };
  }

  // ---------- 编码 ----------
  // 先试每秒 60 帧（和页面一样流畅），不行再试 30 帧；每种帧数里先试 1080p 再试 720p。
  // 浏览器支持哪个用哪个，都不支持就返回 null
  async function pickRecConfig() {
    if (!global.VideoEncoder || !global.VideoFrame) return null;
    // [宽, 高, 帧数, 码率, 可以用的 H.264 级别]
    const modes = [
      [VIDEO_W, VIDEO_H, 60, 6000000, ['2a', '32', '28']],
      [1280, 720, 60, 4000000, ['20', '28', '1f']],
      [VIDEO_W, VIDEO_H, 30, 4000000, ['28']],
      [1280, 720, 30, 2500000, ['1f']],
    ];
    for (const [width, height, framerate, bitrate, levels] of modes) {
      for (const level of levels) {
        for (const profile of ['6400', '4d00', '42e0', '4200']) {
          const cfg = { codec: 'avc1.' + profile + level, width, height, bitrate, framerate, avc: { format: 'avc' } };
          try {
            const res = await global.VideoEncoder.isConfigSupported(cfg);
            if (res && res.supported) return cfg;
          } catch (e) { /* 这个不行，试下一个 */ }
        }
      }
    }
    return null;
  }

  // cfg：pickRecConfig 的结果。sink：openRecSink 的结果里的 sink
  function createRecorder(cfg, sink) {
    const fps = cfg.framerate;
    const mux = createMp4Muxer({ width: cfg.width, height: cfg.height, fps });
    let description = null, failed = null, closed = false, sent = 0;
    sink.append(mux.header());
    const enc = new global.VideoEncoder({
      output(chunk, meta) {
        if (failed) return;
        try {
          const d = meta && meta.decoderConfig && meta.decoderConfig.description;
          if (d) description = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)) : new Uint8Array(d.slice(0));
          const data = new Uint8Array(chunk.byteLength);
          chunk.copyTo(data);
          mux.addSample(data.byteLength, chunk.timestamp, chunk.type === 'key');
          sink.append(data);
        } catch (e) { failed = e; }
      },
      error(e) { failed = failed || e; },
    });
    enc.configure(cfg);
    return {
      width: cfg.width, height: cfg.height, fps,
      get error() { return failed || sink.error(); },
      // timeMs：这一帧在录像里的时刻。两帧之间隔多久都行，隔得久那段时间画面就停在前一帧。
      // 编码器忙不过来时返回 false，这一帧没收
      addFrame(canvas, timeMs) {
        if (failed || closed || enc.encodeQueueSize > 8) return false;
        const frame = new global.VideoFrame(canvas, { timestamp: Math.round(timeMs * 1000), duration: Math.round(1e6 / fps) });
        try { enc.encode(frame, { keyFrame: sent % (fps * 2) === 0 }); sent++; }
        finally { frame.close(); }
        return true;
      },
      // 收尾并存文件。返回 { name, seconds, bytes, frames }；一帧都没录到就不存，返回 null
      async stop() {
        closed = true;
        try {
          if (!failed) await enc.flush();
          try { enc.close(); } catch (e) { /* 已经关了 */ }
          if (failed || sink.error()) throw failed || sink.error();
          if (!mux.count || !description) { await sink.abort(); return null; }
          const moov = mux.finish(description);
          sink.append(moov);
          await sink.close(mux.patches());
          return { name: sink.name, seconds: mux.seconds(), bytes: mux.bytes + moov.length, frames: mux.count };
        } catch (e) {
          await sink.abort();
          throw e;
        }
      },
      async cancel() {
        closed = true;
        try { enc.close(); } catch (e) { /* 已经关了 */ }
        await sink.abort();
      },
    };
  }

  // ---------- 录下来的画面 ----------
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function panel(ctx, x, y, w, h, fill) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.10)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 1;
    ctx.fillStyle = fill || '#fff';
    roundRect(ctx, x, y, w, h, 10);
    ctx.fill();
    ctx.restore();
  }
  // 太长的字截断加省略号。量字宽比较慢，结果记下来
  const fitCache = new Map();
  function fit(ctx, text, maxW) {
    const key = ctx.font + '|' + maxW + '|' + text;
    let out = fitCache.get(key);
    if (out !== undefined) return out;
    out = text;
    if (ctx.measureText(text).width > maxW) {
      let lo = 0, hi = text.length;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid; else hi = mid - 1;
      }
      out = text.slice(0, lo) + '…';
    }
    if (fitCache.size > 4000) fitCache.clear();
    fitCache.set(key, out);
    return out;
  }

  function drawRank(ctx, title, rows, x, y, w, rowH) {
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = '600 16px ' + FONT;
    ctx.fillStyle = '#666';
    ctx.fillText(title, x + 4, y + 12);
    ctx.fillStyle = '#e3e3e0';
    ctx.fillRect(x, y + 25, w, 1);
    rows.forEach((row, i) => {
      const top = y + 28 + i * rowH, mid = top + rowH / 2;
      if (row.lead) { ctx.fillStyle = '#eaf4e6'; ctx.fillRect(x, top, w, rowH - 1); }
      ctx.font = '17px ' + FONT;
      ctx.fillStyle = '#888';
      ctx.textAlign = 'left';
      ctx.fillText(String(i + 1), x + 4, mid);
      ctx.fillStyle = row.color;
      ctx.fillRect(x + 30, mid - 7, 14, 14);
      // 右边的数字
      ctx.textAlign = 'right';
      let right = x + w - 6;
      if (row.unit) {
        ctx.font = '14px ' + FONT;
        ctx.fillStyle = '#888';
        ctx.fillText(row.unit, right, mid + 1);
        right -= ctx.measureText(row.unit).width + 3;
      }
      ctx.font = '700 20px ' + FONT;
      ctx.fillStyle = '#222';
      ctx.fillText(String(row.value), right, mid);
      right -= ctx.measureText(String(row.value)).width + 10;
      // 名字。报错或超时过的前面有红色感叹号，本局阵亡的划掉
      let nx = x + 52;
      ctx.textAlign = 'left';
      if (row.flag) {
        ctx.fillStyle = '#b3261e';
        ctx.beginPath();
        ctx.arc(nx + 8, mid, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = '700 13px ' + FONT;
        ctx.textAlign = 'center';
        ctx.fillText('!', nx + 8, mid + 1);
        ctx.textAlign = 'left';
        nx += 22;
      }
      ctx.font = '600 18px ' + FONT;
      ctx.fillStyle = row.dead ? '#999' : '#222';
      const name = fit(ctx, row.name, Math.max(20, right - nx));
      ctx.fillText(name, nx, mid);
      if (row.dead) ctx.fillRect(nx, mid, ctx.measureText(name).width, 1.5);
    });
  }

  // 往 1920×1080 的画布上画一帧。d: {
  //   title, status,                    // 左上角的标题、右上角的进度
  //   scene, margin,                    // 交给 drawScene 的战场（没有就空着）
  //   board: { winRows, killRows, info },   // 排行榜，和页面上的一样
  //   log,                              // 战报，新的在前
  // }
  // 录像画面分两层画。底板：背景、进度、排行榜、战报，这些变得慢，一秒重画几次就够；
  // 战场：每一帧都画。这样每秒 60 帧时，每帧只需要贴一次底板再画一遍战场。
  const PAD = 24, ARENA_W = 1300, SIDE_X = PAD + ARENA_W + 16, STATUS_H = 54;

  // d: { status, board: { winRows, killRows, info }, log }
  function drawRecPanels(ctx, d) {
    const W = VIDEO_W, H = VIDEO_H;
    ctx.save();
    ctx.fillStyle = '#e9e8e2';
    ctx.fillRect(0, 0, W, H);

    // 左边：战场的底
    panel(ctx, PAD, PAD, ARENA_W, H - PAD * 2, '#f4f3ee');

    // 右上：第几局、用时
    const sx = SIDE_X, sw2 = W - PAD - sx;
    panel(ctx, sx, PAD, sw2, STATUS_H);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = '600 24px ' + FONT;
    ctx.fillStyle = '#222';
    ctx.fillText(fit(ctx, d.status || '', sw2 - 36), sx + 18, PAD + STATUS_H / 2 + 1);

    // 右中：排行榜，胜场榜和击杀榜并排
    const TOP = PAD + STATUS_H + 14;
    const n = Math.max(d.board.winRows.length, 1);
    const rowH = n <= 8 ? 34 : 30;
    const bh = 56 + 28 + n * rowH + 14;
    panel(ctx, sx, TOP, sw2, bh);
    ctx.font = '700 23px ' + FONT;
    ctx.fillStyle = '#222';
    ctx.fillText('排行榜', sx + 18, TOP + 30);
    ctx.font = '16px ' + FONT;
    ctx.fillStyle = '#666';
    ctx.textAlign = 'right';
    ctx.fillText(d.board.info || '', sx + sw2 - 18, TOP + 31);
    const colW = (sw2 - 36 - 20) / 2;
    drawRank(ctx, '胜场榜', d.board.winRows, sx + 18, TOP + 56, colW, rowH);
    drawRank(ctx, '击杀榜', d.board.killRows, sx + 18 + colW + 20, TOP + 56, colW, rowH);

    // 右下：战报，新的在上面，放得下几行画几行
    const ly = TOP + bh + 14, lh = H - PAD - ly;
    panel(ctx, sx, ly, sw2, lh);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = '700 23px ' + FONT;
    ctx.fillStyle = '#222';
    ctx.fillText('战报', sx + 18, ly + 30);
    ctx.font = '18px ' + FONT;
    const lineH = 28, first = ly + 56;
    const rows = Math.max(0, Math.floor((lh - 56 - 10) / lineH));
    for (let i = 0; i < rows && i < d.log.length; i++) {
      ctx.fillStyle = i === 0 ? '#222' : '#555';
      ctx.fillText(fit(ctx, d.log[i], sw2 - 36), sx + 18, first + i * lineH + lineH / 2);
    }
    if (!d.log.length) { ctx.fillStyle = '#888'; ctx.fillText('比赛开始后这里显示击杀和每局结果', sx + 18, first + lineH / 2); }
    ctx.restore();
  }

  // 战场，等比缩放到左边那块放得下。画在底板上面
  function drawRecArena(ctx, scene, margin) {
    const ax = PAD, ay = PAD, aw = ARENA_W, ah = VIDEO_H - PAD * 2;
    const cs = TA.RULES.cellSize;
    const sw = scene.cols * cs + margin * 2, sh = scene.rows * cs + margin * 2;
    const s = Math.min((aw - 16) / sw, (ah - 16) / sh);
    ctx.save();
    roundRect(ctx, ax, ay, aw, ah, 10);
    ctx.clip();
    ctx.translate(ax + (aw - sw * s) / 2, ay + (ah - sh * s) / 2);
    ctx.scale(s, s);
    scene.pxScale = 1.35 / s;   // 战场上的名字、击杀提示比页面上略大，视频里看得清
    TA.drawScene(ctx, scene, margin);
    ctx.restore();
  }

  TA.REC_VIDEO = { width: VIDEO_W, height: VIDEO_H };
  TA.REC_NO_MP4 = NO_MP4;
  TA.createMp4Muxer = createMp4Muxer;
  TA.recStore = recStore;
  TA.openRecSink = openRecSink;
  TA.pickRecConfig = pickRecConfig;
  TA.createRecorder = createRecorder;
  TA.drawRecPanels = drawRecPanels;
  TA.drawRecArena = drawRecArena;
})(typeof window !== 'undefined' ? window : globalThis);
