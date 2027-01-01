import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONFIRM_MOVE_KEY,
  loadConfirmMovePref,
  saveConfirmMovePref,
  resolveBoardTap,
} from '../src/confirm-move.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
  };
}

test('loadConfirmMovePref defaults on for touch/mobile, off for desktop, and respects saved toggle', () => {
  const store = memoryStorage();
  assert.equal(loadConfirmMovePref({ storage: store, coarsePointer: true, narrowViewport: false }), true);
  assert.equal(loadConfirmMovePref({ storage: store, coarsePointer: false, narrowViewport: true }), true);
  assert.equal(loadConfirmMovePref({ storage: store, coarsePointer: false, narrowViewport: false }), false);

  saveConfirmMovePref(true, store);
  assert.equal(store.getItem(CONFIRM_MOVE_KEY), 'on');
  assert.equal(loadConfirmMovePref({ storage: store, coarsePointer: false, narrowViewport: false }), true);

  saveConfirmMovePref(false, store);
  assert.equal(store.getItem(CONFIRM_MOVE_KEY), 'off');
  assert.equal(loadConfirmMovePref({ storage: store, coarsePointer: true, narrowViewport: true }), false);
});

test('resolveBoardTap stages first tap, re-stages another point, and confirms same point', () => {
  // Disabled -> immediate submit
  assert.deepEqual(resolveBoardTap({ enabled: false, pendingMove: null, xy: [15, 3] }), { action: 'submit', xy: [15, 3] });

  // Enabled -> first tap stages preview
  assert.deepEqual(resolveBoardTap({ enabled: true, pendingMove: null, xy: [15, 3] }), { action: 'stage', xy: [15, 3] });

  // Tap different point -> re-stages without submitting
  assert.deepEqual(resolveBoardTap({ enabled: true, pendingMove: [15, 3], xy: [16, 5] }), { action: 'stage', xy: [16, 5] });

  // Tap same previewed point -> confirms and submits
  assert.deepEqual(resolveBoardTap({ enabled: true, pendingMove: [16, 5], xy: [16, 5] }), { action: 'submit', xy: [16, 5] });
});
