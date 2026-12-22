export const maxChatLength=500;
const historyLimit=100;

export function chatMessage(event) {
  const line=event?.line;
  if(event?.channel!=='main'||typeof line?.chat_id!=='string'||!line.chat_id||typeof line.body!=='string'||!line.body.trim()) return null;
  return {id:line.chat_id,body:line.body,username:typeof line.username==='string'&&line.username?line.username:'OGS player',playerId:Number(line.player_id)};
}

export function addChatMessage(history,message) {
  if(!message||history.some(item=>item.id===message.id)) return history;
  return [...history,message].slice(-historyLimit);
}

export function makeChatPayload(gameId,moveNumber,draft) {
  const body=draft.trim();
  if(!body||body.length>maxChatLength||!Number.isSafeInteger(gameId)||gameId<=0||!Number.isSafeInteger(moveNumber)||moveNumber<0) return null;
  return {game_id:gameId,move_number:moveNumber,type:'main',body};
}
