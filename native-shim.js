/* גשר לאפליקציית האנדרואיד: מחקה Web Bluetooth ו-getUserMedia מעל הקוד המקומי. בדפדפן רגיל לא עושה כלום. */
(function () {
  if (!window.Native) return;
  var listeners = {}, scanResolve = null, connResolve = null, connReject = null, devObj = null;
  var cv = document.createElement('canvas'), cctx = cv.getContext('2d'), img = new Image(), camStream = null, camReady = null, camW = 0;
  function dispatch(target, name, ev) { (target._l[name] || []).forEach(function (f) { try { f(ev); } catch (e) {} }); }
  function mk() { return { _l: {}, addEventListener: function (n, f) { (this._l[n] = this._l[n] || []).push(f); }, removeEventListener: function (n, f) { this._l[n] = (this._l[n] || []).filter(function (x) { return x !== f; }); } }; }
  var gattServer = null, notifChar = null;
  function hexToBytes(h) { var a = new Uint8Array(h.length / 2); for (var i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16); return a; }
  function toHex(u8) { var s = ''; for (var i = 0; i < u8.length; i++) s += ('0' + u8[i].toString(16)).slice(-2); return s; }
  window.__nb = function (type, p) {
    if (type === 'log') { if (window.__gtlog) window.__gtlog(p); return; }
    if (type === 'scan' && scanResolve) { var r = scanResolve; scanResolve = null; r(JSON.parse(p)); }
    else if (type === 'conn' && connResolve) { var c = connResolve; connResolve = null; connReject = null; c(); }
    else if (type === 'connfail' && connReject) { var j = connReject; connResolve = null; connReject = null; j(new Error(p)); }
    else if (type === 'data' && notifChar) { var u = hexToBytes(p); dispatch(notifChar, 'characteristicvaluechanged', { target: { value: new DataView(u.buffer) } }); }
    else if (type === 'disc' && devObj) { if (connReject) { var j2 = connReject; connResolve = null; connReject = null; j2(new Error('נותק (' + p + ')')); } dispatch(devObj, 'gattserverdisconnected', {}); }
  };
  function pick(list) {
    return new Promise(function (res, rej) {
      var auto = list.filter(function (d) { return /^(DJI|RS)/i.test(d.name); });
      list.sort(function (a, b) { return (/^(DJI|RS)/i.test(b.name) ? 1 : 0) - (/^(DJI|RS)/i.test(a.name) ? 1 : 0); });
      if (auto.length === 1) return res(auto[0]);
      var o = document.createElement('div');
      o.style.cssText = 'position:fixed;inset:0;background:#000d;z-index:99999;display:flex;align-items:center;justify-content:center;direction:rtl;font-family:sans-serif';
      var box = document.createElement('div'); box.style.cssText = 'background:#1b2330;color:#fff;border-radius:14px;padding:16px;min-width:260px;max-height:70vh;overflow:auto';
      box.innerHTML = '<div style="margin-bottom:10px;font-weight:700">בחר את הגימבל</div>';
      list.forEach(function (d) { var b = document.createElement('button'); b.textContent = d.name; b.style.cssText = 'display:block;width:100%;margin:6px 0;padding:12px;font-size:16px;border-radius:10px;border:0;background:#2e7bd6;color:#fff'; b.onclick = function () { document.body.removeChild(o); res(d); }; box.appendChild(b); });
      var x = document.createElement('button'); x.textContent = 'ביטול'; x.style.cssText = 'display:block;width:100%;margin-top:10px;padding:10px;border-radius:10px;border:0;background:#444;color:#fff'; x.onclick = function () { document.body.removeChild(o); rej(new Error('בוטל')); }; box.appendChild(x);
      o.appendChild(box); document.body.appendChild(o);
    });
  }
  var bt = {
    requestDevice: async function () {
      var saved = null; try { saved = JSON.parse(localStorage.getItem('gt-lastdev')); } catch (e) {}
      var list = await new Promise(function (r) { scanResolve = r; Native.bleScan(); });
      if (saved && !list.some(function (x) { return x.addr === saved.addr; })) list.unshift({ addr: saved.addr, name: saved.name + ' (החיבור האחרון)' });
      if (!list.length) throw new Error('לא נמצאו מכשירים. ודא שהגימבל דלוק ושהבלוטות\' פעיל.');
      var d = null;
      if (saved) d = list.filter(function (x) { return x.addr === saved.addr && /^(DJI|RS)/i.test(x.name); })[0] || null;
      if (!d) d = await pick(list);
      try { localStorage.setItem('gt-lastdev', JSON.stringify(d)); } catch (e) {}
      devObj = mk(); devObj.name = d.name; devObj._addr = d.addr;
      devObj.gatt = {
        get connected() { return !!gattServer; },
        connect: function () {
          return new Promise(function (res, rej) {
            connResolve = function () {
              gattServer = {
                getPrimaryService: async function () {
                  return { getCharacteristic: async function (uuid) {
                    var c = mk();
                    if (/fff4/i.test(typeof uuid === 'number' ? uuid.toString(16) : String(uuid))) { notifChar = c; c.startNotifications = async function () { return c; }; }
                    else { c.writeValueWithoutResponse = async function (data) { var u = data instanceof Uint8Array ? data : new Uint8Array(data.buffer || data); if (!Native.bleWrite(toHex(u))) throw new Error('כתיבה נכשלה'); }; }
                    return c;
                  } };
                }
              };
              res(gattServer);
            };
            connReject = rej; Native.bleConnect(devObj._addr);
          });
        },
        disconnect: function () { gattServer = null; Native.bleDisconnect(); dispatch(devObj, 'gattserverdisconnected', {}); }
      };
      var origDisc = devObj.gatt.disconnect;
      return devObj;
    }
  };
  var origDispatchDisc = null;
  /* כשהחיבור נופל, מאפסים את מצב השרת כדי שהחיבור מחדש יעבוד */
  var oldNb = window.__nb; window.__nb = function (t, p) { if (t === 'disc') { gattServer = null; if (window.__gtlog) window.__gtlog('הבלוטות\' דיווח ניתוק, קוד ' + p + ' (8=פג זמן, 19=הגימבל ניתק, 22=הטלפון ניתק, 133=שגיאת חיבור)'); } oldNb(t, p); };
  Object.defineProperty(navigator, 'bluetooth', { value: bt, configurable: true });

  /* ----- מצלמת הסוני דרך USB: מצייר את המסגרות על קנבס ומחזיר MediaStream ----- */
  var latSum = 0, latN = 0, latT = Date.now();
  window.__nf = function (b64, ts) {
    if (ts) { latSum += Date.now() - ts; latN++; }
    if (Date.now() - latT > 6000) { if (window.__gtlog && latN) window.__gtlog('תמונת סוני: ' + (latN / 6).toFixed(1) + ' פריימים לשנייה, השהיית העברה ' + Math.round(latSum / latN) + ' מ"ש'); latSum = 0; latN = 0; latT = Date.now(); }
    img.onload = function () {
      if (cv.width !== img.naturalWidth) { cv.width = img.naturalWidth; cv.height = img.naturalHeight; }
      cctx.drawImage(img, 0, 0);
      if (camReady) { var r = camReady; camReady = null; r(); }
    };
    img.src = 'data:image/jpeg;base64,' + b64;
  };
  var md = navigator.mediaDevices, origGUM = md.getUserMedia.bind(md), origEnum = md.enumerateDevices.bind(md);
  md.enumerateDevices = async function () {
    var l = []; try { l = await origEnum(); } catch (e) {}
    l.unshift({ kind: 'videoinput', deviceId: 'native-usb', label: 'סוני (USB)', groupId: 'native', toJSON: function () { return {}; } });
    return l;
  };
  md.getUserMedia = async function (c) {
    var v = c && c.video, id = v && v.deviceId && (v.deviceId.exact || v.deviceId.ideal || v.deviceId);
    if (id === 'native-usb') {
      Native.camStart(1280, 720);
      await new Promise(function (res, rej) { camReady = res; setTimeout(function () { if (camReady) { camReady = null; rej(new Error('לא התקבלה תמונה מהסוני. ודא ש-USB Streaming מופעל בסוני ואשר הרשאת USB.')); } }, 20000); });
      camStream = cv.captureStream(30);
      return camStream;
    }
    Native.camStop();
    try {
      var devs = await origEnum(), cams = devs.filter(function (d) { return d.kind === 'videoinput'; });
      if (window.__gtlog) window.__gtlog('מצלמות שנראות לאפליקציה: ' + (cams.map(function (d) { return d.label || '?'; }).join(' | ') || 'אין'));
      var internal = cams.filter(function (d) { return d.label && !/usb|external|ilce|sony|uvc/i.test(d.label); });
      var want = (v && v.facingMode && (v.facingMode.ideal || v.facingMode.exact || v.facingMode)) || 'environment';
      var pickCam = internal.filter(function (d) { return want === 'user' ? /front/i.test(d.label) : /back|rear/i.test(d.label); })[0] || internal[0];
      if (pickCam && !(v && v.deviceId)) {
        var c2 = JSON.parse(JSON.stringify(c)); if (typeof c2.video !== 'object') c2.video = {};
        delete c2.video.facingMode; c2.video.deviceId = { exact: pickCam.deviceId };
        try { return await origGUM(c2); } catch (e) { if (window.__gtlog) window.__gtlog('מצלמת טלפון ' + pickCam.label + ' נכשלה: ' + e.message); }
      }
    } catch (e) {}
    return origGUM(c);
  };
})();
