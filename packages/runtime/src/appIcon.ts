/**
 * App icons. A manifest may name a small image file inside the app's own folder
 * (`"icon": "icon.png"`). The Pi reads it, checks it, and sends it to the phone
 * over the direct connection, so the phone never contacts an outside server.
 *
 * Everything here treats the app folder as untrusted input: the path must stay
 * inside the folder, the file must really be a PNG or a plain SVG, and it must
 * be small enough to fit in one data-channel message.
 */
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { PifiError } from './errors.js';

/**
 * Raw size cap. The icon travels base64-encoded inside one JSON frame, and a
 * wire text frame may be at most 64 KiB. 32 KiB of bytes is about 43 KiB of
 * base64, which leaves comfortable room for the envelope.
 */
export const ICON_MAX_BYTES = 32 * 1024;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Things an SVG must not contain. An SVG shown through an <img> tag cannot run
 * scripts in any current browser, but the Shell must never be one bug away from
 * that, so anything active is refused outright.
 */
const SVG_FORBIDDEN = [/<script/i, /<foreignobject/i, /\son[a-z]+\s*=/i, /javascript:/i, /<!entity/i, /<iframe/i, /<embed/i, /<object/i, /\b(?:xlink:)?href\s*=\s*["']\s*(?!#)/i];

export interface AppIconData {
  mime: 'image/png' | 'image/svg+xml';
  /** The file's bytes, base64-encoded (standard alphabet). */
  data: string;
}

/**
 * Manifest-time check of the `icon` path (syntax only; the file is checked when
 * it is read). Returns a message when the path is not acceptable.
 */
export function iconPathProblem(icon: string | undefined): string | undefined {
  if (icon === undefined) return undefined;
  if (icon.length === 0 || icon.length > 100) return 'icon must be 1-100 characters';
  if (icon.includes('\\') || icon.includes('\0')) return 'icon must use forward slashes only';
  if (icon.startsWith('/') || /^[A-Za-z]:/.test(icon)) return 'icon must be a relative path inside the app folder';
  const segments = icon.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return 'icon must not contain empty, "." or ".." parts';
  if (!/\.(png|svg)$/i.test(icon)) return 'icon must be a .png or .svg file';
  return undefined;
}

/** True when `child` is `parent` itself or lies below it. */
function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Confirm the bytes really are the type the extension claims. Returns the mime type. */
function sniffIcon(bytes: Buffer, iconPath: string): AppIconData['mime'] {
  const wantsSvg = /\.svg$/i.test(iconPath);
  if (!wantsSvg) {
    if (bytes.length < PNG_SIGNATURE.length || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
      throw new PifiError('BAD_REQUEST', 'icon is not a valid PNG file', 400);
    }
    return 'image/png';
  }
  const text = bytes.toString('utf8').replace(/^﻿/, ''); // a leading byte-order mark is harmless
  if (!/^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text)) {
    throw new PifiError('BAD_REQUEST', 'icon is not a valid SVG file', 400);
  }
  if (SVG_FORBIDDEN.some((re) => re.test(text))) {
    throw new PifiError('BAD_REQUEST', 'icon SVG contains scripts or external references', 400);
  }
  return 'image/svg+xml';
}

/**
 * Read an app's icon. Throws a PifiError (NOT_FOUND / BAD_REQUEST) if the file is
 * missing, escapes the app folder, is too big, or is not a clean PNG/SVG.
 */
export async function loadAppIcon(appDir: string, icon: string | undefined): Promise<AppIconData> {
  if (icon === undefined) throw new PifiError('NOT_FOUND', 'app has no icon', 404);
  const problem = iconPathProblem(icon);
  if (problem) throw new PifiError('BAD_REQUEST', problem, 400);

  let realDir: string;
  let realFile: string;
  try {
    realDir = await realpath(appDir);
    realFile = await realpath(path.join(realDir, icon));
  } catch {
    throw new PifiError('NOT_FOUND', 'icon file not found', 404);
  }
  // Symlinks are followed by realpath, so a link pointing outside the folder lands here.
  if (!isInside(realDir, realFile)) throw new PifiError('BAD_REQUEST', 'icon must stay inside the app folder', 400);

  const handle = await open(realFile, 'r').catch(() => undefined);
  if (!handle) throw new PifiError('NOT_FOUND', 'icon file not found', 404);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new PifiError('BAD_REQUEST', 'icon is not a regular file', 400);
    if (info.size > ICON_MAX_BYTES) throw new PifiError('BAD_REQUEST', `icon is larger than ${ICON_MAX_BYTES / 1024} KiB`, 400);
    const bytes = Buffer.alloc(info.size);
    const { bytesRead } = await handle.read(bytes, 0, info.size, 0);
    const content = bytes.subarray(0, bytesRead);
    return { mime: sniffIcon(content, icon), data: content.toString('base64') };
  } finally {
    await handle.close();
  }
}
