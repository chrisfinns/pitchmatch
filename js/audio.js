// Web Audio: the reference piano and the microphone → pitch-frame pipeline.
//
// Reference sounds, all tuned to exact pitch and level-matched:
//   'piano'       EarMaster's grand, one recording per key, voiced the way
//                 EarMaster plays it (tone filter, level, clean release; voicing.js)
//   'salamander'  Salamander grand, one recording every 3 semitones, transposed
//   instruments   FluidR3 GM sounds (instruments.js), one every 3 semitones
//   'sine'        a pure tone
// Files are fetched one at a time as they are needed and kept. 'piano' uses
// Salamander for any key EarMaster's set lacks; anything that fails to load
// falls back to a synth.

import { PitchDetector } from './pitch.js';
import { SAMPLES } from './samples.js';
import { KEYS as EM_KEYS, MAKEUP as EM_MAKEUP } from './earmaster.js';
import { INSTRUMENTS } from './instruments.js';
import { TRIM_DB } from './levels.js';
import * as V from './voicing.js';
import { midiToFreq } from './music.js';

const SAMPLE_DIR = new URL('../samples/', import.meta.url);
const EM_DIR = new URL('../samples/earmaster/', import.meta.url);
const GM_DIR = new URL('../samples/gm/', import.meta.url);
const EM_BY_MIDI = new Map(EM_KEYS.map((k) => [k.midi, k]));
export const HAS_EARMASTER = EM_KEYS.length > 0;

/**
 * Per-instrument trims (dB), measured through the real output chain by
 * tools/level_sounds.cjs. Each instrument is already level-matched to the
 * EarMaster piano going in (EBU R128, tools/build_gm.mjs), but a sustained tone
 * holds the limiter down for the whole note while a piano decays, so it comes
 * out louder; these set every instrument level with the piano as played.
 * Mutable so the leveling tool can try values.
 */
export const TRIMS = { ...TRIM_DB };
const DEFAULT_TRIM_DB = -16;

/** Sparse sample sets, transposed to the nearest sample: Salamander and the instruments. */
const SETS = {
  salamander: { dir: SAMPLE_DIR, samples: SAMPLES, trim: 1 },
  ...Object.fromEntries(INSTRUMENTS.map((i) => [i.id, { dir: new URL(`${i.dir}/`, GM_DIR), samples: i.samples, instrument: true }])),
};

/** Every reference sound, in menu order. */
export const SOUNDS = [
  { id: 'piano', name: HAS_EARMASTER ? 'Grand piano (EarMaster)' : 'Grand piano' },
  ...(HAS_EARMASTER ? [{ id: 'salamander', name: 'Grand piano (Salamander)' }] : []),
  ...INSTRUMENTS.map((i) => ({ id: i.id, name: i.name })),
  { id: 'sine', name: 'Pure sine' },
];
export const soundName = (id) => (SOUNDS.find((s) => s.id === id) || SOUNDS[0]).name;

const nearest = (samples, midi) => samples.reduce((best, s) => (Math.abs(s.midi - midi) < Math.abs(best.midi - midi) ? s : best));

/** The file a sound plays for a note: { url, em } for EarMaster, { url, sample } for a sparse set, or null. */
function source(timbre, midi) {
  const em = timbre === 'piano' ? EM_BY_MIDI.get(midi) : null;
  if (em) return { url: new URL(em.file, EM_DIR).href, em };
  const set = SETS[timbre === 'piano' ? 'salamander' : timbre];
  if (!set) return null;
  const sample = nearest(set.samples, midi);
  const trimDb = set.instrument ? TRIMS[timbre] ?? DEFAULT_TRIM_DB : 0;
  return { url: new URL(sample.file, set.dir).href, sample, trim: 10 ** (trimDb / 20) };
}

/**
 * Volume envelope on `g`, EarMaster style: 1 ms attack, flat through the hold,
 * dB-linear decay after it, then a dB-linear release from note-off down to
 * -96 dB (1.8 s from full level). Returns the release length in seconds.
 */
function envelope(g, at, dur, level, hold) {
  const off = at + dur;
  const holdEnd = at + V.ATTACK + hold;
  const offDb = V.envDbAt(dur, hold);
  g.setValueAtTime(0, at);
  g.linearRampToValueAtTime(level, at + V.ATTACK);
  if (off > holdEnd) {
    g.setValueAtTime(level, holdEnd);
    g.exponentialRampToValueAtTime(level * V.dbToGain(offDb), off);
  } else {
    g.setValueAtTime(level, off);
  }
  const rel = V.releaseTime(offDb);
  g.exponentialRampToValueAtTime(level * V.dbToGain(V.FLOOR_DB), off + rel);
  return rel;
}
const WINDOW = 2048;
const HOP = 512;
const RING_SECONDS = 16; // how much mic audio is kept, in memory only, for playback (a sung-back zigzag can be long)
const KEEP_MIC_MS = 60000; // after Stop, the mic stays open this long so a restart doesn't ask for it again

/** iPhone / iPad (every browser there is WebKit). */
export const IS_IOS =
  typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

const DRIVE = 3; // gain into the limiter
const TRIM = 1.3; // gain out of it, placing the ceiling just under full scale

/**
 * Output stage: a limiter, then a soft clipper as a safety net. A piano note is
 * a tall spike followed by a quiet tail, so without this the level you can set
 * is capped by the spike. Limiting lets the body of the note sit ~10 dB louder
 * and nothing can clip. Returns { input, side, output }.
 */
export function outputChain(ctx, { drive = DRIVE, trim = TRIM } = {}) {
  const input = ctx.createGain();
  input.gain.value = drive;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -16;
  limiter.knee.value = 6;
  limiter.ratio.value = 16;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.2;

  // Soft clip: linear up to 0.8, then eased to a ceiling just under full scale.
  // The curve spans inputs of ±2, hence the 0.5 pre-gain.
  const pre = ctx.createGain();
  pre.gain.value = 0.5 * trim;
  const clip = ctx.createWaveShaper();
  const curve = new Float32Array(2049);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 4 - 2;
    const a = Math.abs(x);
    curve[i] = Math.sign(x) * (a <= 0.8 ? a : 0.8 + 0.17 * Math.tanh((a - 0.8) / 0.17));
  }
  clip.curve = curve;
  clip.oversample = '2x';

  input.connect(limiter).connect(pre).connect(clip);

  // Clicks and result sounds join after the limiter, so their level is whatever
  // they are given instead of being squashed up to the piano's.
  const side = ctx.createGain();
  side.connect(pre);

  // The volume control sits last, so turning it down never changes how the
  // limiter treats the sound.
  const vol = ctx.createGain();
  clip.connect(vol);
  return { input, side, vol, output: vol };
}

/** Volume slider 0–100 → gain (squared, so the slider feels even: 50 ≈ −12 dB). */
export const volumeGain = (v) => (Math.max(0, Math.min(100, v)) / 100) ** 2;

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.files = new Map(); // url → decoded AudioBuffer
    this.fetching = new Map(); // url → Promise
    this.voices = new Set();
    this.bright = false; // EarMaster piano without its tone filter
    this.volume = 100; // 0–100, see setVolume
  }

  get running() {
    return !!this.ctx;
  }

  now() {
    return this.ctx.currentTime;
  }

  /**
   * Must be called from a user gesture. onFrame gets { t, freq, clarity, rms }.
   * speakerFix: on iOS, work around the phone turning playback down while the
   * mic is live (see _connectOutput).
   */
  async start(onFrame, { speakerFix = true, timbre = 'piano' } = {}) {
    if (!navigator.mediaDevices || !window.AudioWorkletNode) {
      throw Object.assign(new Error('unsupported'), { name: 'Unsupported' });
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC({ latencyHint: 'interactive' });
    this.ctx = ctx;
    try {
      ctx.resume(); // inside the gesture, before any await
      const chain = outputChain(ctx);
      this.master = chain.input;
      this.side = chain.side;
      this.vol = chain.vol;
      this.vol.gain.value = volumeGain(this.volume);
      this.fixed = IS_IOS && speakerFix;
      if (this.fixed && navigator.audioSession) {
        try {
          navigator.audioSession.type = 'play-and-record'; // say so up front rather than let iOS switch mid-stream
        } catch {
          /* older Safari */
        }
      }
      this._connectOutput(chain.output);

      // Raw mic: the browser's voice processing bends and gates pitch. A mic
      // kept from a recent Stop is reused, so the browser doesn't ask again.
      const kept = this.kept && this.kept.getAudioTracks().some((t) => t.readyState === 'live') ? this.kept : null;
      clearTimeout(this.keptTimer);
      this.kept = null;
      this.stream =
        kept ||
        (await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
        }));

      await ctx.audioWorklet.addModule(new URL('./worklet.js', import.meta.url));
      const decim = Math.max(1, Math.round(ctx.sampleRate / 48000));
      const rate = ctx.sampleRate / decim;
      this.frameDt = HOP / rate;
      const detector = new PitchDetector(rate, WINDOW);
      const win = new Float32Array(WINDOW);
      let hops = 0;

      const src = ctx.createMediaStreamSource(this.stream);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 55;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 1800;
      const tap = new AudioWorkletNode(ctx, 'pm-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        processorOptions: { decim, hop: HOP },
      });
      const mute = ctx.createGain();
      mute.gain.value = 0;
      src.connect(hp).connect(lp).connect(tap).connect(mute).connect(ctx.destination);

      // A second tap on the unfiltered mic feeds a short ring buffer in memory,
      // so the last sung note can be played back. Nothing is stored or sent
      // anywhere; it is overwritten continuously and dropped on stop.
      this.recRate = rate;
      this.ring = new Float32Array(Math.round(rate * RING_SECONDS));
      this.ringPos = 0; // total samples written
      const rec = new AudioWorkletNode(ctx, 'pm-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        processorOptions: { decim, hop: HOP },
      });
      src.connect(rec).connect(mute);
      rec.port.onmessage = (e) => {
        if (!this.ring || this.ctx !== ctx) return; // a message can land just after stop
        const d = e.data;
        const n = this.ring.length;
        for (let i = 0; i < d.length; i++) this.ring[(this.ringPos + i) % n] = d[i];
        this.ringPos += d.length;
      };

      tap.port.onmessage = (e) => {
        win.copyWithin(0, HOP);
        win.set(e.data, WINDOW - HOP);
        hops++;
        const r = detector.detect(win);
        r.t = hops * this.frameDt;
        onFrame(r);
      };

      // Give the samples a moment; anything not loaded in time falls back.
      await Promise.race([this.useTimbre(timbre), new Promise((res) => setTimeout(res, 6000))]);
    } catch (err) {
      this.stop();
      throw err;
    }
  }

  /**
   * iOS drops Web Audio's volume sharply while the microphone is capturing. Audio
   * played by a media element isn't affected, so on iOS the output is sent to an
   * <audio> element through a MediaStream instead of straight to the speakers.
   * If that can't start, fall back to the normal route.
   */
  _connectOutput(node) {
    const ctx = this.ctx;
    if (this.fixed && ctx.createMediaStreamDestination) {
      try {
        const dest = ctx.createMediaStreamDestination();
        node.connect(dest);
        const el = new Audio();
        el.setAttribute('playsinline', '');
        el.srcObject = dest.stream;
        this.outEl = el;
        const direct = () => {
          if (this.ctx !== ctx || this.outEl !== el) return;
          this.outEl = null;
          node.disconnect(dest);
          node.connect(ctx.destination);
        };
        const playing = el.play(); // still inside the user gesture
        if (playing) playing.catch(direct);
        return;
      } catch {
        this.outEl = null;
      }
    }
    node.connect(ctx.destination);
  }

  stop() {
    // Keep the mic for a minute (unused: nothing reads it once the context is
    // closed) so a quick restart doesn't make the browser ask for it again.
    if (this.stream) {
      const s = this.stream;
      clearTimeout(this.keptTimer);
      this.kept = s;
      this.keptTimer = setTimeout(() => {
        s.getTracks().forEach((t) => t.stop());
        if (this.kept === s) this.kept = null;
      }, KEEP_MIC_MS);
    }
    if (this.outEl) {
      this.outEl.pause();
      this.outEl.srcObject = null;
      this.outEl = null;
    }
    if (this.fixed && navigator.audioSession) {
      try {
        navigator.audioSession.type = 'auto';
      } catch {
        /* older Safari */
      }
    }
    if (this.ctx) this.ctx.close().catch(() => {});
    this.stream = null;
    this.ctx = null;
    this.files.clear();
    this.fetching.clear();
    this.voices.clear();
    this.clickBuf = null;
    this.noiseBuf = null;
    this.ring = null;
    this.ringPos = 0;
    // Nodes of the closed context: a later setVolume or note must not touch them.
    this.master = this.side = this.vol = null;
  }

  /**
   * Copy of the mic audio between two frame times (seconds, as in onFrame's
   * `t`), or null if it has already scrolled out of the ring.
   */
  take(t0, t1) {
    if (!this.ring) return null;
    const n = this.ring.length;
    const i0 = Math.max(Math.round(t0 * this.recRate), this.ringPos - n, 0);
    const i1 = Math.min(Math.round(t1 * this.recRate), this.ringPos);
    if (i1 - i0 < this.recRate * 0.2) return null;
    const out = new Float32Array(i1 - i0);
    for (let i = 0; i < out.length; i++) out[i] = this.ring[(i0 + i) % n];
    return out;
  }

  /**
   * Play a take back at a steady level (peak-normalised, short fades) after the
   * limiter, so it is never squashed or clipped. Returns when it ends.
   */
  playTake(samples, at = this.now() + 0.05, peakDb = -9) {
    const ctx = this.ctx;
    const buf = ctx.createBuffer(1, samples.length, this.recRate);
    const d = buf.getChannelData(0);
    let peak = 1e-4;
    for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
    const g = Math.min(10 ** (peakDb / 20) / peak, 30); // don't blow up a near-silent take
    const fade = Math.round(this.recRate * 0.012);
    for (let i = 0; i < samples.length; i++) {
      const edge = Math.min(1, i / fade, (samples.length - 1 - i) / fade);
      d[i] = samples[i] * g * edge;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const out = ctx.createGain();
    src.connect(out).connect(this.side);
    const voice = { out, sources: [src] };
    this.voices.add(voice);
    src.onended = () => {
      out.disconnect();
      this.voices.delete(voice);
    };
    src.start(at);
    return at + buf.duration;
  }

  /** Master volume, 0–100. Applies at once, with a short glide so it doesn't click. */
  setVolume(v) {
    this.volume = v;
    if (this.vol && this.ctx) this.vol.gain.setTargetAtTime(volumeGain(v), this.now(), 0.03);
  }

  /** Fetch and decode one file (once). Never rejects: a failed file just stays missing. */
  _file(url) {
    if (!this.fetching.has(url)) {
      const ctx = this.ctx;
      this.fetching.set(
        url,
        (async () => {
          try {
            const res = await fetch(url);
            if (!res.ok) throw new Error(res.status);
            const buf = await ctx.decodeAudioData(await res.arrayBuffer());
            if (this.ctx === ctx) this.files.set(url, buf);
          } catch {
            /* the synth covers it */
          }
        })(),
      );
    }
    return this.fetching.get(url);
  }

  /** Load everything a sound needs for the whole range, C2–C6. */
  useTimbre(timbre) {
    const urls = new Set();
    for (let m = 36; m <= 84; m++) {
      const src = source(timbre, m);
      if (src) urls.add(src.url);
    }
    return Promise.all([...urls].map((u) => this._file(u)));
  }

  /** Load just what one note needs in each of the given sounds. */
  prepare(timbres, midi) {
    return Promise.all(timbres.map((t) => source(t, midi)).filter(Boolean).map((s) => this._file(s.url)));
  }

  /** Schedule one note. `at` is an AudioContext time. */
  playNote(midi, { at = this.now() + 0.05, dur = 1.3, vel = 0.8, timbre = 'piano' } = {}) {
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.connect(this.master);
    const sources = [];

    let tail = 0.6; // how long after note-off the sources keep running
    const src0 = source(timbre, midi);
    const buf = src0 && this.files.get(src0.url);
    const em = buf && src0.em;
    const emBuf = em ? buf : null;
    const key = buf && src0.sample;
    const salBuf = key ? buf : null;

    if (emBuf) {
      // EarMaster: one recording per key, already in tune; cancel the few cents
      // the app's detector reads on it, then voice it the way EarMaster does.
      const k = V.voicingFor(midi);
      const src = ctx.createBufferSource();
      src.buffer = emBuf;
      src.playbackRate.value = Math.pow(2, -(this.bright ? em.centsBright ?? em.cents : em.cents) / 1200);
      let node = src;
      const fc = V.cutoffHz(k, { toneFilter: !this.bright });
      if (fc !== null) {
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = Math.min(fc, ctx.sampleRate * 0.45);
        lp.Q.value = V.FILTER_Q_DB;
        node = node.connect(lp);
      }
      node.connect(out);
      sources.push(src);
      tail = envelope(out.gain, at, dur, vel * V.levelGain(k) * EM_MAKEUP, k.hold) + 0.02;
    } else if (salBuf) {
      const src = ctx.createBufferSource();
      src.buffer = salBuf;
      // Transpose from the nearest sample and cancel that sample's measured detune.
      src.playbackRate.value = Math.pow(2, (midi - key.midi) / 12 - key.cents / 1200);
      src.connect(out);
      sources.push(src);
      // Level-matched across the keyboard; same clean release as the EarMaster piano.
      tail = envelope(out.gain, at, dur, vel * (key.gain || 1) * src0.trim, Infinity) + 0.02;
    } else if (timbre === 'sine') {
      const osc = ctx.createOscillator();
      osc.frequency.value = midiToFreq(midi);
      out.gain.setValueAtTime(0, at);
      out.gain.linearRampToValueAtTime(vel * 0.04, at + 0.02);
      osc.connect(out);
      sources.push(osc);
    } else {
      // Synth piano: exact harmonics, upper partials dying faster.
      out.gain.setValueAtTime(vel * 0.14, at);
      [1, 0.5, 0.28, 0.16, 0.09, 0.05].forEach((amp, i) => {
        const f = midiToFreq(midi) * (i + 1);
        if (f > 9000) return;
        const osc = ctx.createOscillator();
        osc.frequency.value = f;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, at);
        g.gain.linearRampToValueAtTime(amp, at + 0.008);
        g.gain.setTargetAtTime(amp * 0.12, at + 0.008, 1.1 / (1 + 0.55 * i));
        osc.connect(g).connect(out);
        sources.push(osc);
      });
    }

    if (!emBuf && !salBuf) out.gain.setTargetAtTime(0, at + dur, 0.05); // synth / sine release
    const voice = { out, sources };
    this.voices.add(voice);
    sources.forEach((s) => {
      s.start(at);
      s.stop(at + dur + tail);
    });
    sources[0].onended = () => {
      out.disconnect();
      this.voices.delete(voice);
    };
    return at + dur;
  }

  /**
   * One metronome tick for the count-in. A few milliseconds of high-passed
   * noise: easy to hear on a phone speaker, and with no pitch of its own, so
   * the detector can never mistake it for a voice if the mic picks it up.
   */
  playClick(at) {
    const ctx = this.ctx;
    if (!this.clickBuf) {
      const n = Math.round(ctx.sampleRate * 0.04);
      this.clickBuf = ctx.createBuffer(1, n, ctx.sampleRate);
      const d = this.clickBuf.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.006));
    }
    const src = ctx.createBufferSource();
    src.buffer = this.clickBuf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 2500;
    const out = ctx.createGain();
    out.gain.value = 0.4;
    src.connect(hp).connect(out).connect(this.side);
    const voice = { out, sources: [src] };
    this.voices.add(voice);
    src.onended = () => {
      out.disconnect();
      this.voices.delete(voice);
    };
    src.start(at);
  }

  /**
   * Result sounds, for practising with your eyes closed. None of them has a
   * musical pitch, so nothing competes with the next note in your ear:
   *
   *   good    a bright "tink" (too high and too inharmonic to read as a note)
   *   great   two tinks (a note was locked in)
   *   slide   a noise swoosh that rises (dir 1: scooped up) or falls (dir -1: slid down)
   *   wobble  three quick noise pulses (unsteady)
   *   off     two noise thuds: high→low means you were under, low→high means over
   *   again   one soft tick (not judged: too short, too early, or unreadable)
   */
  earcon(kind, { dir = 1 } = {}) {
    const at = this.now() + 0.04;
    if (kind === 'good') this._tink(at);
    else if (kind === 'great') {
      this._tink(at);
      this._tink(at + 0.17);
    } else if (kind === 'slide') this._noise(at, 0.32, dir > 0 ? 450 : 3600, dir > 0 ? 3600 : 450, 2.5, 0.45);
    else if (kind === 'wobble') for (let i = 0; i < 3; i++) this._noise(at + i * 0.12, 0.07, 1600, 1600, 2, 0.55);
    else if (kind === 'off') {
      this._noise(at, 0.11, dir < 0 ? 1500 : 650, dir < 0 ? 1500 : 650, 5, dir < 0 ? 0.8 : 1);
      this._noise(at + 0.16, 0.15, dir < 0 ? 650 : 1500, dir < 0 ? 650 : 1500, 5, dir < 0 ? 1 : 0.8);
    } else if (kind === 'again') this._noise(at, 0.05, 1100, 1100, 3, 0.45);
  }

  _track(out, sources, at, dur) {
    const voice = { out, sources };
    this.voices.add(voice);
    sources.forEach((s) => {
      s.start(at);
      s.stop(at + dur);
    });
    sources[0].onended = () => {
      out.disconnect();
      this.voices.delete(voice);
    };
  }

  /** A short, glassy tick: partials above 5 kHz at a non-harmonic ratio, so it has no note name. */
  _tink(at) {
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.gain.setValueAtTime(0, at);
    out.gain.linearRampToValueAtTime(0.2, at + 0.003);
    out.gain.setTargetAtTime(0, at + 0.003, 0.05);
    out.connect(this.side);
    const sources = [5200, 7650].map((f, i) => {
      const osc = ctx.createOscillator();
      osc.frequency.value = f;
      const g = ctx.createGain();
      g.gain.value = i === 0 ? 1 : 0.5;
      osc.connect(g).connect(out);
      return osc;
    });
    this._track(out, sources, at, 0.4);
  }

  /** A burst of band-passed noise whose centre glides from f0 to f1. */
  _noise(at, dur, f0, f1, q, gain) {
    const ctx = this.ctx;
    if (!this.noiseBuf) {
      this.noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = q;
    bp.frequency.setValueAtTime(f0, at);
    bp.frequency.exponentialRampToValueAtTime(f1, at + dur);
    const out = ctx.createGain();
    out.gain.setValueAtTime(0, at);
    out.gain.linearRampToValueAtTime(gain, at + 0.012);
    out.gain.setValueAtTime(gain, at + dur - 0.03);
    out.gain.linearRampToValueAtTime(0, at + dur);
    src.connect(bp).connect(out).connect(this.side);
    this._track(out, [src], at, dur + 0.02);
  }

  /** Cut everything that is sounding or scheduled. */
  stopAll() {
    if (!this.ctx) return;
    const t = this.now();
    for (const v of this.voices) {
      // Hold the level where it is (a cancelled ramp would otherwise jump back
      // to its start value), then fade out fast.
      if (v.out.gain.cancelAndHoldAtTime) v.out.gain.cancelAndHoldAtTime(t);
      else v.out.gain.cancelScheduledValues(t);
      v.out.gain.setTargetAtTime(0, t, 0.015);
      v.sources.forEach((s) => {
        try {
          s.stop(t + 0.12);
        } catch {
          /* not started yet */
        }
      });
    }
  }
}
