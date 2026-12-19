/* זיהוי בני אדם אוטומטי, כולו על המכשיר וללא אינטרנט (MoveNet MultiPose + TensorFlow.js מקומיים). */
(function (root) {
  'use strict';

  /* מפענח את פלט המודל [1, 6, 56]: לכל אדם 17 נקודות (y,x,score) ואז ymin,xmin,ymax,xmax,score */
  function decode(data, n, stride, minScore) {
    var out = [];
    for (var i = 0; i < n; i++) {
      var o = i * stride, score = data[o + stride - 1];
      if (!(score >= minScore)) continue;
      var ymin = data[o + 51], xmin = data[o + 52], ymax = data[o + 53], xmax = data[o + 54];
      if (!(xmax > xmin && ymax > ymin)) continue;
      out.push({ x: Math.max(0, xmin), y: Math.max(0, ymin), w: Math.min(1, xmax) - Math.max(0, xmin), h: Math.min(1, ymax) - Math.max(0, ymin), score: score });
    }
    return out;
  }

  /* תיבה למעקב: מהראש עד הירכיים בערך (מובחנת יותר מכל הגוף, ומרכזה בחזה) */
  function trackBox(p, W, H) {
    var bw = p.w * W, bh = p.h * H;
    var w = bw * 0.8, h = bh * 0.6;
    return { x: p.x * W + (bw - w) / 2, y: p.y * H, w: w, h: h };
  }

  var loading = {};
  function loadScript(src) {
    if (!loading[src]) loading[src] = new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = function () { rej(new Error('לא נטען ' + src)); };
      document.head.appendChild(s);
    });
    return loading[src];
  }

  function PersonDetector(base) {
    this.base = base || '';
    this.model = null; this.W = 320; this.H = 192;
    this.cv = document.createElement('canvas'); this.cv.width = this.W; this.cv.height = this.H;
    this.ctx = this.cv.getContext('2d', { willReadFrequently: true });
    this.busy = false;
  }
  PersonDetector.prototype.load = async function () {
    var b = this.base;
    await loadScript(b + 'vendor/tf-core.min.js');
    await loadScript(b + 'vendor/tf-backend-cpu.min.js');
    await loadScript(b + 'vendor/tf-backend-webgl.min.js');
    await loadScript(b + 'vendor/tf-converter.min.js');
    await tf.ready();
    this.model = await tf.loadGraphModel(b + 'models/movenet-multipose.json');
    var z = tf.zeros([1, this.H, this.W, 3], 'int32'), o = await this.model.executeAsync(z);
    (Array.isArray(o) ? o : [o]).forEach(function (t) { t.dispose(); }); z.dispose();
    return tf.getBackend();
  };
  /* source: video/canvas/img; (sx,sy,sw,sh) אזור לחיתוך. מחזיר רשימת אנשים בקואורדינטות מנורמלות [0,1] */
  PersonDetector.prototype.detect = async function (source, sx, sy, sw, sh, minScore) {
    if (!this.model || this.busy) return null;
    this.busy = true;
    try {
      if (sw) this.ctx.drawImage(source, sx, sy, sw, sh, 0, 0, this.W, this.H); else this.ctx.drawImage(source, 0, 0, this.W, this.H);
      var inp = tf.tidy(function () { return tf.expandDims(tf.cast(tf.browser.fromPixels(this.cv), 'int32'), 0); }.bind(this));
      var out = await this.model.executeAsync(inp); inp.dispose();
      var t = Array.isArray(out) ? out[0] : out, data = await t.data(), shape = t.shape;
      (Array.isArray(out) ? out : [out]).forEach(function (x) { x.dispose(); });
      return decode(data, shape[1], shape[2], minScore || 0.3);
    } finally { this.busy = false; }
  };

  var api = { PersonDetector: PersonDetector, decode: decode, trackBox: trackBox };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.GimbalPerson = api;
})(typeof self !== 'undefined' ? self : globalThis);
