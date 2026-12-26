// A dependency-free Chrome DevTools Protocol client: launches headless Chrome, opens one target
// per scenario and exposes `send`/`on` over the flat session protocol.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Starts headless Chrome with a throwaway profile. `userAgent` is applied here so the Toy SDK —
 * which picks its app channel from the string `BiliApp` in the agent — sees the intended one.
 */
export async function launchChrome(executable, userAgent) {
  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), 'pf-e2e-'));
  const args = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--mute-audio',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--hide-scrollbars',
    'about:blank',
  ];
  if (userAgent) args.unshift(`--user-agent=${userAgent}`);
  const child = spawn(executable, args, { stdio: 'ignore', windowsHide: true });
  let up = false;
  for (let i = 0; i < 150 && !up; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) up = true;
    } catch {
      // not listening yet
    }
    if (!up) await sleep(100);
  }
  if (!up) {
    child.kill();
    throw new Error('Chrome did not open its debugging port');
  }
  return {
    port,
    async close() {
      child.kill();
      await sleep(800);
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

export async function connect(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((target) => target.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('DevTools socket failed')), { once: true });
  });
  let seq = 0;
  const pending = new Map();
  const handlers = new Map();
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(typeof event.data === 'string' ? event.data : '');
    if (message.id !== undefined) {
      const entry = pending.get(message.id);
      if (entry === undefined) return;
      pending.delete(message.id);
      if (message.error) entry.reject(new Error(`${entry.method}: ${message.error.message}`));
      else entry.resolve(message.result);
      return;
    }
    for (const fn of handlers.get(message.method) ?? []) fn(message.params, message.sessionId);
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject, method });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  const on = (method, fn) => {
    if (!handlers.has(method)) handlers.set(method, new Set());
    handlers.get(method).add(fn);
    return () => handlers.get(method)?.delete(fn);
  };
  return {
    send,
    on,
    /** Opens a fresh tab and returns a session bound to it. */
    async newPage() {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      return {
        targetId,
        send: (method, params) => send(method, params, sessionId),
        on: (method, fn) =>
          on(method, (params, sid) => {
            if (sid === sessionId) fn(params);
          }),
        close: () => send('Target.closeTarget', { targetId }),
      };
    },
    close: () => ws.close(),
  };
}
