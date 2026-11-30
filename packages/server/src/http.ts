/**
 * Plain HTTP surface:
 *   GET /           the status page (built from packages/server/status)
 *   GET /assets/*   its script and stylesheet
 *   GET /stats      { pisOnline, sessions24h } as JSON
 *   GET /healthz    200 "ok"
 * Everything else is 404. WebSocket upgrades are accepted only on /ws.
 */
import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { PublicStats } from './stats.js';

/** Strict policy: the page only talks to this server and loads nothing from anywhere else. */
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const COMMON_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

interface StaticFile {
  body: Buffer;
  gzip: Buffer;
  type: string;
  immutable: boolean;
}

/** The built status page, loaded once into memory (it is small and never changes while running). */
export async function loadStatusPage(dir: string): Promise<Map<string, StaticFile> | undefined> {
  try {
    const files = new Map<string, StaticFile>();
    const add = async (urlPath: string, file: string, immutable: boolean): Promise<void> => {
      const body = await readFile(file);
      files.set(urlPath, { body, gzip: gzipSync(body), type: TYPES[path.extname(file)] ?? 'application/octet-stream', immutable });
    };
    await add('/', path.join(dir, 'index.html'), false);
    for (const name of await readdir(path.join(dir, 'assets'))) {
      if (/^[A-Za-z0-9._-]+$/.test(name)) await add(`/assets/${name}`, path.join(dir, 'assets', name), true); // hashed names
    }
    return files;
  } catch {
    return undefined; // not built: the server still works, `/` just says so
  }
}

export function createHttpHandler(opts: { stats: () => Promise<PublicStats>; page?: Map<string, StaticFile> }) {
  return (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const urlPath = (req.url ?? '/').split('?')[0] as string;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...COMMON_HEADERS, allow: 'GET, HEAD' });
      return void res.end();
    }
    if (urlPath === '/healthz') {
      res.writeHead(200, { ...COMMON_HEADERS, 'content-type': 'text/plain' });
      return void res.end('ok');
    }
    if (urlPath === '/stats') {
      opts.stats().then(
        (s) => {
          res.writeHead(200, { ...COMMON_HEADERS, 'content-type': 'application/json', 'cache-control': 'no-store' });
          res.end(req.method === 'HEAD' ? undefined : JSON.stringify(s));
        },
        () => { res.writeHead(500, COMMON_HEADERS); res.end(); },
      );
      return;
    }
    const file = opts.page?.get(urlPath);
    if (!file) {
      if (urlPath === '/' && !opts.page) {
        res.writeHead(503, { ...COMMON_HEADERS, 'content-type': 'text/plain' });
        return void res.end('status page not built (npm run build:status -w @pifi/server)');
      }
      res.writeHead(404, { ...COMMON_HEADERS, 'content-type': 'text/plain' });
      return void res.end('not found');
    }
    const gz = /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
    res.writeHead(200, {
      ...COMMON_HEADERS,
      'content-type': file.type,
      'content-security-policy': CSP,
      'cache-control': file.immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      vary: 'accept-encoding',
      ...(gz ? { 'content-encoding': 'gzip' } : {}),
    });
    res.end(req.method === 'HEAD' ? undefined : gz ? file.gzip : file.body);
  };
}

/** Refuse an upgrade before it becomes a WebSocket. */
export function rejectUpgrade(socket: Duplex, status: 404 | 503): void {
  socket.write(`HTTP/1.1 ${status} ${status === 404 ? 'Not Found' : 'Service Unavailable'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

/**
 * The client IP for rate limiting. Behind Cloud Run (TRUST_PROXY=1) the platform
 * APPENDS the real client address to X-Forwarded-For, so we take the LAST entry:
 * earlier entries are whatever the client chose to send and can't be trusted.
 */
export function clientIp(req: http.IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const header = req.headers['x-forwarded-for'];
    const value = Array.isArray(header) ? header.join(',') : header;
    const last = value?.split(',').map((s) => s.trim()).filter(Boolean).pop();
    if (last) return last;
  }
  return req.socket.remoteAddress ?? 'unknown';
}
