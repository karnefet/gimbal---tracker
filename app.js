/* אפליקציית מעקב גימבל - ממשק, מצלמה, Bluetooth. */
(function () {
  'use strict';
  var P = DJIProtocol, GT = GimbalTracker, GC = GimbalControl;
  var $ = function (id) { return document.getElementById(id); };

  /* ---------- הגדרות ---------- */
  var SLIDERS = [
    { k: 'kp', t: 'רגישות', d: 'כמה חזק הגימבל מגיב לסטייה', min: 0.3, max: 3, step: 0.05 , s10: true },
    { k: 'kd', t: 'הרגעה', d: 'מונע תנודות כשמגדילים את הרגישות', min: 0, max: 1, step: 0.05 , s10: true },
    { k: 'deadzone', t: 'אזור מת באמצע', d: 'בתוך האזור הזה הגימבל לא זז', min: 0, max: 0.15, step: 0.01 , s10: true },
    { k: 'maxSpeed', t: 'מהירות מקסימלית', d: 'תקרה לבטיחות. התחל נמוך', min: 0.1, max: 1, step: 0.05 , s10: true },
    { k: 'smooth', t: 'חלקות', d: 'גבוה = תנועה רכה יותר אך איטית להגיב', min: 0, max: 0.9, step: 0.05 , s10: true },
    { k: 'minKick', t: 'דחיפה מינימלית', d: 'עוקף את האזור המת של הגימבל. הגדל אם הוא לא זז בשגיאות קטנות', min: 0, max: 0.2, step: 0.01 , s10: true },
    { k: 'boxScale', t: 'גודל מסגרת בהקשה', d: 'כמה גדולה המסגרת כשמקישים על אובייקט. קטן = נועל על פרט מובחן', min: 0.3, max: 1.2, s10: true },
    { k: 'phoneFov', t: 'שדה ראייה אופקי של הטלפון (מעלות)', d: 'בערך 70 במצלמה הראשית. קובע את גודל מסגרת הסוני בתצוגה', min: 50, max: 110, step: 1 },
    { k: 'aimX', t: 'מיקום המטרה בפריים הסוני (אופקי)', d: '0.5 = אמצע, 0.33 = שליש שמאלי, 0.67 = שליש ימני', min: 0.1, max: 0.9, step: 0.01 },
    { k: 'aimY', t: 'מיקום המטרה בפריים הסוני (אנכי)', d: '0.5 = אמצע, 0.4 = קצת גבוה יותר בפריים', min: 0.1, max: 0.9, step: 0.01 },
    { k: 'offX', t: 'כיול מסגרת הסוני: הזזה אופקית', d: 'אם המסגרת הכחולה לא מתאימה למה שהסוני רואה', min: -0.25, max: 0.25, step: 0.01 },
    { k: 'offY', t: 'כיול מסגרת הסוני: הזזה אנכית', d: 'כנ"ל, למעלה ולמטה', min: -0.25, max: 0.25, step: 0.01 }
  ];
  var SAFE_DEFAULTS = Object.assign({}, GC.DEFAULTS, { maxSpeed: 0.4, autoReconnect: true, answerQueries: true, lens: 0, phoneFov: 72, autoZoom: true, boxScale: 0.6, aimX: 0.5, aimY: 0.5, offX: 0, offY: 0 });
  var settings = Object.assign({}, SAFE_DEFAULTS);
  try { var saved = JSON.parse(localStorage.getItem('gt-settings') || '{}'); if ((saved.ver || 0) < 2) { delete saved.minKick; delete saved.kp; delete saved.kd; delete saved.maxSpeed; delete saved.smooth; delete saved.deadzone; } Object.assign(settings, saved); settings.ver = 2; } catch (e) {}
  function saveSettings() { try { localStorage.setItem('gt-settings', JSON.stringify(settings)); } catch (e) {} }
  var ctrl = new GC.Controller(settings);
  var LENSES = [24, 35, 50, 75, 85];
  /* החלק מרוחב תמונת הטלפון ש"הסוני" רואה (פרימה על פול-פריים, רוחב סנסור 36 מ"מ) */
  /* נקודת הכיוון בקואורדינטות מנורמלות של תמונת הטלפון: מרכז מסגרת הסוני + מיקום המטרה בתוכה */
  var zoom = { hw: 1, dig: 1 };
  function zTotal() { return zoom.hw * zoom.dig; }
  function clamp01(v) { return Math.max(0.1, Math.min(0.9, v)); }
  function aimPoint(frac, ratio) {
    var cx = clamp01(0.5 + settings.offX * zTotal()), cy = clamp01(0.5 + settings.offY * zTotal());
    return { cx: cx, cy: cy, x: cx + (settings.aimX - 0.5) * frac, y: cy + (settings.aimY - 0.5) * frac * (9 / 16) * ratio };
  }
  /* שדה הראייה של הסוני כחלק מרוחב תמונת הטלפון בלי זום */
  var camId = (settings.camId !== undefined) ? settings.camId : (window.Native ? 'native-usb' : '');
  function extCam() { return !!camId; }
  function phoneFrac0() { return settings.lens ? (18 / settings.lens) / Math.tan(settings.phoneFov * Math.PI / 360) : 1; }
  function lensFrac0() {
    if (extCam() || !settings.lens) return 1;
    return (18 / settings.lens) / Math.tan(settings.phoneFov * Math.PI / 360);
  }
  /* אותו חלק, אחרי הזום שהוחל (בזום מתאים הוא קרוב ל-1: הטלפון רואה כמו הסוני) */
  function lensFrac() { return lensFrac0() * zTotal(); }

  /* ---------- לוג ---------- */
  var logLines = [];
  function log(msg) {
    var t = new Date(), s = ('0' + t.getMinutes()).slice(-2) + ':' + ('0' + t.getSeconds()).slice(-2) + '.' + ('00' + t.getMilliseconds()).slice(-3);
    logLines.push(s + '  ' + msg);
    if (logLines.length > 300) logLines.shift();
    var el = $('log'); el.textContent = logLines.join('\n'); el.scrollTop = el.scrollHeight;
  }

  window.__gtlog = log;
  /* ---------- חיבור לגימבל ---------- */
  var link = {
    dev: null, chr: null, notif: null, connected: false, chunk: false, parser: new P.StreamParser(),
    cmd: { tilt: 0, roll: 0, pan: 0, active: false, ts: 0 }, wasActive: false, busy: false, sentCount: 0, lastLogT: 0,
    connectedAt: 0, manualDisc: false, wasArmed: false, discAt: 0, reconnecting: false, acks: 0, queries: 0,
    chip: function () {
      var c = $('chipGim');
      c.textContent = link.connected ? 'גימבל: מחובר' : (link.reconnecting ? 'גימבל: מתחבר מחדש...' : 'גימבל: לא מחובר');
      c.className = 'chip' + (link.connected ? ' ok' : (link.reconnecting ? ' warn' : ''));
    },
    /* פותח חיבור GATT למכשיר שכבר נבחר, ומנוי להודעות */
    open: async function () {
      var server = await link.dev.gatt.connect();
      var svc = await server.getPrimaryService(P.UUID.service);
      link.chr = await svc.getCharacteristic(P.UUID.write);
      link.notif = await svc.getCharacteristic(P.UUID.notify);
      link.parser = new P.StreamParser();
      link.notif.addEventListener('characteristicvaluechanged', link.onNotify);
      await link.notif.startNotifications();
      link.connected = true; link.connectedAt = performance.now(); link.reconnecting = false; link.acks = 0; link.queries = 0; link.chip();
    },
    connect: async function () {
      if (!navigator.bluetooth) { log('Web Bluetooth לא זמין. יש להשתמש ב-Chrome באנדרואיד, מכתובת https.'); return; }
      try {
        log('מחפש מכשירים...');
        link.dev = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: [P.UUID.service] });
        if (!link.dev._gtBound) { link.dev._gtBound = true; link.dev.addEventListener('gattserverdisconnected', link.onDisconnected); }
        link.manualDisc = false;
        log('מתחבר אל ' + (link.dev.name || 'מכשיר ללא שם') + '...');
        await link.open();
        log('מחובר. אפשר להריץ בדיקות תנועה.');
      } catch (e) {
        link.connected = false; link.chip(); log('שגיאת חיבור: ' + (e && e.message ? e.message : e));
      }
    },
    onDisconnected: function () {
      var was = link.connected, secs = ((performance.now() - link.connectedAt) / 1000).toFixed(0);
      link.connected = false; link.discAt = performance.now();
      if (!was) { link.chip(); return; }
      log('החיבור לגימבל נותק אחרי ' + secs + ' שניות (שאלות מהגימבל: ' + link.queries + ', תשובות שנשלחו: ' + link.acks + ')');
      link.wasArmed = armed; setArm(false); link.stop();
      if (!link.manualDisc && settings.autoReconnect) link.reconnect(); else link.chip();
    },
    reconnect: async function () {
      if (link.reconnecting || !link.dev) return;
      link.reconnecting = true; link.chip();
      var waits = [1, 1, 2, 3, 5, 8, 8, 8];
      for (var i = 0; i < waits.length && link.reconnecting && !link.manualDisc; i++) {
        await new Promise(function (r) { setTimeout(r, waits[i] * 1000); });
        if (link.manualDisc) break;
        try {
          log('מתחבר מחדש (ניסיון ' + (i + 1) + ')...');
          await link.open();
          log('חזר החיבור לגימבל.');
          if (link.wasArmed && performance.now() - link.discAt < 40000) { setArm(true); log('חוזר לשלוח פקודות.'); }
          return;
        } catch (e) { log('ניסיון נכשל: ' + (e && e.message ? e.message : e)); }
      }
      link.reconnecting = false; link.chip(); log('לא הצלחתי להתחבר מחדש. לחץ "חבר גימבל".');
    },
    disconnect: function () {
      link.manualDisc = true; link.reconnecting = false; link.stop();
      try { if (link.dev && link.dev.gatt.connected) link.dev.gatt.disconnect(); } catch (e) {}
      link.connected = false; link.chip();
    },
    onNotify: function (ev) {
      var v = ev.target.value, b = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      var frames = link.parser.push(b);
      for (var i = 0; i < frames.length; i++) {
        var f = frames[i], a = P.parseAttitude(f);
        if (a) { $('att').textContent = 'זווית: פאן ' + a.pan.toFixed(1) + '°  הטיה ' + a.pitch.toFixed(1) + '°  גלגול ' + a.roll.toFixed(1) + '°'; continue; }
        if (P.needsReply(f)) {
          link.queries++;
          if (settings.answerQueries) {
            link.write(P.ackFrame(f)).then(function (ok) { if (ok) link.acks++; });
            if (link.queries <= 3) log('הגימבל שאל (מקור 0x' + f.src.toString(16) + ', ' + f.cset.toString(16) + '/' + f.cid.toString(16) + '), נשלחה תשובה');
          }
        }
      }
    },
    write: async function (frame) {
      if (!link.connected || !link.chr) return false;
      try {
        if (!link.chunk) { await link.chr.writeValueWithoutResponse(frame); }
        else { for (var i = 0; i < frame.length; i += 20) await link.chr.writeValueWithoutResponse(frame.slice(i, i + 20)); }
        return true;
      } catch (e) {
        if (!link.chunk && frame.length > 20) { link.chunk = true; log('שליחה נכשלה (' + e.message + '). עובר לשליחה במקטעים של 20 בתים.'); }
        else log('שגיאת שליחה: ' + e.message);
        return false;
      }
    },
    set: function (tilt, pan) { link.cmd = { tilt: tilt, roll: 0, pan: pan, active: true, ts: performance.now() }; },
    stop: function () { link.cmd = { tilt: 0, roll: 0, pan: 0, active: false, ts: performance.now() }; },
    tick: async function () {
      if (!link.connected || link.busy) return;
      var c = link.cmd, stale = performance.now() - c.ts > 350;
      var send = c.active && !stale;
      if (!send && !link.wasActive) return;
      link.busy = true;
      var f = send ? P.stickFrame(c.tilt, c.roll, c.pan) : P.stickFrame(0, 0, 0);
      await link.write(f);
      link.sentCount++;
      if (link.sentCount % 60 === 0 && send) log('נשלח: פאן ' + c.pan.toFixed(2) + ' הטיה ' + c.tilt.toFixed(2));
      link.wasActive = send;
      link.busy = false;
    },
    test: async function (name) {
      var m = { panR: [0, 0.3], panL: [0, -0.3], tiltU: [0.3, 0], tiltD: [-0.3, 0] };
      if (!link.connected) { log('אין חיבור לגימבל'); return; }
      if (name === 'neutral') { await link.write(P.stickFrame(0, 0, 0)); log('נשלח ניטרלי'); return; }
      var v = m[name]; log('בדיקה: ' + name);
      var end = performance.now() + 500;
      while (performance.now() < end) { link.set(v[0], v[1]); await new Promise(function (r) { setTimeout(r, 60); }); }
      link.stop(); await link.write(P.stickFrame(0, 0, 0)); log('בדיקה הסתיימה');
    }
  };
  setInterval(link.tick, 66);

  /* ---------- מצלמה ---------- */
  var video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.setAttribute('playsinline', '');
  var facing = 'environment', stream = null;
  async function startCamera() {
    try {
      if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
      var base = camId ? { deviceId: { exact: camId }, width: { ideal: 1280 }, height: { ideal: 720 } } : { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } };
      try { stream = await navigator.mediaDevices.getUserMedia({ video: Object.assign({ zoom: true }, base), audio: false }); }
      catch (e0) { stream = await navigator.mediaDevices.getUserMedia({ video: base, audio: false }); }
      video.srcObject = stream; await video.play();
      log('מצלמה פעילה: ' + video.videoWidth + 'x' + video.videoHeight);
      await applyLensZoom(); listCams();
    } catch (e) {
      log('שגיאת מצלמה: ' + e.message);
      if (camId) { log('חוזר למצלמת הטלפון.'); camId = ''; settings.camId = ''; saveSettings(); try { await startCamera(); } catch (e2) {} return; }
      $('hud').textContent = 'אין גישה למצלמה. אשר הרשאה ורענן.';
    }
  }
  /* זום מצלמת הטלפון לפי העדשה: קודם זום אמיתי של המצלמה, והשאר חיתוך דיגיטלי */
  var zoomTimer = null;
  async function applyLensZoom() {
    var target = (!extCam() && settings.lens && settings.autoZoom) ? Math.max(1, 1 / lensFrac0()) : 1;
    var hw = 1, track = stream && stream.getVideoTracks && stream.getVideoTracks()[0], mode = 'ללא';
    if (track && track.getCapabilities) {
      var caps = track.getCapabilities();
      if (caps.zoom && caps.zoom.max > caps.zoom.min) {
        var z = Math.min(caps.zoom.max, Math.max(caps.zoom.min, target));
        try {
          await track.applyConstraints({ advanced: [{ zoom: z }] });
          await new Promise(function (r) { setTimeout(r, 350); });
          var st = track.getSettings(); hw = st.zoom || z; mode = 'זום מצלמה';
        } catch (e) { log('זום מצלמה נכשל: ' + e.message); }
      } else if (target > 1) { log('המצלמה לא חושפת זום לדפדפן, משתמש בחיתוך דיגיטלי.'); }
    }
    zoom.hw = hw; zoom.dig = Math.max(1, target / hw);
    if (settings.lens) log('עדשה ' + settings.lens + ' מ"מ: זום יעד ' + target.toFixed(2) + 'x (מצלמה ' + hw.toFixed(2) + 'x' + (zoom.dig > 1.02 ? ' + חיתוך דיגיטלי ' + zoom.dig.toFixed(2) + 'x' : '') + ')');
    else if (hw !== 1 || zoom.dig !== 1) log('זום חזר ל-1x');
  }
  function lensChanged() { stopTracking(); pending = null; setChip(); clearTimeout(zoomTimer); zoomTimer = setTimeout(applyLensZoom, 150); log('המעקב אופס בגלל שינוי זום. בחר מטרה מחדש.'); }
  function keepAwake() { try { navigator.wakeLock && navigator.wakeLock.request('screen').catch(function () {}); } catch (e) {} }
  keepAwake();

  /* ---------- מעקב ---------- */
  var view = $('view'), vctx = view.getContext('2d');
  var AW = 256, AH = 192, ac = document.createElement('canvas'), actx = ac.getContext('2d', { willReadFrequently: true });
  var gray = null, lastRGBA = null;
  var tracker = new GT.ObjectTracker();
  var tracking = false, pending = null, tstate = null, rect = { x: 0, y: 0, w: 1, h: 1 };
  var armed = false, tab = 'track', manual = { tilt: 0, pan: 0, on: false };

  function resize() {
    var r = view.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    view.width = Math.round(r.width * d); view.height = Math.round(r.height * d);
  }
  window.addEventListener('resize', resize); resize();

  function setChip() {
    var c = $('chipTrk');
    if (!tracking) { c.textContent = pending ? 'מעקב: ממתין לאישור' : 'מעקב: כבוי'; c.className = 'chip' + (pending ? ' warn' : ''); }
    else if (tstate && tstate.lost) { c.textContent = 'מעקב: מטרה אבדה'; c.className = 'chip bad'; }
    else { c.textContent = 'מעקב: פעיל' + (armed ? ' (שולח)' : ' (יבש)'); c.className = 'chip ok'; }
    $('btnGrow').disabled = !(pending || tracking); $('btnShrink').disabled = !(pending || tracking);
    $('btnCancel').disabled = !(pending || tracking);
  }
  function setArm(v) { armed = v; $('arm').checked = v; if (!v) link.stop(); paintFsArm(); setChip(); }
  function paintFsArm() { var b = $('fsArmBtn'); b.classList.toggle('on', armed); b.textContent = armed ? 'שליחה לגימבל: פעילה' : 'שליחה לגימבל: כבויה'; }
  $('fsArmBtn').onclick = function () {
    if (!armed && !link.connected) { log('אין חיבור לגימבל. צא ממסך מלא ועבור ללשונית "אבחון".'); return; }
    setArm(!armed);
  };
  function setFull(on) {
    document.body.classList.toggle('full', on);
    $('fsBtn').textContent = on ? 'יציאה' : 'מסך מלא';
    if (on) { document.querySelector('nav button[data-tab=track]').click(); try { document.documentElement.requestFullscreen && document.documentElement.requestFullscreen().catch(function () {}); } catch (e) {} }
    else { try { if (document.fullscreenElement) document.exitFullscreen().catch(function () {}); } catch (e) {} }
    setTimeout(resize, 60); setTimeout(resize, 400);
  }
  $('fsBtn').onclick = function () { setFull(!document.body.classList.contains('full')); };
  document.addEventListener('fullscreenchange', function () { if (!document.fullscreenElement && document.body.classList.contains('full')) setFull(false); });

  function toAnalysis(px, py) {
    var d = window.devicePixelRatio || 1, r = view.getBoundingClientRect();
    return { x: ((px - r.left) * d - rect.x) / rect.w * AW, y: ((py - r.top) * d - rect.y) / rect.h * AH };
  }
  function clampBox(b) {
    var w = Math.max(10, Math.min(AW - 2, b.w)), h = Math.max(10, Math.min(AH - 2, b.h));
    return { x: Math.max(0, Math.min(AW - w, b.x)), y: Math.max(0, Math.min(AH - h, b.y)), w: w, h: h };
  }

  var drag = null;
  view.addEventListener('pointerdown', function (e) { view.setPointerCapture(e.pointerId); drag = { x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY }; });
  view.addEventListener('pointermove', function (e) { if (drag) { drag.x1 = e.clientX; drag.y1 = e.clientY; } });
  view.addEventListener('pointerup', function (e) {
    if (!drag) return;
    var d = drag; drag = null;
    if (tab !== 'track') return;
    var a = toAnalysis(d.x0, d.y0), b = toAnalysis(d.x1, d.y1);
    if (Math.hypot(d.x1 - d.x0, d.y1 - d.y0) > 14) {
      pending = clampBox({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) });
    } else if (lastRGBA) {
      var pb = GT.proposeBox(lastRGBA, AW, AH, a.x, a.y), bs = settings.boxScale || 1, pcx = pb.x + pb.w / 2, pcy = pb.y + pb.h / 2;
      pending = clampBox({ x: pcx - pb.w * bs / 2, y: pcy - pb.h * bs / 2, w: pb.w * bs, h: pb.h * bs });
    }
    if (pending) { stopTracking(); startTracking(); }
    setChip();
  });

  /* ---- זיהוי בן אדם אוטומטי (רק כשהמשתמש סימן) ---- */
  var personOn = false, detector = null, detLoading = false, lastDet = 0, detBusy = false;
  function personStatus(t) { var el = $('personStatus'); if (el) el.textContent = t; }
  function paintPerson() { $('personMode').checked = personOn; var b = $('fsPersonBtn'); b.classList.toggle('on', personOn); b.textContent = personOn ? 'סמן בן אדם: פעיל' : 'סמן בן אדם: כבוי'; }
  async function setPerson(on) {
    personOn = on; paintPerson();
    if (!on) { personStatus(''); return; }
    if (!detector) {
      if (detLoading) return;
      detLoading = true; personStatus('טוען מודל זיהוי אנשים (פעם ראשונה לוקח כמה שניות)...');
      try { detector = new GimbalPerson.PersonDetector(''); var be = await detector.load(); log('מודל זיהוי אנשים נטען (' + be + ')'); }
      catch (e) { detector = null; personOn = false; paintPerson(); personStatus('שגיאה בטעינת מודל הזיהוי: ' + e.message); log('שגיאת מודל: ' + e.message); detLoading = false; return; }
      detLoading = false;
    }
    personStatus('מחפש אדם בתמונה...');
  }
  $('personMode').onchange = function (e) { setPerson(e.target.checked); };
  $('fsPersonBtn').onclick = function () { setPerson(!personOn); };
  async function personTick(vw, vh, csx, csy, csw, csh) {
    if (!personOn || !detector || detBusy) return;
    var track = tracking && tstate && !tstate.lost;
    var now = performance.now(); if (now - lastDet < (track ? 600 : 400)) return; lastDet = now; detBusy = true;
    try {
      var people = await detector.detect(video, csx, csy, csw, csh, 0.3);
      if (!personOn || !people) return;
      if (tracking && tstate && !tstate.lost) {
        /* מעקב פעיל: מוודאים שהמסגרת עדיין על אדם, ומתקנים סחיפה בלי לגרום לקפיצות */
        if (!people.length) return;
        var cx = tstate.cx / AW, cy = tstate.cy / AH, bw = tstate.w / AW, best = null, bd = 9;
        people.forEach(function (p) { var pb = GimbalPerson.trackBox(p, 1, 1), d = Math.hypot(pb.x + pb.w / 2 - cx, pb.y + pb.h / 2 - cy); if (d < bd) { bd = d; best = pb; } });
        if (best && bd < 1.5 * Math.max(best.w, bw) && (Math.abs(best.x + best.w / 2 - cx) > 0.3 * best.w || Math.abs(best.y + best.h / 2 - cy) > 0.3 * best.h) && gray) {
          tstate = tracker.init(gray, AW, AH, clampBox({ x: best.x * AW, y: best.y * AH, w: best.w * AW, h: best.h * AH }));
          log('תיקון מעקב לפי זיהוי אדם');
        }
        return;
      }
      if (!people.length) { personStatus('מחפש אדם בתמונה...'); return; }
      var ref = tstate ? { x: tstate.cx / AW, y: tstate.cy / AH } : { x: 0.5, y: 0.5 }, best2 = null, bs = -1;
      people.forEach(function (p) { var d = Math.hypot(p.x + p.w / 2 - ref.x, p.y + p.h / 2 - ref.y); var sc = p.w * p.h * p.score - d * 0.3; if (sc > bs) { bs = sc; best2 = p; } });
      var b = clampBox(GimbalPerson.trackBox(best2, AW, AH));
      if (b.w < 8 || b.h < 8 || !gray) return;
      pending = b; startTracking(); personStatus('אדם זוהה ונעקב. אם הוא אבד, החיפוש ממשיך אוטומטית.'); log('אדם זוהה, מעקב התחיל');
    } catch (e) { log('שגיאת זיהוי: ' + e.message); } finally { detBusy = false; }
  }

  function startTracking() {
    if (!pending || !gray) return;
    tstate = tracker.init(gray, AW, AH, pending); tracking = true; pending = null; ctrl.reset();
    $('trackHint').textContent = 'המעקב התחיל מיד. אם המסגרת לא מדויקת, הגדל או הקטן אותה, או הקש / צייר מסגרת חדשה.';
    setChip();
  }
  function scaleBox(f) {
    if (pending) { var cx = pending.x + pending.w / 2, cy = pending.y + pending.h / 2; pending = clampBox({ x: cx - pending.w * f / 2, y: cy - pending.h * f / 2, w: pending.w * f, h: pending.h * f }); }
    else if (tracking && tstate && gray) {
      var b = clampBox({ x: tstate.cx - tstate.w * f / 2, y: tstate.cy - tstate.h * f / 2, w: tstate.w * f, h: tstate.h * f });
      tstate = tracker.init(gray, AW, AH, b);
    }
  }
    $('btnGrow').onclick = function () { scaleBox(1.2); };
  $('btnShrink').onclick = function () { scaleBox(0.83); };
  $('btnCancel').onclick = function () { pending = null; stopTracking(); setArm(false); $('trackHint').textContent = 'הקש על אובייקט והמעקב מתחיל מיד, או גרור באצבע כדי לצייר מסגרת בעצמך.'; setChip(); };
  $('arm').onchange = function (e) {
    if (e.target.checked && !link.connected) { log('אין חיבור לגימבל. עבור ללשונית "אבחון" והתחבר.'); e.target.checked = false; return; }
    setArm(e.target.checked);
  };
  $('stopAll').onclick = function () { setArm(false); stopTracking(); pending = null; manual.on = false; link.stop(); link.write(P.stickFrame(0, 0, 0)); setChip(); log('עצירה ידנית'); };
  async function listCams() {
    try {
      var devs = (await navigator.mediaDevices.enumerateDevices()).filter(function (d) { return d.kind === 'videoinput'; }), sel = $('camSel');
      sel.innerHTML = '<option value="">מצלמת הטלפון (אוטומטי)</option>';
      devs.forEach(function (d, i) { var o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || ('מצלמה ' + (i + 1)); sel.appendChild(o); });
      sel.value = camId; $('camNote').textContent = devs.length + ' מצלמות זוהו. מצלמה חיצונית (סוני) תופיע כאן אחרי חיבור כבל והפעלת USB Streaming.';
    } catch (e) {}
  }
  $('camSel').onchange = function (e) {
    camId = e.target.value; settings.camId = camId; saveSettings(); stopTracking(); pending = null;
    log(camId ? 'מצלמה חיצונית: התמונה היא של הסוני, ללא זום והיסט. הטלפון לא צריך להיות על הגימבל.' : 'חזרה למצלמת הטלפון');
    startCamera();
  };
  $('btnRescan').onclick = function () { listCams(); };
  $('camBtn').onclick = function () { camId = ''; settings.camId = ''; saveSettings(); facing = facing === 'environment' ? 'user' : 'environment'; startCamera(); };

  /* ---------- לולאת עיבוד ---------- */
  var lastProc = 0, lastTs = performance.now(), fps = 0;
  function frame(ts) {
    requestAnimationFrame(frame);
    if (video.readyState < 2 || !video.videoWidth) return;
    if (ts - lastProc < 28) return;
    var dt = (ts - lastProc) / 1000; lastProc = ts; fps = 0.9 * fps + 0.1 * (1 / Math.max(dt, 0.001));

    var vw = video.videoWidth, vh = video.videoHeight;
    AH = Math.round(AW * vh / vw);
    if (ac.width !== AW || ac.height !== AH) { ac.width = AW; ac.height = AH; gray = null; if (tracking) stopTracking(); }
    var Zd = zoom.dig, csw = vw / Zd, csh = vh / Zd, csx = (vw - csw) / 2, csy = (vh - csh) / 2;
    actx.drawImage(video, csx, csy, csw, csh, 0, 0, AW, AH);
    var img = actx.getImageData(0, 0, AW, AH); lastRGBA = img.data;
    gray = GT.toGray(img.data, AW * AH, gray);

    if (tracking) { var wasLost = tstate && tstate.lost; tstate = tracker.update(gray); if (tstate && tstate.lost !== wasLost) { try { navigator.vibrate && navigator.vibrate(tstate.lost ? [120, 60, 120] : 40); } catch (e) {} } }
    personTick(vw, vh, csx, csy, csw, csh);

    // פקודות לגימבל
    var out = { pan: 0, tilt: 0 };
    if (tab === 'track' && tracking && tstate && !tstate.lost) {
      var aim0 = aimPoint(lensFrac(), AW / AH);
      var ex = (tstate.cx / AW - aim0.x) * 2, ey = (tstate.cy / AH - aim0.y) * 2;
      var zg = Math.sqrt(extCam() ? Math.max(1, 1 / phoneFrac0()) : Math.max(1, zTotal())), gf = extCam() ? phoneFrac0() : lensFrac();
      ctrl.setConfig(Object.assign({}, settings, { deadzone: Math.max(0.02, settings.deadzone * Math.min(1, gf)), kp: settings.kp / zg, kd: settings.kd / zg, lensFac: GC.lensFactor(settings.lens) }));
      out = ctrl.step(ex, ey, dt);
      if (armed) link.set(out.tilt, out.pan);
    } else if (tab === 'track') { ctrl.reset(); if (armed) link.stop(); }
    if (tab === 'manual') { if (manual.on) link.set(manual.tilt, manual.pan); else link.stop(); }

    // ציור
    var cw = view.width, ch = view.height, s = Math.min(cw / vw, ch / vh);
    rect = { w: vw * s, h: vh * s, x: (cw - vw * s) / 2, y: (ch - vh * s) / 2 };
    vctx.fillStyle = '#000'; vctx.fillRect(0, 0, cw, ch);
    vctx.drawImage(video, csx, csy, csw, csh, rect.x, rect.y, rect.w, rect.h);
    var d = window.devicePixelRatio || 1, kx = rect.w / AW, ky = rect.h / AH;
    function box(b, color, dash) {
      vctx.lineWidth = 3 * d; vctx.strokeStyle = color; vctx.setLineDash(dash ? [10 * d, 6 * d] : []);
      vctx.strokeRect(rect.x + b.x * kx, rect.y + b.y * ky, b.w * kx, b.h * ky);
    }
    // צלב כיוון + אזור מת
    var aimN = aimPoint(lensFrac(), AW / AH);
    var ax = rect.x + aimN.x * rect.w, ay = rect.y + aimN.y * rect.h, scx = rect.x + aimN.cx * rect.w, scy = rect.y + aimN.cy * rect.h;
    vctx.strokeStyle = '#ffffffaa'; vctx.lineWidth = 2 * d; vctx.setLineDash([]);
    vctx.beginPath(); vctx.moveTo(ax - 14 * d, ay); vctx.lineTo(ax + 14 * d, ay); vctx.moveTo(ax, ay - 14 * d); vctx.lineTo(ax, ay + 14 * d); vctx.stroke();
    vctx.setLineDash([4 * d, 6 * d]); vctx.strokeStyle = '#ffffff55';
    var dzf = settings.deadzone * Math.min(1, lensFrac());
    vctx.strokeRect(ax - dzf * rect.w / 2, ay - dzf * rect.h / 2, dzf * rect.w, dzf * rect.h);
    if (settings.lens) {
      var fr = lensFrac(), sw = fr * rect.w, sh = sw * 9 / 16;
      vctx.save(); vctx.beginPath(); vctx.rect(rect.x, rect.y, rect.w, rect.h); vctx.clip();
      vctx.strokeStyle = '#4da3ff'; vctx.lineWidth = 2 * d; vctx.setLineDash([12 * d, 6 * d]);
      vctx.strokeRect(scx - sw / 2, scy - sh / 2, sw, sh);
      vctx.fillStyle = '#4da3ff'; vctx.font = (12 * d) + 'px sans-serif'; vctx.textAlign = 'left';
      vctx.fillText('Sony ' + settings.lens + 'mm', Math.max(rect.x + 4 * d, scx - sw / 2 + 4 * d), Math.max(rect.y + 14 * d, scy - sh / 2 + 14 * d));
      vctx.restore();
    }
    if (pending) box(pending, '#ffd400', true);
    if (tracking && tstate) box(tstate, tstate.lost ? '#ff5c5c' : '#3ecf8e', tstate.lost);

    var hud = 'fps ' + fps.toFixed(0);
    if (tracking && tstate) hud += '  |  ' + (tstate.lost ? 'מטרה אבדה, מחפש...' : 'ביטחון ' + (tstate.score * 100).toFixed(0) + '%') + '  |  pan ' + out.pan.toFixed(2) + ' tilt ' + out.tilt.toFixed(2) + (armed ? ' >>' : ' (יבש)');
    if (settings.lens) hud += '  |  זום ' + zTotal().toFixed(1) + 'x';
    $('hud').textContent = hud;
    setChipThrottled();
  }
  var lastChip = 0;
  function setChipThrottled() { var n = performance.now(); if (n - lastChip > 300) { lastChip = n; setChip(); } }

  /* ---------- ג'ויסטיק ידני ---------- */
  (function () {
    var pad = $('pad'), knob = $('knob');
    function move(e) {
      var r = pad.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      var x = (e.clientX - cx) / (r.width / 2), y = (e.clientY - cy) / (r.height / 2), m = Math.hypot(x, y);
      if (m > 1) { x /= m; y /= m; }
      knob.style.left = (68 + x * 68) + 'px'; knob.style.top = (68 + y * 68) + 'px';
      var sp = parseFloat($('manualSpeed').value);
      manual.pan = x * sp * (settings.invertPan ? -1 : 1); manual.tilt = -y * sp * (settings.invertTilt ? -1 : 1);
    }
    pad.addEventListener('pointerdown', function (e) { pad.setPointerCapture(e.pointerId); manual.on = true; move(e); });
    pad.addEventListener('pointermove', function (e) { if (manual.on) move(e); });
    function up() { manual.on = false; manual.pan = manual.tilt = 0; knob.style.left = '68px'; knob.style.top = '68px'; link.stop(); link.write(P.stickFrame(0, 0, 0)); }
    pad.addEventListener('pointerup', up); pad.addEventListener('pointercancel', up);
    $('manualSpeed').oninput = function (e) { $('o-manual').textContent = parseFloat(e.target.value).toFixed(2); };
    $('btnCenter').onclick = async function () { if (!link.connected) { log('אין חיבור לגימבל'); return; } await link.write(P.centerFrame()); log('נשלחה פקודת מרכוז'); };
  })();

  /* ---------- לשוניות והגדרות ---------- */
  document.querySelectorAll('nav button').forEach(function (b) {
    b.onclick = function () {
      tab = b.dataset.tab;
      document.querySelectorAll('nav button').forEach(function (x) { x.classList.toggle('on', x === b); });
      document.querySelectorAll('.tab').forEach(function (s) { s.classList.toggle('on', s.id === 'tab-' + tab); });
      link.stop(); manual.on = false; if (tab !== 'track') setArm(false);
      setTimeout(resize, 30);
    };
  });

  function paintLens() { document.querySelectorAll('[data-lens]').forEach(function (b) { b.classList.toggle('on', parseInt(b.dataset.lens, 10) === (settings.lens || 0)); }); }
  document.querySelectorAll('[data-lens]').forEach(function (b) { b.onclick = function () { settings.lens = parseInt(b.dataset.lens, 10); saveSettings(); paintLens(); lensChanged(); }; });
  paintLens();

  var sliderEls = {};
  var sl = $('sliders');
  SLIDERS.forEach(function (d) {
    var w = document.createElement('div'); w.className = 'sl';
    w.innerHTML = '<span>' + d.t + '</span><output></output><input type="range"><small>' + d.d + '</small>';
    var inp = w.querySelector('input'), out = w.querySelector('output'); sliderEls[d.k] = { inp: inp, out: out };
    if (d.s10) {
      inp.min = 1; inp.max = 10; inp.step = 1;
      inp.value = Math.max(1, Math.min(10, Math.round(1 + 9 * (settings[d.k] - d.min) / (d.max - d.min)))); out.textContent = inp.value;
      inp.oninput = function () { var v = parseInt(inp.value, 10); settings[d.k] = d.min + (v - 1) / 9 * (d.max - d.min); out.textContent = v; ctrl.setConfig(settings); saveSettings(); };
    } else {
      inp.min = d.min; inp.max = d.max; inp.step = d.step; inp.value = settings[d.k]; out.textContent = Number(settings[d.k]).toFixed(2);
      inp.oninput = function () {
        settings[d.k] = parseFloat(inp.value); out.textContent = settings[d.k].toFixed(2); ctrl.setConfig(settings); saveSettings();
        if (d.k === 'aimX') paintAim();
        if (d.k === 'phoneFov') { clearTimeout(zoomTimer); zoomTimer = setTimeout(lensChanged, 500); }
      };
    }
    sl.appendChild(w);
  });
  ['invertPan', 'invertTilt', 'swapAxes', 'autoReconnect', 'answerQueries', 'autoZoom'].forEach(function (k) {
    $(k).checked = !!settings[k];
    $(k).onchange = function (e) { settings[k] = e.target.checked; ctrl.setConfig(settings); saveSettings(); if (k === 'autoZoom') lensChanged(); };
  });
  function paintAim() { document.querySelectorAll('[data-aim]').forEach(function (b) { b.classList.toggle('on', Math.abs(parseFloat(b.dataset.aim) - settings.aimX) < 0.02); }); }
  document.querySelectorAll('[data-aim]').forEach(function (b) {
    b.onclick = function () {
      settings.aimX = parseFloat(b.dataset.aim); saveSettings(); paintAim();
      var e = sliderEls.aimX; if (e) { e.inp.value = settings.aimX; e.out.textContent = settings.aimX.toFixed(2); }
    };
  });
  paintAim();
  var PRESETS = {
    gentle: { kp: 0.8, kd: 0.35, deadzone: 0.05, maxSpeed: 0.25, smooth: 0.5 },
    normal: { kp: 1.3, kd: 0.25, deadzone: 0.04, maxSpeed: 0.4, smooth: 0.3 },
    fast: { kp: 2.0, kd: 0.2, deadzone: 0.03, maxSpeed: 0.7, smooth: 0.15 }
  };
  document.querySelectorAll('[data-preset]').forEach(function (b) {
    b.onclick = function () { Object.assign(settings, PRESETS[b.dataset.preset]); saveSettings(); log('הוגדרה רגישות: ' + b.textContent); location.reload(); };
  });
  $('btnReset').onclick = function () { try { localStorage.removeItem('gt-settings'); } catch (e) {} location.reload(); };

  $('btnConnect').onclick = link.connect;
  $('btnDisconnect').onclick = link.disconnect;
  document.querySelectorAll('[data-test]').forEach(function (b) { b.onclick = function () { link.test(b.dataset.test); }; });
  $('btnPushOn').onclick = async function () { if (!link.connected) return log('אין חיבור'); var fs = P.pushFrames(true); for (var i = 0; i < fs.length; i++) await link.write(fs[i]); log('נשלחה בקשת טלמטריה'); };
  $('btnPushOff').onclick = async function () { if (!link.connected) return log('אין חיבור'); var fs = P.pushFrames(false); for (var i = 0; i < fs.length; i++) await link.write(fs[i]); log('נשלחה בקשת כיבוי טלמטריה'); };
  $('btnCopy').onclick = function () { try { navigator.clipboard.writeText(logLines.join('\n')); log('הלוג הועתק'); } catch (e) { log('לא ניתן להעתיק: ' + e.message); } };

  document.addEventListener('visibilitychange', function () { if (!document.hidden) keepAwake(); if (document.hidden) { setArm(false); link.stop(); link.write(P.stickFrame(0, 0, 0)); } });
  window.addEventListener('pagehide', function () { link.stop(); });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').then(function () { log('מוכן לעבודה ללא אינטרנט'); }).catch(function () {});

  link.chip(); setChip(); startCamera(); requestAnimationFrame(frame);
  log('האפליקציה נטענה. ' + (window.isSecureContext ? 'הקשר מאובטח' : 'אזהרה: הדף לא נטען מכתובת מאובטחת, מצלמה ו-Bluetooth לא יעבדו'));
})();
