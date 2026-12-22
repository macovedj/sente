const finite = (value, fallback=0) => Number.isFinite(value) ? value : fallback;
const milliseconds = value => finite(value)*1000;
const epoch = value => value>0 && value<2e9 ? value*1000 : finite(value);

export function formatTime(ms) {
  const seconds=Math.ceil(Math.max(0,ms)/1000);
  const pad=n=>String(n).padStart(2,'0');
  const minutes=Math.floor(seconds/60)%60;
  const hours=Math.floor(seconds/3600);
  if(hours>=24) return `${Math.floor(hours/24)}d ${pad(hours%24)}h ${pad(minutes)}m`;
  return hours ? `${hours}:${pad(minutes)}:${pad(seconds%60)}` : `${minutes}:${pad(seconds%60)}`;
}

// OGS sends player time in seconds and wall-clock timestamps in milliseconds.
export function clockDisplay({clock, control, color, now, drift=0, phase='play', frozenAt=null, stoppedAt, final}) {
  const system=control?.system;
  if(system==='none') return {label:'No limit', detail:''};
  if(phase==='finished' && Number.isFinite(final?.main_time)) {
    return {label:formatTime(final.main_time || final.period_time_left || final.block_time_left || 0),detail:'Final'};
  }
  if(!clock || !system) return {label:'—', detail:phase==='play'?'Waiting for clock':'Stopped'};
  const serverNow=(frozenAt ?? now)-finite(drift);
  const current=Number(clock.current_player)>0 && Number(clock.current_player)===Number(clock[`${color}_player_id`]);
  const paused=clock.pause?.paused ?? Boolean(clock.paused_since);
  const pausedAt=epoch(clock.pause?.paused_since || clock.paused_since) || epoch(clock.now) || epoch(clock.last_move);
  const last=epoch(clock.last_move);
  const at=phase!=='play' ? (paused?pausedAt:(stoppedAt ?? (epoch(clock.now)||last))) : paused?pausedAt:serverNow;
  const elapsed=current&&!clock.start_mode&&last ? Math.max(0,at-last) : 0;
  const status=phase==='finished'?'Final':phase!=='play'?'Stopped':frozenAt!==null?'Reconnecting':paused?'Paused':'';
  if(current&&clock.start_mode&&clock.expiration&&phase==='play') return {label:formatTime(epoch(clock.expiration)-at),detail:status||'Start clock',running:!status};
  const raw=clock[`${color}_time`];
  const main=system==='simple'?milliseconds(finite(control.per_move,raw)):milliseconds(raw?.thinking_time);
  if(system==='simple' ? !Number.isFinite(control.per_move)&&!Number.isFinite(raw) : !Number.isFinite(raw?.thinking_time)) {
    return {label:'—',detail:status||'Waiting for clock'};
  }
  const running=current&&!status&&!clock.start_mode;
  if(system==='byoyomi') {
    const period=milliseconds(finite(control.period_time,raw.period_time));
    const first=milliseconds(finite(raw.period_time_left,period/1000));
    const spent=Math.max(0,elapsed-main);
    const used=period>0&&spent>=first?1+Math.floor((spent-first)/period):0;
    const left=Math.max(0,finite(raw.periods)-used);
    const periodLeft=left ? (spent<first?first-spent:period-(spent-first)%period) : 0;
    return {label:formatTime(main>elapsed?main-elapsed:periodLeft),detail:status||`${left} ${left===1?'period':'periods'}`,running};
  }
  if(system==='canadian') {
    const block=milliseconds(finite(raw.block_time,control.period_time));
    const left=finite(raw.moves_left,control.stones_per_period);
    return {label:formatTime(main>elapsed?main-elapsed:block-Math.max(0,elapsed-main)),detail:status||`${left} ${left===1?'move':'moves'}`,running};
  }
  if(!['fischer','absolute','simple'].includes(system)) return {label:'—',detail:status||'Clock unavailable'};
  return {label:formatTime(main-elapsed),detail:status,running};
}
