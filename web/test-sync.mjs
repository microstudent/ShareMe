import assert from 'node:assert/strict';
import { SyncEngine } from './public/sync-engine.js';

const engine = new SyncEngine({ maxSamples: 10, deadbandMs: 35, resyncThresholdMs: 150 });
const trueOffset = 1200; // server clock is 1200ms ahead of client

// 1. NTP clock offset estimation with outlier rejection
for (let i = 0; i < 4; i++) {
  const t0 = 1000 + i * 100;
  const t1 = t0 + trueOffset + 5;
  const t2 = t1 + 2;
  const t3 = t0 + 12;
  engine.recordSample(t0, t1, t2, t3);
}
engine.recordSample(2000, 2000 + trueOffset + 180, 2000 + trueOffset + 182, 2202);

assert.ok(Math.abs(engine.clockOffsetMs - trueOffset) < 2, `Expected ~${trueOffset}, got ${engine.clockOffsetMs}`);
assert.equal(engine.bestRttMs, 10);

// 2. Expected position before scheduled startAt stays at anchorTrackPos
const anchor = {
  isPlaying: true,
  anchorServerTime: 7000 + trueOffset,
  anchorTrackPos: 2.0,
};
assert.equal(engine.computeExpectedPosition(anchor, 6500, 24), 2.0);
assert.ok(Math.abs(engine.computeExpectedPosition(anchor, 8000, 24) - 3.0) < 0.01);

// 3. Looping wraparound drift calculation
const wrapDrift = engine.computeDriftMs(23.98, { ...anchor, anchorServerTime: 5000 + trueOffset, anchorTrackPos: 2.0 }, 7000, 24);
// expected is 4.0, wait: let's test around 0.02 vs 23.98
const wrapAnchor = { isPlaying: true, anchorServerTime: 7000 + trueOffset, anchorTrackPos: 0.02 };
const circularDrift = engine.computeDriftMs(23.98, wrapAnchor, 7000, 24);
assert.ok(Math.abs(circularDrift - -40) < 1, `Expected -40ms wraparound drift, got ${circularDrift}`);

// 4. Health evaluation: small drift holds, large drift signals resync
assert.equal(engine.evaluateHealth(3.02, anchor, 8000, 24).action, 'hold');
assert.equal(engine.evaluateHealth(3.3, anchor, 8000, 24).action, 'resync');

console.log('✓ All SyncEngine tests passed:', {
  clockOffsetMs: engine.clockOffsetMs,
  bestRttMs: engine.bestRttMs,
  circularDriftMs: circularDrift,
});
