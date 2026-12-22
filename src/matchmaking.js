export const matchSizes = [9, 13, 19];
export const matchSpeeds = {blitz:'Blitz', rapid:'Rapid', live:'Live', correspondence:'Correspondence'};
export const matchSystems = {fischer:'Fischer', byoyomi:'Byo-yomi'};
// Public OGS Quick Match presets. The matchmaking server still assigns the actual clock.
// https://github.com/online-go/online-go.com/blob/main/src/views/Play/SPEED_OPTIONS.ts
const timedPresets = {
  blitz: {fischer:[30,30,30,5],byoyomi:[30,30,30,10]},
  rapid: {fischer:[120,180,300,7],byoyomi:[120,180,300,30]},
  live: {fischer:[180,300,600,10],byoyomi:[300,600,1200,30]}
};
const shortTime = seconds => seconds%60===0 ? `${seconds/60}m` : `${seconds}s`;

export function matchClockLabel(sizes, speed, system) {
  if (!sizes.length || sizes.some(size=>!matchSizes.includes(size)) || !Object.hasOwn(matchSpeeds,speed) || !Object.hasOwn(matchSystems,system)) return '';
  if (speed==='correspondence') return system==='fischer'?'3d + 1d per move (7d cap)':'';
  const preset=timedPresets[speed][system];
  const starts=sizes.map(size=>preset[matchSizes.indexOf(size)]);
  const min=Math.min(...starts), max=Math.max(...starts);
  const start=min===max?shortTime(min):`${shortTime(min)}–${shortTime(max)}`;
  return `${start} + ${system==='byoyomi'?'5 × ':''}${shortTime(preset[3])}`;
}
const handicaps = {
  standard:{condition:'preferred',value:'enabled'},
  enabled:{condition:'required',value:'enabled'},
  disabled:{condition:'required',value:'disabled'}
};
export const isCorrespondence = preferences => preferences.size_speed_options.every(option=>option.speed==='correspondence');

export function matchPreferences({sizes, clocks, lower=3, upper=3, handicap='standard'}, uuid) {
  if (!sizes.length || sizes.some(size=>!matchSizes.includes(size))) throw new RangeError('Choose at least one board size.');
  if (!clocks.length || clocks.some(({speed,system})=>!Object.hasOwn(matchSpeeds,speed)||!Object.hasOwn(matchSystems,system))) throw new RangeError('Choose at least one game clock.');
  if (clocks.some(({speed})=>speed==='correspondence') && (clocks.length!==1 || sizes.length!==1 || clocks[0].system!=='fischer')) {
    throw new RangeError('Correspondence uses one board size and a Fischer clock.');
  }
  if (![lower,upper].every(rank=>Number.isInteger(rank)&&rank>=0&&rank<=9) || !Object.hasOwn(handicaps,handicap)) throw new RangeError('Check the opponent rank and handicap settings.');
  return {
    uuid,
    size_speed_options: sizes.flatMap(size=>clocks.map(({speed,system})=>({size:`${size}x${size}`,speed,system}))),
    lower_rank_diff: lower,
    upper_rank_diff: upper,
    rules: {condition:'required', value:'japanese'},
    handicap: {...handicaps[handicap]}
  };
}

// Keep one request per account in this browser. Never re-submit it after reconnecting.
export function watchMatch({socket, credentials, userId, preferences, resume=false, onUpdate, remember, timeout=12000}) {
  const {uuid}=preferences;
  const correspondence=isCorrespondence(preferences);
  let sent=resume, ready=false, closed=false, waitingToCancel=false, confirmed=false, timer, generation=0;
  const update=(phase, message, gameId) => onUpdate({phase,message,gameId});
  const close=()=>{closed=true; clearTimeout(timer); socket.disconnect();};
  const finish=(phase,message,gameId)=>{close(); remember(null); update(phase,message,gameId);};
  const wait=(message)=>{
    clearTimeout(timer);
    timer=setTimeout(()=>update('uncertain',message),timeout);
  };
  const cancelSent=()=>{
    socket.send('automatch/cancel',{uuid},(_,error)=>{
      if(closed||!waitingToCancel) return;
      if(error) { clearTimeout(timer); update('uncertain','OGS did not confirm cancellation. Retry or check OGS.'); }
    });
    wait('OGS did not confirm cancellation. Retry or check OGS.');
  };
  socket.on('connect',async()=>{
    if(closed) return;
    const attempt=++generation;
    try {
      const {jwt}=await credentials();
      if(closed||attempt!==generation||!socket.connected) return;
      if(!jwt) throw new Error('Missing OGS session');
      socket.send('authenticate',{jwt,client:'GoTogether',client_version:'0.1.0'},(account,error)=>{
        if(closed||attempt!==generation||!socket.connected) return;
        if(error||Number(account?.id)!==Number(userId)) {
          if(!sent) finish('error','OGS did not accept your session. Reconnect your OGS account.');
          else { clearTimeout(timer); update('uncertain','Could not reconnect to your search. Check the queue on OGS.'); }
          return;
        }
        ready=true;
        if(waitingToCancel) { cancelSent(); return; }
        if(sent) {
          wait('Could not confirm your search status. You can cancel or check OGS.');
          socket.send('automatch/list',{});
        } else {
          sent=true;
          remember(preferences);
          wait('OGS did not confirm the search. You can cancel or check OGS.');
          socket.send('automatch/find_match',preferences,(_,error)=>{
            if(!closed&&!waitingToCancel&&error) {
              clearTimeout(timer);
              update('uncertain','OGS did not confirm the search. You can cancel or check OGS.');
            }
          });
        }
      });
    } catch {
      if(closed||attempt!==generation) return;
      if(!sent) finish('error','Could not sign in to OGS matchmaking. Reconnect your OGS account.');
      else { clearTimeout(timer); update('uncertain','Could not reconnect to your search. Check the queue on OGS.'); }
    }
  });
  socket.on('disconnect',()=>{
    if(closed) return;
    generation++; ready=false;
    update(waitingToCancel?'canceling':'connecting','Reconnecting to OGS…');
    wait('Could not reconnect to OGS. Retry or manage your search on OGS.');
  });
  socket.on('automatch/entry',entry=>{
    if(closed||entry?.uuid!==uuid||waitingToCancel) return;
    clearTimeout(timer);
    confirmed=true;
    update('searching',correspondence?'OGS is looking for a correspondence opponent.':'OGS is looking for an opponent. Keep this tab open.');
  });
  socket.on('automatch/start',entry=>{
    const id=Number(entry?.game_id);
    if(!closed&&entry?.uuid===uuid&&Number.isSafeInteger(id)&&id>0) finish('found','Match found.',id);
  });
  socket.on('automatch/cancel',entry=>{
    if(!closed&&(entry?.uuid===uuid || (!entry?.uuid&&!correspondence&&confirmed))) finish('idle','Search canceled.');
  });
  wait('Could not connect to OGS. Try again or open the queue on OGS.');
  return {close, cancel(){
    if(closed) return;
    if(!sent) { finish('idle','Search canceled.'); return; }
    waitingToCancel=true;
    update('canceling','Canceling on OGS…');
    if(ready&&socket.connected) cancelSent();
    else wait('Cancellation has not been confirmed. Check the queue on OGS.');
  }};
}
