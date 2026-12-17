/* Records docs/demo.gif and the screenshots of the README from the real window against the pretend ncSender.
   Usage: node tests/make-demo.cjs  (needs Playwright, Chrome and ffmpeg) */
'use strict';
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const { Sender, ROOT } = require('./sender.cjs'), { kit } = require('./kit.cjs');
const docs = (f) => path.join(ROOT, 'docs', f), SIGN = path.join(ROOT, 'examples', 'sign.step');
const tool = (id, type, d, fl, name, ang) => ({ toolId: id, type, diameter: d, name, dimensions: Object.assign({}, fl ? { flute_length: fl } : {}, ang ? { taper_angle: ang } : {}) });
const TOOLS = [tool(1, 'flat', 6, 22, '2 flute 6mm'), tool(2, 'flat', 3.175, 15, '2 flute 1/8'), tool(3, 'v-bit', 0.1, 0, 'V-bit 60 deg', 60), tool(4, 'surfacing', 25, 0, 'Surfacing bit')];
const M = { connected: true, homed: true, workspace: 'G54', g54: '-600,-900,-70', WCO: '-600,-900,-70', MPos: '-600,-900,-5' };
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const s = await new Sender({ tools: TOOLS, firmware: Sender.fw(), machine: M, init: { material: 'wood', stockXY: 2 } }).listen();
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } }); p.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
  await p.goto(s.url); await p.waitForTimeout(1500);
  const k = kit(p, { caption: 'bottom:14px' }); await k.setup();
  const hide = (v) => p.evaluate((v) => ['demo-pointer', 'demo-cap'].forEach((id) => { document.getElementById(id).style.visibility = v; }), v);
  const shot = async (f) => { await hide('hidden'); await p.locator('#ac-root').screenshot({ path: docs(f), type: 'jpeg', quality: 85 }); await hide(''); };
  const planned = () => p.waitForFunction(() => document.querySelector('.ac-seq') && !/Updating|Working out/.test(document.querySelector('#ac-panel').innerText), null, { timeout: 120000 });
  const checked = () => p.waitForFunction(() => /Ready to load|All checks|problem/.test((document.querySelector('.ac-verdict') || {}).innerText || ''), null, { timeout: 180000 });
  const turn = async (dx, n) => { const b = await p.locator('#ac-canvas').boundingBox(), x = b.x + b.width / 2, y = b.y + b.height * 0.4; await p.evaluate(([x, y]) => { const c = document.getElementById('demo-pointer'); c.style.left = x + 'px'; c.style.top = y + 'px'; }, [x, y]); await p.waitForTimeout(400); await p.mouse.move(x, y); await p.mouse.down(); for (let i = 1; i <= n; i++) { await p.mouse.move(x + dx * i / n, y); await p.evaluate((x) => { document.getElementById('demo-pointer').style.left = x + 'px'; }, x + dx * i / n); await p.waitForTimeout(60); await k.snap(0.14); } await p.mouse.up(); };
  const run = (frac) => p.evaluate(([f]) => { const r = document.getElementById('ac-slider'); r.value = Math.round(r.max * f); r.dispatchEvent(new Event('input', { bubbles: true })); }, [frac]);

  await k.caption('Open a STEP file'); await k.hold(1.6); await k.pointAt('#ac-open'); await k.hold(0.5);
  await p.setInputFiles('#ac-file', SIGN); await p.waitForFunction(() => /best/.test((document.querySelector('.ac-sidelist') || {}).innerText || ''), null, { timeout: 120000 }); await p.waitForTimeout(900); await k.hold(1.8);
  await k.caption('The best side is turned up, the long side along the machine'); await turn(-160, 9); await turn(160, 9); await k.hold(1.4); await shot('1-part.jpg');
  await k.caption('Stock block and G54 zero'); await k.click('#ac-next', 0.4); await k.hold(1.2); await p.fill('input[data-cfg=stockXY]', '10'); await p.press('input[data-cfg=stockXY]', 'Enter'); await k.pointAt('input[data-cfg=stockXY]'); await k.hold(1.6); await shot('2-stock-zero.jpg');
  await k.caption('The cuts are planned with the tools in ncSender'); await k.click('#ac-next', 0.4); await planned(); await p.waitForTimeout(300); await k.hold(2.4);
  await k.caption('Cut right through: tabs, and Cut free comes last'); await p.locator('input[name=bottom][value=through]').scrollIntoViewIfNeeded(); await k.click('input[name=bottom][value=through]', 0.4); await planned(); await p.waitForTimeout(300); await k.hold(1.6);
  await p.evaluate(() => { document.getElementById('ac-panel').scrollTop = 0; }); await shot('3-operations.jpg'); await k.pointAt('.ac-seq li:last-child'); await k.hold(1.8);
  await k.caption('The simulation cuts the stock, move by move'); await k.click('#ac-next', 0.3); await checked(); await p.waitForTimeout(300); await p.evaluate(() => { const b = document.getElementById('ac-pbtn'); if (b.textContent !== '▶') b.click(); });
  for (let i = 1; i <= 34; i++) { await run(i / 34); await p.waitForTimeout(90); await k.snap(0.24); } await k.hold(1.8);
  await turn(-200, 10); await k.hold(1.2); await shot('4-simulate.jpg');
  await k.caption('Checks: part, table, flutes, travel, tools'); await k.pointAt('.ac-checks'); await k.hold(2.8);
  await k.caption('Toolpaths, and the machine live'); await k.click('[data-mode=paths]', 0.4); await p.locator('#ac-live').scrollIntoViewIfNeeded(); await k.pointAt('#ac-live'); await k.hold(2.4); await shot('5-toolpaths-live.jpg');
  await k.caption('A keep-out zone in the way blocks loading'); s.settings.keepout.zones = [{ name: 'ATC zone', enabled: true, minX: -560, minY: -860, maxX: -300, maxY: -600 }];
  await p.evaluate(() => { document.getElementById('ac-panel').scrollTop = 0; }); await k.click('#ac-next', 1.0); await k.hold(2.4); await shot('6-atc-blocked.jpg');
  k.gif(process.argv[2] || docs('demo.gif'), 860, 6, 1.4); await browser.close(); s.stop();
})().catch((e) => { console.error(e); process.exit(1); });
