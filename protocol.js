/* פרוטוקול DUML ל-DJI RS 4 דרך Bluetooth LE.
 * מבוסס על הנדסה לאחור של RS 4 Mini (jonaskroedel/rs4-remote) - לא מתועד ע"י DJI.
 * על RS 4 הרגיל הוא עדיין לא נבדק. */
(function (root) {
  'use strict';

  function crc8(bytes) {
    var c = 0x77;
    for (var k = 0; k < bytes.length; k++) {
      c ^= bytes[k];
      for (var i = 0; i < 8; i++) c = (c & 1) ? ((c >> 1) ^ 0x8c) : (c >> 1);
    }
    return c & 0xff;
  }

  function crc16(bytes) {
    var c = 0x3692;
    for (var k = 0; k < bytes.length; k++) {
      c ^= bytes[k];
      for (var i = 0; i < 8; i++) c = (c & 1) ? ((c >> 1) ^ 0x8408) : (c >> 1);
    }
    return c & 0xffff;
  }

  var seqCounter = 0x0100;

  /* 55 | LEN | 04|(LEN>>8) | CRC8 | SRC | DST | SEQ_L SEQ_H | TYPE | CSET | CID | PAYLOAD | CRC16 (LE) */
  function buildFrame(o) {
    var payload = o.payload || [];
    var len = 13 + payload.length;
    var seq = (o.seq !== undefined) ? o.seq : (seqCounter = (seqCounter + 1) & 0xffff);
    var f = [0x55, len & 0xff, 0x04 | ((len >> 8) & 0x03)];
    f.push(crc8(f));
    f.push(o.src, o.dst, seq & 0xff, (seq >> 8) & 0xff, o.type, o.cset, o.cid);
    for (var i = 0; i < payload.length; i++) f.push(payload[i] & 0xff);
    var c = crc16(f);
    f.push(c & 0xff, (c >> 8) & 0xff);
    return Uint8Array.from(f);
  }

  var NEUTRAL = 1024, RANGE = 660; // 364..1684

  function stickValue(v) {
    if (!isFinite(v)) v = 0;
    v = Math.max(-1, Math.min(1, v));
    return Math.round(NEUTRAL + v * RANGE);
  }

  function u16(v) { return [v & 0xff, (v >> 8) & 0xff]; }

  /* ג'ויסטיק וירטואלי: tilt (חיובי = למעלה), roll, pan. כל ערך בין -1 ל-1. */
  function stickFrame(tilt, roll, pan, seq) {
    var p = [].concat(u16(stickValue(tilt)), u16(stickValue(roll)), u16(stickValue(pan)), [0x00, 0x00, 0x02]);
    return buildFrame({ src: 0x00, dst: 0x04, type: 0x00, cset: 0x04, cid: 0x01, payload: p, seq: seq });
  }

  function centerFrame(seq) {
    return buildFrame({ src: 0x02, dst: 0x04, type: 0x40, cset: 0x04, cid: 0x4c, payload: [0xfe, 0x01], seq: seq });
  }

  /* טלמטריה: מפעיל/מכבה שליחת מצב מהגימבל (מפתחות 0x14,0x15,0x16) */
  function pushFrames(on, seq) {
    var keys = on ? [[0x14, 1, 1], [0x15, 1, 1], [0x16, 1, 0]] : [[0x14, 1, 0], [0x15, 1, 0], [0x16, 1, 0]];
    return keys.map(function (p) {
      return buildFrame({ src: 0x02, dst: 0x04, type: 0x40, cset: 0x04, cid: 0x0f, payload: p, seq: seq });
    });
  }

  /* פענוח הודעת מצב (CSET 0x04, CID 0x05): שלושה int16 LE ביחידות 0.1 מעלות */
  function parseFrame(bytes) {
    if (!bytes || bytes.length < 13 || bytes[0] !== 0x55) return null;
    var len = bytes[1] | ((bytes[2] & 0x03) << 8);
    if (len !== bytes.length) return { ok: false, reason: 'אורך לא תואם', len: len, actual: bytes.length };
    if (crc8(Array.prototype.slice.call(bytes, 0, 3)) !== bytes[3]) return { ok: false, reason: 'CRC8' };
    var body = Array.prototype.slice.call(bytes, 0, len - 2);
    var c = crc16(body);
    if ((c & 0xff) !== bytes[len - 2] || (c >> 8) !== bytes[len - 1]) return { ok: false, reason: 'CRC16' };
    return {
      ok: true, src: bytes[4], dst: bytes[5], seq: bytes[6] | (bytes[7] << 8), type: bytes[8],
      cset: bytes[9], cid: bytes[10], payload: Array.prototype.slice.call(bytes, 11, len - 2)
    };
  }

  function i16(lo, hi) { var v = lo | (hi << 8); return v > 32767 ? v - 65536 : v; }

  function parseAttitude(frame) {
    if (!frame || !frame.ok || frame.cset !== 0x04 || frame.cid !== 0x05 || frame.payload.length < 6) return null;
    var p = frame.payload;
    var w0 = i16(p[0], p[1]), w1 = i16(p[2], p[3]), w2 = i16(p[4], p[5]);
    var pitch = ((1800 - w0) % 3600 + 3600) % 3600;
    if (pitch > 1800) pitch -= 3600;
    return { pitch: pitch / 10, roll: w1 / 10, pan: w2 / 10 };
  }

  /* הגימבל שולח כמה מסגרות באותה הודעה, ולפעמים מסגרת מפוצלת בין הודעות. המנתח הזה מרכיב אותן. */
  function StreamParser() { this.buf = []; }
  StreamParser.prototype.push = function (bytes) {
    var out = [], b = this.buf;
    for (var i = 0; i < bytes.length; i++) b.push(bytes[i]);
    for (;;) {
      while (b.length && b[0] !== 0x55) b.shift();
      if (b.length < 4) break;
      var len = b[1] | ((b[2] & 0x03) << 8);
      if (len < 13 || len > 1000 || crc8([b[0], b[1], b[2]]) !== b[3]) { b.shift(); continue; }
      if (b.length < len) break;
      var frame = Uint8Array.from(b.slice(0, len)), f = parseFrame(frame);
      if (f && f.ok) { f.raw = frame; out.push(f); b.splice(0, len); } else b.shift();
    }
    if (b.length > 4096) b.length = 0;
    return out;
  };

  /* האם המסגרת מהגימבל דורשת תשובה (ביטים 5-6 של TYPE הם 2, כמו 0x40) */
  function needsReply(f) { return !!f && f.ok && (f.type & 0x80) === 0 && ((f.type >> 5) & 0x03) === 2; }

  /* תשובה כללית: אותו seq, cset, cid, מקור ויעד מוחלפים, TYPE=0x80, payload של קוד הצלחה 0 */
  function ackFrame(f) {
    return buildFrame({ src: f.dst, dst: f.src, type: 0x80, cset: f.cset, cid: f.cid, payload: [0x00], seq: f.seq });
  }

  function hex(bytes) {
    return Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(' ');
  }

  var api = {
    crc8: crc8, crc16: crc16, buildFrame: buildFrame, stickValue: stickValue, stickFrame: stickFrame,
    centerFrame: centerFrame, pushFrames: pushFrames, parseFrame: parseFrame, parseAttitude: parseAttitude, hex: hex, StreamParser: StreamParser, needsReply: needsReply, ackFrame: ackFrame,
    UUID: { service: 0xfff0, notify: 0xfff4, write: 0xfff5 }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DJIProtocol = api;
})(typeof self !== 'undefined' ? self : globalThis);
