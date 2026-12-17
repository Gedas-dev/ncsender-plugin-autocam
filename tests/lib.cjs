/* Runs the real engine, simulator and worker code in Node, and reads the G-code it makes with a reader and a
   stock model of its own, so that the two can check each other. */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..');
// Run directly, not in a vm context: there every Math.round goes through the sandbox, and the simulator is made of them.
// Its grid is coarser and it keeps 2 playback frames instead of 150; FULL=1 runs it exactly as the window does.
const ctx = globalThis;
ctx.self = ctx;
let out = [];
ctx.postMessage = (m) => out.push(m);
for (const f of ['clipper.js', 'autocam-engine.js', 'autocam-sim.js', 'autocam-worker.js']) {
  let src = fs.readFileSync(path.join(ROOT, 'lib', f), 'utf8');
  if (f === 'autocam-sim.js' && !process.env.FULL) {
    const coarse = src.replace('var MAX_CELLS = 160000;', 'var MAX_CELLS = 40000;').replace('var FRAMES = 150;', 'var FRAMES = 2;');
    if (coarse.length !== src.length - 1 - 2) throw Error('the simulator names its grid and frames differently now');
    src = coarse;
  }
  vm.runInThisContext(src, { filename: f });
}
function call(type, p) { out = []; ctx.onmessage({ data: Object.assign({ id: 1, type }, p) }); const r = out[out.length - 1]; if (r.error) throw Error(r.error); return r.data; }

// ---- parts: stacked layers from the bottom up, each a list of closed outlines (holes included, even-odd)
const circ = (x, y, r, n = 64) => Array.from({ length: n }, (_, i) => [x + r * Math.cos(2 * Math.PI * i / n), y + r * Math.sin(2 * Math.PI * i / n)]);
const rect = (a, b, c, d) => [[a, b], [c, b], [c, d], [a, d]];
function part(layers, cone) {
  const R = ctx.AutoCAM.Region, pos = [], nrm = [], idx = [], faces = [];
  const V = (x, y, z, n) => { pos.push(x, y, z); nrm.push(...n); return pos.length / 3 - 1; };
  const T = (a, b, c) => { idx.push(a, b, c); };
  const ls = layers.map((l) => ({ z0: l.z0, z1: l.z1, reg: R.evenOdd(l.region.map((p) => p.map((q) => ({ x: q[0], y: q[1] })))) }));
  const cap = (reg, z, up) => {
    if (!reg.length || Math.abs(R.area(reg)) < 1e-6) return;
    const s = idx.length / 3, ys = [...new Set(reg.flat().map((q) => q.y))].sort((a, b) => a - b);
    for (let k = 0; k + 1 < ys.length; k++) {
      const y0 = ys[k], y1 = ys[k + 1], ym = (y0 + y1) / 2, e = [];
      if (y1 - y0 < 1e-7) continue;
      for (const p of reg) for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; if ((a.y > ym) !== (b.y > ym)) { const f = (y) => a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y); e.push([f(ym), f(y0), f(y1)]); } }
      e.sort((a, b) => a[0] - b[0]);
      for (let i = 0; i + 1 < e.length; i += 2) { const n = [0, 0, up ? 1 : -1], a = V(e[i][1], y0, z, n), b = V(e[i + 1][1], y0, z, n), c = V(e[i + 1][2], y1, z, n), d = V(e[i][2], y1, z, n); T(a, b, c); T(a, c, d); }
    }
    faces.push({ first: s, last: idx.length / 3 - 1 });
  };
  ls.forEach((l, i) => {
    const below = i ? ls[i - 1].reg : [], above = i + 1 < ls.length ? ls[i + 1].reg : [];
    cap(R.diff(l.reg, below), l.z0, false);
    // cone: { z, x, y, r, tip }: the floor of that hole is a cone, as a drill leaves it
    let top = R.diff(l.reg, above);
    if (cone && Math.abs(cone.z - l.z1) < 1e-9) {
      const c = circ(cone.x, cone.y, cone.r), s = idx.length / 3, k = Math.hypot(cone.r, cone.tip);
      top = R.diff(top, [c.map((q) => ({ x: q[0], y: q[1] }))]);
      for (let j = 0; j < c.length; j++) { const a = c[j], b = c[(j + 1) % c.length], n = [(cone.x - a[0]) / cone.r * cone.tip / k, (cone.y - a[1]) / cone.r * cone.tip / k, cone.r / k]; T(V(cone.x, cone.y, cone.z - cone.tip, n), V(a[0], a[1], cone.z, n), V(b[0], b[1], cone.z, n)); }
      faces.push({ first: s, last: idx.length / 3 - 1 });
    }
    cap(top, l.z1, true);
    l.reg.forEach((p) => {
      const s = idx.length / 3, n = p.length, smooth = n > 40;
      for (let j = 0; j < n; j++) {
        const a = p[j], b = p[(j + 1) % n], dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy), N = [dy / L, -dx / L, 0];
        const A = V(a.x, a.y, l.z0, N), B = V(b.x, b.y, l.z0, N), C = V(b.x, b.y, l.z1, N), D = V(a.x, a.y, l.z1, N); T(A, B, C); T(A, C, D);
        if (!smooth) faces.push({ first: idx.length / 3 - 2, last: idx.length / 3 - 1 });
      }
      if (smooth) faces.push({ first: s, last: idx.length / 3 - 1 });
    });
  });
  return [{ attributes: { position: { array: pos }, normal: { array: nrm } }, index: { array: idx }, brep_faces: faces }];
}
const box = (w, d, z) => part([{ z0: 0, z1: z, region: [rect(0, 0, w, d)] }]);
const tool = (id, type, d, fl, ang) => ({ toolId: id, type, diameter: d, name: type, dimensions: Object.assign({}, fl ? { flute_length: fl } : {}, ang ? { taper_angle: ang } : {}) });
const CFG = { material: 'aluminum', origin: 'front-left', stockXY: 2, stockTop: 1, stockBottom: 1, leave: 0.2, skin: 1, safeZ: 5, rampAngle: 3, maxRpm: 24000, minRpm: 0, maxFeed: 2500, tools: {}, setups: '1', split: 0,
  frame: 6, web: 0.5, slopeStep: 0.5, zZero: 'top', opTools: {}, opsOff: {}, outside: 'auto', tabs: true, tabHeight: 2, tabWidth: 6 };
const MACHINE = { maxRpm: 24000, minRpm: 0, maxFeed: 2500, maxZFeed: 0, rapidRate: 3000, toolChangeS: 60, topZ: -5 };
function run(meshes, tools, cfg, flip, machine) {
  call('load', { meshes });
  const c = Object.assign({}, CFG, cfg), r = call('plan', { up: '+Z', flip: flip || null, ncTools: tools, cfg: c, machine: Object.assign({}, MACHINE, machine), name: 'test', placement: [] });
  r.sims = r.plans.map((_, i) => call('simulate', { index: i }).checks);
  r.cfg = c; r.tools = tools; r.flip = flip;
  return r;
}

// ---- the program, read line by line. Positions in work coordinates; up = at the top of the machine.
function read(g) {
  let m = null, p = { x: null, y: null, z: null, up: false }, f = 0, t = 0, pendingT = 0, on = false, op = ''; const segs = [], bad = [], order = [];
  g.split('\n').forEach((l, i) => {
    const c = /^\((.*)\)$/.exec(l); if (c) { if (/ - T\d+ /.test(c[1])) { op = c[1].replace(/ - T\d+ .*/, ''); order.push(op); } return; }
    if (!l) return;
    const w = l.match(/[A-Z]-?[\d.]+/g) || [];
    if (w.join(' ') !== l) bad.push(i + 1 + ': ' + l);
    if (/^G53 /.test(l)) { if (!/^G53 G0 Z-?[\d.]+$/.test(l)) bad.push(l); m = 'G0'; p = { x: p.x, y: p.y, z: null, up: true }; segs.push({ m: 'top', b: p, t, on, op, ln: i + 1, z: +l.slice(8) }); return; }
    let mv = false; const q = { x: p.x, y: p.y, z: p.z, up: p.up };
    for (const x of w) {
      const v = +x.slice(1);
      if (x[0] === 'G' && (v === 0 || v === 1)) m = 'G' + v; else if (x === 'G4') return;
      else if (x[0] === 'X') { q.x = v; mv = true; } else if (x[0] === 'Y') { q.y = v; mv = true; } else if (x[0] === 'Z') { q.z = v; q.up = false; mv = true; }
      else if (x[0] === 'F') f = v; else if (x[0] === 'T') pendingT = v; else if (x === 'M6') { /* T is on the same line */ } else if (x === 'M3') on = true; else if (x === 'M5') on = false;
    }
    if (/M6/.test(l)) t = pendingT;
    if (mv) { segs.push({ m, a: p, b: q, f, t, on, op, ln: i + 1 }); p = q; }
  });
  return { segs, bad, order };
}
/** A height map of the block, cut by the program. h(x, y) in work coordinates; hits: rapids into stock. */
function cut(r, i, c = 0.5, start) {
  const s = r.plans[i].stock, o = r.plans[i].origin, W = Math.floor((s.x1 - s.x0) / c) + 1, D = Math.floor((s.y1 - s.y0) / c) + 1, map = start || new Float64Array(W * D).fill(s.z1 - o.z), hits = [], tl = {};
  const X0 = s.x0 - o.x, Y0 = s.y0 - o.y;
  r.tools.forEach((t) => { tl[t.toolId] = t; });
  for (const g of read(r.gcodes[i]).segs) {
    if (g.m === 'top' || g.a.x === null || g.b.z === null) continue;
    const t = tl[g.t], v = t.type === 'v-bit', rad = v && t.diameter < 1 ? 3.2 : t.diameter / 2, ang = (t.dimensions.taper_angle || (v ? 90 : t.type === 'drill' ? 118 : 180)) / 2 * Math.PI / 180, tan = t.type === 'flat' || t.type === 'surfacing' ? Infinity : Math.tan(ang);
    const az = g.a.z === null ? 200 : g.a.z, L = Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y), n = Math.max(1, Math.ceil(L / (c * 0.7)));
    for (let k = 0; k <= n; k++) {
      const x = g.a.x + (g.b.x - g.a.x) * k / n - X0, y = g.a.y + (g.b.y - g.a.y) * k / n - Y0, z = az + (g.b.z - az) * k / n;
      for (let a = Math.max(0, Math.ceil((x - rad) / c)); a <= Math.min(W - 1, (x + rad) / c); a++) for (let b = Math.max(0, Math.ceil((y - rad) / c)); b <= Math.min(D - 1, (y + rad) / c); b++) {
        const d = Math.hypot(a * c - x, b * c - y); if (d > rad - 0.01) continue;
        const zz = tan === Infinity ? z : z + d / tan;
        if (map[a * D + b] > zz + 1e-4) { if (g.m === 'G0' && map[a * D + b] > zz + 0.04) hits.push(g.ln); map[a * D + b] = zz; }
      }
    }
  }
  return { map, W, D, c, X0, Y0, hits, at: (x, y) => map[Math.round((x - X0) / c) * D + Math.round((y - Y0) / c)] };
}
/** What every program has to keep to, whatever the part, the tools and the settings. Returns a list of what it does not. */
function faults(r, i) {
  const p = r.plans[i], g = read(r.gcodes[i]), c = r.sims[i], out = g.bad.map((b) => 'unreadable ' + b), S = g.segs, cfg = r.cfg, tl = {};
  r.tools.forEach((t) => { tl[t.toolId] = t; });
  const bottom = p.stock.z0 - p.origin.z, two = !!p.setup, past = Number(cfg.drillPast) || 0, into = two ? 0 : Math.max(0, -Number(cfg.skin) || 0);
  if (S[0].m !== 'top') out.push('the first move is not up to the top of the machine');
  if (S[S.length - 1].m !== 'G0' || S[S.length - 2].m !== 'top') out.push('the last move is not across at the top');
  let t = null;
  S.forEach((s, k) => {
    if (s.m === 'top') return;
    if (s.a.up && s.b.z !== null && (s.b.x !== s.a.x || s.b.y !== s.a.y)) out.push('line ' + s.ln + ': comes down from the top while it moves across');
    if (s.a.x === null && !s.a.up) out.push('line ' + s.ln + ': moves across before it is up');
    if (s.t !== t) { if (!s.a.up) out.push('line ' + s.ln + ': the first move with T' + s.t + ' does not start at the top'); t = s.t; }
    if (s.m === 'G1' && !(s.f > 0)) out.push('line ' + s.ln + ': feed with no feed rate');
    if (s.m === 'G1' && !s.on) out.push('line ' + s.ln + ': cuts with the spindle off');
    const deep = tl[s.t] && tl[s.t].type === 'drill' ? Math.max(into, two ? 0 : past) : into;
    if (s.b.z !== null && s.b.z < bottom - deep - 0.011) out.push('line ' + s.ln + ': ' + s.op + ' goes ' + (bottom - s.b.z).toFixed(2) + ' mm under the stock');
  });
  if (c.gougeMax > 0.05) out.push('cuts ' + c.gougeMax.toFixed(2) + ' mm into the part');
  if (c.rapids.length) out.push(c.rapids.length + ' rapids through material');
  if (c.flute.length) out.push('deeper than the flutes: ' + c.flute[0].op);
  if (c.table.length) out.push('the simulation finds cuts into the table');
  if (c.gcode.length) out.push('G-code refused: ' + c.gcode[0].text);
  const free = g.order.indexOf('Cut free');
  if (free >= 0 && free !== g.order.length - 1) out.push('works on after cutting the part free: ' + g.order.join(', '));
  return out.slice(0, 5);
}
async function step(file) {
  const occt = await require(path.join(ROOT, 'lib', 'occt-import-js.js'))({ wasmBinary: fs.readFileSync(path.join(ROOT, 'lib', 'occt-import-js.wasm')) });
  return occt.ReadStepFile(new Uint8Array(fs.readFileSync(file)), { linearUnit: 'millimeter', linearDeflectionType: 'absolute_value', linearDeflection: 0.01, angularDeflection: 0.1 }).meshes;
}
module.exports = { ROOT, ctx, call, circ, rect, part, box, tool, CFG, MACHINE, run, read, cut, faults, step, A: ctx.AutoCAM };
