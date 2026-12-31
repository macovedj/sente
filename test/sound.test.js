import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from '../scripts/build.js';
import { isSoundEnabled, setSoundEnabled, playStoneSound } from '../src/sound.js';

function createMockAudioContext() {
  const nodes = { oscillators: [], bufferSources: [], filters: [], gains: [] };
  const makeParam = () => ({
    events: [],
    setValueAtTime(v, t) { this.events.push(['set', v, t]); },
    exponentialRampToValueAtTime(v, t) { this.events.push(['exp', v, t]); },
  });
  return {
    state: 'running',
    currentTime: 1.0,
    sampleRate: 44100,
    destination: { id: 'dest' },
    nodes,
    createBuffer(channels, length, sampleRate) {
      const ch = new Float32Array(length);
      return { numberOfChannels: channels, length, sampleRate, getChannelData: () => ch };
    },
    createBufferSource() {
      const node = { buffer: null, started: null, stopped: null, connect() {}, start(t) { this.started = t; }, stop(t) { this.stopped = t; } };
      nodes.bufferSources.push(node);
      return node;
    },
    createBiquadFilter() {
      const node = { type: '', frequency: makeParam(), Q: makeParam(), connect() {} };
      nodes.filters.push(node);
      return node;
    },
    createOscillator() {
      const node = { type: '', frequency: makeParam(), started: null, stopped: null, connect() {}, start(t) { this.started = t; }, stop(t) { this.stopped = t; } };
      nodes.oscillators.push(node);
      return node;
    },
    createGain() {
      const node = { gain: makeParam(), connect() {} };
      nodes.gains.push(node);
      return node;
    },
  };
}

test('favicon.svg is valid, linked in index.html, and bundled into dist/', async () => {
  const svg = readFileSync(new URL('../favicon.svg', import.meta.url), 'utf8');
  assert.match(svg, /^<svg\b[^>]*viewBox="0 0 32 32"/);
  assert.match(svg, /#254f4a/);

  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="\/favicon\.svg"\s*\/>/);

  const tmp = mkdtempSync(join(tmpdir(), 'gt-sound-'));
  try {
    await build(tmp);
    const distSvg = readFileSync(join(tmp, 'favicon.svg'), 'utf8');
    assert.equal(distSvg, svg);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('playStoneSound synthesizes stone click, capture clinks, and respects mute preference', () => {
  setSoundEnabled(true);
  assert.equal(isSoundEnabled(), true);

  const ctx = createMockAudioContext();
  assert.equal(playStoneSound('move', { context: ctx }), true);
  assert.equal(ctx.nodes.oscillators.length, 1);
  assert.equal(ctx.nodes.bufferSources.length, 1);

  const ctxCap = createMockAudioContext();
  assert.equal(playStoneSound('move', { context: ctxCap, captured: 2 }), true);
  assert.equal(ctxCap.nodes.oscillators.length, 1);
  assert.equal(ctxCap.nodes.bufferSources.length, 3);

  setSoundEnabled(false);
  assert.equal(isSoundEnabled(), false);
  const ctxMuted = createMockAudioContext();
  assert.equal(playStoneSound('move', { context: ctxMuted }), false);
  assert.equal(ctxMuted.nodes.oscillators.length, 0);

  // Restore default enabled state
  setSoundEnabled(true);
});
