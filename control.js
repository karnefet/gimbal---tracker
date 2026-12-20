/* בקר PD חלק: משגיאת מיקום במסך לפקודות ג'ויסטיק (pan/tilt) בין -1 ל-1 */
(function (root) {
  'use strict';

  var DEFAULTS = {
    kp: 1.3,          // רגישות: כמה מהר מגיבים לשגיאה
    kd: 0.25,         // הרגעה: מונע תנודות
    deadzone: 0.04,   // אזור מת באמצע (חלק משגיאה מנורמלת)
    maxSpeed: 0.5,    // תקרת מהירות (0..1)
    smooth: 0.3,      // החלקת הפלט (0 = ללא, קרוב ל-1 = כבד)
    minKick: 0.07,    // מהירות מינימלית (חלק מהטווח המלא) כדי לעבור את האזור המת של הגימבל עצמו
    maxAccel: 6.0,    // מגבלת שינוי מהירות בשנייה
    lensFac: 1,       // 1 = עדשה רחבה; קטן מ-1 = עדשת טלה (סינון חזק ומהירות נמוכה יותר)
    invertPan: false, invertTilt: false, swapAxes: false,
    aimX: 0.5, aimY: 0.5
  };

  function Controller(cfg) {
    this.cfg = Object.assign({}, DEFAULTS, cfg || {});
    this.reset();
  }

  Controller.prototype.reset = function () {
    this.fx = null; this.fy = null; this.pan = 0; this.tilt = 0; this.pex = 0; this.pey = 0; this.dex = 0; this.dey = 0; this.hold = { x: false, y: false };
  };

  Controller.prototype.setConfig = function (cfg) { Object.assign(this.cfg, cfg); };

  /* ex, ey: שגיאה מנורמלת [-1,1], חיובי = המטרה מימין / למטה למרכז הכיוון. dt בשניות. */
  Controller.prototype.step = function (ex, ey, dt) {
    var c = this.cfg;
    dt = Math.max(0.005, Math.min(0.2, dt || 0.033));
    // סינון מדידה: בטלה מסננים חזק יותר כדי שרעידות של המסגרת לא יהפכו לתנועות גימבל
    var lf = Math.max(0.2, Math.min(1, c.lensFac || 1)), al = 0.35 + 0.65 * lf;
    if (this.fx === null) { this.fx = ex; this.fy = ey; } else { this.fx += al * (ex - this.fx); this.fy += al * (ey - this.fy); }
    ex = this.fx; ey = this.fy;
    this.dex = 0.6 * this.dex + 0.4 * ((ex - this.pex) / dt);
    this.dey = 0.6 * this.dey + 0.4 * ((ey - this.pey) / dt);
    this.pex = ex; this.pey = ey;

    var ce = Object.assign({}, c, { maxSpeed: c.maxSpeed * (0.4 + 0.6 * lf) });
    var ux = this._axis(ex, this.dex, 'x', ce), uy = this._axis(ey, this.dey, 'y', ce);
    var pan = ux, tilt = -uy; // מטרה למטה בתמונה => הטיה למטה (ערוץ tilt חיובי = למעלה)
    if (c.swapAxes) { var t = pan; pan = -tilt; tilt = -t; }
    if (c.invertPan) pan = -pan;
    if (c.invertTilt) tilt = -tilt;

    var maxStep = c.maxAccel * dt;
    var sm = Math.min(0.85, c.smooth + (1 - lf) * 0.25);
    this.pan = this._slew(this.pan, pan, maxStep, sm);
    this.tilt = this._slew(this.tilt, tilt, maxStep, sm);
    return { pan: this.pan, tilt: this.tilt };
  };

  Controller.prototype._axis = function (e, de, key, c) {
    var ae = Math.abs(e);
    // היסטרזיס: נכנסים לאזור המת ב-dz ויוצאים ממנו ב-1.5*dz
    var inside = this.hold[key] ? ae < c.deadzone * 1.5 : ae < c.deadzone;
    this.hold[key] = inside;
    if (inside) return 0;
    var u = c.kp * e + c.kd * de;
    var s = u < 0 ? -1 : 1, m = Math.min(1, Math.abs(u));
    var out = m * c.maxSpeed;
    if (m > 0 && c.minKick > 0) out = c.minKick + Math.max(0, c.maxSpeed - c.minKick) * m;   // דחיפה מוחלטת: עוקפת את האזור המת של הגימבל
    return s * Math.min(c.maxSpeed, out);
  };

  Controller.prototype._slew = function (cur, target, maxStep, smooth) {
    var t = cur * smooth + target * (1 - smooth);
    var d = t - cur;
    if (d > maxStep) d = maxStep; else if (d < -maxStep) d = -maxStep;
    return cur + d;
  };

  /* מקדם עדשה: 24 מ"מ ומטה = 1, 85 מ"מ בערך 0.41 */
  function lensFactor(lens) { return lens ? Math.max(0.3, Math.min(1, 35 / lens)) : 1; }
  var api = { Controller: Controller, DEFAULTS: DEFAULTS, lensFactor: lensFactor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.GimbalControl = api;
})(typeof self !== 'undefined' ? self : globalThis);
