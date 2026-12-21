/*!
 * tilt-shift-text.js — tilt-shift (progressive, directional) blur for HTML text.
 * Zero dependencies. MIT License.
 *
 * Usage:
 *   <link rel="stylesheet" href="tilt-shift-text.css">
 *   <script src="tilt-shift-text.js" defer></script>
 *   <h1 class="hero" data-tst data-tst-angle="13" data-tst-blur="0.06">reality</h1>
 */
(function (global) {
  'use strict';

  var DEFAULTS = {
    angle: 15,      // tilt of the in-focus band, degrees (descends to the right)
    blur: 0.062,    // max blur sigma, in em
    width: 0.1,     // half-thickness of the sharp band, in em
    falloff: 0.5,   // distance from the band edge to full blur, in em
    stretch: 1.25,  // anisotropy along the blur axis (>= 1)
    curve: 1.1,     // blur growth curve: 1 = linear, 2 = soft start
    focus: 56,      // where the sharp band sits along the blur axis, %
    layers: 12,     // number of blur steps
    ink: '',        // sharp text colour (default: the element's computed colour)
    halo: ''        // colour blurred layers drift toward (default: same as ink)
  };

  var controllers = new WeakMap();
  var probe = null;

  /* ---------- helpers ---------- */

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function smooth(t) {
    t = clamp(t, 0, 1);
    return t * t * (3 - 2 * t);
  }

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

  function mix(a, b, t) {
    return 'rgb(' +
      Math.round(a[0] + (b[0] - a[0]) * t) + ', ' +
      Math.round(a[1] + (b[1] - a[1]) * t) + ', ' +
      Math.round(a[2] + (b[2] - a[2]) * t) + ')';
  }

  /* ---------- options ---------- */

  function camel(key) {
    return 'tst' + key.charAt(0).toUpperCase() + key.slice(1);
  }

  function readData(el) {
    var d = el.dataset || {};
    var out = {};
    ['angle', 'blur', 'width', 'falloff', 'stretch', 'curve', 'focus', 'layers'].forEach(function (key) {
      var raw = d[camel(key)];
      if (raw !== undefined && raw !== '') {
        var n = parseFloat(raw);
        if (isFinite(n)) out[key] = n;
      }
    });
    if (d.tstInk) out.ink = d.tstInk;
    if (d.tstHalo) out.halo = d.tstHalo;
    return out;
  }

  function normalize(raw) {
    var o = {};
    o.angle = num(raw.angle, DEFAULTS.angle);
    o.blur = num(raw.blur, DEFAULTS.blur, 0, 2);
    o.width = num(raw.width, DEFAULTS.width, 0, 4);
    o.falloff = num(raw.falloff, DEFAULTS.falloff, 0.01, 8);
    o.stretch = num(raw.stretch, DEFAULTS.stretch, 1, 4);
    o.curve = num(raw.curve, DEFAULTS.curve, 0.3, 4);
    o.focus = num(raw.focus, DEFAULTS.focus, 0, 100);
    o.layers = Math.round(num(raw.layers, DEFAULTS.layers, 2, 24));
    o.ink = typeof raw.ink === 'string' ? raw.ink.trim() : '';
    o.halo = typeof raw.halo === 'string' ? raw.halo.trim() : '';
    return o;
  }

  /* ---------- mask ---------- */

  // Alpha mask for one blur step: transparent inside aIn, opaque beyond aOut,
  // linear fade in between, measured from the focus band (s0) along the blur axis.
  function buildMask(angle, L, s0, aIn, aOut, invert) {
    var ts = [0, 100];
    [s0 - aOut, s0 - aIn, s0 + aIn, s0 + aOut].forEach(function (s) {
      var t = 50 + (100 * s) / L;
      if (t > 0 && t < 100) ts.push(t);
    });
    ts.sort(function (a, b) { return a - b; });

    var stops = [];
    var prev = null;
    for (var i = 0; i < ts.length; i++) {
      var t = ts[i];
      if (prev !== null && Math.abs(t - prev) < 0.01) continue;
      prev = t;
      var d = Math.abs((t / 100 - 0.5) * L - s0);
      var alpha = d <= aIn ? 0 : d >= aOut ? 1 : (d - aIn) / (aOut - aIn);
      if (invert) alpha = 1 - alpha;
      stops.push('rgb(0 0 0 / ' + round(alpha, 3) + ') ' + round(t, 2) + '%');
    }
    return 'linear-gradient(' + round(angle, 3) + 'deg, ' + stops.join(', ') + ')';
  }

  /* ---------- rendering ---------- */

  function removeLayers(ctrl) {
    for (var i = 0; i < ctrl.layers.length; i++) ctrl.layers[i].remove();
    ctrl.layers = [];
  }

  function makeLayer(ctrl, color) {
    var layer = document.createElement('span');
    layer.className = 'tst__layer';
    layer.setAttribute('aria-hidden', 'true');

    var aniso = document.createElement('span');
    aniso.className = 'tst__aniso';

    var blur = document.createElement('span');
    blur.className = 'tst__blur';

    var scale = document.createElement('span');
    scale.className = 'tst__scale';
    scale.style.color = color;

    var clone = document.createElement('span');
    clone.className = 'tst__clone';
    var nodes = ctrl.base.childNodes;
    for (var i = 0; i < nodes.length; i++) clone.appendChild(nodes[i].cloneNode(true));

    scale.appendChild(clone);
    blur.appendChild(scale);
    aniso.appendChild(blur);
    layer.appendChild(aniso);
    return { layer: layer, aniso: aniso, blur: blur, scale: scale };
  }

  function render(ctrl) {
    if (ctrl.destroyed) return;
    var el = ctrl.el;
    var o = ctrl.opts;
    var base = ctrl.base;

    removeLayers(ctrl);
    ctrl.base.style.webkitMaskImage = '';
    ctrl.base.style.maskImage = '';

    var W = el.clientWidth;
    var H = el.clientHeight;
    if (!W || !H) return; // not laid out (display:none) — ResizeObserver will retry

    var cs = getComputedStyle(el);
    var fs = parseFloat(cs.fontSize) || 16;
    var ink = (o.ink && colorToRgb(o.ink)) || colorToRgb(getComputedStyle(base).color) || [0, 0, 0];
    var halo = (o.halo && colorToRgb(o.halo)) || ink;

    if (o.blur <= 0) return;

    var rad = (o.angle * Math.PI) / 180;
    var sin = Math.sin(rad);
    var cos = Math.cos(rad);
    // Length of a CSS linear-gradient line at this angle across the layer box.
    var L = Math.abs(W * sin) + Math.abs(H * cos);
    if (L < 1) return;

    var s0 = ((o.focus / 100) - 0.5) * L;
    var widthPx = o.width * fs;
    var falloffPx = o.falloff * fs;
    var step = falloffPx / o.layers;
    var blurPx = o.blur * fs;
    var k = o.stretch;
    var N = o.layers;

    // The real text stays fully opaque under the first blur step and is only
    // faded out one step later, where layer 1 already covers it — otherwise
    // the crossfade would leak the page background through the glyphs.
    var padL = parseFloat(cs.paddingLeft) || 0;
    var padT = parseFloat(cs.paddingTop) || 0;
    var Wb = base.clientWidth;
    var Hb = base.clientHeight;
    if (Wb > 0 && Hb > 0) {
      var cbx = W / 2 - padL + s0 * sin;
      var cby = H / 2 - padT - s0 * cos;
      var s0b = (cbx - Wb / 2) * sin - (cby - Hb / 2) * cos;
      var Lb = Math.abs(Wb * sin) + Math.abs(Hb * cos);
      if (Lb >= 1) {
        var baseMask = buildMask(o.angle, Lb, s0b, widthPx + step, widthPx + 2 * step, true);
        base.style.webkitMaskImage = baseMask;
        base.style.maskImage = baseMask;
      }
    }

    var frag = document.createDocumentFragment();
    for (var i = 1; i <= N; i++) {
      var t = i / N;
      var aIn = widthPx + step * (i - 1);
      var aOut = widthPx + step * i;
      var grow = Math.pow(t, o.curve);
      var r = blurPx * grow;
      var color = mix(ink, halo, smooth(Math.pow(t, 0.85)));

      var parts = makeLayer(ctrl, color);
      var mask = buildMask(o.angle, L, s0, aIn, aOut, false);
      parts.layer.style.webkitMaskImage = mask;
      parts.layer.style.maskImage = mask;
      parts.aniso.style.transform = 'scaleY(' + round(k, 5) + ') rotate(' + round(-o.angle, 3) + 'deg)';
      parts.blur.style.filter = 'blur(' + round(r, 3) + 'px)';
      parts.scale.style.transform = 'rotate(' + round(o.angle, 3) + 'deg) scaleY(' + round(1 / k, 5) + ')';

      frag.appendChild(parts.layer);
      ctrl.layers.push(parts.layer);
    }
    el.appendChild(frag);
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

    var base = null;

    var ctrl = {
      el: el,
      opts: normalize(Object.assign({}, readData(el), options || {})),
      layers: [],
      raf: 0,
      destroyed: false
    };

    // Wrap the real content so it keeps layout, selection and accessibility
    // while the layers above it draw the effect.
    base = document.createElement('span');
    base.className = 'tst__base';
    while (el.firstChild) base.appendChild(el.firstChild);
    el.appendChild(base);
    ctrl.base = base;

    ctrl._display = el.style.display;
    var display = getComputedStyle(el).display;
    if (display === 'inline') el.style.display = 'inline-block';
    el.classList.add('tst');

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

    ctrl.destroy = function () {
      if (ctrl.destroyed) return;
      ctrl.destroyed = true;
      if (ctrl.raf) cancelAnimationFrame(ctrl.raf);
      if (ctrl.ro) ctrl.ro.disconnect();
      if (ctrl._onResize) global.removeEventListener('resize', ctrl._onResize);
      if (ctrl._onFonts && document.fonts && document.fonts.removeEventListener) {
        document.fonts.removeEventListener('loadingdone', ctrl._onFonts);
      }
      removeLayers(ctrl);
      el.classList.remove('tst');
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
    var nodes = scope.querySelectorAll('[data-tst]');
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
      var nodes = scope.querySelectorAll('[data-tst]');
      for (var i = 0; i < nodes.length; i++) {
        var c = controllers.get(nodes[i]);
        if (c) c.refresh();
      }
    }
  };

  global.TiltShiftText = api;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { initAll(); });
  } else {
    initAll();
  }
})(window);
