// The test rig around the built package: a static server that mounts `dist/` the way the platform
// does (under `/toy/<slug>/`) and a plain path for the open web, plus a fake Toy host page that
// speaks the SDK's postMessage protocol and logs every request it receives.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';

export const TOY_PATH = '/toy/pick-fortune';
export const PLAIN_PATH = '/plain';

/** A 1 × 1 transparent PNG, standing in for the platform's QR code. */
export const FAKE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * The fake host. It mirrors what the platform's own page does with a Toy iframe — the same
 * sandbox flags as the publish console's preview — and answers the SDK's requests from
 * `window.__host`, which the scenario script configures beforehand.
 */
const HOST_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>fake toy host</title>
    <link rel="icon" href="data:," />
    <style>
      html, body { margin: 0; height: 100%; background: #1b1b1b; }
      iframe { display: block; border: 0; width: 100%; height: 100%; }
    </style>
  </head>
  <body>
    <iframe
      id="toy"
      sandbox="allow-scripts allow-same-origin allow-downloads allow-pointer-lock"
      allow="pointer-lock; gyroscope; accelerometer"
      referrerpolicy="no-referrer"
    ></iframe>
    <script>
      (function () {
        var params = new URLSearchParams(location.search);
        var frame = document.getElementById('toy');
        var host = (window.__host = {
          log: [],
          store: params.get('seed') ? JSON.parse(atob(params.get('seed'))) : {},
          fail: params.get('fail') || null,
          hellos: 0,
          pushes: 0,
          list: [
            { rank: 1, score: 2800, nickname: 'Ada', avatar: '', scoreNote: '' },
            { rank: 2, score: 2500, nickname: 'Bo', avatar: '', scoreNote: '' },
            { rank: 3, score: 2300, nickname: 'Cyan', avatar: '', scoreNote: '' },
            { rank: 4, score: 1900, nickname: 'Dana', avatar: '', scoreNote: '' },
            { rank: 5, score: 1500, nickname: 'Ele', avatar: '', scoreNote: '' },
          ],
          me: { ranked: true, rank: 7, score: 0 },
          inset: { top: 44, right: 0, bottom: 34, left: 0 },
        });
        function answer(p) {
          var key = p.kind + ':' + (p.op || '');
          if (host.fail !== null && host.fail === key) {
            host.fail = null;
            return { ok: false, errorType: 'http_error', code: 307044, error: 'too frequent' };
          }
          if (p.kind === 'storage') {
            if (p.op === 'get') {
              // The SDK reads data.items, a list of { key, value }; an empty list means nothing stored.
              var items = [];
              (p.keys || Object.keys(host.store)).forEach(function (k) {
                if (k in host.store) items.push({ key: k, value: host.store[k] });
              });
              return { ok: true, data: { items: items } };
            }
            if (p.op === 'set') {
              // The SDK sends items as a list of { key, value }.
              (p.items || []).forEach(function (item) {
                if (item && typeof item.key === 'string') host.store[item.key] = String(item.value);
              });
              return { ok: true, data: null };
            }
            if (p.op === 'remove') {
              (p.keys || []).forEach(function (k) {
                delete host.store[k];
              });
              return { ok: true, data: null };
            }
          }
          if (p.kind === 'rank') {
            if (p.op === 'submit') return { ok: true, data: { score: p.score } };
            if (p.op === 'list') {
              return p.withTotal ? { ok: true, data: { total: 128, list: host.list } } : { ok: true, data: host.list };
            }
            if (p.op === 'my') return { ok: true, data: host.me };
          }
          if (p.kind === 'qrCode') return { ok: true, data: { base64: ${JSON.stringify(FAKE_PNG)}, url: 'about:blank' } };
          if (p.kind === 'containerSubscribe') {
            if (p.op === 'add') pushState();
            return { ok: true, data: null };
          }
          if (p.kind === 'share') {
            host.shared = p.req;
            return { ok: true, data: null };
          }
          return { ok: false, errorType: 'unsupported', error: 'not in the fake host' };
        }
        function pushState() {
          host.pushes += 1;
          frame.contentWindow.postMessage(
            {
              ns: 'toy-sdk-rpc',
              type: 'event',
              payload: {
                event: 'containerChange',
                state: {
                  deviceType: 'phone',
                  viewport: { width: 390, height: 800 },
                  orientation: 'portrait',
                  immersive: true,
                  safeArea: host.inset,
                  changedFields: [],
                },
              },
            },
            location.origin,
          );
        }
        window.addEventListener('message', function (event) {
          var data = event.data;
          if (!data || data.ns !== 'toy-sdk-rpc' || event.source !== frame.contentWindow) return;
          var now = Math.round(performance.now());
          if (data.type === 'ready') {
            // Answered every time, as a real host may be: the SDK stops asking once it is greeted.
            host.hellos += 1;
            host.log.push({ t: now, kind: 'ready' });
            event.source.postMessage(
              { ns: 'toy-sdk-rpc', type: 'hello', meta: { toyId: 42, commercialNavigate: false, hostNavigateTypes: [] } },
              event.origin,
            );
            return;
          }
          if (data.type !== 'request') return;
          var p = data.payload || {};
          var entry = {
            t: now,
            kind: p.kind,
            op: p.op,
            board: p.board,
            score: p.score,
            scoreNote: p.scoreNote,
            period: p.period,
            withTotal: p.withTotal,
            keys: p.keys,
            items: p.items,
            req: p.req,
          };
          host.log.push(entry);
          var reply = answer(p);
          entry.answered = Math.round(performance.now());
          event.source.postMessage({ ns: 'toy-sdk-rpc', type: 'response', id: data.id, payload: reply }, event.origin);
        });
        frame.src = params.get('src');
      })();
    </script>
  </body>
</html>
`;

function resolveUnder(root, requestPath) {
  const relative = normalize(decodeURIComponent(requestPath)).split(sep).join('/');
  const parts = relative.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.some((part) => part === '..')) return null;
  return join(root, ...parts);
}

/** Serves `distDir` under both mount points and the fake host at `/host.html`. */
export async function startServer(distDir) {
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    requests.push(url.pathname);
    if (url.pathname === '/host.html') {
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
      res.end(HOST_HTML);
      return;
    }
    const mount = url.pathname.startsWith(`${TOY_PATH}/`)
      ? TOY_PATH
      : url.pathname.startsWith(`${PLAIN_PATH}/`)
        ? PLAIN_PATH
        : null;
    const file = mount === null ? null : resolveUnder(distDir, url.pathname.slice(mount.length));
    if (file === null || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
