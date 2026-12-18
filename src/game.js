import goban from 'goban-engine';
export const { GobanSocket } = goban;
const { GobanEngine } = goban;
export const columns = 'ABCDEFGHJKLMNOPQRST';
export const coordinate = (x, y, height) => x < 0 ? 'Pass' : `${columns[x]}${height - y}`;
export const pack = (x, y) => x < 0 ? '..' : String.fromCharCode(97 + x, 97 + y);
export const opening = [[15,3],[3,15],[3,3],[15,15],[16,5],[5,16],[5,3],[13,15],[14,5],[2,13],[16,3],[16,15],[4,4],[3,4],[4,5],[3,5]];
export function localPosition(size, moves = []) {
  const engine = new GobanEngine({width:size, height:size, rules:'japanese'});
  for (const [x,y] of moves) play(engine,x,y);
  return engine;
}
export const onlinePosition = config => new GobanEngine(config);
export function play(engine, x, y) {
  const color = engine.player;
  engine.place(x, y, true, true, false, false, true);
  engine.setLastOfficialMove();
  return color;
}
export function history(engine) {
  const moves = [];
  let node = engine.last_official_move;
  while (node?.parent) {
    moves.push({x:node.x, y:node.y, color:node.player, number:node.move_number});
    node = node.parent;
  }
  return moves.reverse();
}
