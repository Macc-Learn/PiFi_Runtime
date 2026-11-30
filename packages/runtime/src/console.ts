/**
 * The daemon's own console. While `pifi daemon` runs in a terminal you can type:
 *
 *   pair [seconds]   show a one-time pairing QR code (default 10 minutes)
 *   cancel           revoke the current pairing code
 *   status           device, signaling and app summary
 *   devices          paired phones
 *   help             this list
 *   quit             stop all apps and exit
 *
 * It only starts when stdin is an interactive terminal, so a systemd service
 * (no terminal) behaves exactly as before. `pifi pair` in another terminal still
 * works too; both use the same code.
 */
import { createInterface, type Interface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { Daemon } from './daemon.js';
import { formatPairCode, resolveFrontend } from './pairText.js';

export const CONSOLE_HELP = `Commands:
  pair [seconds]   show a pairing QR code to scan with your phone (default 10 min, max 60 min)
  cancel           revoke the current pairing code
  status           device, signaling and app summary
  devices          paired phones
  help             this list
  quit             stop all apps and exit`;

export interface ConsoleOptions {
  input: Readable;
  output: Writable;
  /** Called for `quit` (and Ctrl+C at the prompt). */
  onQuit: () => void;
  /** Pair link base; defaults to PIFI_FRONTEND_URL or the project's Pages site. */
  frontend?: string;
  /** Interactive terminal (prompt, line editing). False in tests. */
  terminal?: boolean;
}

export function startConsole(daemon: Daemon, opts: ConsoleOptions): { close: () => void; done: Promise<void> } {
  const rl: Interface = createInterface({ input: opts.input, output: opts.output, prompt: 'pifi> ', terminal: opts.terminal ?? false });
  const say = (text: string): void => { opts.output.write(text.endsWith('\n') ? text : `${text}\n`); };
  const frontend = resolveFrontend(opts.frontend);
  let closed = false;
  // Lines are handled one at a time, in order (pair is async because of the QR rendering).
  let queue: Promise<void> = Promise.resolve();

  const handle = async (line: string): Promise<void> => {
    const [cmd = '', ...args] = line.trim().split(/\s+/);
    switch (cmd.toLowerCase()) {
      case '':
        return;
      case 'pair': {
        const ttl = args[0] === undefined ? undefined : Number(args[0]);
        if (ttl !== undefined && !Number.isInteger(ttl)) return say('usage: pair [seconds]');
        try {
          const code = daemon.pairing.create(ttl);
          say(await formatPairCode({ ...code, deviceId: daemon.identity.deviceId }, frontend, { cancelHint: 'type `cancel`' }));
        } catch (err) {
          say(`pair: ${err instanceof Error ? err.message : err}`);
        }
        return;
      }
      case 'cancel':
        daemon.pairing.revoke();
        return say('pairing code revoked');
      case 'status': {
        const sig = daemon.signalingState();
        say(`device     ${daemon.identity.deviceId}`);
        say(`signaling  ${sig.state}${sig.url ? `  ${sig.url}` : ''}${sig.state !== 'online' && sig.lastError ? `  (${sig.lastError})` : ''}`);
        say(`phones     ${daemon.paired.size} paired, ${daemon.sessions.count} connected`);
        say(`pairing    ${daemon.pairing.status().active ? 'a code is active' : 'no active code'}`);
        say(`apps       ${daemon.manager.list().map((a) => `${a.name}:${a.state}`).join(', ') || '(none)'}`);
        return;
      }
      case 'devices': {
        const phones = daemon.sessions.listPhones();
        if (phones.length === 0) return say('no paired phones (type `pair`)');
        for (const p of phones) {
          say(`${String(p.phoneId).slice(0, 12)}  ${p.label}  ${p.connected ? 'connected' : `last seen ${new Date(p.lastSeenAt as number).toLocaleString()}`}`);
        }
        return say('(revoke with: pifi devices revoke <id or label>)');
      }
      case 'help':
      case '?':
        return say(CONSOLE_HELP);
      case 'quit':
      case 'exit':
        close();
        opts.onQuit();
        return;
      default:
        return say(`unknown command "${cmd}" (type \`help\`)`);
    }
  };

  rl.on('line', (line) => {
    queue = queue.then(() => handle(line)).then(() => { if (!closed) rl.prompt(); });
  });
  // In a terminal, readline takes Ctrl+C itself; treat it like the daemon's SIGINT.
  rl.on('SIGINT', () => { close(); opts.onQuit(); });
  const done = new Promise<void>((resolve) => rl.on('close', () => resolve()));

  function close(): void {
    if (closed) return;
    closed = true;
    rl.close();
  }

  say('Type `pair` to show a pairing QR code, `help` for all commands.');
  rl.prompt();
  return { close, done: queue.then(() => done) };
}
