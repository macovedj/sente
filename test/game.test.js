import test from 'node:test';
import assert from 'node:assert/strict';
import {localPosition,onlinePosition,history,play,opening,coordinate,pack} from '../src/game.js';

test('practice opening can be continued and reviewed',()=>{
  const e=localPosition(19,opening);
  assert.equal(history(e).length,16);
  play(e,0,0);
  assert.equal(e.board[0][0],1);
  e.jumpToOfficialMoveNumber(0);
  assert.equal(e.board[0][0],0);
  e.jumpToLastOfficialMove();
  assert.equal(e.board[0][0],1);
  assert.equal(coordinate(8,0,19),'J19');
});
test('captures, rejects occupied intersections, and records passes',()=>{
  const e=localPosition(9,[[1,0],[0,0],[0,1]]);
  assert.equal(e.board[0][0],0);
  assert.equal(e.computeScore(true).black.prisoners,1);
  assert.throws(()=>play(e,1,0));
  play(e,-1,-1);
  assert.equal(history(e).at(-1).x,-1);
  assert.equal(pack(-1,-1),'..');
});
test('OGS game data supplies board and current player id',()=>{
  const e=onlinePosition({width:9,height:9, moves:[[0,0]],players:{black:{id:345},white:{id:678}}});
  e.setLastOfficialMove();
  assert.equal(e.playerToMove(),678);
  assert.equal(history(e).length,1);
  assert.equal(pack(2,3),'cd');
});
