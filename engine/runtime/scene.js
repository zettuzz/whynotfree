/* WhynotFree scene runtime - loaded into every scene with <script src="./lib/runtime/scene.js"></script>
 *
 * A scene calls:  VideoScene.define({ duration: 8, fps: 30, width: 1080, height: 1920, render(t) { ... } })
 *   - render(t) draws the WHOLE frame at second t (deterministic, independent of the previous frame).
 *   - It may be called many times, in any order (backwards seek, jumps).
 *
 * The runtime exposes:
 *   window.__scene = { duration, fps, width, height, seek(t) -> Promise, ready -> Promise }
 *   window.__timelines.main = GSAP timeline (paused) so HyperFrames can seek through the same render function.
 */
(function () {
  'use strict';
  var readyResolve;
  var ready = new Promise(function (r) { readyResolve = r; });
  window.__timelines = window.__timelines || {};

  // No requestAnimationFrame (HyperFrames forbids it because it runs on the real clock).
  function nextFrame() { return Promise.resolve(); }

  function define(opts) {
    if (!opts || typeof opts.render !== 'function') throw new Error('VideoScene.define needs render(t)');
    var duration = Number(opts.duration) || 8;
    var fps = Number(opts.fps) || 30;
    var width = Number(opts.width) || 1080;
    var height = Number(opts.height) || 1920;
    var root = document.getElementById('root') || document.body.firstElementChild;
    if (root) {
      root.setAttribute('data-composition-id', 'main');
      root.setAttribute('data-start', '0');
      root.setAttribute('data-duration', String(duration));
      root.setAttribute('data-width', String(width));
      root.setAttribute('data-height', String(height));
      root.setAttribute('data-fps', String(fps));
    }
    var last = 0;
    var setupDone = false;
    function draw(t) {
      t = Math.max(0, Math.min(duration, Number(t) || 0));
      last = t;
      if (!setupDone) return;
      opts.render(t);
    }
    // setup runs SYNCHRONOUSLY inside define so the first seek already has a complete DOM.
    var setupResult = null;
    try { setupResult = opts.setup ? opts.setup() : null; } catch (e) { console.error('[scene] setup error', e); }
    if (setupResult && typeof setupResult.then === 'function') {
      setupResult.then(function () { setupDone = true; draw(last); });
    } else {
      setupDone = true;
    }

    // HyperFrames bridge: a paused GSAP timeline, with one proxy tween calling render(t).
    if (window.gsap) {
      var proxy = { t: 0 };
      var tl = window.gsap.timeline({ paused: true });
      tl.to(proxy, { t: duration, duration: duration, ease: 'none', onUpdate: function () { draw(proxy.t); } }, 0);
      window.__timelines.main = tl;
    }

    Promise.all([fontsReady(), setupResult])
      .then(function () { setupDone = true; draw(last); readyResolve(true); })
      .catch(function (e) { console.error('[scene] setup error', e); readyResolve(false); });
    draw(0);

    window.__scene = {
      duration: duration, fps: fps, width: width, height: height, ready: ready,
      seek: function (t) { draw(t); return nextFrame(); },
      get time() { return last; },
    };
    return window.__scene;
  }

  // ---- deterministic helpers for scenes ----
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function prog(t, start, dur) { return clamp((t - start) / dur, 0, 1); }
  function lerp(a, b, k) { return a + (b - a) * k; }
  var ease = {
    linear: function (k) { return k; },
    outCubic: function (k) { return 1 - Math.pow(1 - k, 3); },
    inCubic: function (k) { return k * k * k; },
    inOutCubic: function (k) { return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; },
    outBack: function (k) { var c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2); },
    outExpo: function (k) { return k === 1 ? 1 : 1 - Math.pow(2, -10 * k); },
  };
  function fmtNum(n, sep) {
    sep = sep == null ? '.' : sep;
    var s = String(Math.round(Math.abs(n)));
    var out = s.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
    return (n < 0 ? '-' : '') + out;
  }

  // ---- font ----
  var VI_SAMPLE = 'ẮẰẲẴẶ ẤẦẨẪẬ ĐƯƠ Ữ Ỷ Ệ Ọ đươ ệọ 0123456789';
  /** Waits until the fonts are loaded. specs: array of CSS font strings ("800 120px 'Barlow Condensed'"); empty = every font
   *  used by the text elements on the page. Call BEFORE drawing text onto a canvas/WebGL. */
  function fontsReady(specs) {
    if (!document.fonts) return Promise.resolve();
    if (!specs) {
      var seen = {};
      specs = [];
      textElements().forEach(function (el) {
        var cs = getComputedStyle(el);
        var k = cs.fontStyle + ' ' + cs.fontWeight + ' 40px ' + cs.fontFamily;
        if (!seen[k]) { seen[k] = 1; specs.push(k); }
      });
    }
    return Promise.all(specs.map(function (s) { return document.fonts.load(s, VI_SAMPLE).catch(function () {}); }))
      .then(function () { return document.fonts.ready; });
  }
  function textElements() {
    var out = [];
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    var n;
    while ((n = walker.nextNode())) {
      if (!n.nodeValue || !n.nodeValue.trim()) continue;
      var el = n.parentElement;
      if (!el || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(el.tagName)) continue;
      if (out.indexOf(el) < 0) out.push(el);
    }
    return out;
  }
  function firstFamily(ff) { return String(ff).split(',')[0].trim().replace(/^["']|["']$/g, ''); }
  var GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-sans-serif|ui-serif|ui-monospace|emoji|math)$/i;
  /** Reports text currently rendered with a system font / missing glyphs. The engine calls this after a seek. */
  function fontReport() {
    var faces = {};
    document.fonts.forEach(function (f) {
      var fam = f.family.replace(/^["']|["']$/g, '');
      (faces[fam] = faces[fam] || []).push({ weight: f.weight, style: f.style });
    });
    var ctx = document.createElement('canvas').getContext('2d');
    var issues = [];
    textElements().forEach(function (el) {
      var cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return;
      var text = Array.prototype.filter.call(el.childNodes, function (c) { return c.nodeType === 3; })
        .map(function (c) { return c.nodeValue; }).join('').replace(/\s+/g, ' ').trim();
      if (!text) return;
      var fam = firstFamily(cs.fontFamily);
      var base = cs.fontStyle + ' ' + cs.fontWeight + ' 100px ';
      // Real font size on the frame (the short edge is always 1080, including any transform scale): < 28px is hard to read on a phone.
      var fs = parseFloat(cs.fontSize) || 0;
      var r = el.getBoundingClientRect();
      var k = el.offsetHeight ? r.height / el.offsetHeight : 1;
      var eff = fs * (k > 0 && isFinite(k) ? k : 1);
      if (eff > 0 && eff < 28 && r.width > 0 && r.bottom > 0 && r.top < (window.innerHeight || 1920)) {
        issues.push({ kind: 'FONT_SMALL', text: text.slice(0, 40), font: fam, weight: cs.fontWeight, why: 'font size ~' + Math.round(eff) + 'px < 28px, hard to read on a phone' });
      }
      if (text.indexOf('₫') >= 0) {
        issues.push({ kind: 'FONT_DONG', text: text.slice(0, 40), font: fam, weight: cs.fontWeight, why: 'many fonts draw the "₫" symbol wrong or misaligned — write "đ" or "VNĐ"' });
      }
      if (GENERIC.test(fam) || !faces[fam]) {
        issues.push({ kind: 'FONT_OUTSIDE', text: text.slice(0, 40), font: fam, weight: cs.fontWeight });
        return;
      }
      if (!document.fonts.check(base + '"' + fam + '"', text)) {
        issues.push({ kind: 'FONT_FALLBACK', text: text.slice(0, 40), font: fam, weight: cs.fontWeight, why: 'not loaded / missing glyphs' });
        return;
      }
      // Missing glyphs: measure twice with 2 different fallbacks; text with all glyphs present has the same width both times.
      ctx.font = base + '"' + fam + '", monospace'; var a = ctx.measureText(text).width;
      ctx.font = base + '"' + fam + '", serif'; var b = ctx.measureText(text).width;
      if (Math.abs(a - b) > 0.5) {
        var bad = Array.from(new Set(Array.from(text))).filter(function (ch) {
          ctx.font = base + '"' + fam + '", monospace'; var x = ctx.measureText(ch).width;
          ctx.font = base + '"' + fam + '", serif'; return Math.abs(x - ctx.measureText(ch).width) > 0.5;
        }).join('');
        issues.push({ kind: 'FONT_FALLBACK', text: text.slice(0, 40), font: fam, weight: cs.fontWeight, why: 'missing glyphs: ' + bad });
      }
      var w = Number(cs.fontWeight);
      var ok = faces[fam].some(function (f) { return Math.abs(Number(f.weight) - w) <= 100; });
      if (!ok) issues.push({ kind: 'FONT_WEIGHT', text: text.slice(0, 40), font: fam, weight: cs.fontWeight, why: 'this weight does not exist, the browser fakes bold/thin itself' });
    });
    return issues;
  }
  window.__fontReport = fontReport;

  window.VideoScene = { define: define, rng: mulberry32, fontsReady: fontsReady, clamp: clamp, prog: prog, lerp: lerp, ease: ease, fmtNum: fmtNum, ready: ready };
})();
