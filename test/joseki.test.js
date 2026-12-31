import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseOjeCoord,
  formatOjeCoord,
  parseOjePlay,
  buildJosekiState,
  renderJosekiMarkdown,
} from '../src/joseki-engine.js';

test('parseOjeCoord and formatOjeCoord round-trip skipping I', () => {
  assert.deepEqual(parseOjeCoord('Q16'), [15, 3]);
  assert.equal(formatOjeCoord(15, 3), 'Q16');
  assert.deepEqual(parseOjeCoord('J10'), [8, 9]);
  assert.equal(formatOjeCoord(8, 9), 'J10');
  assert.equal(parseOjeCoord('pass'), null);
  assert.equal(parseOjeCoord('root'), null);
});

test('parseOjePlay decodes move sequence including tenuki passes', () => {
  const moves = parseOjePlay('.root.Q16.R14.pass.O17');
  assert.equal(moves.length, 4);
  assert.equal(moves[0].color, 1);
  assert.equal(moves[0].placement, 'Q16');
  assert.equal(moves[1].color, 2);
  assert.equal(moves[2].pass, true);
  assert.equal(moves[2].color, 1);
  assert.equal(moves[3].color, 2);
  assert.equal(moves[3].placement, 'O17');
});

test('buildJosekiState renders candidates in Explore mode, hides them in Quiz mode, and rotates cleanly', () => {
  const pos = {
    node_id: '15422',
    placement: 'Q16',
    play: '.root.Q16',
    category: 'IDEAL',
    marks: [{ label: 'A', position: 'O17' }],
    next_moves: [
      { node_id: '15467', placement: 'R14', category: 'IDEAL', variation_label: '1' },
      { node_id: '20810', placement: 'R17', category: 'IDEAL', variation_label: '2' },
      { node_id: '22997', placement: 'pass', category: 'IDEAL', variation_label: '4' },
    ],
  };

  const explore = buildJosekiState(pos, { sym: 0, quizMode: false });
  assert.equal(explore.renderState.board.get(15, 3), 1); // Black at Q16
  assert.equal(explore.nextColor, 2); // White to move next
  assert.equal(explore.tenukiMove.node_id, '22997');
  assert.equal(explore.nextMoveMap.get('16,5')?.node_id, '15467'); // R14
  assert.equal(explore.renderState.markers.filter(m => m.kind === 'joseki').length, 2);
  assert.equal(explore.renderState.markers.filter(m => m.kind === 'label').length, 1);

  // Quiz mode hides candidate markers & letter marks while keeping nextMoveMap clickable
  const quiz = buildJosekiState(pos, { sym: 0, quizMode: true });
  assert.equal(quiz.renderState.markers.length, 0);
  assert.equal(quiz.nextMoveMap.get('16,5')?.node_id, '15467');

  // 180-degree rotation moves Q16 (15,3) -> D4 (3,15) and swaps colors when requested
  const rot = buildJosekiState(pos, { sym: 2, colorSwapped: true });
  assert.equal(rot.renderState.board.get(3, 15), 2);
  assert.equal(rot.nextColor, 1);
});

test('renderJosekiMarkdown escapes HTML and links <position:ID> and <A:O17> references safely', () => {
  const html = renderJosekiMarkdown('##Knight\'s Approach\n\nSee <position:15467>, mark <A:O17> & <script>alert(1)</script>\n\n- **Solid** shape');
  assert.match(html, /<h3>Knight&#39;s Approach<\/h3>/);
  assert.match(html, /data-jos-node="15467"/);
  assert.match(html, /mark <strong>A<\/strong>/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /<li><strong>Solid<\/strong> shape<\/li>/);
});
