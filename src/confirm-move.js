// Tap-to-confirm move helper (auto-enabled on mobile/touch to prevent misclicks)

export const CONFIRM_MOVE_KEY = 'gotogether-confirm-move';

export function loadConfirmMovePref({ storage = null, coarsePointer = false, narrowViewport = false } = {}) {
  const store = storage || (() => {
    try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
  })();
  try {
    const saved = store?.getItem(CONFIRM_MOVE_KEY);
    if (saved === 'on') return true;
    if (saved === 'off') return false;
  } catch { /* ignore storage errors */ }
  return Boolean(coarsePointer || narrowViewport);
}

export function saveConfirmMovePref(enabled, storage = null) {
  const store = storage || (() => {
    try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
  })();
  try {
    store?.setItem(CONFIRM_MOVE_KEY, enabled ? 'on' : 'off');
  } catch { /* ignore storage errors */ }
  return Boolean(enabled);
}

export function resolveBoardTap({ enabled = false, pendingMove = null, xy }) {
  if (!Array.isArray(xy) || xy.length !== 2) return { action: 'ignore', xy: null };
  if (!enabled) return { action: 'submit', xy };
  if (Array.isArray(pendingMove) && pendingMove[0] === xy[0] && pendingMove[1] === xy[1]) {
    return { action: 'submit', xy };
  }
  return { action: 'stage', xy };
}
