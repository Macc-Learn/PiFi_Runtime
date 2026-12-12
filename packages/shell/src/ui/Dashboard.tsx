/** Dashboard for one Pi (Phase 3 §9.2 screen 2). */
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { ConnStatus, ConnectionManager } from '../core/connection.js';
import { piDisplayName, rememberDeviceName, renamePi, retireOldKey, type PiRecord, type ShellStore } from '../core/store.js';
import { messageFor } from './messages.js';

interface AppItem { name: string; displayName?: string; description?: string; state: string; frontend?: string; hasIcon?: boolean }
interface IconReply { mime: 'image/png' | 'image/svg+xml'; data: string }
interface Phone { phoneId: string; label: string; lastSeenAt: number; connected: boolean; current?: boolean }

export function useConn(conn: ConnectionManager): ConnStatus {
  const [s, setS] = useState(conn.state);
  useEffect(() => conn.onStatus(setS), [conn]);
  return s;
}

/** An app's tile: its icon if it has one, otherwise a coloured square with the first letter. */
function AppTile(props: { name: string; icon?: string }): preact.JSX.Element {
  if (props.icon) return <img class="app-icon" src={props.icon} alt="" width={44} height={44} />;
  return <span class="app-icon app-icon-default" aria-hidden="true">{props.name.slice(0, 1).toUpperCase()}</span>;
}

export function Dashboard(props: { pi: PiRecord; conn: ConnectionManager; store: ShellStore; onChanged: () => void; onForget: () => void }): preact.JSX.Element {
  const { conn, store } = props;
  const status = useConn(conn);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState('');
  const [apps, setApps] = useState<AppItem[]>([]);
  const [phones, setPhones] = useState<Phone[]>([]);
  const [name, setName] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  /** Icons by app name, as data: URLs built in memory. A missing entry means "use the default tile". */
  const [icons, setIcons] = useState<Record<string, string>>({});
  /** Apps whose icon was already requested, so a refresh never asks twice. A ref, so it doesn't re-trigger refresh. */
  const iconsAsked = useRef(new Set<string>());

  /** Ask the Pi for each icon once. Any failure just leaves the default tile in place. */
  const loadIcons = useCallback(async (list: AppItem[]) => {
    for (const a of list) {
      if (!a.hasIcon || iconsAsked.current.has(a.name)) continue;
      iconsAsked.current.add(a.name);
      try {
        const reply = (await conn.request('apps.icon', { name: a.name })) as IconReply;
        // Only these two types are ever shown, and only as an <img>; never inlined into the page.
        if (reply.mime !== 'image/png' && reply.mime !== 'image/svg+xml') continue;
        const url = `data:${reply.mime};base64,${reply.data}`;
        setIcons((prev) => ({ ...prev, [a.name]: url }));
      } catch {
        // keep the default tile
      }
    }
  }, [conn]);

  const refresh = useCallback(async () => {
    try {
      const [st, a, p] = await Promise.all([conn.request('status'), conn.request('apps.list'), conn.request('phones.list')]);
      const reported = (st as { deviceName?: string }).deviceName;
      setName(reported);
      if (reported && reported !== props.pi.deviceName) { await rememberDeviceName(store, props.pi.deviceId, reported); props.onChanged(); }
      setApps(a as AppItem[]);
      void loadIcons(a as AppItem[]);
      setPhones(p as Phone[]);
      setError(undefined);
    } catch (e) {
      setError((e as { code?: string }).code);
    }
  }, [conn]);

  useEffect(() => { if (status.state === 'online') void refresh(); }, [status.state, refresh]);

  // After "Pair again": remove the old key of this phone from the Pi (once online).
  useEffect(() => {
    if (status.state !== 'online' || !props.pi.retiredPhoneId) return;
    void retireOldKey(store, props.pi, (op, payload) => conn.request(op, payload)).then((done) => {
      if (done) { props.onChanged(); void refresh(); }
    });
  }, [status.state, props.pi.retiredPhoneId]);

  const saveName = async (): Promise<void> => {
    await renamePi(store, props.pi.deviceId, draft);
    setRenaming(false);
    props.onChanged();
  };

  const act = async (op: string, payload: Record<string, string>): Promise<void> => {
    setBusy(op + JSON.stringify(payload));
    try { await conn.request(op, payload); } catch (e) { setError((e as { code?: string }).code); }
    setBusy(undefined);
    void refresh();
  };

  const label = status.state === 'online' ? 'Online · Direct connection' : status.state === 'offline' ? 'Offline' : 'Connecting…';
  return (
    <main>
      <a href="#/">‹ All Pis</a>
      {renaming ? (
        <div class="card">
          <label for="pi-name">Name for this Pi (only on this phone; leave blank to use the Pi's own name)</label>
          <input id="pi-name" type="text" maxLength={40} value={draft} placeholder={name ?? props.pi.deviceName ?? ''} onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void saveName(); if (e.key === 'Escape') setRenaming(false); }} />
          <div class="actions"><button class="primary" onClick={() => void saveName()}>Save</button><button onClick={() => setRenaming(false)}>Cancel</button></div>
        </div>
      ) : (
        <div class="row">
          <h1>{piDisplayName({ ...props.pi, deviceName: name ?? props.pi.deviceName })}</h1>
          <button onClick={() => { setDraft(props.pi.nickname ?? ''); setRenaming(true); }}>Rename</button>
        </div>
      )}
      <p class={`state-${status.state}`} aria-live="polite">● {label}</p>
      {status.state !== 'online' && status.reason && (
        <div class={`card ${status.state === 'offline' ? 'error' : ''}`}>
          <p>{messageFor(status.reason)}</p>
          {status.state === 'offline' ? <button class="danger" onClick={props.onForget}>Forget this Pi</button> : <button onClick={() => conn.reconnectNow()}>Retry now</button>}
        </div>
      )}
      {error && <div class="card error" role="alert"><p>{messageFor(error)} ({error})</p></div>}

      <h2>Apps</h2>
      {apps.length === 0 && <p class="muted">No apps registered.</p>}
      {apps.map((a) => (
        <div class="card" key={a.name}>
          <div class="row">
            <span class="app-head">
              <AppTile name={a.displayName ?? a.name} icon={icons[a.name]} />
              <span><strong>{a.displayName ?? a.name}</strong><br /><span class="muted">{a.state}{a.description ? ` · ${a.description}` : ''}</span></span>
            </span>
            <span class="actions">
              {a.frontend
                ? <a class="button primary" href={`#/app/${a.name}`} aria-disabled={a.state !== 'running'}>Open</a>
                : <button disabled>No front-end</button>}
              {a.state === 'running'
                ? <><button disabled={!!busy} onClick={() => void act('apps.restart', { name: a.name })}>Restart</button><button disabled={!!busy} onClick={() => void act('apps.stop', { name: a.name })}>Stop</button></>
                : <button disabled={!!busy || status.state !== 'online'} onClick={() => void act('apps.start', { name: a.name })}>Start</button>}
            </span>
          </div>
        </div>
      ))}

      <h2>Paired phones</h2>
      {phones.map((p) => (
        <div class="card row" key={p.phoneId}>
          <span><strong>{p.label}</strong>{p.current ? ' (this phone)' : ''}<br /><span class="muted">{p.connected ? 'connected' : `last seen ${new Date(p.lastSeenAt).toLocaleString()}`}</span></span>
          {!p.current && <button class="danger" onClick={() => { if (confirm(`Remove "${p.label}"? It will need to pair again.`)) void act('phones.revoke', { phoneId: p.phoneId }); }}>Revoke</button>}
        </div>
      ))}
      <h2>This phone</h2>
      <button class="danger" onClick={() => { if (confirm('Forget this Pi on this phone? You will need to pair again.')) props.onForget(); }}>Forget this Pi</button>
    </main>
  );
}
