/**
 * What a pairing code looks like on screen. Shared by `pifi pair` (a separate
 * terminal) and the daemon's own console (type `pair` while it runs).
 */
import { renderQr } from './qr.js';

/** The project's GitHub Pages shell. Override with PIFI_FRONTEND_URL or --frontend. */
export const DEFAULT_FRONTEND = 'https://macc-learn.github.io/PiFi_Runtime';

export function resolveFrontend(flag?: string): string {
  return (flag || process.env.PIFI_FRONTEND_URL || DEFAULT_FRONTEND).replace(/\/+$/, '');
}

/**
 * The secret goes in the #fragment: browsers never send fragments to any server,
 * so not even the static host serving the /pair page sees it.
 */
export function pairLink(frontend: string, deviceId: string, secret: string): string {
  return `${frontend}/pair#id=${deviceId}&s=${secret}`;
}

export async function formatPairCode(
  code: { deviceId: string; secret: string; expiresAt: number | string; ttlSec: number },
  frontend: string,
  opts: { qr?: boolean; cancelHint?: string } = {},
): Promise<string> {
  const link = pairLink(frontend, code.deviceId, code.secret);
  const lines: string[] = [];
  if (opts.qr !== false) lines.push(await renderQr(link));
  // Make the host impossible to miss, so a wrong or look-alike host stands out.
  lines.push(`Open this on ${new URL(frontend).origin}`);
  lines.push(`Pair link: ${link}`);
  lines.push(`Expires:   ${new Date(code.expiresAt).toLocaleString()} (${Math.round(code.ttlSec / 60)} min)`);
  lines.push('');
  lines.push('Anyone who sees this QR code or link before it expires can pair with this Pi.');
  lines.push(`Clear the screen afterwards, and ${opts.cancelHint ?? 'run `pifi pair --cancel`'} if you no longer need it.`);
  return lines.join('\n');
}
