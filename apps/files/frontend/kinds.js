/** What a file is, judged by its name: decides its icon, its label and how it opens. */
const KINDS = {
  image: ['Image', 'jpg jpeg png gif webp avif svg bmp ico heic heif tif tiff raw cr2 nef dng psd'],
  video: ['Video', 'mp4 m4v mov webm mkv avi mpg mpeg wmv 3gp'],
  audio: ['Audio', 'mp3 m4a aac ogg oga opus wav flac wma mid midi'],
  pdf: ['PDF', 'pdf'],
  doc: ['Document', 'doc docx odt rtf pages'],
  sheet: ['Spreadsheet', 'xls xlsx ods csv tsv numbers'],
  slides: ['Presentation', 'ppt pptx odp key'],
  archive: ['Archive', 'zip tar gz tgz bz2 xz zst 7z rar'],
  code: ['Code', 'js mjs cjs jsx ts tsx py rb go rs c h cpp hpp cc java kt swift php lua sh bash zsh fish ps1 bat html htm css scss vue svelte sql r pl asm'],
  config: ['Settings', 'json yaml yml toml ini conf cfg env xml plist service lock properties'],
  text: ['Text', 'txt md markdown log rst tex srt vtt nfo diff patch'],
  book: ['Book', 'epub mobi azw3 cbz cbr'],
  font: ['Font', 'ttf otf woff woff2'],
  data: ['Database', 'db sqlite sqlite3 mdb parquet'],
  secret: ['Key or certificate', 'pem crt cer pub p12 pfx gpg asc kdbx'],
  disc: ['Disk image', 'iso img dmg vhd vmdk qcow2'],
  app: ['Program', 'exe msi deb rpm apk ipa appimage jar bin so dll'],
};
const BY_EXT = new Map(Object.entries(KINDS).flatMap(([kind, [, exts]]) => exts.split(' ').map((e) => [e, kind])));
const TEXT_NAMES = /^(readme|license|makefile|dockerfile|changelog|\.gitignore|\.gitattributes|\.editorconfig|\.bashrc|\.profile|\.env)$/i;

const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac',
};
const MB = 1024 * 1024;

export const extOf = (name) => (/[^.]\.([^.]+)$/.exec(name)?.[1] ?? '').toLowerCase();

export function kindOf(entry) {
  if (entry.root) return 'drive';
  if (entry.type === 'dir') return 'folder';
  if (entry.type !== 'file') return 'other';
  return BY_EXT.get(extOf(entry.name)) ?? (TEXT_NAMES.test(entry.name) ? 'text' : 'other');
}

export function kindLabel(entry) {
  const kind = kindOf(entry);
  if (kind === 'folder') return 'Folder';
  if (kind === 'drive') return 'Storage';
  return KINDS[kind]?.[0] ?? 'File';
}

/** How the page can show a file: { as, mime, max } or undefined. */
export function viewerFor(entry) {
  const mime = MIME[extOf(entry.name)];
  if (mime) {
    const as = mime.split('/')[0];
    return { as, mime, max: (as === 'image' ? 40 : 100) * MB };
  }
  if (['text', 'code', 'config'].includes(kindOf(entry)) || ['csv', 'tsv', 'pub'].includes(extOf(entry.name))) return { as: 'text', mime: 'text/plain', max: MB / 2 };
  return undefined;
}

export function formatBytes(n) {
  if (!(n >= 0)) return '';
  if (n < 1000) return `${n} B`;
  const units = ['kB', 'MB', 'GB', 'TB', 'PB'];
  let i = -1;
  do { n /= 1000; i++; } while (n >= 999.5 && i < units.length - 1);
  return `${n < 9.95 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

/** The result of a `measure` job, in words. */
export const sizeText = ({ bytes, files, dirs }) => `${formatBytes(bytes)}, ${files} file${files === 1 ? '' : 's'}${dirs ? `, ${dirs} folder${dirs === 1 ? '' : 's'}` : ''}`;

export function formatDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}
