/**
 * NTP-style RTT clock calibration + Anchor timeline math.
 * Pure ES module (works identically in Browser and Node.js).
 *
 * First-principles design:
 * - Quartz oscillators drift only ~10-50 ppm (~1-3 ms/minute).
 * - With AudioBufferSourceNode.start(when, offset), once two devices start at
 *   the same server timestamp they stay hardware-locked without aggressive seeking.
 */
export class SyncEngine {
  constructor({ maxSamples = 14, deadbandMs = 35, resyncThresholdMs = 150 } = {}) {
    this.maxSamples = maxSamples;
    this.deadbandMs = deadbandMs;
    this.resyncThresholdMs = resyncThresholdMs;
    this.samples = [];
    this.clockOffsetMs = 0; // estimatedServerNow = localNow + clockOffsetMs
    this.bestRttMs = null;
    this.lastDriftMs = 0;
  }

  reset() {
    this.samples = [];
    this.clockOffsetMs = 0;
    this.bestRttMs = null;
    this.lastDriftMs = 0;
  }

  /**
   * Record one NTP ping-pong round trip:
   * - t0: client send time (monotonic ms)
   * - t1: server receive time (ms)
   * - t2: server send time (ms)
   * - t3: client receive time (monotonic ms)
   */
  recordSample(t0, t1, t2, t3) {
    const rtt = Math.max(0, t3 - t0 - (t2 - t1));
    const offset = (t1 - t0 + (t2 - t3)) / 2;

    this.samples.push({ rtt, offset, ts: t3 });
    if (this.samples.length > this.maxSamples) {
      this.samples.shift();
    }

    // Use median offset of the lowest-RTT half of samples to reject jitter spikes.
    const sortedByRtt = [...this.samples].sort((a, b) => a.rtt - b.rtt);
    const keepCount = Math.max(1, Math.ceil(sortedByRtt.length / 2));
    const best = sortedByRtt.slice(0, keepCount);
    const offsets = best.map((s) => s.offset).sort((a, b) => a - b);
    const mid = Math.floor(offsets.length / 2);

    this.clockOffsetMs =
      offsets.length % 2 === 0 ? (offsets[mid - 1] + offsets[mid]) / 2 : offsets[mid];
    this.bestRttMs = sortedByRtt[0].rtt;

    return {
      rttMs: rtt,
      offsetMs: this.clockOffsetMs,
      bestRttMs: this.bestRttMs,
    };
  }

  /** Convert local monotonic ms to estimated server ms. */
  toServerNow(localNowMs) {
    return localNowMs + this.clockOffsetMs;
  }

  /** Compute expected track position (seconds) from a playback anchor. */
  computeExpectedPosition(anchor, localNowMs, durationSec = 0) {
    if (!anchor) return 0;
    const basePos = Math.max(0, anchor.anchorTrackPos || 0);
    if (!anchor.isPlaying) {
      return durationSec > 0 ? basePos % durationSec : basePos;
    }
    const serverNow = this.toServerNow(localNowMs);
    const elapsedSec = (serverNow - anchor.anchorServerTime) / 1000;
    if (elapsedSec <= 0) {
      return durationSec > 0 ? basePos % durationSec : basePos;
    }
    const raw = basePos + elapsedSec;
    return durationSec > 0 ? raw % durationSec : raw;
  }

  /** Circular signed drift (ms) accounting for looping tracks. */
  computeDriftMs(localPosSec, anchor, localNowMs, durationSec = 0) {
    if (!anchor || !anchor.isPlaying) {
      this.lastDriftMs = 0;
      return 0;
    }
    const targetPos = this.computeExpectedPosition(anchor, localNowMs, durationSec);
    let diff = localPosSec - targetPos;
    if (durationSec > 0) {
      if (diff > durationSec / 2) diff -= durationSec;
      if (diff < -durationSec / 2) diff += durationSec;
    }
    this.lastDriftMs = diff * 1000;
    return this.lastDriftMs;
  }

  /**
   * Decide whether a hardware reschedule is truly needed (never reacts to tiny noise).
   * Returns { action: 'hold' | 'resync', driftMs, targetPos }
   */
  evaluateHealth(localPosSec, anchor, localNowMs, durationSec = 0) {
    const targetPos = this.computeExpectedPosition(anchor, localNowMs, durationSec);
    const driftMs = this.computeDriftMs(localPosSec, anchor, localNowMs, durationSec);
    if (!anchor || !anchor.isPlaying) {
      return { action: 'hold', driftMs: 0, targetPos };
    }
    return {
      action: Math.abs(driftMs) > this.resyncThresholdMs ? 'resync' : 'hold',
      driftMs,
      targetPos,
    };
  }
}
