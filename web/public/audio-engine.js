/**
 * First-principles Web Audio API playback engine.
 *
 * Why AudioBufferSourceNode instead of HTMLAudioElement?
 * - HTMLAudioElement.currentTime is coarsely quantized (20-100ms) and audio.play()
 *   has unpredictable startup latency. Seeking flushes the buffer and causes stuttering.
 * - AudioBufferSourceNode.start(when, offset) schedules playback directly on the
 *   OS audio hardware clock (AudioContext.currentTime, sub-millisecond precision).
 *
 * Audio graph:
 *   AudioBufferSourceNode (loop)
 *     -> ChannelSplitterNode(2)
 *        |-- Left  -> GainNode(L) -> AnalyserNode(L) --\
 *        |-- Right -> GainNode(R) -> AnalyserNode(R) --- ChannelMergerNode(2) -> destination
 */
export const DEMO_TRACKS = [
  {
    id: 'demo-sunrise',
    title: 'Morning Electric Piano (Demo)',
    artist: 'ShareMe Hardware Synth',
    duration: 24,
    bpm: 96,
    chords: [
      [261.63, 329.63, 392.0, 493.88], // Cmaj7
      [220.0, 261.63, 329.63, 392.0],  // Am7
      [174.61, 220.0, 261.63, 329.63], // Fmaj7
      [196.0, 246.94, 293.66, 392.0],  // G6
    ],
  },
  {
    id: 'demo-stereo-test',
    title: 'Stereo L/R Ping-Pong Test',
    artist: 'ShareMe Diagnostics',
    duration: 16,
    isStereoTest: true,
  },
  {
    id: 'demo-metronome',
    title: 'Precision Click Track (120 BPM)',
    artist: 'ShareMe Sync Check',
    duration: 16,
    bpm: 120,
    isClickTrack: true,
  },
];

function synthesizeDemoBuffer(ctx, track) {
  const sampleRate = ctx.sampleRate || 44100;
  const totalSamples = Math.floor(track.duration * sampleRate);
  const buffer = ctx.createBuffer(2, totalSamples, sampleRate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);

  if (track.isClickTrack) {
    // Crisp percussive clicks every beat so users can hear even 5ms offset immediately!
    const beatDur = 60 / track.bpm;
    for (let i = 0; i < totalSamples; i++) {
      const t = i / sampleRate;
      const beatIndex = Math.floor(t / beatDur);
      const localT = t % beatDur;
      const isDownbeat = beatIndex % 4 === 0;
      const freq = isDownbeat ? 1200 : 800;
      const env = Math.exp(-localT * 65);
      const click = Math.sin(2 * Math.PI * freq * localT) * env * (isDownbeat ? 0.65 : 0.42);
      left[i] = click;
      right[i] = click;
    }
    return buffer;
  }

  if (track.isStereoTest) {
    // Alternates tone between LEFT and RIGHT every 2 seconds to verify L/R split.
    for (let i = 0; i < totalSamples; i++) {
      const t = i / sampleRate;
      const segment = Math.floor(t / 2);
      const localT = t % 2;
      const env = Math.sin(Math.min(1, localT / 0.04) * (Math.PI / 2)) * Math.exp(-localT * 1.4);
      const isLeft = segment % 2 === 0;
      const freq = isLeft ? 440 : 659.25;
      const sample = (Math.sin(2 * Math.PI * freq * t) * 0.45 + Math.sin(4 * Math.PI * freq * t) * 0.12) * env;
      left[i] = isLeft ? sample : 0;
      right[i] = isLeft ? 0 : sample;
    }
    return buffer;
  }

  const beatDur = 60 / track.bpm;
  const barDur = beatDur * 4;
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const barIndex = Math.floor(t / barDur) % track.chords.length;
    const barT = t % barDur;
    const chord = track.chords[barIndex];

    let padL = 0;
    let padR = 0;
    const chordEnv = Math.min(1, barT / 0.08) * Math.exp(-barT * 0.55);
    for (let c = 0; c < chord.length; c++) {
      const f = chord[c];
      const w = Math.sin(2 * Math.PI * f * t) * 0.12 + Math.sin(4 * Math.PI * f * t) * 0.03;
      const pan = c / (chord.length - 1);
      padL += w * Math.cos(pan * Math.PI * 0.5) * chordEnv;
      padR += w * Math.sin(pan * Math.PI * 0.5) * chordEnv;
    }

    const beatT = t % beatDur;
    const kick = Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-beatT * 28)) * beatT) * Math.exp(-beatT * 10) * 0.24;
    const arpIndex = Math.floor(t / (beatDur / 2)) % chord.length;
    const arpT = t % (beatDur / 2);
    const arp = Math.sin(2 * Math.PI * chord[arpIndex] * 2 * t) * Math.exp(-arpT * 9) * 0.11;

    left[i] = padL + kick + (arpIndex % 2 === 0 ? arp : arp * 0.35);
    right[i] = padR + kick + (arpIndex % 2 === 1 ? arp : arp * 0.35);
  }
  return buffer;
}

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.splitter = null;
    this.leftGain = null;
    this.rightGain = null;
    this.merger = null;
    this.leftAnalyser = null;
    this.rightAnalyser = null;

    this.buffers = new Map();
    this.loadingPromises = new Map();
    this.currentTrack = null;
    this.source = null;

    // Hardware clock bookkeeping (all times in seconds on AudioContext.currentTime)
    this.isPlaying = false;
    this.isWaitingForStart = false;
    this.startCtxTime = 0;
    this.startOffsetSec = 0;
    this.pausedOffsetSec = 0;

    this.leftVolume = 1.0;
    this.rightVolume = 1.0;
    this.latencyOffsetMs = 0; // Per-device DAC/Bluetooth compensation (-200..+200ms)
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });

      this.splitter = this.ctx.createChannelSplitter(2);
      this.leftGain = this.ctx.createGain();
      this.rightGain = this.ctx.createGain();
      this.leftAnalyser = this.ctx.createAnalyser();
      this.rightAnalyser = this.ctx.createAnalyser();
      this.merger = this.ctx.createChannelMerger(2);

      this.leftAnalyser.fftSize = 64;
      this.rightAnalyser.fftSize = 64;
      this.leftGain.gain.value = this.leftVolume;
      this.rightGain.gain.value = this.rightVolume;

      this.splitter.connect(this.leftGain, 0);
      this.splitter.connect(this.rightGain, 1);
      this.leftGain.connect(this.leftAnalyser);
      this.rightGain.connect(this.rightAnalyser);
      this.leftAnalyser.connect(this.merger, 0, 0);
      this.rightAnalyser.connect(this.merger, 0, 1);
      this.merger.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  async ensureBuffer(track) {
    if (!track) return null;
    const ctx = this.ensureContext();
    if (this.buffers.has(track.id)) {
      return this.buffers.get(track.id);
    }
    if (this.loadingPromises.has(track.id)) {
      return this.loadingPromises.get(track.id);
    }

    const promise = (async () => {
      let buf = null;
      if (track.id && track.id.startsWith('demo-')) {
        const meta = DEMO_TRACKS.find((t) => t.id === track.id) || DEMO_TRACKS[0];
        buf = synthesizeDemoBuffer(ctx, meta);
      } else if (track.url) {
        const res = await fetch(track.url);
        const ab = await res.arrayBuffer();
        buf = await ctx.decodeAudioData(ab);
      }
      if (buf) {
        this.buffers.set(track.id, buf);
      }
      this.loadingPromises.delete(track.id);
      return buf;
    })().catch(() => {
      this.loadingPromises.delete(track.id);
      return null;
    });

    this.loadingPromises.set(track.id, promise);
    return promise;
  }

  setExternalBuffer(trackId, arrayBuffer) {
    const ctx = this.ensureContext();
    return ctx.decodeAudioData(arrayBuffer).then((buf) => {
      this.buffers.set(trackId, buf);
      return buf;
    });
  }

  stopSource() {
    if (this.source) {
      try {
        this.source.stop();
      } catch {
        // already stopped
      }
      try {
        this.source.disconnect();
      } catch {
        // already disconnected
      }
      this.source = null;
    }
  }

  /**
   * Schedule hardware-locked playback at an exact future server timestamp.
   * Zero setTimeout, zero seek stuttering, sub-millisecond hardware accuracy.
   */
  async scheduleAt(track, targetServerTimeMs, offsetSec, toServerNowFn) {
    if (!track) return;
    this.currentTrack = track;
    const buffer = await this.ensureBuffer(track);
    if (!buffer || this.currentTrack?.id !== track.id) return;

    const ctx = this.ensureContext();
    this.stopSource();

    const duration = buffer.duration || 1;
    // Apply per-device hardware latency compensation:
    // Positive latencyOffsetMs delays local start; negative starts slightly earlier (advances offset).
    const nowServerMs = toServerNowFn(performance.now());
    const rawDelaySec = (targetServerTimeMs - nowServerMs + this.latencyOffsetMs) / 1000;

    let whenCtxTime;
    let startOffset;
    if (rawDelaySec >= 0) {
      whenCtxTime = ctx.currentTime + rawDelaySec;
      startOffset = ((offsetSec % duration) + duration) % duration;
      this.isWaitingForStart = rawDelaySec > 0.01;
    } else {
      whenCtxTime = ctx.currentTime;
      startOffset = (((offsetSec - rawDelaySec) % duration) + duration) % duration;
      this.isWaitingForStart = false;
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.connect(this.splitter);
    src.start(whenCtxTime, startOffset);

    this.source = src;
    this.startCtxTime = whenCtxTime;
    this.startOffsetSec = startOffset;
    this.pausedOffsetSec = startOffset;
    this.isPlaying = true;
  }

  pauseAt(offsetSec = null) {
    const pos = offsetSec !== null && Number.isFinite(offsetSec) ? offsetSec : this.getCurrentTime();
    this.stopSource();
    this.isPlaying = false;
    this.isWaitingForStart = false;
    this.pausedOffsetSec = Math.max(0, pos);
  }

  setLatencyOffset(ms) {
    this.latencyOffsetMs = Math.max(-200, Math.min(200, Math.round(ms)));
  }

  setStereoVolume(leftPercent, rightPercent) {
    this.leftVolume = Math.max(0, Math.min(1, leftPercent / 100));
    this.rightVolume = Math.max(0, Math.min(1, rightPercent / 100));
    if (this.leftGain && this.rightGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.leftGain.gain.setTargetAtTime(this.leftVolume, now, 0.012);
      this.rightGain.gain.setTargetAtTime(this.rightVolume, now, 0.012);
    }
  }

  getDuration() {
    if (!this.currentTrack) return 0;
    const buf = this.buffers.get(this.currentTrack.id);
    return buf ? buf.duration : this.currentTrack.duration || 0;
  }

  getCurrentTime() {
    const duration = this.getDuration();
    if (!this.isPlaying || !this.ctx) {
      return this.pausedOffsetSec;
    }
    const elapsed = this.ctx.currentTime - this.startCtxTime;
    if (elapsed < 0) {
      this.isWaitingForStart = true;
      return this.startOffsetSec;
    }
    this.isWaitingForStart = false;
    const raw = this.startOffsetSec + elapsed;
    return duration > 0 ? raw % duration : raw;
  }

  getLevels() {
    if (!this.leftAnalyser || !this.rightAnalyser || !this.isPlaying || this.isWaitingForStart) {
      return { left: 0, right: 0 };
    }
    const bufL = new Uint8Array(this.leftAnalyser.frequencyBinCount);
    const bufR = new Uint8Array(this.rightAnalyser.frequencyBinCount);
    this.leftAnalyser.getByteTimeDomainData(bufL);
    this.rightAnalyser.getByteTimeDomainData(bufR);
    let maxL = 0;
    let maxR = 0;
    for (let i = 0; i < bufL.length; i++) {
      maxL = Math.max(maxL, Math.abs(bufL[i] - 128) / 128);
      maxR = Math.max(maxR, Math.abs(bufR[i] - 128) / 128);
    }
    return { left: Math.min(1, maxL * 1.8), right: Math.min(1, maxR * 1.8) };
  }
}
