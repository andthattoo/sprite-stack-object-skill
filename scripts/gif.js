#!/usr/bin/env node
// Writes a looping GIF per object of a sprite stack viewer page: lit, outlined, on the dark ground.
//
//   node gif.js <viewer.html> [objectId] [outDir] [--still]
//
// The object makes one full turn while its animation plays; an animated object's GIF lasts a whole number of its loops
// so the end meets the start. --still keeps the turn at 35 degrees and shows the animation alone.
// Output is <id>.gif (or <id>-still.gif), 20 frames a second. Needs only Node (no packages).
const fs = require("fs"), path = require("path");
const args = process.argv.slice(2).filter(a => a !== "--still"), still = process.argv.includes("--still");
const file = args[0], only = args[1], outDir = args[2] || path.dirname(path.resolve(file || "."));
if (!file) { console.error("usage: node gif.js <viewer.html> [objectId] [outDir] [--still]"); process.exit(2); }
const html = fs.readFileSync(file, "utf8").split("\r").join("");
const core = html.split("//CORE-START")[1].split("//CORE-END")[0];
const objText = (html.split("var OBJECTS = [")[1] || "").split("\n];")[0];
const C = new Function(core + "\nreturn { set: function (w, h, c, v) { W = w; H = h; COUNT = c; VIEW = v; }," +
  " height: function (b) { HEIGHT = b; }," +
  " prepareSheet: typeof prepareSheet === 'function' ? prepareSheet : measureSheet," +
  " blinkStack: typeof blinkStack === 'function' ? blinkStack : function () {}," +
  " frameOf: typeof frameOf === 'function' ? frameOf : function (s) { return s; }," +
  " lightStack: lightStack, drawSlice: drawSlice, drawStack: drawStack, outlineStack: outlineStack, OBJECTS: [" + objText + "\n] };")();
const BG = [26, 31, 39], FPS = 20;

function lzw(idx) {
  const out = [], clear = 256, eoi = 257;
  let cur = 0, bits = 0, size = 9, next = eoi + 1, table = new Map();
  function emit(c) { cur |= c << bits; bits += size; while (bits >= 8) { out.push(cur & 255); cur >>>= 8; bits -= 8; } }
  emit(clear);
  let prefix = idx[0];
  for (let i = 1; i < idx.length; i++) {
    const k = idx[i], key = prefix << 8 | k, hit = table.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix);
    if (next === 4096) { emit(clear); next = eoi + 1; size = 9; table = new Map(); }
    else { if (next >= (1 << size)) size++; table.set(key, next++); }
    prefix = k;
  }
  emit(prefix); emit(eoi);
  if (bits > 0) out.push(cur & 255);
  return Buffer.from(out);
}

// frames: RGB buffers of w x h. The palette is the 256 most common colours; the rest map to the nearest one.
function gif(out, frames, w, h) {
  const hist = new Map();
  for (const f of frames) for (let i = 0; i < f.length; i += 3) {
    const key = (f[i] >> 3) << 10 | (f[i + 1] >> 3) << 5 | (f[i + 2] >> 3);
    let e = hist.get(key); if (!e) hist.set(key, e = [0, 0, 0, 0]);
    e[0]++; e[1] += f[i]; e[2] += f[i + 1]; e[3] += f[i + 2];
  }
  const top = [...hist.values()].sort((a, b) => b[0] - a[0]).slice(0, 256).map(e => [Math.round(e[1] / e[0]), Math.round(e[2] / e[0]), Math.round(e[3] / e[0])]);
  const pal = Buffer.alloc(768); top.forEach((c, n) => { pal[n * 3] = c[0]; pal[n * 3 + 1] = c[1]; pal[n * 3 + 2] = c[2]; });
  const cache = new Map();
  function nearest(r, g, b) {
    const key = r << 16 | g << 8 | b; let v = cache.get(key); if (v !== undefined) return v;
    let best = 0, bd = 1e9;
    for (let n = 0; n < top.length; n++) { const c = top[n], d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2; if (d < bd) { bd = d; best = n; } }
    cache.set(key, best); return best;
  }
  const delay = Math.round(100 / FPS), parts = [Buffer.from("GIF89a")];
  const lsd = Buffer.alloc(7); lsd.writeUInt16LE(w, 0); lsd.writeUInt16LE(h, 2); lsd[4] = 0xf7; parts.push(lsd, pal);
  parts.push(Buffer.from([0x21, 0xff, 11]), Buffer.from("NETSCAPE2.0"), Buffer.from([3, 1, 0, 0, 0]));
  for (const f of frames) {
    const idx = new Uint8Array(w * h);
    for (let p = 0; p < idx.length; p++) idx[p] = nearest(f[p * 3], f[p * 3 + 1], f[p * 3 + 2]);
    const id = Buffer.alloc(10); id[0] = 0x2c; id.writeUInt16LE(w, 5); id.writeUInt16LE(h, 7);
    parts.push(Buffer.from([0x21, 0xf9, 4, 0, delay & 255, delay >> 8, 0, 0]), id, Buffer.from([8]));
    const data = lzw(idx);
    for (let o = 0; o < data.length; o += 255) { const n = Math.min(255, data.length - o); parts.push(Buffer.from([n]), data.subarray(o, o + n)); }
    parts.push(Buffer.from([0]));
  }
  parts.push(Buffer.from([0x3b]));
  fs.writeFileSync(out, Buffer.concat(parts));
  return fs.statSync(out).size;
}

const list = C.OBJECTS.filter(o => !only || o.id === only);
if (!list.length) { console.error("no object with id " + only + "; have: " + C.OBJECTS.map(o => o.id).join(", ")); process.exit(2); }
for (const O of list) {
  C.set(O.w, O.h, O.count, O.view);
  const sheet = C.prepareSheet(O.build(O.paints[0]), O.w, O.h, O.count);
  const V = O.view, px = O.pos[0], py = O.pos[1], k = O.lightScale || 1, scale = V <= 160 ? 4 : 2, S = V * scale;
  const loop = sheet.loop > 0 ? sheet.loop : 0;
  if (still && !loop) { console.log(O.id + ": no animation, skipped"); continue; }
  // a turning GIF lasts at least 3.6 s; an animated one lasts whole loops
  const secs = loop ? loop * (still ? 1 : Math.max(1, Math.ceil(3.6 / loop))) : 3.6, count = Math.round(secs * FPS), frames = [];
  for (let n = 0; n < count; n++) {
    const t = n / FPS, turn = (still ? 35 : n * 360 / count) * Math.PI / 180;
    const hb = new Uint8Array(V * V), b = new Uint8ClampedArray(V * V * 4);
    C.height(hb); C.drawStack(b, sheet, px, py, turn, 0.75, 1, t); C.height(null);
    C.blinkStack(b, sheet, t);
    C.outlineStack(b, [6, 8, 14]);
    C.lightStack(b, hb, sheet, 315, k);
    C.drawSlice(b, C.frameOf(sheet, t), O.shadowSlice, px + 3, py + 3, turn, 0.75, 0, [0, 0, 0, 120]);
    const f = Buffer.alloc(S * S * 3);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = (Math.floor(y / scale) * V + Math.floor(x / scale)) * 4, al = b[i + 3] / 255, o = (y * S + x) * 3;
      for (let c = 0; c < 3; c++) f[o + c] = Math.round(b[i + c] * al + BG[c] * (1 - al));
    }
    frames.push(f);
  }
  const out = path.join(outDir, O.id + (still ? "-still" : "") + ".gif");
  const bytes = gif(out, frames, S, S);
  console.log(O.id + ": " + count + " frames, " + S + " px, " + Math.round(bytes / 1024) + " KB  " + out);
}
