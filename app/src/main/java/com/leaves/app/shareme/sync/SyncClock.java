package com.leaves.app.shareme.sync;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

/**
 * First-principles NTP-style RTT clock calibration and anchor timeline calculator.
 * Mirrors web/public/sync-engine.js so Android and Web share the exact same sync model.
 */
public class SyncClock {
    private static final int DEFAULT_MAX_SAMPLES = 14;
    private static final long DEFAULT_RESYNC_THRESHOLD_MS = 150L;

    public static final class Sample {
        public final long rttMs;
        public final double offsetMs;

        public Sample(long rttMs, double offsetMs) {
            this.rttMs = rttMs;
            this.offsetMs = offsetMs;
        }
    }

    private final int mMaxSamples;
    private final long mResyncThresholdMs;
    private final List<Sample> mSamples = new ArrayList<>();
    private volatile double mClockOffsetMs = 0d;
    private volatile long mBestRttMs = -1L;

    public SyncClock() {
        this(DEFAULT_MAX_SAMPLES, DEFAULT_RESYNC_THRESHOLD_MS);
    }

    public SyncClock(int maxSamples, long resyncThresholdMs) {
        mMaxSamples = maxSamples;
        mResyncThresholdMs = resyncThresholdMs;
    }

    public synchronized void reset() {
        mSamples.clear();
        mClockOffsetMs = 0d;
        mBestRttMs = -1L;
    }

    /**
     * Record one bidirectional NTP ping-pong round trip (all monotonic ms):
     * - t0: client send time
     * - t1: server receive time
     * - t2: server send time
     * - t3: client receive time
     */
    public synchronized double recordSample(long t0, long t1, long t2, long t3) {
        long rtt = Math.max(0L, (t3 - t0) - (t2 - t1));
        double offset = ((t1 - t0) + (t2 - t3)) / 2.0d;

        mSamples.add(new Sample(rtt, offset));
        if (mSamples.size() > mMaxSamples) {
            mSamples.remove(0);
        }

        List<Sample> byRtt = new ArrayList<>(mSamples);
        Collections.sort(byRtt, new Comparator<Sample>() {
            @Override
            public int compare(Sample a, Sample b) {
                return Long.compare(a.rttMs, b.rttMs);
            }
        });

        int keep = Math.max(1, (int) Math.ceil(byRtt.size() / 2.0d));
        List<Double> offsets = new ArrayList<>(keep);
        for (int i = 0; i < keep; i++) {
            offsets.add(byRtt.get(i).offsetMs);
        }
        Collections.sort(offsets);

        int mid = offsets.size() / 2;
        if (offsets.size() % 2 == 0) {
            mClockOffsetMs = (offsets.get(mid - 1) + offsets.get(mid)) / 2.0d;
        } else {
            mClockOffsetMs = offsets.get(mid);
        }
        mBestRttMs = byRtt.get(0).rttMs;
        return mClockOffsetMs;
    }

    public long toServerNow(long localElapsedMs) {
        return Math.round(localElapsedMs + mClockOffsetMs);
    }

    public double getClockOffsetMs() {
        return mClockOffsetMs;
    }

    public long getBestRttMs() {
        return mBestRttMs;
    }

    public boolean hasSamples() {
        return mBestRttMs >= 0L;
    }

    /**
     * Expected track position (ms) from a scheduled anchor [anchorServerTimeMs, anchorTrackPosMs].
     */
    public long computeExpectedPositionMs(long anchorServerTimeMs, long anchorTrackPosMs, boolean isPlaying, long localElapsedMs) {
        long basePos = Math.max(0L, anchorTrackPosMs);
        if (!isPlaying) {
            return basePos;
        }
        long elapsedMs = toServerNow(localElapsedMs) - anchorServerTimeMs;
        if (elapsedMs <= 0L) {
            return basePos;
        }
        return basePos + elapsedMs;
    }

    public boolean needsResync(long localPosMs, long expectedPosMs) {
        return Math.abs(localPosMs - expectedPosMs) > mResyncThresholdMs;
    }
}
