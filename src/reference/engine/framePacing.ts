/** Paint deadlines are phase-locked to avoid 60→30 Hz jitter from fractional rAF intervals.
 * Late frames are dropped, never queued. A requested low FPS cap is never overridden by speed.
 */
export class FramePacer {
  private due = 0;
  private hz = 0;
  ready(now: number, hz: number, force = false): boolean {
    if (!Number.isFinite(hz) || hz <= 0 || !Number.isFinite(now)) return false;
    const interval = 1000 / hz;
    if (this.hz !== hz) { this.hz = hz; this.due = now; }
    if (!force && now + Math.min(1, interval * 0.04) < this.due) return false;
    this.due = now - this.due > interval * 2 ? now + interval : this.due + interval;
    return true;
  }
  delay(now: number): number { return Math.max(0, this.due - now - 8); }
}
