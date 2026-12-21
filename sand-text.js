/*!
 * sand-text.js — sand / dissolve grain text effect for HTML.
 * Zero dependencies. Renders the text on a canvas as solid ink with a
 * stippled, wind-blown dust halo. MIT License.
 *
 * Usage:
 *   <link rel="stylesheet" href="sand-text.css">
 *   <script src="sand-text.js" defer></script>
 *   <h1 data-sand data-sand-density="0.84" data-sand-dust="0.62">Dissolve</h1>
 */
(function (global) {
  'use strict';

  var DEFAULTS = {
    density: 0.84,   // solidness of glyph cores: lower = more dissolved
    grain: 1.3,      // grain size, CSS px
    scatter: 0.125,  // dust halo radius, em
    dust: 0.62,      // amount of scattered dust
    drift: 0.055,    // how far the dust cloud shifts with wind, em
    wind: 22,        // wind direction, degrees (0 = right, 90 = down)
    clump: 0.58,     // large-scale density variation
    seed: 7,         // random seed (re-roll with shake())
    ink: ''          // ink colour (default: the element's computed colour)
  };

  var controllers = new WeakMap();
  var probe = null;

  /* ---------- helpers ---------- */

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  function num(v, fallback, lo, hi) {
    var n = typeof v === 'number' ? v : parseFloat(v);
    if (!isFinite(n)) n = fallback;
    if (lo !== undefined) n = clamp(n, lo, hi);
    return n;
  }

  function round(n, digits) {
    var p = Math.pow(10, digits);
    return Math.round(n * p) / p;
  }

  function colorToRgb(color) {
    if (!probe) {
      probe = document.createElement('span');
      probe.setAttribute('aria-hidden', 'true');
      probe.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden;pointer-events:none';
      document.body.appendChild(probe);
    }
    probe.style.color = '';
    probe.style.color = color;
    if (!probe.style.color) return null;
    var m = getComputedStyle(probe).color.match(/[\d.]+/g);
    if (!m || m.length < 3) return null;
    return [+m[0], +m[1], +m[2]];
  }

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Three separable box passes: a close, cheap approximation of a Gaussian.
  // Works in the two scratch buffers and returns the final one.
  function blur3(src, W, H, r, tmp, out) {
    if (r < 1) return src;
    var cur = src, n, x, y, sum, cnt, row, xo, xi, yo, yi;
    for (n = 0; n < 3; n++) {
      for (y = 0; y < H; y++) {
        row = y * W; sum = 0; cnt = 0;
        for (x = -r; x <= r; x++) if (x >= 0 && x < W) { sum += cur[row + x]; cnt++; }
        for (x = 0; x < W; x++) {
          tmp[row + x] = sum / cnt;
          xo = x - r; xi = x + r + 1;
          if (xi < W) { sum += cur[row + xi]; cnt++; }
          if (xo >= 0) { sum -= cur[row + xo]; cnt--; }
        }
      }
      for (x = 0; x < W; x++) {
        sum = 0; cnt = 0;
        for (y = -r; y <= r; y++) if (y >= 0 && y < H) { sum += tmp[y * W + x]; cnt++; }
        for (y = 0; y < H; y++) {
          out[y * W + x] = sum / cnt;
          yo = y - r; yi = y + r + 1;
          if (yi < H) { sum += tmp[yi * W + x]; cnt++; }
          if (yo >= 0) { sum -= tmp[yo * W + x]; cnt--; }
        }
      }
      cur = out;
    }
    return cur;
  }

  // Smooth value noise on a random lattice, one value per cell.
  function valueNoise(W, H, cell, rng) {
    var lw = Math.ceil(W / cell) + 2, lh = Math.ceil(H / cell) + 2;
    var lat = new Float32Array(lw * lh), i;
    for (i = 0; i < lat.length; i++) lat[i] = rng();
    var out = new Float32Array(W * H);
    for (var y = 0; y < H; y++) {
      var fy = y / cell, y0 = Math.floor(fy), ty = fy - y0;
      ty = ty * ty * (3 - 2 * ty);
      for (var x = 0; x < W; x++) {
        var fx = x / cell, x0 = Math.floor(fx), tx = fx - x0;
        tx = tx * tx * (3 - 2 * tx);
        var a = lat[y0 * lw + x0], b = lat[y0 * lw + x0 + 1];
        var c = lat[(y0 + 1) * lw + x0], d = lat[(y0 + 1) * lw + x0 + 1];
        var top = a + (b - a) * tx;
        out[y * W + x] = top + ((c + (d - c) * tx) - top) * ty;
      }
    }
    return out;
  }

  /* ---------- options ---------- */

  function camel(key) {
    return 'sand' + key.charAt(0).toUpperCase() + key.slice(1);
  }

  function readData(el) {
    var d = el.dataset || {};
    var out = {};
    ['density', 'grain', 'scatter', 'dust', 'drift', 'wind', 'clump', 'seed'].forEach(function (key) {
      var raw = d[camel(key)];
      if (raw !== undefined && raw !== '') {
        var n = parseFloat(raw);
        if (isFinite(n)) out[key] = n;
      }
    });
    if (d.sandInk) out.ink = d.sandInk;
    return out;
  }

  function normalize(raw) {
    var o = {};
    o.density = num(raw.density, DEFAULTS.density, 0.05, 2);
    o.grain = num(raw.grain, DEFAULTS.grain, 0.5, 6);
    o.scatter = num(raw.scatter, DEFAULTS.scatter, 0.01, 0.6);
    o.dust = num(raw.dust, DEFAULTS.dust, 0, 1.5);
    o.drift = num(raw.drift, DEFAULTS.drift, 0, 0.5);
    o.wind = num(raw.wind, DEFAULTS.wind, -360, 720);
    o.clump = num(raw.clump, DEFAULTS.clump, 0, 1.5);
    o.seed = Math.round(num(raw.seed, DEFAULTS.seed, 0, 999999));
    o.ink = typeof raw.ink === 'string' ? raw.ink.trim() : '';
    return o;
  }

  /* ---------- text layout on canvas ---------- */

  function layoutText(ctx, text, cs, W, H) {
    var fs = parseFloat(cs.fontSize) || 16;
    var lh = cs.lineHeight === 'normal' ? fs * 1.2 : (parseFloat(cs.lineHeight) || fs * 1.2);
    var padL = parseFloat(cs.paddingLeft) || 0;
    var padR = parseFloat(cs.paddingRight) || 0;
    var padT = parseFloat(cs.paddingTop) || 0;
    var padB = parseFloat(cs.paddingBottom) || 0;
    var contentW = Math.max(1, W - padL - padR);
    var contentH = Math.max(0, H - padT - padB);
    var nowrap = /nowrap|pre/.test(cs.whiteSpace);
    var align = cs.textAlign;

    ctx.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + fs + 'px ' + cs.fontFamily;
    if ('letterSpacing' in ctx) {
      ctx.letterSpacing = (cs.letterSpacing && cs.letterSpacing !== 'normal') ? cs.letterSpacing : '0px';
    }

    var m = ctx.measureText('Hg');
    var asc = m.fontBoundingBoxAscent || fs * 0.8;
    var desc = m.fontBoundingBoxDescent || fs * 0.2;

    var raw = String(text).replace(/\r/g, '');
    var paragraphs = raw.split('\n');
    var lines = [];
    paragraphs.forEach(function (para) {
      if (nowrap) {
        lines.push(para);
        return;
      }
      var words = para.trim().split(/[ \t]+/).filter(Boolean);
      if (!words.length) { lines.push(''); return; }
      var cur = words[0];
      for (var i = 1; i < words.length; i++) {
        var test = cur + ' ' + words[i];
        if (ctx.measureText(test).width <= contentW) cur = test;
        else { lines.push(cur); cur = words[i]; }
      }
      lines.push(cur);
    });

    // Centre the text block vertically inside the content box.
    var blockH = lines.length * lh;
    var top = padT + Math.max(0, (contentH - blockH) / 2);
    var baseY = top + (lh - (asc + desc)) / 2 + asc;
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var w = ctx.measureText(lines[i]).width;
      var x = padL;
      if (align === 'center') x = padL + (contentW - w) / 2;
      else if (align === 'right' || align === 'end') x = padL + contentW - w;
      out.push({ text: lines[i], x: x, y: baseY + i * lh });
    }
    return { lines: out, ascent: asc, descent: desc, lineHeight: lh };
  }

  /* ---------- rendering ---------- */

  function buildFields(ctrl, W, H, dpr, outW, outH, cs, text, fs, grain) {
    /* 1. Glyph mask at device resolution (white text on transparent). */
    var mc = document.createElement('canvas');
    mc.width = outW; mc.height = outH;
    var m = mc.getContext('2d');
    m.scale(dpr, dpr);
    m.fillStyle = '#fff';
    m.textBaseline = 'alphabetic';
    var lay = layoutText(m, text, cs, W, H);
    for (var li = 0; li < lay.lines.length; li++) {
      m.fillText(lay.lines[li].text, lay.lines[li].x, lay.lines[li].y);
    }

    /* 2. Grain grid: average glyph coverage per cell. */
    var gW = Math.max(1, Math.ceil(W / grain));
    var gH = Math.max(1, Math.ceil(H / grain));
    var sc = document.createElement('canvas');
    sc.width = gW; sc.height = gH;
    var sctx = sc.getContext('2d');
    sctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in sctx) sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(mc, 0, 0, gW, gH);
    var sd = sctx.getImageData(0, 0, gW, gH).data;
    var N = gW * gH;
    var A = new Float32Array(N);
    var i;
    for (i = 0; i < N; i++) A[i] = sd[i * 4 + 3] / 255;

    /* 3. Density fields (scratch buffers are reused between recomputes). */
    var rE = Math.max(1, Math.round((0.012 * fs) / grain));
    var rH = Math.max(2, Math.round((ctrl.opts.scatter * fs) / grain));
    var scratch = ctrl.scratch;
    if (!scratch || scratch.n !== N) {
      scratch = ctrl.scratch = { n: N, a: new Float32Array(N), b: new Float32Array(N), e: new Float32Array(N) };
    }
    var E = blur3(A, gW, gH, rE, scratch.a, scratch.b);
    scratch.e.set(E);
    E = scratch.e;
    var Hf = blur3(A, gW, gH, rH, scratch.a, scratch.b);

    var rng = mulberry32(ctrl.opts.seed * 9973 + 12345);
    var C = valueNoise(gW, gH, 16, rng);
    var C2 = valueNoise(gW, gH, 5, rng);
    for (i = 0; i < N; i++) C[i] = C[i] * 0.62 + C2[i] * 0.38;
    var CE = valueNoise(gW, gH, 3.4, rng);

    return { gW: gW, gH: gH, A: A, E: E, Hf: Hf, C: C, CE: CE };
  }

  function render(ctrl) {
    if (ctrl.destroyed) return;
    var el = ctrl.el, o = ctrl.opts, canvas = ctrl.canvas, base = ctrl.base;

    var W = el.clientWidth, H = el.clientHeight;
    if (!W || !H) return;

    var dpr = Math.min(global.devicePixelRatio || 1, 2);
    var outW = Math.max(1, Math.round(W * dpr));
    var outH = Math.max(1, Math.round(H * dpr));
    if (canvas.width !== outW || canvas.height !== outH) {
      canvas.width = outW; canvas.height = outH;
    }
    var ctx = canvas.getContext('2d');

    var cs = getComputedStyle(el);
    var ink = (o.ink && colorToRgb(o.ink)) || ctrl.ink || [0, 0, 0];
    var text = base.textContent || '';
    if (!text.trim()) {
      ctx.clearRect(0, 0, outW, outH);
      ctrl.cache = null;
      return;
    }

    var fs = parseFloat(cs.fontSize) || 16;

    var grain = o.grain;
    var area = W * H;
    if (area / (grain * grain) > 1300000) grain = Math.sqrt(area / 1300000);

    // The expensive fields (mask, blurs, noise) only depend on layout, grain,
    // scatter and seed; colour, density, dust, clump, wind and drift just
    // restipple the cached fields.
    var sig = [
      W, H, dpr, fs, grain.toFixed(4), o.scatter, o.seed, text,
      cs.fontFamily, cs.fontWeight, cs.fontStyle, cs.letterSpacing, cs.lineHeight,
      cs.textAlign, cs.whiteSpace, cs.paddingLeft, cs.paddingRight, cs.paddingTop, cs.paddingBottom
    ].join('|');
    var fields = ctrl.cache;
    if (!fields || fields.sig !== sig) {
      fields = buildFields(ctrl, W, H, dpr, outW, outH, cs, text, fs, grain);
      fields.sig = sig;
      ctrl.cache = fields;
    }

    var gW = fields.gW, gH = fields.gH, A = fields.A, E = fields.E, Hf = fields.Hf, C = fields.C, CE = fields.CE;
    var rng = mulberry32(o.seed * 9973 + 12345 + 7);

    var wRad = (o.wind * Math.PI) / 180;
    var shiftX = Math.cos(wRad) * (o.drift * fs) / grain;
    var shiftY = Math.sin(wRad) * (o.drift * fs) / grain;

    /* 4. Stipple into an ImageData buffer at device resolution. */
    var buf = ctrl.buf;
    if (!buf || buf.w !== outW || buf.h !== outH) {
      var img = ctx.createImageData(outW, outH);
      buf = ctrl.buf = { w: outW, h: outH, img: img, u32: new Uint32Array(img.data.buffer) };
    }
    var data = buf.img.data;
    // Little-endian RGBA word with alpha 0: ink colour for every pixel at once.
    buf.u32.fill((ink[0] & 255) | ((ink[1] & 255) << 8) | ((ink[2] & 255) << 16));

    var cellDev = (W * dpr) / gW;
    var density = o.density, dust = o.dust, clump = o.clump;
    var maxX = gW - 1.001, maxY = gH - 1.001;

    for (var gy = 0; gy < gH; gy++) {
      // Halo sample row: bilinear lookup of the shifted cloud.
      var sf = gy - shiftY; if (sf < 0) sf = 0; else if (sf > maxY) sf = maxY;
      var sy0 = Math.floor(sf), sty = sf - sy0;
      var hrow0 = sy0 * gW, hrow1 = hrow0 + gW;
      var py0 = Math.round(gy * cellDev), py1 = Math.round((gy + 1) * cellDev);
      if (py1 <= py0) py1 = py0 + 1;
      if (py0 >= outH) continue;
      if (py1 > outH) py1 = outH;

      for (var gx = 0; gx < gW; gx++) {
        var idx = gy * gW + gx;
        var sfx = gx - shiftX; if (sfx < 0) sfx = 0; else if (sfx > maxX) sfx = maxX;
        var sx0 = Math.floor(sfx), stx = sfx - sx0;
        var ht = Hf[hrow0 + sx0] + (Hf[hrow0 + sx0 + 1] - Hf[hrow0 + sx0]) * stx;
        var hval = ht + ((Hf[hrow1 + sx0] + (Hf[hrow1 + sx0 + 1] - Hf[hrow1 + sx0]) * stx) - ht) * sty;

        var a0 = A[idx] * 0.8 + E[idx] * 0.2;
        var hd = hval > 1.2 ? 1.2 : hval;
        if (hd < 0) hd = 0;
        hd = Math.pow(hd, 1.75);
        var P = (1.5 * a0 - 0.2 + a0 * (CE[idx] - 0.5) * 0.8) * density;
        if (P < 0) P = 0;
        P += 2.6 * dust * hd * (0.65 + 0.7 * C[idx]) * (1 - 0.8 * a0);
        if (P <= 0.03) continue;
        P += (C[idx] - 0.5) * clump * 0.55 * Math.min(1, P / 0.25);
        if (P <= 0.02) continue;

        var px0 = Math.round(gx * cellDev), px1 = Math.round((gx + 1) * cellDev);
        if (px1 <= px0) px1 = px0 + 1;
        if (px0 >= outW) continue;
        if (px1 > outW) px1 = outW;

        if (P >= 1) {
          for (var sy = py0; sy < py1; sy++) {
            var o0 = (sy * outW + px0) * 4 + 3;
            for (var sx = px0; sx < px1; sx++, o0 += 4) data[o0] = 255;
          }
        } else {
          if (rng() > P) continue;
          var cw = px1 - px0, ch = py1 - py0;
          var rad = Math.max(0.55, (0.35 + 0.28 * Math.sqrt(P)) * Math.min(cw, ch));
          var cx = px0 + (0.25 + 0.5 * rng()) * cw;
          var cy = py0 + (0.25 + 0.5 * rng()) * ch;
          var bx0 = Math.max(0, Math.floor(cx - rad - 1)), bx1 = Math.min(outW - 1, Math.ceil(cx + rad + 1));
          var by0 = Math.max(0, Math.floor(cy - rad - 1)), by1 = Math.min(outH - 1, Math.ceil(cy + rad + 1));
          var alphaMax = Math.round(200 + 55 * Math.min(1, P * 1.5));
          for (var yy = by0; yy <= by1; yy++) {
            for (var xx = bx0; xx <= bx1; xx++) {
              var dx = xx + 0.5 - cx, dy = yy + 0.5 - cy;
              var cov = rad - Math.sqrt(dx * dx + dy * dy) + 0.5;
              if (cov <= 0) continue;
              if (cov > 1) cov = 1;
              var o = (yy * outW + xx) * 4 + 3;
              var v = (cov * alphaMax) | 0;
              if (v > data[o]) data[o] = v;
            }
          }
        }
      }
    }

    ctx.putImageData(buf.img, 0, 0);
  }

  function schedule(ctrl) {
    if (ctrl.raf || ctrl.destroyed) return;
    ctrl.raf = requestAnimationFrame(function () {
      ctrl.raf = 0;
      render(ctrl);
    });
  }

  /* ---------- controller ---------- */

  function create(el, options) {
    if (controllers.has(el)) {
      var existing = controllers.get(el);
      if (options) existing.update(options);
      return existing;
    }

    var ctrl = {
      el: el,
      opts: normalize(Object.assign({}, readData(el), options || {})),
      raf: 0,
      destroyed: false
    };

    // Ink colour comes from the element's own CSS before anything is wrapped.
    ctrl.ink = colorToRgb(getComputedStyle(el).color) || [0, 0, 0];

    var base = document.createElement('span');
    base.className = 'st__base';
    while (el.firstChild) base.appendChild(el.firstChild);
    el.appendChild(base);
    ctrl.base = base;

    var canvas = document.createElement('canvas');
    canvas.className = 'st__canvas';
    canvas.setAttribute('aria-hidden', 'true');
    el.appendChild(canvas);
    ctrl.canvas = canvas;

    ctrl._display = el.style.display;
    if (getComputedStyle(el).display === 'inline') el.style.display = 'inline-block';
    el.classList.add('st');

    ctrl.update = function (partial) {
      if (ctrl.destroyed) return ctrl;
      ctrl.opts = normalize(Object.assign({}, ctrl.opts, partial || {}));
      schedule(ctrl);
      return ctrl;
    };

    ctrl.setText = function (text) {
      if (ctrl.destroyed) return ctrl;
      ctrl.base.textContent = text;
      if (ctrl.raf) { cancelAnimationFrame(ctrl.raf); ctrl.raf = 0; }
      render(ctrl);
      return ctrl;
    };

    ctrl.refresh = function () {
      if (ctrl.destroyed) return ctrl;
      if (ctrl.raf) { cancelAnimationFrame(ctrl.raf); ctrl.raf = 0; }
      render(ctrl);
      return ctrl;
    };

    // Re-roll the grain: deterministic per seed, so the snippet stays copyable.
    ctrl.shake = function () {
      if (ctrl.destroyed) return ctrl;
      ctrl.opts.seed = (ctrl.opts.seed * 7919 + 104729) % 9973 + 1;
      if (ctrl.raf) { cancelAnimationFrame(ctrl.raf); ctrl.raf = 0; }
      render(ctrl);
      return ctrl;
    };

    ctrl.destroy = function () {
      if (ctrl.destroyed) return;
      ctrl.destroyed = true;
      if (ctrl.raf) cancelAnimationFrame(ctrl.raf);
      if (ctrl.ro) ctrl.ro.disconnect();
      if (ctrl._onResize) global.removeEventListener('resize', ctrl._onResize);
      if (ctrl._onFonts && document.fonts && document.fonts.removeEventListener) {
        document.fonts.removeEventListener('loadingdone', ctrl._onFonts);
      }
      canvas.remove();
      el.classList.remove('st');
      el.style.display = ctrl._display || '';
      while (base.firstChild) el.insertBefore(base.firstChild, base);
      base.remove();
      controllers.delete(el);
    };

    if (typeof ResizeObserver !== 'undefined') {
      ctrl.ro = new ResizeObserver(function () { schedule(ctrl); });
      ctrl.ro.observe(el);
    } else {
      ctrl._onResize = function () { schedule(ctrl); };
      global.addEventListener('resize', ctrl._onResize);
    }

    ctrl._onFonts = function () { schedule(ctrl); };

    controllers.set(el, ctrl);
    render(ctrl);

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { schedule(ctrl); });
      if (document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', ctrl._onFonts);
    }

    return ctrl;
  }

  function initAll(root) {
    var scope = root || document;
    var nodes = scope.querySelectorAll('[data-sand]');
    var list = [];
    for (var i = 0; i < nodes.length; i++) list.push(create(nodes[i]));
    return list;
  }

  function get(el) {
    return controllers.get(el) || null;
  }

  var api = {
    version: '1.0.0',
    defaults: DEFAULTS,
    create: create,
    get: get,
    initAll: initAll,
    refreshAll: function (root) {
      var scope = root || document;
      var nodes = scope.querySelectorAll('[data-sand]');
      for (var i = 0; i < nodes.length; i++) {
        var c = controllers.get(nodes[i]);
        if (c) c.refresh();
      }
    }
  };

  global.SandText = api;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { initAll(); });
  } else {
    initAll();
  }
})(window);
