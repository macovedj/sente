// Pure helpers for post-game review prompting and local-game SGF export
import { xyToPt } from './tsumego-engine.js';

function sanitizeSgfVal(v) {
  return String(v ?? '').replace(/[\]\\]/g, '').replace(/[\r\n]+/g, ' ').trim();
}

export function buildSgfFromMoves({
  size = 19,
  komi = 6.5,
  rules = 'japanese',
  black = 'Black',
  white = 'White',
  result = '',
  moves = [],
} = {}) {
  const sz = [9, 13, 19].includes(Number(size)) ? Number(size) : 19;
  const km = Number.isFinite(Number(komi)) ? Number(komi) : 6.5;
  const header = [
    '(;GM[1]FF[4]CA[UTF-8]AP[GoTogether]',
    `SZ[${sz}]`,
    `KM[${km}]`,
    `RU[${sanitizeSgfVal(rules || 'japanese')}]`,
    `PB[${sanitizeSgfVal(black || 'Black')}]`,
    `PW[${sanitizeSgfVal(white || 'White')}]`,
    result ? `RE[${sanitizeSgfVal(result)}]` : '',
  ].join('');

  let turn = 1;
  const body = [];
  for (const mv of Array.isArray(moves) ? moves : []) {
    const x = Array.isArray(mv) ? Number(mv[0]) : Number(mv?.x);
    const y = Array.isArray(mv) ? Number(mv[1]) : Number(mv?.y);
    const col = typeof mv?.color === 'number' ? (mv.color === 2 ? 'W' : 'B') : (turn === 2 ? 'W' : 'B');
    if (Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < sz && y < sz) {
      body.push(`;${col}[${xyToPt(x, y)}]`);
    } else {
      body.push(`;${col}[]`);
    }
    turn = col === 'W' ? 1 : 2;
  }
  return `${header}${body.join('')})`;
}

export function shouldPromptPostGameReview({
  gameId,
  wasFinished = false,
  isFinished = false,
  moveCount = 0,
  promptedIds = null,
} = {}) {
  if (!gameId || wasFinished || !isFinished) return false;
  if (moveCount < 4) return false;
  if (promptedIds && promptedIds.has(gameId)) return false;
  return true;
}
