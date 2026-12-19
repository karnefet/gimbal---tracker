/* מעקב אחרי אובייקט כלשהו (לא רק פנים), ללא מודלים וללא אינטרנט.
 * שיטה: התאמת תבנית (ZNCC) על תמונה מוקטנת, עם שינוי גודל, עדכון איטי של התבנית
 * וחיפוש מחדש כשהמטרה אבדה. */
(function (root) {
  'use strict';

  function toGray(rgba, n, out) {
    out = out || new Uint8Array(n);
    for (var i = 0, j = 0; i < n; i++, j += 4) out[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
    return out;
  }

  function downsample(src, w, h, f, out) {
    if (f === 1) return { data: src, w: w, h: h };
    var nw = Math.floor(w / f), nh = Math.floor(h / f), area = f * f;
    out = (out && out.length >= nw * nh) ? out : new Float32Array(nw * nh);
    for (var y = 0; y < nh; y++) {
      for (var x = 0; x < nw; x++) {
        var s = 0, base = (y * f) * w + x * f;
        for (var dy = 0; dy < f; dy++) { var r = base + dy * w; for (var dx = 0; dx < f; dx++) s += src[r + dx]; }
        out[y * nw + x] = s / area;
      }
    }
    return { data: out, w: nw, h: nh };
  }

  function resample(t, tw, th, nw, nh) {
    var o = new Float32Array(nw * nh);
    for (var y = 0; y < nh; y++) {
      var fy = (y + 0.5) * th / nh - 0.5, y0 = Math.max(0, Math.min(th - 1, Math.floor(fy))), y1 = Math.min(th - 1, y0 + 1), wy = fy - y0;
      if (wy < 0) wy = 0;
      for (var x = 0; x < nw; x++) {
        var fx = (x + 0.5) * tw / nw - 0.5, x0 = Math.max(0, Math.min(tw - 1, Math.floor(fx))), x1 = Math.min(tw - 1, x0 + 1), wx = fx - x0;
        if (wx < 0) wx = 0;
        o[y * nw + x] = (t[y0 * tw + x0] * (1 - wx) + t[y0 * tw + x1] * wx) * (1 - wy) + (t[y1 * tw + x0] * (1 - wx) + t[y1 * tw + x1] * wx) * wy;
      }
    }
    return o;
  }

  function zeroMean(t) {
    var s = 0, i;
    for (i = 0; i < t.length; i++) s += t[i];
    var m = s / t.length, q = 0;
    var o = new Float32Array(t.length);
    for (i = 0; i < t.length; i++) { o[i] = t[i] - m; q += o[i] * o[i]; }
    return { t: o, norm: Math.sqrt(q) };
  }

  /* ZNCC בחלון [x0..x1]x[y0..y1] של מיקומי פינה שמאלית-עליונה */
  function match(img, iw, ih, tpl, tw, th, x0, y0, x1, y1, step) {
    var best = -2, bx = x0, by = y0, z = zeroMean(tpl), T = z.t, N = tw * th;
    if (z.norm < 1e-3) return { score: -1, x: bx, y: by };
    x0 = Math.max(0, x0); y0 = Math.max(0, y0);
    x1 = Math.min(iw - tw, x1); y1 = Math.min(ih - th, y1);
    for (var y = y0; y <= y1; y += step) {
      for (var x = x0; x <= x1; x += step) {
        var sI = 0, sII = 0, sIT = 0;
        for (var j = 0; j < th; j++) {
          var ro = (y + j) * iw + x, to = j * tw;
          for (var i = 0; i < tw; i++) { var v = img[ro + i]; sI += v; sII += v * v; sIT += v * T[to + i]; }
        }
        var varI = sII - sI * sI / N;
        if (varI < 1e-3) continue;
        var s = sIT / (Math.sqrt(varI) * z.norm);
        if (s > best) { best = s; bx = x; by = y; }
      }
    }
    return { score: best, x: bx, y: by };
  }

  function ObjectTracker(opts) {
    opts = opts || {};
    this.maxTpl = opts.maxTpl || 24;
    this.lostScore = opts.lostScore || 0.6;
    this.reacqScore = opts.reacqScore || 0.72;
    this.alpha = opts.alpha || 0.06;
    this.active = false;
  }

  /* box: {x,y,w,h} בקואורדינטות של תמונת הניתוח; gray: Uint8Array */
  ObjectTracker.prototype.init = function (gray, w, h, box) {
    var f = Math.max(1, Math.ceil(Math.max(box.w, box.h) / this.maxTpl));
    this.f = f; this.W = w; this.H = h;
    var ds = downsample(gray, w, h, f);
    var tw = Math.max(6, Math.round(box.w / f)), th = Math.max(6, Math.round(box.h / f));
    tw = Math.min(tw, ds.w - 2); th = Math.min(th, ds.h - 2);
    var px = Math.max(0, Math.min(ds.w - tw, Math.round(box.x / f))), py = Math.max(0, Math.min(ds.h - th, Math.round(box.y / f)));
    var t = new Float32Array(tw * th);
    for (var j = 0; j < th; j++) for (var i = 0; i < tw; i++) t[j * tw + i] = ds.data[(py + j) * ds.w + px + i];
    this.tpl = t; this.tw = tw; this.th = th;
    this.cx = px + tw / 2; this.cy = py + th / 2; // במרחב המוקטן
    this.vx = 0; this.vy = 0; this.miss = 0; this.lost = false; this.score = 1; this.healthy = 1; this.active = true;
    this._ds = null;
    return this.state();
  };

  ObjectTracker.prototype.state = function () {
    var f = this.f;
    return { x: (this.cx - this.tw / 2) * f, y: (this.cy - this.th / 2) * f, w: this.tw * f, h: this.th * f,
      cx: this.cx * f, cy: this.cy * f, score: this.score, lost: this.lost, vx: this.vx * f, vy: this.vy * f };
  };

  ObjectTracker.prototype.update = function (gray) {
    if (!this.active) return null;
    var ds = downsample(gray, this.W, this.H, this.f, this._ds && this._ds.data instanceof Float32Array ? this._ds.data : null);
    this._ds = ds;
    var tw = this.tw, th = this.th, res;
    var pcx = this.cx + this.vx, pcy = this.cy + this.vy;

    if (this.lost) {
      res = match(ds.data, ds.w, ds.h, this.tpl, tw, th, 0, 0, ds.w, ds.h, 2);
      if (res.score >= this.reacqScore) {
        this.lost = false; this.miss = 0; this.score = res.score;
        this.cx = res.x + tw / 2; this.cy = res.y + th / 2; this.vx = 0; this.vy = 0;
      } else { this.score = res.score; }
      return this.state();
    }

    var r = Math.round(Math.max(10, 0.6 * Math.max(tw, th)) + Math.hypot(this.vx, this.vy) * 2 + Math.min(this.miss, 3) * 4);
    var x0 = Math.round(pcx - tw / 2 - r), y0 = Math.round(pcy - th / 2 - r), x1 = Math.round(pcx - tw / 2 + r), y1 = Math.round(pcy - th / 2 + r);
    res = match(ds.data, ds.w, ds.h, this.tpl, tw, th, x0, y0, x1, y1, 1);

    // גודל: בודקים שתי גרסאות מוקטנת/מוגדלת של התבנית
    var bestScale = 1;
    var sc = [0.93, 1.07];
    for (var k = 0; k < sc.length; k++) {
      var ntw = Math.round(tw * sc[k]), nth = Math.round(th * sc[k]);
      if (ntw < 6 || nth < 6 || ntw > ds.w - 2 || nth > ds.h - 2 || (ntw === tw && nth === th)) continue;
      var t2 = resample(this.tpl, tw, th, ntw, nth);
      var r2 = match(ds.data, ds.w, ds.h, t2, ntw, nth, Math.round(res.x + tw / 2 - ntw / 2) - 3, Math.round(res.y + th / 2 - nth / 2) - 3,
        Math.round(res.x + tw / 2 - ntw / 2) + 3, Math.round(res.y + th / 2 - nth / 2) + 3, 1);
      if (r2.score > res.score + 0.03) { res = r2; res.w = ntw; res.h = nth; res.tpl = t2; bestScale = sc[k]; }
    }
    if (bestScale !== 1) { this.tpl = res.tpl; this.tw = res.w; this.th = res.h; tw = this.tw; th = this.th; }

    this.score = res.score;
    var weak = res.score < Math.max(this.lostScore, 0.78 * this.healthy);
    if (weak) {
      this.miss++;
      this.vx *= 0.8; this.vy *= 0.8;
      if (this.miss >= 6) this.lost = true;
      return this.state();
    }
    this.miss = 0;
    if (res.score > 0.8) this.healthy = Math.max(0.7, 0.95 * this.healthy + 0.05 * res.score);
    var ncx = res.x + tw / 2, ncy = res.y + th / 2;
    this.vx = 0.6 * this.vx + 0.4 * (ncx - this.cx);
    this.vy = 0.6 * this.vy + 0.4 * (ncy - this.cy);
    this.cx = ncx; this.cy = ncy;

    // עדכון איטי של התבנית רק כשיש ביטחון גבוה
    if (res.score > 0.82) {
      var a = this.alpha, t = this.tpl;
      for (var j = 0; j < th; j++) for (var i = 0; i < tw; i++) t[j * tw + i] = (1 - a) * t[j * tw + i] + a * ds.data[(res.y + j) * ds.w + res.x + i];
    }
    return this.state();
  };

  /* הצעת מסגרת לפי הקשה: גדילת אזור לפי דמיון צבע (ללא מודל). rgba של תמונת הניתוח. */
  function proposeBox(rgba, w, h, px, py, tol) {
    tol = tol || 38;
    px = Math.max(0, Math.min(w - 1, Math.round(px))); py = Math.max(0, Math.min(h - 1, Math.round(py)));
    var sr = 0, sg = 0, sb = 0, n = 0, dx, dy;
    for (dy = -2; dy <= 2; dy++) for (dx = -2; dx <= 2; dx++) {
      var xx = px + dx, yy = py + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      var o = (yy * w + xx) * 4; sr += rgba[o]; sg += rgba[o + 1]; sb += rgba[o + 2]; n++;
    }
    var mr = sr / n, mg = sg / n, mb = sb / n;
    var seen = new Uint8Array(w * h), q = new Int32Array(w * h), qh = 0, qt = 0;
    var minX = px, maxX = px, minY = py, maxY = py, area = 0, maxArea = w * h * 0.3, tol2 = tol * tol;
    q[qt++] = py * w + px; seen[py * w + px] = 1;
    while (qh < qt && area < maxArea) {
      var idx = q[qh++], x = idx % w, y = (idx / w) | 0;
      area++;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      var nb = [idx - 1, idx + 1, idx - w, idx + w];
      for (var k = 0; k < 4; k++) {
        var ni = nb[k];
        if (ni < 0 || ni >= w * h) continue;
        var nx = ni % w;
        if ((k === 0 && nx === w - 1) || (k === 1 && nx === 0)) continue;
        if (seen[ni]) continue;
        var o2 = ni * 4, d0 = rgba[o2] - mr, d1 = rgba[o2 + 1] - mg, d2 = rgba[o2 + 2] - mb;
        if (d0 * d0 + d1 * d1 + d2 * d2 <= tol2) { seen[ni] = 1; q[qt++] = ni; }
      }
    }
    var bw = maxX - minX + 1, bh = maxY - minY + 1;
    var tooSmall = bw < 14 || bh < 14, tooBig = bw > w * 0.7 || bh > h * 0.7 || area >= maxArea;
    if (tooSmall || tooBig) { var s = Math.round(Math.min(w, h) * 0.22); return { x: px - s / 2, y: py - s / 2, w: s, h: s, fallback: true }; }
    var padX = bw * 0.1, padY = bh * 0.1;
    return { x: minX - padX, y: minY - padY, w: bw + 2 * padX, h: bh + 2 * padY, fallback: false };
  }

  var api = { ObjectTracker: ObjectTracker, toGray: toGray, proposeBox: proposeBox };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.GimbalTracker = api;
})(typeof self !== 'undefined' ? self : globalThis);
