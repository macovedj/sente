import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseSgfGame } from '../src/katago-bridge.js';
import { createVariationPlayer } from '../src/review-engine.js';

const sample = JSON.parse(fs.readFileSync(new URL('../data/sample-review.json', import.meta.url), 'utf8'));

test('sample-review.json parses cleanly and reproduces exact pre-variation board states', () => {
  const game = parseSgfGame(sample.sgf);
  assert.equal(game.moves.length, 220);
  assert.equal(sample.moments.length, 5);

  // Moment 1 (Move 115): E19 captures White's E18 stone on step 1
  const m115 = sample.moments[0];
  assert.equal(m115.moveNum, 115);
  const player = createVariationPlayer({ game, moment: m115, initialBranchId: 'best' });

  const start = player.getRenderState();
  assert.equal(start.step, 0);
  assert.equal(start.nextColor, 1); // Black to play
  // White E18 [4,1] is on the board before Black captures at E19 [4,0]
  assert.equal(start.renderState.board.get(4, 1), 2);
  assert.equal(start.renderState.board.get(4, 0), 0);
  // Step 0 shows markers for both Best (E19) and Played (L16)
  assert.ok(start.renderState.markers.some(mk => mk.kind === 'joseki' && mk.xy[0] === 4 && mk.xy[1] === 0));
  assert.ok(start.renderState.markers.some(mk => mk.kind === 'actual' && mk.xy[0] === 10 && mk.xy[1] === 3));

  // Stepping forward plays Black E19 and captures White E18 cleanly!
  player.next();
  const after1 = player.getRenderState();
  assert.equal(after1.step, 1);
  assert.equal(after1.renderState.board.get(4, 0), 1);
  assert.equal(after1.renderState.board.get(4, 1), 0); // Captured!
  assert.equal(after1.captures.W, 1);
});

test('createVariationPlayer supports stepping, branch switching, and custom variation forking', () => {
  const game = parseSgfGame(sample.sgf);
  const m187 = sample.moments[4];
  const player = createVariationPlayer({ game, moment: m187, initialBranchId: 'refutation' });

  // Step 0 -> clicking the exact next move of refutation (S12 = [17,7]) advances without forking
  const stepRes = player.playMove(17, 7);
  assert.equal(stepRes.ok, true);
  assert.equal(stepRes.branched, false);
  assert.equal(stepRes.step, 1);

  // Clicking a different legal empty intersection (e.g. T6 = [18,13] for White!) forks cleanly into Custom Variation
  const forkRes = player.playMove(18, 13);
  assert.equal(forkRes.ok, true);
  assert.equal(forkRes.branched, true);
  const customView = player.getRenderState();
  assert.equal(customView.activeBranchId, 'custom');
  assert.equal(customView.hasCustom, true);
  assert.equal(customView.step, 2);
  assert.deepEqual(customView.moves, ['S12', 'T6']);

  // Undo truncates custom tail cleanly, and switching back to Best resets cleanly
  player.undoCustom();
  assert.equal(player.getRenderState().step, 1);

  player.selectBranch('best', { startAtStep: 0 });
  const bestView = player.getRenderState();
  assert.equal(bestView.activeBranchId, 'best');
  assert.equal(bestView.step, 0);
  assert.equal(bestView.hasCustom, true); // Custom branch still preserved to switch back to!
});
