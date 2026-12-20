'use strict';

// Opens the viewer in a web browser, without the editor:
//   node dev/preview.js path/to/recording.edf [port]

const http = require('http');
const fs = require('fs');
const path = require('path');
const { EdfFile } = require('../src/edf');
const { buildHtml } = require('../src/html');
const { openFile } = require('./reader');

const [file, port = '5599'] = process.argv.slice(2);
if (!file) {
  console.error('Usage: node dev/preview.js path/to/recording.edf [port]');
  process.exit(1);
}

// Stands in for the editor's message channel by calling this server instead.
const bridge = `
window.acquireVsCodeApi = () => ({
  postMessage: async (msg) => {
    const response = await fetch('/rpc', { method: 'POST', body: JSON.stringify(msg) });
    const reply = await response.json();
    if (reply) window.dispatchEvent(new MessageEvent('message', { data: reply }));
  },
  getState: () => JSON.parse(sessionStorage.getItem('viewer-state') || 'null'),
  setState: (state) => sessionStorage.setItem('viewer-state', JSON.stringify(state)),
});
`;

async function main() {
  const edf = await EdfFile.open(await openFile(file));
  const media = path.join(__dirname, '..', 'media');
  const page = buildHtml({ scriptUri: '/viewer.js', styleUri: '/viewer.css', cspSource: "'self'", nonce: 'preview' })
    .replace("default-src 'none';", "default-src 'none'; connect-src 'self';");

  async function answer(msg) {
    if (msg.type === 'ready') {
      return { type: 'init', header: edf.summary(), annotations: await edf.readAnnotations() };
    }
    if (msg.type === 'window') {
      return { type: 'data', id: msg.id, ...(await edf.readWindow(msg.start, msg.duration, msg.points, msg.channels)) };
    }
    return null;
  }

  http
    .createServer(async (req, res) => {
      try {
        if (req.method === 'POST' && req.url === '/rpc') {
          let body = '';
          for await (const chunk of req) body += chunk;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(await answer(JSON.parse(body))));
        } else if (req.url === '/viewer.js') {
          res.writeHead(200, { 'Content-Type': 'text/javascript' });
          res.end(bridge + fs.readFileSync(path.join(media, 'viewer.js'), 'utf8'));
        } else if (req.url === '/viewer.css') {
          res.writeHead(200, { 'Content-Type': 'text/css' });
          res.end(fs.readFileSync(path.join(media, 'viewer.css')));
        } else if (req.url === '/') {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(page);
        } else {
          res.writeHead(404).end();
        }
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', message: String(err.message || err) }));
      }
    })
    .listen(Number(port), '127.0.0.1', () => console.log(`Viewer running at http://127.0.0.1:${port}`));
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
