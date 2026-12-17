/* The real window in a browser against the pretend ncSender of sender.cjs. Needs Playwright (PLAYWRIGHT: where it is) and Chrome.
   Usage: node tests/window.test.cjs [folder for screenshots] */
'use strict';
const path = require('path'), fs = require('fs');
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const { Sender, ROOT } = require('./sender.cjs');
const SHOTS = process.argv[2]; if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
let n = 0, bad = 0;
const check = (name, ok, info) => { n++; if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok || info === undefined ? '' : ': ' + String(typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 500))); };
const tool = (id, type, d, fl, name) => ({ toolId: id, type, diameter: d, name: name || type + ' ' + d, dimensions: fl ? { flute_length: fl } : {} });
const M = { connected: true, homed: true, workspace: 'G54', g54: '-700,-900,-60', WCO: '-700,-900,-60', MPos: '-700,-900,-5' };
const SIGN = path.join(ROOT, 'examples', 'sign.step'), errors = [];
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const open = async (s, size) => { const p = await browser.newPage({ viewport: size || { width: 1440, height: 900 } }); p.on('pageerror', (e) => errors.push(e.message)); await p.goto(s.url); await p.waitForFunction(() => document.getElementById('ac-ver').textContent.includes('v')); await p.waitForTimeout(600); return p; };
  const T = (p, q) => p.$eval(q, (e) => e.innerText), off = (p, q) => p.$eval(q, (e) => e.disabled), shot = async (p, name) => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, name + '.png') }); };
  const file = async (p, f) => { await p.setInputFiles('#ac-file', f || SIGN); await p.waitForFunction(() => !document.querySelector('#ac-next').disabled, null, { timeout: 60000 }); };
  const sides = (p) => p.waitForFunction(() => /best/.test(document.querySelector('.ac-sidelist').innerText), null, { timeout: 120000 });
  const planned = (p) => p.waitForFunction(() => document.querySelector('.ac-seq') && !/Updating|Working out/.test(document.querySelector('#ac-panel').innerText), null, { timeout: 120000 });
  const checked = (p) => p.waitForFunction(() => /Ready to load|All checks|problem/.test((document.querySelector('.ac-verdict') || {}).innerText || ''), null, { timeout: 180000 });
  const toPlan = async (p) => { await p.click('#ac-next'); await p.click('#ac-next'); await planned(p); };

  // ---- nothing read from the machine: never a green tick for it; it is read as soon as the machine is there
  let s = await new Sender({ tools: [tool(1, 'flat', 6, 22), tool(2, 'flat', 3.175, 15)], init: { stockXY: 10, skin: -0.2, material: 'wood' } }).listen(), p = await open(s);
  check('Close is in the top bar, like every button 10 x 16 px', await p.evaluate(() => { const b = document.getElementById('ac-close').getBoundingClientRect(), h = document.querySelector('.ac-head').getBoundingClientRect(); return b.right > h.right - 40 && b.top >= h.top; }));
  await file(p); await sides(p); await p.waitForTimeout(500); await toPlan(p); await shot(p, '1-operations');
  const seq = await T(p, '.ac-seq');
  check('the sequence ends with Cut free, which cannot be switched off', /Cut free[\s\S]*$/.test(seq) && await p.$eval('input[data-opoff="free"]', (e) => e.disabled && e.checked), seq);
  check('tabs: how many, with a margin that leaves stock for them', /Holding tabs: \d tabs, 6 × 2 mm/.test(await T(p, '#ac-panel')));
  await p.click('#ac-next'); await checked(p); await p.waitForTimeout(400); let panel = await T(p, '#ac-panel'); await shot(p, '2-checks');
  check('not connected: speeds, feeds and travel are "not checked", not passed', /Speeds and feeds not checked/.test(panel) && /Not checked against the machine travel in X, Y, Z/.test(panel) && !/within the machine limits|Fits the machine travel/.test(panel), panel);
  check('and the table has a check of its own', /Never cuts deeper into the table than you set/.test(panel));
  s.machine = Object.assign({}, M); s.firmware = Sender.fw({ 30: 18000, 130: 100, 131: 60 });
  await p.waitForFunction(() => /limits were read/.test(document.getElementById('ac-status').innerText), null, { timeout: 15000 }); await planned(p); await p.click('#ac-next'); await checked(p); await p.waitForTimeout(1500); panel = await T(p, '#ac-panel');
  check('connected later: the limits are read, the plan keeps to them, and a job that does not fit is a problem', /Does not fit the machine travel/.test(panel) && /Speeds and feeds within the machine limits/.test(panel) && /\b18,?000 rpm/.test(panel) && await off(p, '#ac-next'), panel);
  check('while loading is blocked, saving and downloading are too, and say why', await off(p, '#ac-save') && await off(p, '#ac-download') && /failed checks/.test(await p.getAttribute('#ac-save', 'title')), await p.getAttribute('#ac-save', 'title'));
  await p.$eval('#ac-save', (e) => e.click()); await p.check('input[data-override]');
  check('"load anyway" opens all three', !(await off(p, '#ac-next')) && !(await off(p, '#ac-save')) && !(await off(p, '#ac-download')) && s.files.length === 0);
  await p.click('#ac-save'); await p.waitForTimeout(400); check('then it is saved under its own name', s.files.length === 1 && s.files[0].path === 'AutoCAM/sign.nc' && /\nG53 G0 Z-5\n/.test(s.files[0].content), s.files.map((f) => f.path));
  // ---- loading asks ncSender once more
  s.job = { status: 'running' }; await p.click('#ac-next'); await p.waitForTimeout(500); check('a running job: not loaded', s.loaded.length === 0 && /job is running/.test(await T(p, '#ac-status')), await T(p, '#ac-status')); s.job = null;
  s.down['/api/server-state'] = true; await p.click('#ac-next'); await p.waitForTimeout(500); check('no answer from ncSender: not loaded', s.loaded.length === 0 && /does not answer/.test(await T(p, '#ac-status'))); s.down = {};
  s.settings.keepout.zones = [{ name: 'ATC zone', enabled: true, minX: -720, minY: -920, maxX: -600, maxY: -800 }]; await p.waitForTimeout(1200); await p.click('#ac-next'); await p.waitForTimeout(800);
  check('a keep-out zone switched on since: not loaded, and no "load anyway" for it', s.loaded.length === 0 && await off(p, '#ac-next') && await off(p, '#ac-save') && /ATC/.test(await T(p, '#ac-panel')), await T(p, '#ac-status'));
  await p.close(); s.stop();

  // ---- a tool change behind the window's back; Refresh; two setups for one part only
  s = await new Sender({ tools: [tool(1, 'flat', 6, 22)], firmware: Sender.fw(), machine: Object.assign({}, M), settings: { safeZHeight: -8, keepout: { zones: [] } }, init: { stockXY: 12, skin: -0.2, material: 'wood' } }).listen(); p = await open(s);
  await file(p); await sides(p); await p.waitForTimeout(500); await toPlan(p);
  s.tools = [tool(1, 'flat', 3, 22)]; await p.click('#ac-refresh'); await p.waitForTimeout(300); await planned(p);
  check('Refresh after a tool change plans again with the new tool', /Ø3|flat 3/.test(await T(p, '.ac-seq')) && !/flat 6/.test(await T(p, '.ac-seq')) && /Tool table changed/.test(await T(p, '#ac-status')), await T(p, '.ac-seq'));
  await p.click('#ac-refresh'); await p.waitForTimeout(400); check('Refresh without a change says so', /has not changed/.test(await T(p, '#ac-status')));
  await p.click('#ac-next'); await checked(p); await p.waitForTimeout(1300); panel = await T(p, '#ac-panel'); await shot(p, '3-ready');
  check('all read and fitting: the checks pass', /Fits the machine travel/.test(panel) && /Speeds and feeds within/.test(panel) && /whole job stays inside/.test(panel) && !(await off(p, '#ac-next')), panel);
  s.tools = [tool(1, 'flat', 3.175, 22)]; await p.click('#ac-next'); await p.waitForTimeout(900); check('a tool changed a moment ago: not loaded, planned again', s.loaded.length === 0 && /Tool table changed/.test(await T(p, '#ac-status')), await T(p, '#ac-status'));
  await planned(p); await p.click('#ac-next'); await checked(p); await p.waitForTimeout(500); await p.click('#ac-next'); await p.waitForTimeout(900);
  check('loaded, starting at ncSender\'s own safe height', s.loaded.length === 1 && /G54\nG53 G0 Z-8\n/.test(s.loaded[0].content) && s.loaded[0].filename === 'sign.nc'); await p.close(); s.stop();

  s = await new Sender({ tools: [tool(1, 'flat', 6, 22)], firmware: Sender.fw(), machine: Object.assign({}, M), init: { setups: 'X', autoSetups: true } }).listen(); p = await open(s);
  await file(p); await sides(p); await p.waitForTimeout(700); await p.click('#ac-next'); check('two setups chosen by AutoCAM for the last part are not kept for this one', await p.$eval('input[name=setups]:checked', (e) => e.value) === '1');
  await p.check('input[name=setups][value=Y]'); await p.waitForTimeout(700); check('two setups chosen by hand are kept', s.saved.length > 0 && s.saved[s.saved.length - 1].setups === 'Y' && s.saved[s.saved.length - 1].autoSetups === false);
  check('the stock block is as wide as the planner makes it', /28 mm|margin 14 mm|14/.test(await T(p, '#ac-panel')), await T(p, '.ac-big')); const big = await T(p, '.ac-big');
  await p.click('#ac-next'); await planned(p); await p.click('#ac-next'); await checked(p); const st = /Stock\s+([\d.]+ × [\d.]+ × [\d.]+)/.exec(await T(p, '#ac-panel')); check('and the setup sheet says the same size', !!st && big.startsWith(st[1]), [big, st && st[1]]);
  await p.close(); s.stop();

  // ---- fields: nothing below what can be used
  s = await new Sender({ tools: [tool(1, 'flat', 6, 22)], firmware: Sender.fw(), machine: Object.assign({}, M) }).listen(); p = await open(s); await file(p); await sides(p); await p.waitForTimeout(700); await toPlan(p);
  await p.evaluate(() => { document.querySelector('#ac-more summary').click(); document.querySelector('input[name=finish][value=fast]').click(); }); await p.waitForTimeout(900); check('the folded table stays open when the panel is drawn again right after the click', await p.$eval('#ac-more', (e) => e.open)); await planned(p);
  for (const [k, v, want] of [['rampAngle', '0', 0.5], ['safeZ', '-3', 1], ['maxFeed', '0', 10], ['drillPast', '3', 3]]) { await p.fill('input[data-cfg=' + k + ']', v); await p.press('input[data-cfg=' + k + ']', 'Enter'); await p.waitForTimeout(700); check(k + ' ' + v + ' becomes ' + want, s.saved[s.saved.length - 1][k] === want, s.saved[s.saved.length - 1][k]); }
  await planned(p); await p.close(); s.stop();

  // ---- sizes
  for (const [w, h] of [[3840, 2160], [1280, 720], [1024, 768], [820, 1180], [390, 844]]) {
    s = await new Sender({ tools: [tool(1, 'flat', 6, 22)], firmware: Sender.fw(), machine: Object.assign({}, M) }).listen(); p = await open(s, { width: w, height: h }); await file(p); const bads = [];
    for (let k = 0; k < 4; k++) {
      if (k) { await p.click('#ac-next'); if (k === 2) await planned(p); if (k === 3) await checked(p); await p.waitForTimeout(250); }
      const r = await p.evaluate(() => { const b = document.getElementById('ac-close').getBoundingClientRect(), root = document.getElementById('ac-root').getBoundingClientRect(), cut = [...document.querySelectorAll('#ac-root .ac-btn')].filter((e) => e.offsetParent && !e.classList.contains('ac-pbtn') && (e.getBoundingClientRect().right > root.right + 1 || e.scrollWidth > e.clientWidth + 1)).map((e) => e.innerText); return { side: document.documentElement.scrollWidth > innerWidth + 1, close: b.width > 0 && b.right <= innerWidth && b.top >= 0, cut }; });
      if (r.side || !r.close || r.cut.length) bads.push([k, r]); await shot(p, 'size-' + w + '-' + k);
    }
    check(w + ' x ' + h + ': nothing scrolls sideways, Close in reach, no button cut off', bads.length === 0, bads); await p.close(); s.stop();
  }
  check('no page errors', errors.length === 0, errors);
  await browser.close(); console.log('\n' + (n - bad) + ' of ' + n + ' window checks passed'); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
