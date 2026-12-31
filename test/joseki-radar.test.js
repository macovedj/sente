import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createJosekiFetcher,
  extractCornerTimelines,
  scanGameJoseki,
  summarizeJosekiCommentary,
} from '../src/joseki-radar.js';
import { parseOjeCoord } from '../src/joseki-engine.js';

// Minimal mock OJE tree anchored in canonical Top-Right (NE) corner
const MOCK_OJE = {
  root: {
    node_id: 'root',
    placement: 'root',
    play: '.root',
    category: 'IDEAL',
    description: '',
    next_moves: [
      { node_id: '15422', placement: 'Q16', category: 'IDEAL', variation_label: '1' },
      { node_id: '24140', placement: 'R16', category: 'IDEAL', variation_label: '2' },
    ],
  },
  // Black 4-4 at Q16
  '15422': {
    node_id: '15422',
    placement: 'Q16',
    play: '.root.Q16',
    category: 'IDEAL',
    description: '## 4-4 Star Point\nBalanced corner opening.',
    next_moves: [
      { node_id: '15467', placement: 'R14', category: 'IDEAL', variation_label: '1' },
      { node_id: '20810', placement: 'R17', category: 'IDEAL', variation_label: '2' },
    ],
  },
  // White Knight's Approach at R14
  '15467': {
    node_id: '15467',
    placement: 'R14',
    play: '.root.Q16.R14',
    category: 'IDEAL',
    description: '##Knight\'s Approach\nStandard approach to 4-4.',
    next_moves: [
      { node_id: '15500', placement: 'O17', category: 'IDEAL', variation_label: '1' },
      { node_id: '15501', placement: 'P14', category: 'IDEAL', variation_label: '2' },
      { node_id: '15502', placement: 'Q14', category: 'GOOD', variation_label: '3' },
      { node_id: '15503', placement: 'R15', category: 'MISTAKE', variation_label: '×' },
      { node_id: '15504', placement: 'S15', category: 'QUESTION', variation_label: '?' },
      { node_id: '15505', placement: 'pass', category: 'MISTAKE', variation_label: 'p' },
    ],
  },
  '15503': {
    node_id: '15503',
    placement: 'R15',
    play: '.root.Q16.R14.R15',
    category: 'MISTAKE',
    description: '## Overplay\nAttaching directly at <A:R15> lets White push through easily.',
    next_moves: [],
  },
  '15504': {
    node_id: '15504',
    placement: 'S15',
    play: '.root.Q16.R14.S15',
    category: 'QUESTION',
    description: 'Passive second-line reply; prefer **O17** or **P14**.',
    next_moves: [],
  },
  '15505': {
    node_id: '15505',
    placement: 'pass',
    play: '.root.Q16.R14.pass',
    category: 'MISTAKE',
    description: 'Tenuki lets White double-approach or take the corner immediately.',
    next_moves: [
      { node_id: '15506', placement: 'O17', category: 'IDEAL', variation_label: '1' },
    ],
  },
  '15506': {
    node_id: '15506',
    placement: 'O17',
    play: '.root.Q16.R14.pass.O17',
    category: 'IDEAL',
    description: 'Double approach.',
    next_moves: [],
  },
  // Completed joseki where tenuki (pass) IS ideal — later local moves must NOT trigger OFF_BOOK
  '15500': {
    node_id: '15500',
    placement: 'O17',
    play: '.root.Q16.R14.O17',
    category: 'IDEAL',
    description: 'Solid one-space enclosure.',
    next_moves: [
      { node_id: '15600', placement: 'R17', category: 'IDEAL', variation_label: '1' },
      { node_id: '15601', placement: 'pass', category: 'IDEAL', variation_label: 'p' },
    ],
  },
};

const pt = (coord) => parseOjeCoord(coord, 19);

test('extractCornerTimelines partitions all 4 corners cleanly', () => {
  const moves = [pt('Q16'), pt('D4'), pt('Q4'), pt('D16'), pt('R14')];
  const tl = extractCornerTimelines(moves);
  assert.equal(tl.NE.length, 2);
  assert.equal(tl.SW.length, 1);
  assert.equal(tl.SE.length, 1);
  assert.equal(tl.NW.length, 1);
});

test('scanGameJoseki detects MISTAKE in NE corner with wiser IDEAL moves and summary', async () => {
  const fetchPos = createJosekiFetcher((id) => MOCK_OJE[id] || null);
  // 1: B Q16, 2: W R14, 3: B R15 (MISTAKE)
  const moves = [pt('Q16'), pt('R14'), pt('R15')];
  const findings = await scanGameJoseki(moves, fetchPos);

  assert.equal(findings.length, 1);
  assert.equal(findings[0].corner_key, 'NE');
  assert.equal(findings[0].move_num, 3);
  assert.equal(findings[0].player_color, 'B');
  assert.equal(findings[0].played_move, 'R15');
  assert.equal(findings[0].played_category, 'MISTAKE');
  assert.equal(findings[0].parent_node_id, '15467');
  assert.deepEqual(findings[0].wiser_moves.map(w => w.coord), ['O17', 'P14']);
  assert.match(findings[0].summary, /Attaching directly at A/);
});

test('scanGameJoseki handles diagonal mirror, Bottom-Left rotation, and White-first color swap', async () => {
  const fetchPos = createJosekiFetcher((id) => MOCK_OJE[id] || null);
  // 1: B Q16 (NE), 2: W D4 (SW 4-4, White first!), 3: B F3 (SW mirrored approach -> maps to R14 via sym=4),
  // 4: W E2 (SW mirrored S15 QUESTION -> maps to S15 via sym=4)
  // Let's verify sym=4 on R14=[16,5] -> [5,16]=F3; S15=[17,4] -> [4,17]=E2; O17=[13,2] -> [2,13]=C6; P14=[14,5] -> [5,14]=F5!
  const moves = [pt('Q16'), pt('D4'), pt('F3'), pt('E2')];
  const findings = await scanGameJoseki(moves, fetchPos);

  assert.equal(findings.length, 1);
  const f = findings[0];
  assert.equal(f.corner_key, 'SW');
  assert.equal(f.move_num, 4);
  assert.equal(f.player_color, 'W');
  assert.equal(f.color_swapped, true);
  assert.equal(f.sym, 4);
  assert.equal(f.played_move, 'E2');
  assert.equal(f.played_category, 'QUESTION');
  assert.deepEqual(f.wiser_moves.map(w => w.coord), ['C6', 'F5']);
});

test('scanGameJoseki catches premature tenuki when pass is marked MISTAKE', async () => {
  const fetchPos = createJosekiFetcher((id) => MOCK_OJE[id] || null);
  // 1: B Q16, 2: W R14, 3: B D4 (tenuki!), 4: W O17 (White double-approaches in NE)
  const moves = [pt('Q16'), pt('R14'), pt('D4'), pt('O17')];
  const findings = await scanGameJoseki(moves, fetchPos);

  assert.equal(findings.length, 1);
  assert.equal(findings[0].played_category, 'TENUKI_MISTAKE');
  assert.equal(findings[0].move_num, 3);
  assert.equal(findings[0].player_color, 'B');
  assert.equal(findings[0].played_move, 'Tenuki');
  assert.deepEqual(findings[0].wiser_moves.map(w => w.coord), ['O17', 'P14']);
});

test('scanGameJoseki flags OFF_BOOK mid-joseki deviation, but NOT when tenuki is IDEAL', async () => {
  const fetchPos = createJosekiFetcher((id) => MOCK_OJE[id] || null);
  // Mid-joseki off-book: 1: B Q16, 2: W R14, 3: B S16 (unlisted local move while pass is MISTAKE)
  const offBook = await scanGameJoseki([pt('Q16'), pt('R14'), pt('S16')], fetchPos);
  assert.equal(offBook.length, 1);
  assert.equal(offBook[0].played_category, 'OFF_BOOK');
  assert.equal(offBook[0].played_move, 'S16');
  assert.deepEqual(offBook[0].wiser_moves.map(w => w.coord), ['O17', 'P14']);

  // Completed joseki where pass IS ideal: 1: B Q16, 2: W R14, 3: B O17, 4: W N15 (unlisted, should NOT warn!)
  const okAfterDone = await scanGameJoseki([pt('Q16'), pt('R14'), pt('O17'), pt('N15')], fetchPos);
  assert.equal(okAfterDone.length, 0);
});

test('createJosekiFetcher caches responses and deduplicates concurrent calls', async () => {
  let calls = 0;
  const fetcher = createJosekiFetcher(async (id) => {
    calls++;
    await new Promise(r => setTimeout(r, 5));
    return MOCK_OJE[id] || null;
  });
  const [a, b] = await Promise.all([fetcher('15422'), fetcher('15422')]);
  const c = await fetcher('15422');
  assert.equal(calls, 1);
  assert.equal(a.node_id, '15422');
  assert.equal(b.node_id, '15422');
  assert.equal(c.node_id, '15422');
  assert.equal(fetcher.has('15422'), true);
});

test('summarizeJosekiCommentary strips markdown and OJE tags cleanly', () => {
  const s = summarizeJosekiCommentary('##Knight\'s Approach\nSee <position:15467> and **<A:O17>** for shape.');
  assert.equal(s, "Knight's Approach See related variation and A for shape.");
});
