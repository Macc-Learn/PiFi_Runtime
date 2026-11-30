/**
 * Public counters for the status page. Deliberately tiny and anonymous: only
 * numbers, no IDs, no IPs, nothing per Pi.
 *
 * "Peers established" counts `pi.session` notices from registered Pis. The server
 * can't observe a WebRTC connection itself (it never reads relay contents), so
 * the Pi tells it when a phone's data channel opened.
 */
const MINUTE = 60_000;
const WINDOW_MINUTES = 24 * 60;

/** A sliding 24-hour count in one-minute buckets: constant memory, no timestamps kept per event. */
export class SlidingCounter {
  private readonly buckets = new Array<number>(WINDOW_MINUTES).fill(0);
  private lastMinute: number;

  constructor(private readonly now: () => number = Date.now) {
    this.lastMinute = Math.floor(now() / MINUTE);
  }

  private advance(): number {
    const minute = Math.floor(this.now() / MINUTE);
    const gap = Math.min(minute - this.lastMinute, WINDOW_MINUTES);
    for (let i = 1; i <= gap; i++) this.buckets[(this.lastMinute + i) % WINDOW_MINUTES] = 0; // expire old minutes
    if (minute > this.lastMinute) this.lastMinute = minute;
    return minute;
  }

  record(): void {
    const minute = this.advance();
    const i = minute % WINDOW_MINUTES;
    this.buckets[i] = (this.buckets[i] ?? 0) + 1;
  }

  /** Events in the last 24 hours (to the minute). */
  total(): number {
    this.advance();
    return this.buckets.reduce((a, b) => a + b, 0);
  }
}

export interface PublicStats {
  /** Pis connected and registered right now ("Pis waiting"). */
  pisOnline: number;
  /** Phone<->Pi data channels opened in the last 24 hours ("Peers established"). */
  sessions24h: number;
}
