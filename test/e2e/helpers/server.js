'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
// Costco's waiting room as it really is (saved 2026-12-17, scripts replaced by a small driver), for tests that need its exact markup.
const COSTCO = path.join(__dirname, '../fixtures/costco-queue.html');

const html = (title, body = '') => `<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${title}</h1>${body}`;

/** Local site for the tests. `port` lets a test bring a refused address to life later. */
async function startSite({ port = 0 } = {}) {
  let visitors = 0;
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const cookies = Object.fromEntries((req.headers.cookie || '').split(/;\s*/).filter(Boolean).map((c) => c.split('=')));
    requests.push({ path: req.url, cookies, userAgent: req.headers['user-agent'] });
    const send = (body, headers = {}) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers });
      res.end(body);
    };
    const [, route, name = ''] = url.pathname.split('/');
    switch (route) {
      case 'visit': { // every new cookie jar becomes a new visitor, for good
        const id = cookies.visitor || `v${process.pid}-${++visitors}`;
        return send(html(`Visitor ${id}`, `<p id="visitor">${id}</p><p id="seen">${cookies.visitor || 'none'}</p>`),
          { 'set-cookie': `visitor=${id}; Max-Age=86400; Path=/` });
      }
      case 'page': return send(html(`Page ${name}`));
      case 'queue': { // a store waiting room, in the shape the launcher reads its wait from
        const text = url.searchParams.get('text') ?? '20 minutes';
        const seconds = Number(url.searchParams.get('seconds') ?? 90);
        const pad = (n) => String(n).padStart(2, '0');
        return send(name === 'early'
          ? html("You're early!", `<p>The event will begin at: 3:24 PM PST</p><div>${pad(Math.floor(seconds / 60))} Minutes ${pad(seconds % 60)} Seconds</div>`)
          : html('Virtual queue', `<p><b>Estimated time to enter:</b> <span>${text.replace(/[<&]/g, '')}</span></p>${url.searchParams.has('progress')
            ? `<div id="MainPart_divProgressbar" role="progressbar" aria-valuenow="${Number(url.searchParams.get('progress'))}"><div id="MainPart_divProgressbar_Progress" style="width: ${Number(url.searchParams.get('progress'))}%"></div></div>` : ''}`));
      }
      case 'costco': return send(fs.readFileSync(COSTCO, 'utf8'));
      case 'check': // a robot check that the person answers with a click, then a waiting room
        return send(html('Costco', `<p id="say">I'm not a robot</p><button id="solve" onclick="document.body.innerHTML='<p><b>Estimated time to enter:</b> 9 minutes</p>'">solve</button>`));
      case 'live': { // a waiting room that counts itself down in the page, then lets the browser in
        const after = Number(url.searchParams.get('after') ?? 6);
        return send(html('Virtual queue', `<p><b>Estimated time to enter:</b> <span id="left"></span></p><script>
          const end = Date.now() + ${after * 1000}; let ticks = 0;
          const tick = () => {
            ticks++; document.title = 'tick ' + ticks;
            const left = Math.ceil((end - Date.now()) / 1000);
            if (left > 0) document.getElementById('left').textContent = left + ' seconds';
            else { document.body.innerHTML = "<h1>It's your turn!</h1><p>You have 10 minutes to complete your purchase.</p>"; clearInterval(timer); }
          };
          const timer = setInterval(tick, 250); tick();
        </script>`));
      }
      case 'slow': return void setTimeout(() => send(html('Slow page')), Number(url.searchParams.get('ms') || 3000));
      case 'popup': return send(html('Popup page',
        '<a id="blank" target="_blank" href="/visit/blank">new tab</a><button id="open" onclick="window.open(\'/visit/opened\')">open</button>'));
      case 'download': return send('hello from the download', { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="hello.bin"' });
      case 'reset': return req.socket.destroy();
      case 'favicon.ico': res.writeHead(204); return res.end();
      default: res.writeHead(404, { 'content-type': 'text/html' }); return res.end(html('Not found'));
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin, requests, port: server.address().port,
    url: (path) => origin + path,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

/** A port nothing listens on. */
async function refusedPort() {
  const site = await startSite();
  await site.stop();
  return site.port;
}

/** Refuses everything and remembers what was asked for. Chromium never sends loopback addresses to a proxy. */
async function startLoggingProxy() {
  const attempts = [];
  const server = http.createServer((req, res) => { attempts.push(`${req.method} ${req.url}`); res.writeHead(502); res.end(); });
  server.on('connect', (req, socket) => { attempts.push(`CONNECT ${req.url}`); socket.on('error', () => {}); socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); });
  server.on('clientError', (_e, socket) => socket.destroy());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    attempts, address: `127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

module.exports = { startSite, refusedPort, startLoggingProxy };
