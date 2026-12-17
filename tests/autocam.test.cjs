/* Checks of the cutting engine, the simulator and the files of the plugin. Usage: node tests/autocam.test.cjs [word in the name] */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const { ROOT, circ, rect, part, box, tool, run, read, cut, faults, step, A, ctx } = require('./lib.cjs');
const only = process.argv[2] || '';
let passed = 0, failed = 0; const t0 = Date.now(), list = [];
const test = (name, fn) => list.push([name, fn]);
const ops = (r, i) => r.plans[i || 0].ops.map((o) => o.name);
const clean = (r) => { r.plans.forEach((p, i) => assert.deepStrictEqual(faults(r, i), [], 'setup ' + (i + 1))); return r; };
const says = (r, re, i) => r.plans[i || 0].warnings.some((w) => re.test(w));
const lowest = (r, name, i) => Math.min(...read(r.gcodes[i || 0]).segs.filter((s) => s.m !== 'top' && new RegExp(name).test(s.op) && s.b.z !== null).map((s) => s.b.z));
const M6 = tool(1, 'flat', 6, 22), V90 = tool(3, 'v-bit', 0.1, 0, 90), V30 = tool(3, 'v-bit', 0.1, 0, 30);
const THROUGH = { skin: -0.2 };

test('cut around: a single end mill of any size cuts the part out, with tabs', () => {
  for (const d of [2, 3, 3.175, 4, 5, 6, 6.35, 8, 9.5, 10, 12, 12.7]) {
    const r = clean(run(box(60, 40, 6), [tool(1, 'flat', d, 30)], { stockXY: 20, skin: -0.2 }));
    assert(ops(r).includes('Cut around') && ops(r)[ops(r).length - 1] === 'Cut free', 'Ø' + d + ': ' + ops(r));
    assert.strictEqual(r.plans[0].problems.length, 0); assert(r.plans[0].tabs.length >= 2, 'Ø' + d + ' has tabs'); assert(r.sims[0].uncutArea < 1, 'Ø' + d + ' leaves ' + r.sims[0].uncutArea);
    // The slot is open right down, all the way round, but for the tabs.
    const m = cut(r, 0), R = d / 2; let shut = 0, n = 0;
    for (let x = -R; x <= 60 + R; x += 0.5) for (const y of [-R, 40 + R]) { n++; if (m.at(x + 20, y + 20) > -6.9) shut++; }
    assert(shut < n * 0.45 && shut > 0, 'Ø' + d + ': shut ' + shut + ' of ' + n); assert.strictEqual(m.hits.length, 0);
  }
});
test('cut out: when the outside cannot be cut all the way down it is a problem, not a ready job', () => {
  const deep = run(box(50, 40, 20), [tool(1, 'flat', 6, 25), tool(2, 'flat', 4, 8)], { opTools: { rough: 2 } });
  assert(/not cut out/.test(deep.plans[0].problems.join())); assert(/8 mm of flute/.test(deep.plans[0].problems.join()));
  assert(lowest(deep, 'Clear') >= -9.001, 'a tool with 8 mm of flute goes 8 mm deep, not ' + lowest(deep, 'Clear'));
  assert(lowest(deep, 'Finish') >= -9.001); assert.deepStrictEqual(faults(deep, 0), []); assert(deep.sims[0].uncutArea > 100, 'and the simulation shows what is left');
  assert.strictEqual(run(box(50, 40, 6), [M6], {}).plans[0].problems.length, 0);
});
test('table: no drill, spot drill or V-bit goes through the stock unless the setting allows a drill to', () => {
  const p = part([{ z0: 0, z1: 5, region: [rect(0, 0, 50, 40), circ(20, 20, 5)] }]), drill = tool(2, 'drill', 10, 60);
  for (const cfg of [{}, THROUGH, { skin: 0 }]) for (const tl of [[M6, drill, V30], [tool(1, 'flat', 12, 22), drill, V30]]) clean(run(p, tl, Object.assign({ stockXY: 16 }, cfg)));
  // Nothing to mill it with: drilled as far as it may go, and said.
  const big = run(p, [tool(1, 'flat', 12, 22), drill, V30], {}); assert(ops(big).some((n) => /^Drill/.test(n)) && says(big, /last 4\.1 mm stays cone-shaped.*at least 3\.1 mm/)); assert(Math.abs(lowest(big, 'Drill') + 5) < 0.01);
  // An end mill fits: milled, and why.
  const small = run(p, [M6, drill], THROUGH); assert(!ops(small).some((n) => /^Drill/.test(n)) && says(small, /milled by.*3\.1 mm into the table/));
  // Allowed: drilled right through.
  const yes = clean(run(p, [M6, drill, V30], { skin: -0.2, drillPast: 4, stockXY: 10 })); assert(ops(yes).some((n) => /^Drill/.test(n)) && lowest(yes, 'Drill') < -6 - 3); assert(lowest(yes, 'Spot') >= -4.01, 'a mark of at most 3 mm: ' + lowest(yes, 'Spot'));
});
test('table: a narrow slot right through is engraved no deeper than the stock', () => {
  const p = part([{ z0: 0, z1: 2, region: [rect(0, 0, 60, 40), rect(15, 18, 45, 20.8)] }]);
  for (const a of [30, 60, 90]) { const r = clean(run(p, [M6, tool(3, 'v-bit', 0.1, 0, a)], {})); assert(ops(r).includes('Engrave') && lowest(r, 'Engrave') >= -2.001 && lowest(r, 'Engrave') < -1.7, a + '°: ' + lowest(r, 'Engrave')); }
});
test('the simulation reports a cut into the table by itself', () => {
  const r = run(box(30, 20, 5), [M6], {}), E = ctx.AutoCAM, mesh = E.readMesh({ meshes: box(30, 20, 5) }, '+Z'), model = E.analyze(mesh), tl = E.buildTools([M6], {}, 'aluminum');
  const p = E.plan(model, tl, { maxRpm: 24000, maxFeed: 2500, rapidRate: 3000, toolChangeS: 0 }, { skin: 0 });
  const sim = (x) => ctx.AutoCAMSim.simulate(x, mesh, { rapidRate: 3000, toolChangeS: 0 }).checks;
  assert.strictEqual(sim(p).table.length, 0); p.ops[p.ops.length - 1].moves.push({ r: 0, x: 40, y: 10, z: 5, f: 100 }, { r: 0, x: 31, y: 10, z: -1.5, f: 100 });
  const t = sim(p).table; assert(t.length === 1 && Math.abs(t[0].depth - 1.5) < 1e-6); assert.strictEqual(r.sims[0].table.length, 0);
});
test('blind holes: a flat bottom is milled flat; with no end mill for it the drill stops on the floor; a drilled bottom is drilled', () => {
  const flat = part([{ z0: 0, z1: 4, region: [rect(0, 0, 50, 40)] }, { z0: 4, z1: 12, region: [rect(0, 0, 50, 40), circ(20, 20, 4)] }]), d8 = tool(2, 'drill', 8, 60);
  const a = clean(run(flat, [M6, d8], {})); assert(!ops(a).some((n) => /^Drill/.test(n)) && says(a, /flat bottom: milled by/)); assert(Math.abs(cut(a, 0).at(22, 22) + 9) < 0.02);
  const b = clean(run(flat, [tool(1, 'flat', 10, 22), d8], {})); assert(Math.abs(lowest(b, 'Drill') + 9) < 0.01 && says(b, /last 2\.5 mm stays cone-shaped/));
  const tip = 4 / Math.tan(59 * Math.PI / 180), cone = part([{ z0: 0, z1: 4, region: [rect(0, 0, 50, 40)] }, { z0: 4, z1: 12, region: [rect(0, 0, 50, 40), circ(20, 20, 4)] }], { z: 4, x: 20, y: 20, r: 4, tip });
  const c = clean(run(cone, [M6, d8, V30], {})); assert(ops(c).some((n) => /^Drill/.test(n)) && Math.abs(lowest(c, 'Drill') + 9 + tip) < 0.03 && !says(c, /cone-shaped|flat bottom/), 'drilled to the modelled point: ' + lowest(c, 'Drill'));
  // A stepped hole: the point of the big drill may not cut the shoulder.
  clean(run(part([{ z0: 0, z1: 5, region: [rect(0, 0, 50, 40), circ(20, 20, 2)] }, { z0: 5, z1: 12, region: [rect(0, 0, 50, 40), circ(20, 20, 4)] }]), [tool(1, 'flat', 10, 22), d8, tool(4, 'drill', 4, 40)], {}));
});
test('two setups: the part comes out at its real thickness, with Z zero on the top or on the table, faced or not', () => {
  const tl = [tool(1, 'flat', 6.35, 22)];
  for (const z of ['top', 'bed']) for (const f of ['X', 'Y']) for (const off of [{}, { face: true }]) {
    const r = clean(run(box(40, 30, 10), tl, { setups: f, zZero: z, opsOff: off }, f)), s = r.plans[0].stock, H = s.z1 - s.z0, a = cut(r, 0), bed = z === 'bed', bottom = bed ? 0 : -H, high = Math.max(...a.map), block = high - bottom;
    const n = a.map.length, under = new Float64Array(n), top = new Float64Array(n), base = bed ? 0 : -block;
    for (let i = 0; i < a.W; i++) for (let j = 0; j < a.D; j++) { const k = (f === 'Y' ? a.W - 1 - i : i) * a.D + (f === 'X' ? a.D - 1 - j : j); under[i * a.D + j] = base + high - a.map[k]; top[i * a.D + j] = base + block; }
    const b = cut(r, 1, 0.5, top), mid = Math.round(a.W / 2) * a.D + Math.round(a.D / 2), want = off.face ? 12 : 10;
    assert(Math.abs(b.map[mid] - under[mid] - want) < 0.02, [z, f, JSON.stringify(off), 'thickness', b.map[mid] - under[mid]].join(' ')); assert.strictEqual(a.hits.length + b.hits.length, 0);
    const web = Math.round((6 + 4) / 0.5) * a.D + Math.round(a.D / 2); assert(Math.abs(b.map[web] - under[web] - 0.5) < 0.02, 'web ' + (b.map[web] - under[web]));
  }
});
test('two setups: a through hole is drilled from both sides and meets, without going into the table', () => {
  const p = part([{ z0: 0, z1: 12, region: [rect(0, 0, 50, 40), circ(20, 20, 5)] }]), r = clean(run(p, [tool(1, 'flat', 12, 22), tool(2, 'drill', 10, 60), V90], { setups: 'X' }, 'X'));
  assert(ops(r, 0).some((n) => /^Drill/.test(n)) && ops(r, 1).some((n) => /^Drill/.test(n)));
  const full = (i) => -lowest(r, 'Drill', i) - 1 - 5 / Math.tan(59 * Math.PI / 180); // full width below the part's own top on that side
  assert(full(0) + full(1) > 12.2, 'full width ' + full(0) + ' from one side and ' + full(1) + ' from the other');
});
test('start and tool change: first up to the top of the machine, then across, then down', () => {
  const r = run(box(40, 30, 6), [M6, tool(4, 'surfacing', 25)], {}, null, { topZ: -3 }), L = r.gcodes[0].split('\n').filter((l) => l && l[0] !== '(');
  assert.deepStrictEqual(L.slice(0, 7), ['G21 G90 G94 G17', 'G54', 'G53 G0 Z-3', 'M5', 'M6 T4', L[5], 'G4 P3']); assert.strictEqual(L[7], 'G53 G0 Z-3'); assert(/^G0 X-?[\d.]+ Y-?[\d.]+$/.test(L[8])); assert(/^G0 Z[\d.]+$|^Z[\d.]+$/.test(L[9]), L[9]);
  assert.deepStrictEqual(L.slice(-4), ['G53 G0 Z-3', 'M5', 'G0 X0 Y0', 'M30']);
  const k = L.indexOf('M6 T1'); assert.deepStrictEqual([L[k - 2], L[k - 1], L[k + 3]], ['G53 G0 Z-3', 'M5', 'G53 G0 Z-3']);
  assert(!/^G0 Z5/m.test(r.gcodes[0].split('M6')[0]));
});
test('tabs: only where there is stock for them to hold on to, and said when there is none', () => {
  const none = clean(run(box(60, 40, 6), [tool(1, 'flat', 3.175, 15)], { stockXY: 2, skin: -0.2, outside: 'cut' })); assert.strictEqual(none.plans[0].tabs.length, 0); assert(says(none, /No holding tabs/) && !says(none, /keep the part in the stock/));
  const yes = clean(run(box(60, 40, 6), [tool(1, 'flat', 3.175, 15)], { stockXY: 7, skin: -0.2, outside: 'cut' })), m = cut(yes, 0); assert(yes.plans[0].tabs.length >= 3 && says(yes, /keep the part in the stock/));
  yes.plans[0].tabs.forEach((t) => { const x = t.x + 7, y = t.y + 7, out = (k) => m.at(x + (t.x < 0.1 ? -k : t.x > 59.9 ? k : 0), y + (t.y < 0.1 ? -k : t.y > 39.9 ? k : 0)); for (const k of [1, 2.5, 4, 5.5]) assert(out(k) > -5.1, 'the tab at ' + [t.x, t.y] + ' stands ' + k + ' mm out: ' + out(k)); });
});
test('order: cutting right through, the last millimetre round the part is cut after everything else', () => {
  const p = part([{ z0: 0, z1: 6, region: [rect(0, 0, 60, 45), circ(15, 15, 3)] }, { z0: 6, z1: 10, region: [rect(0, 0, 60, 45), circ(15, 15, 3), rect(28, 10, 52, 35)] }]);
  for (const cfg of [{ stockXY: 2 }, { stockXY: 12 }, { stockXY: 12, outside: 'clear' }]) {
    const r = clean(run(p, [M6, tool(2, 'flat', 3, 15), tool(4, 'drill', 6, 60)], Object.assign({ skin: -0.2, drillPast: 3 }, cfg))), o = ops(r);
    assert.strictEqual(o[o.length - 1], 'Cut free'); assert(o.some((n) => /^Drill/.test(n)) && o.includes('Finish corners')); assert(lowest(r, '^(Cut|Clear) around') >= -10.001, 'before that 1 mm holds it: ' + lowest(r, '^(Cut|Clear) around')); assert(lowest(r, 'Cut free') <= -11.19);
    const m = cut(r, 0); assert(m.at(cfg.stockXY + 30, cfg.stockXY - 1.5) <= -11.19 || r.plans[0].tabs.length);
  }
  assert(!ops(run(p, [M6], {})).includes('Cut free'), 'with a skin left nothing is cut free');
});
test('order: the walls are finished down to that last millimetre, not into it, and the corners of the outline go all the way down', () => {
  const r = clean(run(box(60, 40, 6), [M6], { stockXY: 12, skin: -0.2 })), fin = read(r.gcodes[0]).segs.filter((s) => s.m === 'G1' && s.op === 'Finish walls');
  assert(Math.abs(Math.min(...fin.map((s) => s.b.z)) + 6) < 0.001, 'finished to ' + Math.min(...fin.map((s) => s.b.z))); const len = fin.filter((s) => s.a.z === s.b.z).reduce((t, s) => t + Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y), 0); assert(len > 200, 'once round the part: ' + len);
  const L = part([{ z0: 0, z1: 6, region: [[[0, 0], [60, 0], [60, 20], [25, 20], [25, 45], [0, 45]]] }]), c = clean(run(L, [tool(1, 'flat', 12, 25), tool(2, 'flat', 3, 15)], { stockXY: 18, skin: -0.2, tabs: false }));
  assert(cut(c, 0, 0.25).at(18 + 26, 18 + 21) < -7.1, 'the inside corner is open to the bottom: ' + cut(c, 0, 0.25).at(18 + 26, 18 + 21));
});
test('what the simulation calls left uncut is really there, and what is there is called so', () => {
  for (let k = 0; k < 14; k++) { const r = run(box(30 + k * 2.3, 20 + k * 1.7, 6), [M6], { stockXY: k % 2 ? 14 : 2 + k % 3 }); assert(r.sims[0].uncutArea < 0.5, 'box ' + k + ': ' + r.sims[0].uncutArea); }
  const r = run(box(50, 40, 20), [tool(1, 'flat', 6, 25), tool(2, 'flat', 4, 8)], { opTools: { rough: 2 }, stockXY: 14 }); assert(r.plans[0].cutAround && r.sims[0].uncutArea > 300, 'a slot that stops too high: ' + r.sims[0].uncutArea);
});
test('holes: when the only end mill that fits a hole is not used in the job, the hole is drilled after all', () => {
  const p = part([{ z0: 0, z1: 5, region: [rect(0, 0, 50, 40), circ(20, 20, 2)] }]), r = clean(run(p, [M6, tool(2, 'flat', 3, 15), tool(4, 'drill', 4, 40)], { opsOff: { rest: true } }));
  assert(ops(r).some((n) => /^Drill/.test(n)) && says(r, /stays cone-shaped/) && !says(r, /NOT machined/), r.plans[0].warnings.join(' | '));
});
test('engraving: never deeper than the V-bit\'s flutes, counted from a top that is not faced', () => {
  const p = part([{ z0: 0, z1: 2, region: [rect(0, 0, 60, 40)] }, { z0: 2, z1: 12, region: [rect(0, 0, 60, 40), rect(15, 18, 45, 21)] }]);
  const r = clean(run(p, [M6, tool(3, 'v-bit', 0.1, 6, 30)], { stockTop: 3, opsOff: { face: true } })); assert(lowest(r, 'Engrave') >= -6.001 && lowest(r, 'Engrave') < -5.5, 'to ' + lowest(r, 'Engrave'));
});
test('flutes: clearing starts at the stock top when facing is off, no deeper per pass than the tool takes', () => {
  const p = part([{ z0: 0, z1: 4, region: [rect(0, 0, 60, 40)] }, { z0: 4, z1: 10, region: [rect(0, 0, 60, 40), rect(15, 8, 45, 32)] }]), r = clean(run(p, [tool(1, 'flat', 6.35, 22)], { stockTop: 4, opsOff: { face: true } }));
  const z = [...new Set(r.plans[0].ops.find((o) => o.key === 'profile').moves.filter((_, i) => i % 4 === 2).map((v) => +v.toFixed(3)))].sort((a, b) => b - a).filter((v) => v < 14), flat = read(r.gcodes[0]).segs.filter((s) => s.m === 'G1' && /around/.test(s.op) && s.a.z === s.b.z).map((s) => s.b.z), lv = [...new Set(flat)].sort((a, b) => b - a);
  assert(z.length && lv[0] >= -3.1751 && lv.every((v, i) => !i || lv[i - 1] - v <= 3.1751), 'levels ' + lv);
  assert(cut(r, 0).at(5, 5) > -0.01, 'the top that is not faced stays');
});
test('settings: nonsense, old and missing values give a safe program and never hang', () => {
  for (const c of [{ rampAngle: 0 }, { rampAngle: 'abc' }, { rampAngle: -5 }, { safeZ: 0 }, { safeZ: -2 }, { skin: 99 }, { skin: null }, { stockXY: NaN }, { leave: -1 }, { tabWidth: -3, skin: -0.2, stockXY: 14 }, { tabHeight: 0, skin: -0.2, stockXY: 14 }, { drillPast: 'x' }, { slopeStep: -1 }, { stockTop: '2' }]) {
    const r = run(box(30, 20, 6), [M6], c); r.cfg.skin = Math.min(1, Number(r.cfg.skin) || 0); assert.deepStrictEqual(faults(r, 0), [], JSON.stringify(c)); assert.strictEqual(r.plans[0].problems.length, 0, JSON.stringify(c));
  }
  for (const m of [{ maxFeed: 0 }, { maxFeed: NaN, maxRpm: NaN, minRpm: NaN }, { maxZFeed: 0.2 }]) assert.deepStrictEqual(faults(run(box(30, 20, 6), [M6], {}, null, m), 0), [], JSON.stringify(m));
  const thin = run(box(30, 20, 0.8), [M6], {}); assert(says(thin, /only 0\.8 mm high, so 0\.4 mm/) && ops(thin).includes('Clear around'));
  assert.strictEqual(A.sane({ rampAngle: 0 }).rampAngle, 0.5); assert.strictEqual(A.sane({}).skin, 1); assert.strictEqual(A.sane({ skin: -9 }).skin, -3); assert.strictEqual(A.sane(undefined).drillPast, 0);
});
test('drill feed: the feed shown is the feed used; one typed in is used as it is, never above the Z limit', () => {
  const p = part([{ z0: 0, z1: 5, region: [rect(0, 0, 40, 30), circ(20, 15, 2.5)] }]), tl = [tool(1, 'flat', 6, 22), tool(2, 'drill', 5, 60), V90];
  for (const [over, mach, want] of [[{}, {}, null], [{ 2: { rpm: 3000, feed: 300 } }, {}, 300], [{ 2: { feed: 300 } }, { maxZFeed: 120 }, 120]]) {
    const r = run(p, tl, { tools: over }, null, mach), d = r.plans[0].ops.find((o) => o.key === 'drill'), s = r.plans[0].ops.find((o) => o.key === 'spot'), S = read(r.gcodes[0]).segs.filter((x) => x.m === 'G1');
    for (const [o, re] of [[d, /^Drill/], [s, /^Spot/]]) { const used = [...new Set(S.filter((x) => re.test(x.op)).map((x) => x.f))]; assert.deepStrictEqual(used, [o.cutting.feed], o.name); }
    assert.strictEqual(d.cutting.feed, want || 95, 'without one typed in: a third of what its size would give');
  }
});
test('bodies that cross or touch are one solid part', () => {
  const a = part([{ z0: 0, z1: 6, region: [rect(0, 10, 60, 25)] }]), b = part([{ z0: 0, z1: 6, region: [rect(20, 0, 35, 35)] }]);
  const r = clean(run(a.concat(b), [M6], {})); assert(cut(r, 0).at(2 + 27, 2 + 17) > -1.01, 'the overlap is not cut away');
  clean(run(part([{ z0: 0, z1: 6, region: [rect(0, 0, 30, 30)] }]).concat(part([{ z0: 0, z1: 6, region: [rect(30, 5, 55, 20)] }])), [M6], {}));
  const E = ctx.AutoCAM, area = (m) => E.Region.area(E.section(E.readMesh({ meshes: m }, '+Z').tris, 3)); assert(Math.abs(area(a.concat(b)) - (60 * 15 + 15 * 35 - 15 * 15)) < 0.01);
});
test('drills and facing off: no rapid into the stock left on top', () => {
  const p = part([{ z0: 0, z1: 8, region: [rect(0, 0, 50, 40), circ(20, 20, 3)] }]);
  const r = clean(run(p, [tool(1, 'flat', 10, 25), tool(2, 'drill', 6, 60), V90], { stockTop: 4, opsOff: { face: true } })); assert.strictEqual(cut(r, 0).hits.length, 0); assert(!says(r, /rapid move/));
});
// More of them: PARTS=1500 SEED=7 node tests/autocam.test.cjs random
test('random parts and tools keep to every rule', () => {
  const PARTS = +process.env.PARTS || 40, broken = []; let seed = +process.env.SEED || 11; const R = () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = (a) => a[Math.floor(R() * a.length)], rr = (a, b) => Math.round((a + R() * (b - a)) * 10) / 10;
  for (let n = 0; n < PARTS; n++) {
    const W = rr(30, 60), D = rr(25, 45), H = rr(3, 12), z1 = rr(1, H - 1), hole = pick([2.5, 3, 5, 6]), hx = rr(8, 12), hy = rr(8, D - 8), px = rr(18, 20), deep = R() < 0.5;
    const ring = circ(hx, hy, hole / 2), pocket = rect(px, 5, rr(px + 6, W - 3), rr(12, D - 4)), p = part([{ z0: 0, z1, region: [rect(0, 0, W, D)].concat(deep ? [ring] : []) }, { z0: z1, z1: H, region: [rect(0, 0, W, D), ring, pocket] }]);
    const tl = [tool(1, 'flat', pick([4, 6, 6.35, 8, 10]), 25)]; if (R() < 0.6) tl.push(tool(2, 'flat', pick([2, 3, 3.175]), 14)); if (R() < 0.6) tl.push(tool(3, 'drill', hole, 50)); if (R() < 0.6) tl.push(tool(4, 'v-bit', pick([0.1, 6.35]), 8, pick([30, 60, 90]))); if (R() < 0.3) tl.push(tool(5, 'surfacing', 22));
    const cfg = { stockXY: pick([2, 5, 12]), skin: pick([1, 0, -0.2]), stockTop: pick([0, 1, 3]), outside: pick(['auto', 'cut', 'clear']), leave: pick([0, 0.2]), drillPast: pick([0, 0, 3]), zZero: pick(['top', 'bed']), opsOff: pick([{}, {}, { face: true }, { finish: true }, { rest: true }, { drill: true }]) }, flip = R() < 0.25 ? pick(['X', 'Y']) : null;
    const what = 'part ' + n + ' ' + JSON.stringify([W, D, H, z1, hole, deep, tl.map((t) => t.type + t.diameter + (t.dimensions.taper_angle || '')), cfg, flip]); let r;
    try { r = run(p, tl, cfg, flip); } catch (e) { broken.push(what + ' ' + e.message); continue; }
    r.plans.forEach((q, i) => { const f = faults(r, i).concat(q.problems); if (cut(r, i, 1).hits.length) f.push('rapids into stock, by the checker'); if (f.length) broken.push(what + ' setup ' + (i + 1) + ': ' + f[0]); });
  }
  assert.strictEqual(broken.length, 0, broken.length + ' of ' + PARTS + '\n' + broken.slice(0, 8).join('\n'));
});
test('the test sign (examples/sign.step): every toolpath, with the settings the README gives', async () => {
  const r = run(await step(path.join(ROOT, 'examples', 'sign.step')), [M6, tool(2, 'flat', 3.175, 15), tool(3, 'v-bit', 0.1, 0, 60), tool(4, 'surfacing', 25)], { material: 'wood', stockXY: 10, skin: -0.2 });
  clean(r); assert.deepStrictEqual(ops(r).slice().sort(), ['Clean up corners', 'Cut around', 'Cut free', 'Engrave', 'Face the top', 'Finish corners', 'Finish walls', 'Pocket']); assert(r.plans[0].tabs.length >= 3); assert.strictEqual(r.plans[0].problems.length, 0);
});
test('G-code check: refuses what grblHAL would, takes the moves this plugin writes', () => {
  const bad = (t) => ctx.AutoCAMSim.checkGcode(t).length; assert.strictEqual(bad('G53 G0 Z-5\nG0 X1 Y2\nG1 Z-1 F100\nM6 T1\n(a comment)\nM30\n'), 0); ['G5 X1', 'X1 Y', 'G0 X1 Ø', '(a (b) c)', 'M999'].forEach((t) => assert.strictEqual(bad(t), 1, t));
});

// ---- the files
const HTML = fs.readFileSync(path.join(ROOT, 'config.html'), 'utf8'), MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
test('buttons: Close is last in the top bar and every button has the one standard size', () => {
  const style = /<style>[\s\S]*?<\/style>/.exec(HTML)[0];
  assert(/<header class="ac-head">[\s\S]*?<button type="button" class="ac-btn" id="ac-close">Close<\/button>\s*<\/header>/.test(HTML)); assert.strictEqual((HTML.match(/id="ac-close"/g) || []).length, 1);
  assert(/\.ac-btn \{ border:[^}]*padding: 10px 16px; font: inherit; font-size: \.92rem;/.test(style));
  const own = [...style.matchAll(/([^{}]*\.ac-(?:btn|close)[^{}]*)\{([^}]*)\}/g)].filter((m) => !/^\s*(\/\*[\s\S]*\*\/\s*)?#ac-root \.ac-btn\s*$/.test(m[1]) && !/ac-pbtn/.test(m[1]) && !/padding-left: 10px; padding-right: 10px/.test(m[2])); // (on a phone the row of buttons is narrower) own.forEach((m) => assert(!/(^|[;\s])(padding|font-size|min-height|height|width)\s*:/.test(m[2]), m[1].trim()));
});
test('release: a push never replaces the files of a version that is already published', () => {
  const w = require('fs').readFileSync(require('path').join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8');
  const step = w.slice(w.indexOf('- name: Create or update release'), w.indexOf('- name: Announce on Discord'));
  const want = [/REBUILD: \$\{\{ github\.event_name == 'workflow_dispatch' && !inputs\.announce \}\}/, /if \[ "\$REBUILD" = "true" \]; then\s+gh release upload "\$TAG" dist\/\* --clobber/];
  if (!want.every((re) => re.test(step)) || step.split('--clobber').length !== 2) throw new Error('only Run workflow may build a published version again');
});

test('files: one version everywhere, updates can be found, release notes in ncSender\'s format', () => {
  const read2 = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8'), V = MANIFEST.version, README = read2('README.md'), NOTES = read2('latest_release.md'), REG = JSON.parse(read2('docs/registry-entry.json'));
  assert.strictEqual(MANIFEST.id, 'com.autocam.stepcam'); assert.strictEqual(MANIFEST.repository, 'https://github.com/Gedas-dev/ncsender-plugin-autocam'); assert(README.includes('**Version ' + V + '**')); assert.strictEqual(REG.version, V); assert.strictEqual(REG.id, MANIFEST.id); assert.deepStrictEqual(REG.platforms, MANIFEST.platforms);
  assert(NOTES.startsWith("## What's Changed\n")); NOTES.split('\n').filter((l) => l.startsWith('- ')).forEach((l) => assert(/^- \*\*[^*:]+\*\*: .+\.$/.test(l), l)); assert(!/`|simulat(ed|ion) only|tested in/i.test(NOTES)); assert(NOTES.trim().endsWith('/ncsender-plugin-autocam/v' + V + '/docs/demo.gif)'));
  [...README.matchAll(/\]\((docs\/[^)#]+|examples\/[^)]+)\)|src="([^"]+)"/g)].forEach((m) => assert(fs.existsSync(path.join(ROOT, m[1] || m[2])), m[1] || m[2]));
  const yml = read2('.github/workflows/release.yml'); ['config.html', 'manifest.json', 'logo.png', 'lib', 'licenses', 'examples'].forEach((f) => assert(yml.includes(f), 'the zip holds ' + f));
});

(async () => {
  for (const [name, fn] of list) {
    if (only && !name.includes(only)) continue;
    const t = Date.now();
    try { await fn(); passed++; console.log('ok   ' + name + ' (' + ((Date.now() - t) / 1000).toFixed(1) + ' s)'); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String(e && e.stack || e).split('\n').slice(0, 12).join('\n     ')); }
  }
  console.log('\n' + passed + ' passed, ' + failed + ' failed (' + Math.round((Date.now() - t0) / 1000) + ' s)'); process.exit(failed ? 1 : 0);
})();
