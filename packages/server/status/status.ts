/**
 * Status page script: live numbers from /stats, the tabs, a slowly shifting
 * gradient and a field of drifting particles (Three.js, bundled at build time).
 */
import './status.css';
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, PerspectiveCamera, Points, PointsMaterial, Scene, WebGLRenderer,
} from 'three';

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

// ---- Live numbers ----
async function refresh(): Promise<void> {
  try {
    const res = await fetch('./stats', { cache: 'no-store' });
    if (!res.ok) throw new Error(String(res.status));
    const s = (await res.json()) as { pisOnline: number; sessions24h: number };
    $('waiting').textContent = String(s.pisOnline);
    $('peers').textContent = String(s.sessions24h);
    $('health').classList.remove('down');
    $('health-text').textContent = 'Signal server is online';
  } catch {
    $('health').classList.add('down');
    $('health-text').textContent = 'Signal server is not responding';
  }
}
void refresh();
setInterval(() => { if (!document.hidden) void refresh(); }, 15_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });

// ---- Tabs (click, and arrow keys as the ARIA tabs pattern expects) ----
const tabs: Array<[string, string]> = [['t-status', 'p-status'], ['t-help', 'p-help']];
function select(tabId: string, focus = false): void {
  for (const [t, p] of tabs) {
    const on = t === tabId;
    $(t).setAttribute('aria-selected', String(on));
    $(t).tabIndex = on ? 0 : -1;
    $(p).hidden = !on;
    if (on && focus) $(t).focus();
  }
}
tabs.forEach(([t], i) => {
  $(t).addEventListener('click', () => select(t));
  $(t).addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length] as [string, string];
    select(next[0], true);
  });
});

// ---- Gradient drifting blue -> green -> red -> orange -> purple -> blue ----
const stops = [[31, 63, 209], [11, 111, 143], [15, 122, 90], [179, 36, 60], [194, 86, 26], [91, 50, 160]] as const;
const period = reduce ? 240 : 80; // seconds per loop
function colorAt(p: number): string {
  const n = stops.length;
  const x = (((p % 1) + 1) % 1) * n;
  const i = Math.floor(x);
  let f = x - i;
  f = f * f * (3 - 2 * f);
  const a = stops[i % n] as readonly number[];
  const b = stops[(i + 1) % n] as readonly number[];
  return `rgb(${a.map((v, k) => Math.round(v + ((b[k] as number) - v) * f)).join(',')})`;
}
let lastSet = -1;
function setGradient(t: number): void {
  if (t - lastSet < 0.1) return;
  lastSet = t;
  document.documentElement.style.setProperty('--c1', colorAt(t / period));
  document.documentElement.style.setProperty('--c2', colorAt(t / period + 0.17));
}

// ---- Particles ----
function startParticles(): void {
  const canvas = $('scene') as HTMLCanvasElement;
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const scene = new Scene();
  const camera = new PerspectiveCamera(60, 1, 0.1, 100);
  camera.position.z = 12;

  const glow = document.createElement('canvas');
  glow.width = glow.height = 64;
  const g = glow.getContext('2d') as CanvasRenderingContext2D;
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.4, 'rgba(255,255,255,0.35)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);

  const N = 520;
  const pos = new Float32Array(N * 3);
  const seed = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    pos[i * 3] = (Math.random() - 0.5) * 40;
    pos[i * 3 + 1] = (Math.random() - 0.5) * 24;
    pos[i * 3 + 2] = (Math.random() - 0.5) * 16;
    seed[i * 3] = Math.random() * 6.28;
    seed[i * 3 + 1] = 0.2 + Math.random() * 0.6;
    seed[i * 3 + 2] = 0.15 + Math.random() * 0.5;
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  const mat = new PointsMaterial({ size: 0.42, map: new CanvasTexture(glow), transparent: true, opacity: 0.55, depthWrite: false, blending: AdditiveBlending });
  const pts = new Points(geo, mat);
  scene.add(pts);

  const resize = (): void => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();

  const speed = reduce ? 0.2 : 1;
  const t0 = performance.now();
  let running = true;
  document.addEventListener('visibilitychange', () => {
    running = !document.hidden;
    if (running) requestAnimationFrame(frame);
  });
  function frame(now: number): void {
    if (!running) return;
    const t = (now - t0) / 1000;
    setGradient(t);
    const a = geo.attributes.position!.array as Float32Array;
    for (let i = 0; i < N; i++) {
      a[i * 3 + 1] = (a[i * 3 + 1] as number) + (seed[i * 3 + 2] as number) * 0.012 * speed; // drift upward
      a[i * 3] = (a[i * 3] as number) + Math.sin(t * 0.4 * speed + (seed[i * 3] as number)) * 0.004 * speed;
      if ((a[i * 3 + 1] as number) > 12) { a[i * 3 + 1] = -12; a[i * 3] = (Math.random() - 0.5) * 40; }
    }
    geo.attributes.position!.needsUpdate = true;
    pts.rotation.y = Math.sin(t * 0.05 * speed) * 0.15;
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

try {
  startParticles();
} catch {
  // No WebGL (old device, blocked GPU): keep the page, just animate the gradient.
  const t0 = performance.now();
  const tick = (): void => { setGradient((performance.now() - t0) / 1000); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
}
