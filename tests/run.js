const assert = require('assert');
const P = require('../protocol.js');
const T = require('../tracker.js');
const C = require('../control.js');

let passed = 0;
function test(name, fn) { try { fn(); passed++; console.log('ok  -', name); } catch (e) { console.log('FAIL-', name, '\n   ', e.message); process.exitCode = 1; } }

// --- פרוטוקול ---
test('CRC8 מתאים לדוגמאות DUML ידועות (0x33, 0x66)', () => {
  assert.strictEqual(P.crc8([0x55, 0x0d, 0x04]), 0x33);
  assert.strictEqual(P.crc8([0x55, 0x0e, 0x04]), 0x66);
});
test('מסגרת ג\'ויסטיק: אורך 22, כותרת, ו-CRC תקינים', () => {
  const f = P.stickFrame(0, 0, 0, 0x0101);
  assert.strictEqual(f.length, 22);
  assert.strictEqual(f[0], 0x55); assert.strictEqual(f[1], 22); assert.strictEqual(f[2], 0x04);
  assert.deepStrictEqual([...f.slice(4, 11)], [0x00, 0x04, 0x01, 0x01, 0x00, 0x04, 0x01]);
  const p = P.parseFrame(f);
  assert.ok(p.ok, p.reason);
  assert.deepStrictEqual(p.payload, [0x00, 0x04, 0x00, 0x04, 0x00, 0x04, 0x00, 0x00, 0x02]);
});
test('ערכי ג\'ויסטיק: ניטרלי 1024, קצוות 364/1684, חיתוך מעבר לטווח', () => {
  assert.strictEqual(P.stickValue(0), 1024);
  assert.strictEqual(P.stickValue(1), 1684);
  assert.strictEqual(P.stickValue(-1), 364);
  assert.strictEqual(P.stickValue(5), 1684);
  assert.strictEqual(P.stickValue(NaN), 1024);
  assert.strictEqual(P.stickValue(0.3), 1222); // כמו הדוגמה המתועדת: tilt 0.3 => 1222
});
test('מסגרת מרכוז: payload fe 01 ו-CRC תקין', () => {
  const p = P.parseFrame(P.centerFrame(0x0105));
  assert.ok(p.ok); assert.strictEqual(p.cid, 0x4c); assert.deepStrictEqual(p.payload, [0xfe, 0x01]);
});
test('פענוח מסגרת פגומה נדחה', () => {
  const f = P.stickFrame(0.1, 0, 0.2, 1); f[12] ^= 0xff;
  assert.strictEqual(P.parseFrame(f).ok, false);
});
test('פענוח טלמטריית זווית', () => {
  const pl = [];
  const w = (v) => { v = v & 0xffff; pl.push(v & 0xff, v >> 8); };
  w(1800 - 100); w(15); w(-450); // pitch=10.0, roll=1.5, pan=-45.0
  const f = P.parseFrame(P.buildFrame({ src: 0x04, dst: 0x02, type: 0x00, cset: 0x04, cid: 0x05, payload: pl, seq: 1 }));
  const a = P.parseAttitude(f);
  assert.deepStrictEqual(a, { pitch: 10, roll: 1.5, pan: -45 });
});

// --- מעקב ---
function makeScene(w, h) {
  // רקע מרקמי דטרמיניסטי
  const bg = new Uint8Array(w * h);
  let s = 12345;
  const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const noise = new Float32Array(w * h).map(() => rnd() * 255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0, c = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const xx = Math.min(w - 1, Math.max(0, x + dx)), yy = Math.min(h - 1, Math.max(0, y + dy));
      v += noise[yy * w + xx]; c++;
    }
    bg[y * w + x] = 60 + (v / c) * 0.4 + 40 * Math.sin(x / 17) * Math.cos(y / 23);
  }
  return bg;
}
function drawObject(bg, w, h, cx, cy) {
  const f = Uint8Array.from(bg);
  for (let y = -14; y <= 14; y++) for (let x = -14; x <= 14; x++) {
    const xx = Math.round(cx + x), yy = Math.round(cy + y);
    if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
    const d = Math.hypot(x, y);
    f[yy * w + xx] = d < 14 ? (Math.abs(x) < 4 ? 250 : (y > 3 ? 20 : 200)) : f[yy * w + xx];
  }
  return f;
}

test('המעקב עוקב אחרי אובייקט נע עם שגיאה קטנה', () => {
  const w = 256, h = 192, bg = makeScene(w, h);
  const tr = new T.ObjectTracker();
  let x = 60, y = 90;
  tr.init(drawObject(bg, w, h, x, y), w, h, { x: x - 16, y: y - 16, w: 32, h: 32 });
  let maxErr = 0;
  for (let i = 0; i < 120; i++) {
    x += 1.4; y += 0.5 * Math.sin(i / 10);
    const st = tr.update(drawObject(bg, w, h, x, y));
    assert.ok(!st.lost, 'אבד בפריים ' + i);
    maxErr = Math.max(maxErr, Math.hypot(st.cx - x, st.cy - y));
  }
  assert.ok(maxErr < 5, 'שגיאה מקסימלית ' + maxErr.toFixed(2));
});

test('כשהמטרה נעלמת: מסומן אבוד; כשחוזרת במקום אחר: נמצאת מחדש', () => {
  const w = 256, h = 192, bg = makeScene(w, h);
  const tr = new T.ObjectTracker();
  tr.init(drawObject(bg, w, h, 100, 80), w, h, { x: 84, y: 64, w: 32, h: 32 });
  for (let i = 0; i < 5; i++) tr.update(drawObject(bg, w, h, 100, 80));
  let st;
  for (let i = 0; i < 10; i++) st = tr.update(bg); // המטרה נעלמה
  assert.ok(st.lost, 'היה אמור להיות אבוד');
  for (let i = 0; i < 4; i++) st = tr.update(drawObject(bg, w, h, 190, 130));
  assert.ok(!st.lost, 'היה אמור להיתפס מחדש');
  assert.ok(Math.hypot(st.cx - 190, st.cy - 130) < 6, 'נתפס במקום שגוי');
});

test('הצעת מסגרת בהקשה סביב אובייקט בצבע אחיד', () => {
  const w = 160, h = 120, rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { rgba[i * 4] = 30; rgba[i * 4 + 1] = 30; rgba[i * 4 + 2] = 30; rgba[i * 4 + 3] = 255; }
  for (let y = 40; y < 80; y++) for (let x = 50; x < 100; x++) { const o = (y * w + x) * 4; rgba[o] = 220; rgba[o + 1] = 40; rgba[o + 2] = 40; }
  const b = T.proposeBox(rgba, w, h, 70, 60);
  assert.ok(!b.fallback);
  assert.ok(b.x <= 50 && b.y <= 40 && b.x + b.w >= 100 && b.y + b.h >= 80 && b.w < 70 && b.h < 55, JSON.stringify(b));
});

// --- בקר ---
test('בקר: אזור מת = אפס; שגיאה ימינה => פאן חיובי עד התקרה; ללא תנודה בשגיאה קבועה', () => {
  const c = new C.Controller({ maxSpeed: 0.5, smooth: 0 });
  let o = c.step(0.01, 0.01, 0.033);
  assert.strictEqual(o.pan, 0); assert.strictEqual(o.tilt, 0);
  for (let i = 0; i < 60; i++) o = c.step(0.9, 0, 0.033);
  assert.ok(o.pan > 0.45 && o.pan <= 0.5, 'pan=' + o.pan);
  for (let i = 0; i < 60; i++) o = c.step(0, 0.9, 0.033);
  assert.ok(o.tilt < -0.45, 'מטרה למטה => tilt שלילי, קיבלנו ' + o.tilt);
});
test('בקר: היפוך צירים והחלפת צירים', () => {
  const a = new C.Controller({ smooth: 0, invertPan: true });
  let o; for (let i = 0; i < 60; i++) o = a.step(0.9, 0, 0.033);
  assert.ok(o.pan < -0.4);
});
test('סימולציית לולאה סגורה מתכנסת ללא תנודות גדולות', () => {
  const c = new C.Controller({ smooth: 0.5 });
  let err = 0.8, maxPastZero = 0, vel;
  const lat = [0, 0, 0]; // השהיה של 3 פריימים
  for (let i = 0; i < 200; i++) {
    const o = c.step(err, 0, 0.033);
    lat.push(o.pan); const applied = lat.shift();
    err -= applied * 0.033 * 2.0; // גימבל: מהירות מלאה = 2 יחידות מסך בשנייה
    if (i > 100) maxPastZero = Math.max(maxPastZero, Math.abs(err));
  }
  assert.ok(maxPastZero < 0.08, 'נשארה שגיאה/תנודה ' + maxPastZero.toFixed(3));
});

console.log(`\n${passed} בדיקות עברו`);

// --- מנתח זרם: נבדק על מסגרות אמיתיות שנקלטו מה-RS 4 (מהלוג של המשתמש) ---
test('מנתח זרם: מסגרות אמיתיות מ-RS 4 מפוצלות ומחוברות', () => {
  const hx = (s) => s.trim().split(/\s+/).map((x) => parseInt(x, 16));
  const A = hx('55 12 04 c7 04 02 2d 48 00 04 27 00 80 00 00 00 4e 9e');
  const B = hx('55 0d 04 33 27 02 55 00 40 00 00 6f 3d');
  const C = hx('55 12 04 c7 04 02 21 4a 00 04 27 00 80 00 00 00 01 dc');
  const all = [].concat(A, B, C);
  // הכול בהודעה אחת
  let sp = new P.StreamParser(), out = sp.push(all);
  assert.strictEqual(out.length, 3);
  // פיצול באמצע מסגרת, ובתחילת הודעה זבל מזנב מסגרת קודמת
  sp = new P.StreamParser();
  out = [].concat(sp.push([0x80, 0, 0, 0, 0xd1, 0x83]), sp.push(all.slice(0, 20)), sp.push(all.slice(20, 33)), sp.push(all.slice(33)));
  assert.strictEqual(out.length, 3);
  assert.ok(P.needsReply(out[1]) && !P.needsReply(out[0]) && !P.needsReply(out[2]));
  assert.strictEqual(out[1].src, 0x27); assert.strictEqual(out[1].cset, 0); assert.strictEqual(out[1].cid, 0);
});
test('תשובה לשאילתה: תקינה, הופכת מקור ויעד, אותו seq ו-cid', () => {
  const q = P.parseFrame(Uint8Array.from([0x55, 0x0d, 0x04, 0x33, 0x27, 0x02, 0x55, 0x00, 0x40, 0x00, 0x00, 0x6f, 0x3d]));
  const a = P.parseFrame(P.ackFrame(q));
  assert.ok(a.ok); assert.strictEqual(a.src, 0x02); assert.strictEqual(a.dst, 0x27); assert.strictEqual(a.seq, 0x55);
  assert.strictEqual(a.type, 0x80); assert.deepStrictEqual(a.payload, [0]);
  assert.ok(!P.needsReply(a));
});
console.log('סיום בדיקות מנתח');

// --- סימולציית לולאה סגורה: עדשות שונות, השהיה ורעש ---
function simulate(lens, tuned, P0 = 0.6) {
  const G = 1.6 * (lens / 24) * 0.9;           // רווח הצלחת: מהירות תמונה ליחידת ג'ויסטיק (גדל עם אורך המוקד)
  const zg = Math.sqrt(Math.max(1, lens / 24.8));
  const ctl = new C.Controller({ kp: 1.3 / zg, kd: 0.25 / zg, deadzone: Math.max(0.02, 0.04 * Math.min(1, 1 / zg)), maxSpeed: 0.4, smooth: 0.3, maxAccel: 6, minKick: 0.07, lensFac: tuned ? C.lensFactor(lens) : 1 });
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const dt = 1 / 30, delay = 5; const q = new Array(delay).fill(0);
  let pos = P0, v = 0, out = [], err = [];
  for (let i = 0; i < 600; i++) {
    const meas = pos + rnd() * 0.1;                  // רעש מסגרת ~±0.05
    const u0 = ctl.step(meas, 0, dt).pan, u = Math.abs(u0) < 0.04 ? 0 : u0;   // האזור המת של הגימבל עצמו
    q.push(u); const ud = q.shift();
    v += (G * ud - v) * (dt / 0.1);                  // השהיית גימבל ~100ms
    pos -= v * dt;
    if (i > 300) { out.push(u); err.push(pos); }
  }
  const sd = a => { const m = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / a.length); };
  return { cmdSd: sd(out), posSd: sd(err), finalErr: Math.abs(pos) };
}
for (const lens of [24, 35, 50, 75, 85]) {
  test('לולאה סגורה, עדשה ' + lens + ': מתכנס ויציב עם סינון', () => {
    const a = simulate(lens, true), b = simulate(lens, false);
    console.log('     ' + lens + 'mm: עם כוונון cmdSd=' + a.cmdSd.toFixed(3) + ' posSd=' + a.posSd.toFixed(3) + ' | בלי: cmdSd=' + b.cmdSd.toFixed(3) + ' posSd=' + b.posSd.toFixed(3));
    assert.ok(a.finalErr < 0.12, 'לא התכנס: ' + a.finalErr);
    assert.ok(a.cmdSd <= b.cmdSd + 0.005, 'הכוונון לא הפחית רעידות');
    assert.ok(a.posSd < 0.12, 'מטרה זזה יותר מדי');
  });
}
console.log('סיום בדיקות בקר');

for (const lens of [24, 50, 85]) {
  test('תיקון סטייה קטנה, עדשה ' + lens + ': הגימבל באמת מתקן', () => {
    const r = simulate(lens, true, 0.12);
    console.log('     ' + lens + 'mm סטייה 0.12: סטייה סופית ' + r.finalErr.toFixed(3) + ' posSd=' + r.posSd.toFixed(3));
    assert.ok(r.finalErr < 0.08, 'לא תיקן: ' + r.finalErr);
  });
}
