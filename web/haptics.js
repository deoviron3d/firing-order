export class FiringHaptics {
  constructor(vibrate = null) { this.vibrate = typeof vibrate === 'function' ? vibrate : null; this.last = -Infinity; this.firing = -1; }
  reset() { this.last = -Infinity; this.firing = -1; }
  handle(t, now = typeof performance === 'undefined' ? Date.now() : performance.now()) {
    if (!this.vibrate || !t || !t.running || !Number.isFinite(t.firing) || t.firing === this.firing) return false;
    this.firing = t.firing;
    const limiter = !!(t.launch && t.limiter), idle = (t.rpm || 0) > 0 && (t.rpm || 0) < (t.idle || 800) * 1.2 && (t.pedal || 0) < 0.1;
    if (!limiter && !idle) return false;
    const interval = limiter ? 90 : 120; if (now - this.last < interval) return false;
    this.last = now; try { this.vibrate(limiter ? 12 : 5); } catch (_) {} return true;
  }
}
