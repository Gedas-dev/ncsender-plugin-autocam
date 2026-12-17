/* A pretend ncSender for the AutoCAM window: the pages and answers the window uses, and a record of what it sends. */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const THEME = ':root{--color-surface:#1c222d;--color-surface-muted:#222a37;--color-border:#343d4d;--color-text-primary:#e6ecf2;--color-text-secondary:#94a3b8;--color-accent:#4090f7}html,body{margin:0;height:100%;background:#090b0f;font-family:-apple-system,"Segoe UI",sans-serif}.dlg{display:flex;justify-content:center;align-items:center;min-height:100vh}.plugin-dialog-content button{background:var(--color-accent);padding:16px 24px;color:#fff}';
class Sender {
  constructor(o) {
    Object.assign(this, { init: {}, tools: [], firmware: null, settings: { keepout: { zones: [] } }, machine: { connected: false }, job: null, down: {}, saved: [], loaded: [], files: [], closed: 0 }, o);
  }
  static fw(o) { return Object.fromEntries(Object.entries(Object.assign({ 20: 1, 22: 1, 23: 0, 30: 24000, 31: 0, 110: 5000, 111: 5000, 112: 2000, 130: 850, 131: 1250, 132: 120 }, o)).map(([k, v]) => [k, { value: String(v) }])); }
  page() { return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + THEME + '</style></head><body><div class="dlg"><div class="plugin-dialog-content">' + fs.readFileSync(path.join(ROOT, 'config.html'), 'utf8').replace(/__SERVER_PORT__/g, '0').replace(/__INITIAL_CONFIG__/g, JSON.stringify(this.init)) + '</div></div></body></html>'; }
  listen() {
    this.server = http.createServer((q, s) => {
      const u = new URL(q.url, 'http://x'), p = u.pathname; let body = '';
      q.on('data', (d) => { body += d; }); q.on('end', () => {
        const J = (o, c) => { s.writeHead(c || 200, { 'Content-Type': 'application/json' }); s.end(JSON.stringify(o)); };
        if (p === '/') { s.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return s.end(this.page()); }
        if (p.endsWith('/icon')) { const f = path.join(ROOT, path.normalize(u.searchParams.get('file'))); return fs.existsSync(f) ? s.end(fs.readFileSync(f)) : J({}, 404); }
        for (const k of Object.keys(this.down)) if (this.down[k] && p.startsWith(k)) return J({ error: 'down' }, 500);
        if (p.endsWith('/settings') && q.method === 'PUT') { this.saved.push(JSON.parse(body)); return J({}); }
        if (p === '/api/settings') return J(this.settings);
        if (p === '/api/firmware') return this.firmware ? J({ settings: this.firmware }) : J({ error: 'not connected' }, 404);
        if (p === '/api/tools/active') return J(this.tools);
        if (p === '/api/server-state') return J({ machineState: this.machine, jobLoaded: this.job });
        if (p === '/api/gcode-files/load-temp') { this.loaded.push(JSON.parse(body)); return J({ success: true }); }
        if (p === '/api/gcode-files/file/save') { this.files.push(JSON.parse(body)); return J({ success: true }); }
        J({ error: 'not found' }, 404);
      });
    });
    return new Promise((r) => this.server.listen(0, '127.0.0.1', () => { this.url = 'http://127.0.0.1:' + this.server.address().port + '/'; r(this); }));
  }
  stop() { this.server.close(); this.server.closeAllConnections(); }
}
module.exports = { Sender, ROOT };
