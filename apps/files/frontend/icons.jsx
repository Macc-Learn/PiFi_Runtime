/** File-type icons (40 x 40) and interface glyphs (24 x 24), drawn here so nothing is fetched. */
import { extOf, kindOf } from './kinds.js';

const W = { fill: 'none', stroke: '#fff', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };

/** A sheet of paper with a folded corner; `children` is drawn on it. */
const sheet = (color, children) => (
  <>
    <path d="M10 3h14l9 9v22a3 3 0 0 1-3 3H10a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3z" fill={color} />
    <path d="M24 3l9 9h-6a3 3 0 0 1-3-3z" fill="#fff" opacity=".45" />
    {children}
  </>
);
const word = (text) => <text x="20" y="29" text-anchor="middle" font-size={text.length > 3 ? 8 : 10} font-weight="800" font-family="system-ui,sans-serif" fill="#fff">{text}</text>;

const ART = {
  folder: () => (
    <>
      <path d="M3 11a3 3 0 0 1 3-3h9l4 4h15a3 3 0 0 1 3 3v5H3z" fill="#d18b12" />
      <path d="M3 17a3 3 0 0 1 3-3h28a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3z" fill="#ffc34d" />
    </>
  ),
  drive: () => (
    <>
      <path d="M8 7h24l5 16H3z" fill="#5f7a72" />
      <rect x="3" y="21" width="34" height="13" rx="3" fill="#38524a" />
      <path d="M9 27.500h12" {...W} opacity=".55" /><circle cx="31" cy="27.500" r="2.200" fill="#62e0a6" />
    </>
  ),
  image: () => (
    <>
      <rect x="3" y="6" width="34" height="28" rx="4" fill="#2f8fd8" />
      <circle cx="12.500" cy="14.500" r="3.200" fill="#ffe07a" />
      <path d="M3 30l10-10 7 7 7-9 10 11v1a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4z" fill="#d6efff" />
    </>
  ),
  video: () => (
    <>
      <rect x="3" y="7" width="34" height="26" rx="4" fill="#7a4fd0" />
      <path d="M7.500 12h2M7.500 20h2M7.500 28h2M30.500 12h2M30.500 20h2M30.500 28h2" {...W} opacity=".6" />
      <path d="M16.500 14.200v11.600l9.500-5.800z" fill="#fff" />
    </>
  ),
  audio: () => (
    <>
      <circle cx="20" cy="20" r="17" fill="#d6417f" />
      <path d="M16.500 26V13.500l10-2.200V24" {...W} stroke-width="2.200" />
      <circle cx="14" cy="26" r="2.800" fill="#fff" /><circle cx="24" cy="24" r="2.800" fill="#fff" />
    </>
  ),
  archive: () => (
    <>
      <rect x="5" y="4" width="30" height="32" rx="4" fill="#a06a3b" />
      <path d="M20 4v3M20 10v3M20 16v3" stroke="#fff" stroke-width="4" opacity=".85" />
      <rect x="15.500" y="21" width="9" height="10" rx="2.500" fill="#fff" /><circle cx="20" cy="26.500" r="1.800" fill="#a06a3b" />
    </>
  ),
  pdf: () => sheet('#d8392f', word('PDF')),
  doc: () => sheet('#2f66d0', <path d="M13 18h14M13 23h14M13 28h9" {...W} />),
  text: () => sheet('#75838d', <path d="M13 18h14M13 23h14M13 28h9" {...W} />),
  sheet: () => sheet('#1d8a4e', <path d="M12.500 17h15v13h-15zM12.500 21.500h15M12.500 25.800h15M18.500 17v13" {...W} stroke-width="1.700" />),
  slides: () => sheet('#d9661f', <path d="M12 17h16v10H12zM20 27v4M16.500 31h7" {...W} stroke-width="1.800" />),
  code: () => sheet('#26343f', <path d="M15.500 18.500l-4 4.500 4 4.500M24.500 18.500l4 4.500-4 4.500M21.500 17l-3 12" {...W} stroke="#7fe3c0" stroke-width="1.900" />),
  config: () => sheet('#5b6472', <><path d="M12.500 19h15M12.500 25.500h15" {...W} /><circle cx="17" cy="19" r="2.500" fill="#fff" /><circle cx="23.500" cy="25.500" r="2.500" fill="#fff" /></>),
  font: () => sheet('#8a3ea8', word('Aa')),
  book: () => (
    <>
      <path d="M8 6a3 3 0 0 1 3-3h21v28H11a3 3 0 0 0-3 3z" fill="#0f7f86" />
      <path d="M8 34a3 3 0 0 1 3-3h21v6H11a3 3 0 0 1-3-3z" fill="#d9f1ee" /><path d="M14 11h12M14 16h8" {...W} />
    </>
  ),
  data: () => (
    <>
      <path d="M6 9v22c0 3 6.300 5.500 14 5.500S34 34 34 31V9z" fill="#3f6fae" /><ellipse cx="20" cy="9" rx="14" ry="5.500" fill="#9cc2ee" />
      <path d="M6 16.500c0 3 6.300 5.500 14 5.500s14-2.500 14-5.500M6 24c0 3 6.300 5.500 14 5.500S34 27 34 24" {...W} stroke-width="1.600" opacity=".7" />
    </>
  ),
  secret: () => sheet('#a8851a', <><circle cx="16" cy="24" r="3.800" {...W} /><path d="M19.800 24H28M25 24v3.500" {...W} /></>),
  disc: () => (<><circle cx="20" cy="20" r="17" fill="#8b98a3" /><path d="M20 3a17 17 0 0 1 14.700 8.500L20 20z" fill="#d5dee5" /><circle cx="20" cy="20" r="6" fill="#fff" /><circle cx="20" cy="20" r="2.500" fill="#8b98a3" /></>),
  app: () => (<><rect x="4" y="4" width="32" height="32" rx="8" fill="#3d4f9f" /><path d="M20 11l8 4.500v9L20 29l-8-4.500v-9zM12 15.500l8 4.500 8-4.500M20 20v9" {...W} /></>),
  other: (ext) => sheet('#93a19b', ext && ext.length <= 4 ? word(ext.toUpperCase()) : <path d="M15 24h.01M20 24h.01M25 24h.01" {...W} stroke-width="3" />),
};

export function FileIcon({ entry, size = 36 }) {
  return (
    <svg class="ficon" width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      {ART[kindOf(entry)](extOf(entry.name))}
      {entry.link && <><circle cx="31" cy="31" r="8" fill="var(--panel)" /><path d="M28 34l6-6M29.500 28H34v4.500" fill="none" stroke="var(--ink)" stroke-width="2" /></>}
    </svg>
  );
}

const GLYPHS = {
  up: 'M12 19V6M6 12l6-6 6 6', back: 'M15 5l-7 7 7 7', next: 'M9 5l7 7-7 7', close: 'M6 6l12 12M18 6L6 18', check: 'M5 12.500l4.500 4.500L19 7.500', plus: 'M12 5v14M5 12h14',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16.200 16.200L21 21', more: 'M5 12h.01M12 12h.01M19 12h.01',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z', list: 'M9 6h11M9 12h11M9 18h11M4.500 6h.01M4.500 12h.01M4.500 18h.01',
  sort: 'M7 5v14M3.500 15.500L7 19l3.500-3.500M17 19V5M13.500 8.500L17 5l3.500 3.500',
  download: 'M12 4v11M7 10.500l5 5 5-5M4 20h16', upload: 'M12 16V5M7 9.500l5-5 5 5M4 20h16',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5', rename: 'M4 20l1-4L16 5l3 3L8 19zM13.500 7.500l3 3', move: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9 13h6M12.500 10.500L15 13l-2.500 2.500',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1', info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8h.01', open: 'M4 12s3-6 8-6 8 6 8 6-3 6-8 6-8-6-8-6zM12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 10.500v5M9.500 13h5', file: 'M6 3h8l5 5v13H6zM12.500 11.500v6M9.500 14.500h6',
  terminal: 'M4 5h16v14H4zM7.500 9.500L10 12l-2.500 2.500M12 15h4.500', restore: 'M4 5v5h5M4.500 10a8 8 0 1 1-.5 4', alert: 'M12 4l9 16H3zM12 10v4M12 17h.01', stop: 'M7 7h10v10H7z', activity: 'M3 12h4l3-7 4 14 3-7h4',
};

export const Glyph = ({ name, size = 22 }) => (
  <svg class="glyph" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={name === 'more' ? 3 : 1.9} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={GLYPHS[name]} /></svg>
);
