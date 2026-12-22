// Synthesized Go stone sounds and shared sound preference (Web Audio API, zero external assets)

const SOUND_KEY = 'gotogether-sound';
const LEGACY_SOUND_KEY = 'sente-sound';

let audioCtx = null;
let noiseBuffer = null;
let memoryPref = true;
let unlockBound = false;

function getAudioContextCtor() {
  if (typeof globalThis === 'undefined') return null;
  return globalThis.AudioContext || globalThis.webkitAudioContext || null;
}

export function isSoundEnabled() {
  try {
    if (typeof localStorage !== 'undefined') {
      const stored = localStorage.getItem(SOUND_KEY) ?? localStorage.getItem(LEGACY_SOUND_KEY);
      if (stored === 'off') return false;
      if (stored === 'on') return true;
    }
  } catch { /* ignore storage restrictions */ }
  return memoryPref;
}

export function setSoundEnabled(enabled) {
  memoryPref = Boolean(enabled);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SOUND_KEY, memoryPref ? 'on' : 'off');
    }
  } catch { /* ignore storage restrictions */ }
  return memoryPref;
}

function ensureContext(ctxOverride = null) {
  if (ctxOverride) return ctxOverride;
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  if (!audioCtx) audioCtx = new Ctor();
  if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
    Promise.resolve(audioCtx.resume()).catch(() => {});
  }
  return audioCtx;
}

function getNoiseBuffer(ctx) {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) return noiseBuffer;
  if (typeof ctx.createBuffer !== 'function') return null;
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(1, Math.floor(sampleRate * 0.03));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    const decay = Math.exp((-i / length) * 7.5);
    data[i] = (Math.random() * 2 - 1) * decay;
  }
  if (ctx === audioCtx) noiseBuffer = buffer;
  return buffer;
}

function triggerClick(ctx, startTime, freq, q, peakGain, duration) {
  const buf = getNoiseBuffer(ctx);
  if (!buf || typeof ctx.createBufferSource !== 'function' || typeof ctx.createBiquadFilter !== 'function') return;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(freq, startTime);
  filter.Q.setValueAtTime(q, startTime);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(peakGain, startTime);
  gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
  src.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);
  src.start(startTime);
  src.stop(startTime + duration + 0.005);
}

export function playStoneSound(type = 'move', opts = {}) {
  const force = Boolean(opts.force);
  if (!force && opts.enabled === false) return false;
  if (!force && opts.enabled === undefined && !isSoundEnabled()) return false;
  try {
    const ctx = ensureContext(opts.context || null);
    if (!ctx) return false;
    const now = ctx.currentTime ?? 0;

    if (type === 'ok') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.exponentialRampToValueAtTime(783.99, now + 0.12);
      gain.gain.setValueAtTime(0.07, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.26);
      return true;
    }

    if (type === 'fail') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(140, now + 0.16);
      gain.gain.setValueAtTime(0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.24);
      return true;
    }

    // Crisp slate/shell stone impact + warm kaya board wood resonance
    const jitter = (Math.random() - 0.5) * 2;
    triggerClick(ctx, now, 2350 + jitter * 320, 2.1, 0.24, 0.022);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(325 + jitter * 28, now);
    osc.frequency.exponentialRampToValueAtTime(112, now + 0.045);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.058);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.065);

    const captured = Number(opts.captured) || 0;
    if (captured > 0) {
      triggerClick(ctx, now + 0.048, 2900 + jitter * 220, 2.8, 0.11, 0.018);
      if (captured > 1) {
        triggerClick(ctx, now + 0.084, 3200 - jitter * 180, 3.0, 0.085, 0.016);
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function bindAudioUnlock() {
  if (unlockBound || typeof window === 'undefined') return;
  unlockBound = true;
  const unlock = () => {
    try {
      const ctx = ensureContext();
      if (ctx && ctx.state === 'running') {
        window.removeEventListener('pointerdown', unlock);
        window.removeEventListener('keydown', unlock);
      }
    } catch { /* ignore */ }
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
}
