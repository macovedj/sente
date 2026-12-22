import { columns, coordinate, opening, localPosition, onlinePosition, play, history, pack, GobanSocket } from './game.js';
import { createTsumegoController } from './tsumego-view.js';

const paths = {
  board:'<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18m6-18v18M3 9h18M3 15h18"/><circle cx="15" cy="9" r="2.3" fill="currentColor" stroke="none"/>',
  puzzle:'<circle cx="9" cy="9" r="3.2" fill="currentColor" stroke="none"/><circle cx="15" cy="15" r="3.2"/><path d="M3 12h4m10 0h4M12 3v4m0 10v4"/>',
  globe:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>', plus:'<path d="M12 5v14M5 12h14"/>', arrow:'<path d="M5 12h14m-6-6 6 6-6 6"/>', external:'<path d="M13 5h6v6m0-6-9 9m7-1v6H5V7h6"/>',
  left:'<path d="m15 18-6-6 6-6"/>', right:'<path d="m9 18 6-6-6-6"/>', first:'<path d="M5 6v12m13 0-6-6 6-6"/>', last:'<path d="M19 6v12M6 18l6-6-6-6"/>', undo:'<path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12"/>', skip:'<path d="m5 5 10 7-10 7zM19 5v14"/>',
  layers:'<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>', info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>', close:'<path d="m6 6 12 12M6 18 18 6"/>', flag:'<path d="M5 21V4m0 1c6-4 8 4 14 0v10c-6 4-8-4-14 0"/>'
};
const icon = name => `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const OGS = 'https://online-go.com';
const state = {size:19, localMoves:[...opening], review:null, online:null, session:null, notice:'', clocks:null, mode:'play'};
try {
  const stored = JSON.parse(localStorage.getItem('sente-local'));
  if ([9,13,19].includes(stored?.size) && Array.isArray(stored.moves)) {
    localPosition(stored.size, stored.moves);
    state.size = stored.size; state.localMoves = stored.moves;
  }
} catch { /* use the sample opening */ }
let local = localPosition(state.size,state.localMoves);
const app = document.querySelector('#app');
app.innerHTML = `<header class="top"><div class="top-inner">
  <a class="brand" href="/" aria-label="Sente home"><span>${icon('board')}</span>Sente<span class="brand-dot">.</span></a>
  <nav aria-label="Main navigation"><button class="nav-active" data-action="local">${icon('board')} Play</button><button data-action="online">${icon('globe')} Online</button><button data-action="tsumego">${icon('puzzle')} Tsumego</button></nav>
  <button class="button outline connect" data-action="online">${icon('globe')} <span id="account-label">Connect OGS</span></button>
</div></header>
<main class="layout"><div id="play-view"><div class="intro"><div><div class="eyebrow"><span></span> THE BADUK ROOM</div><h1>Play Go<span>.</span></h1><p>A quiet place to play the game of stones.</p></div><button class="button primary" data-action="new">${icon('plus')} New game</button></div>
<div class="workspace"><section class="board-column" aria-label="Go board"><div class="board-shell" id="board"></div><div class="board-caption"><span>${icon('board')} <span id="board-meta"></span></span><span>${icon('info')} <span id="board-hint"></span></span></div></section><aside class="sidebar" id="sidebar" aria-label="Game information"></aside></div></div><div id="tsumego-view" class="tsu-hidden"></div>
<footer><span>SENTE <b>·</b> GO / BADUK / WEIQI</span><a href="${OGS}" target="_blank" rel="noreferrer">Online Go Server ${icon('external')}</a></footer></main>
<dialog id="dialog"><div id="dialog-body"></div></dialog><div id="announcement" class="sr-only" role="status"></div>`;
const dialog = document.querySelector('#dialog');
const sidebar = document.querySelector('#sidebar');
const board = document.querySelector('#board');
const label = document.querySelector('#account-label');
const playView = document.querySelector('#play-view');
const tsumegoView = document.querySelector('#tsumego-view');
const tsumego = createTsumegoController({ mountEl: tsumegoView, getSession: () => state.session });
function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('.top nav button').forEach(b => {
    const active = (mode === 'tsumego' && b.dataset.action === 'tsumego') || (mode === 'play' && !state.online && b.dataset.action === 'local') || (mode === 'play' && state.online && b.dataset.action === 'online');
    b.classList.toggle('nav-active', active);
  });
  if (mode === 'tsumego') {
    playView.classList.add('tsu-hidden');
    tsumego.activate();
  } else {
    tsumego.deactivate();
    playView.classList.remove('tsu-hidden');
  }
}
const active = () => state.online?.engine || local;
const turnName = color => color === 2 ? 'White' : 'Black';
const finishedLocal = () => state.localMoves.length >= 2 && state.localMoves.slice(-2).every(([x]) => x < 0);
const isPlayer = () => Boolean(state.online?.engine && Number(state.session?.user?.id) > 0 && [state.online.engine.players?.black?.id,state.online.engine.players?.white?.id].some(id => Number(id) === Number(state.session.user.id)));
function canMove() {
  if (state.review !== null) return false;
  if (!state.online) return !finishedLocal();
  return isPlayer() && state.online.ready && state.online.authenticated && state.online.engine.phase === 'play' && !state.online.pending && Number(state.online.engine.playerToMove()) === Number(state.session.user.id);
}
function render() {
  const engine = active(); const remote = state.online; const moves = history(engine);
  const live = remote?.engine || !remote;
  const w = engine.width, h = engine.height;
  const loc = state.review ?? moves.length;
  engine.jumpToOfficialMoveNumber(loc);
  const allow = canMove();
  const current = moves[loc - 1];
  const size = Math.max(w,h);
  const unit = 100 / (size + 1.8), x0 = (100 - (w-1)*unit)/2, y0 = (100 - (h-1)*unit)/2;
  const attr = (x,y) => `left:${x}%;top:${y}%`;
  let field = '';
  for (let x=0; x<w; x++) {
    const px=x0+x*unit;
    field += `<line x1="${px}" y1="${y0}" x2="${px}" y2="${100-y0}"/>`;
  }
  for (let y=0; y<h; y++) {
    const py=y0+y*unit;
    field += `<line x1="${x0}" y1="${py}" x2="${100-x0}" y2="${py}"/>`;
  }
  const star = n => n===19 ? [3,9,15] : n===13 ? [3,6,9] : n===9 ? [2,4,6] : [];
  if (w === h) for (const y of star(h)) for (const x of star(w)) {
    if (w !== 19 && (x === (w-1)/2) !== (y === (h-1)/2)) continue;
    field += `<circle cx="${x0+x*unit}" cy="${y0+y*unit}" r="${size===19 ? '.37' : '.48'}"/>`;
  }
  let labels='', points='';
  for (let x=0;x<w;x++) for (const y of [y0*.43,100-y0*.43]) labels += `<span style="${attr(x0+x*unit,y)}">${columns[x]}</span>`;
  for (let y=0;y<h;y++) for (const x of [x0*.43,100-x0*.43]) labels += `<span style="${attr(x,y0+y*unit)}">${h-y}</span>`;
  if (live) for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
    const stone = engine.board[y][x]; const last = current?.x===x && current?.y===y;
    points += `<button class="point${stone ? ` stone ${stone===1?'black':'white'}` : ' empty'}${last?' latest':''}" type="button" data-point="${x},${y}" tabindex="${x===Math.floor(w/2)&&y===Math.floor(h/2)?0:-1}" ${allow&&!stone?'':'aria-disabled="true"'} style="${attr(x0+x*unit,y0+y*unit)}" aria-label="${coordinate(x,y,h)}${stone ? `, ${turnName(stone)} stone` : ''}"></button>`;
  }
  board.innerHTML = `<div class="wood ${engine.player===2?'white-turn':''}" style="--unit:${unit}%"><svg class="grid" viewBox="0 0 100 100" aria-hidden="true">${field}</svg><div class="coordinates" aria-hidden="true">${labels}</div>${points}${live?'':`<div class="board-overlay">${escape(remote.message || 'Loading OGS game…')}</div>`}</div>`;
  document.querySelector('#board-meta').textContent = `${w} × ${h} BOARD · ${String(engine.rules || 'japanese').toUpperCase()} RULES`;
  document.querySelector('#board-hint').textContent = state.review !== null ? 'Reviewing game history' : allow ? 'Click an intersection to place a stone' : remote ? 'Moves are synchronized with OGS' : 'Start a new game to play again';
  const score = engine.computeScore(true);
  const black = remote ? engine.players?.black?.username || 'Black' : 'Black';
  const white = remote ? engine.players?.white?.username || 'White' : 'White';
  const heading = remote ? (engine.game_name || `OGS game #${remote.id}`) : 'Practice game';
  const status = !remote && finishedLocal() ? 'Both players passed' : remote && !remote.ready ? (remote.message || 'Connecting to OGS…') : engine.phase === 'finished' ? 'Game finished' : engine.phase === 'stone removal' ? 'Finish scoring on OGS' : state.review !== null ? `Reviewing move ${loc}` : `${turnName(engine.player)} to play`;
  const playerRow = (color, name, prisoners) => `<div class="player${live&&engine.player===color?' current':''}"><span class="stone ${color===1?'black':'white'}"></span><span class="player-name"><strong>${escape(name)}</strong><small>${remote?turnName(color):'Local player'}</small></span><span class="captures"><b>${prisoners}</b><small>CAPTURES</small></span></div>`;
  const button = (action, glyph, text, enable, extra='') => `<button type="button" class="${extra}" data-action="${action}" title="${text}" aria-label="${text}" ${enable?'':'disabled'}>${icon(glyph)}${extra?' '+text:''}</button>`;
  sidebar.innerHTML = `<section class="card match"><div class="match-top"><span class="tag"><i></i>${remote?'ONLINE GO SERVER':'LOCAL PLAY'}</span>${remote?`<a class="icon-link" href="${OGS}/game/${remote.id}" target="_blank" rel="noreferrer" aria-label="Open game on OGS">${icon('external')}</a>`:''}</div><h2>${escape(heading)}</h2><div class="match-meta">${w} × ${h} <b>·</b> ${escape(engine.rules || 'japanese')} rules <b>·</b> ${engine.komi} komi</div><div class="players">${playerRow(1,black,score.black.prisoners)}${playerRow(2,white,score.white.prisoners)}</div><div class="turn"><span class="stone ${engine.player===2?'white':'black'}"></span> ${escape(status)}${remote&&(!remote.ready||engine.phase==='stone removal')?`<a href="${OGS}/game/${remote.id}" target="_blank" rel="noreferrer">Open on OGS ${icon('external')}</a>`:''}</div></section>
  <section class="card moves"><div class="card-header"><h3>${icon('layers')} Move history</h3><span>${moves.length} ${moves.length===1?'move':'moves'}</span></div><div class="move-list">${moves.length ? moves.slice(-8).map(m=>`<button data-move="${m.number}" class="${m.number===loc?'selected':''}" title="Review move ${m.number}"><span>${m.number}</span><i class="stone ${m.color===2?'white':'black'}"></i><b>${coordinate(m.x,m.y,h)}</b></button>`).join('') : '<p>No moves yet.</p>'}</div><div class="move-controls">${button('first','first','First move',loc>0)}${button('prev','left','Previous move',loc>0)}${button('next','right','Next move',loc<moves.length)}${button('last','last','Latest move',loc<moves.length)}</div></section>
  <div class="actions">${remote?button('resign','flag','Resign',isPlayer()&&remote.ready&&!remote.pending&&engine.phase==='play','button outline'):button('undo','undo','Undo',moves.length>0&&state.review===null,'button outline')}${button('pass','skip','Pass',allow,'button outline')}</div><div class="notice" role="status">${escape(state.notice)}</div>
  <button class="online-call" data-action="online"><span class="online-icon">${icon('globe')}</span><span><strong>Play online</strong><small>Connect to the Online Go Server</small></span>${icon('arrow')}</button>`;
}
function save() { try { localStorage.setItem('sente-local', JSON.stringify({size:state.size,moves:state.localMoves})); } catch {} }
function notice(text) { state.notice = text; render(); }
function leaveOnline() { state.online?.socket?.disconnect(); state.online = null; state.review = null; state.notice = ''; render(); }
function modal(title, content) {
  document.querySelector('#dialog-body').innerHTML = `<div class="modal-header"><h2>${title}</h2><button class="icon-link" data-action="close" aria-label="Close">${icon('close')}</button></div>${content}`;
  if (!dialog.open) dialog.showModal();
}
function newGame() {
  modal('New practice game', '<p>Choose a board size. Two players take turns on this device.</p><div class="sizes">'+[9,13,19].map(n=>`<button class="button ${state.size===n?'primary':'outline'}" data-size="${n}">${n} × ${n}</button>`).join('')+'</div>');
}
async function api(path, options) {
  const res = await fetch(path, options);
  if (!res.headers.get('content-type')?.includes('application/json')) throw new Error('The Cloudflare API is not running in this preview.');
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Unable to reach OGS.');
  return data;
}
async function session() {
  const data = await api('/api/session');
  state.session = data; label.textContent = data.user?.username || 'Connect OGS';
  if (data.user?.username) tsumego.syncSessionUser(data.user.username);
  return data;
}
async function onlineDialog() {
  modal('Play on OGS','<p>Checking the Online Go Server connection…</p>');
  let s, problem='';
  try { s = await session(); } catch (error) { problem = error.message; }
  if (!dialog.open || dialog.querySelector('h2')?.textContent !== 'Play on OGS') return;
  const login = s?.user ? `<p>Connected as <strong>${escape(s.user.username)}</strong>. Open one of your games below or paste its link.</p>` : `<p>Connect your OGS account to play your existing games here. Public games can be viewed without signing in.</p>${s?.configured?'<a class="button primary" href="/api/ogs/login">Connect OGS account</a>':`<p class="muted">${escape(problem || 'OGS sign-in has not been configured on this deployment.')}</p>`}`;
  const gameList = s?.user ? '<div id="ogs-games" class="ogs-games">Loading your games…</div>' : '';
  modal('Play on OGS', `${login}${gameList}<form id="open-game"><label for="game-id">OGS game link or ID</label><div class="inline"><input id="game-id" name="game" required placeholder="https://online-go.com/game/…"><button class="button primary" type="submit">Open</button></div><small id="game-error" role="status"></small></form><div class="modal-footer"><a href="${OGS}/play" target="_blank" rel="noreferrer">Find a game on OGS ${icon('external')}</a>${s?.user?'<button class="text-button" data-action="logout">Disconnect OGS</button>':''}</div>`);
  if (s?.user) {
    const target = document.querySelector('#ogs-games');
    try { const {games} = await api('/api/ogs/games'); target.innerHTML = games.length ? games.map(g=>`<button data-game="${Number(g.id)}">${escape(g.name || `Game #${g.id}`)} ${icon('arrow')}</button>`).join('') : 'No active games.'; }
    catch(error) { target.textContent = error.message; }
  }
}
function openGame(id) {
  dialog.close(); leaveOnline();
  const remote = {id, ready:false, pending:false}; state.online = remote;
  setMode('play');
  render();
  const socket = remote.socket = new GobanSocket('wss://wss.online-go.com', {quiet:true});
  const prefix = `game/${id}`;
  const live = () => state.online === remote;
  const loading = setTimeout(()=>{if(live()&&!remote.ready){ remote.message='Could not load this game'; render(); }},12000);
  const subscribe = async () => {
    if (!live()) return;
    let jwt = '';
    if (state.session?.user) {
      try { jwt = (await api('/api/ogs/socket')).jwt; } catch(error) { if(live()) state.notice = error.message; }
    }
    if (!live() || !socket.connected) return;
    remote.authenticated = Boolean(jwt);
    socket.authenticate({jwt, client:'Sente',client_version:'0.1.0'});
    socket.send('game/connect',{game_id:id,chat:false});
  };
  socket.on('connect', subscribe);
  const reload = () => { if(live()&&socket.connected) socket.send('game/connect',{game_id:id,chat:false}); };
  socket.on('disconnect',()=>{ if(live()){remote.ready=false; remote.pending=false;remote.message='Reconnecting to OGS…';render();} });
  socket.on(`${prefix}/gamedata`,data=>{
    if(!live()) return;
    try { remote.engine=onlinePosition(data); remote.engine.setLastOfficialMove(); remote.ready=true; remote.pending=false; state.review=null; clearTimeout(loading); render(); }
    catch { remote.message='This OGS game could not be displayed'; render(); }
  });
  socket.on(`${prefix}/move`,data=>{
    if(!live()||!remote.engine) return;
    try {
      const engine=remote.engine;
      if(data.move_number<=engine.last_official_move.move_number) return;
      if(data.move_number!==engine.last_official_move.move_number+1) { reload(); return; }
      engine.jumpToLastOfficialMove();
      const m=engine.decodeMoves(data.move)[0];
      engine.place(m.x,m.y,false,false,true,true,true); engine.setLastOfficialMove(); remote.pending=false; state.notice=''; render();
    } catch { reload(); }
  });
  socket.on(`${prefix}/phase`,phase=>{if(live()&&remote.engine){remote.engine.phase=phase;remote.pending=false;render();}});
  socket.on(`${prefix}/undo_accepted`,reload);
  socket.on(`${prefix}/error`,error=>{if(live()){remote.pending=false;notice(typeof error==='string'?error:'OGS rejected the request.');}});
}
function submit(x,y) {
  if(!canMove()) return;
  if(!state.online) {
    try { play(local,x,y); state.localMoves.push([x,y]); save(); notice(''); }
    catch(error) { notice('That intersection is not a legal move.'); }
    return;
  }
  const remote=state.online;
  // OGS is authoritative; don't change the displayed position until its move event arrives.
  if(x>=0 && remote.engine.board[y][x]) return;
  sendMove(remote,'game/move',{move:pack(x,y)});
}
function sendMove(remote, command, fields={}) {
  if(!remote.authenticated||!remote.socket.connected) { notice('Connect your OGS account before sending a move.'); return; }
  const pending = Symbol(command);
  remote.pending=pending; notice('Sending to OGS…');
  const stillPending = () => state.online===remote && remote.pending===pending;
  const timer=setTimeout(()=>{
    if(!stillPending()) return;
    remote.pending=false;
    remote.ready=false;
    notice('No confirmation yet. Check the game on OGS before trying again.');
    if(remote.socket.connected) remote.socket.send('game/connect',{game_id:remote.id,chat:false});
  },8000);
  remote.socket.send(command,{game_id:remote.id,...fields},(_,error)=>{
    if(error && stillPending()) { clearTimeout(timer); remote.pending=false; notice(error.message || 'OGS rejected the request.'); }
  });
}
function review(n) { const max=history(active()).length; state.review=n>=max?null:Math.max(0,n); render(); }
app.addEventListener('submit',e=>{
  if(e.target.id!=='open-game') return;
  e.preventDefault(); const value=new FormData(e.target).get('game').trim();
  const id=Number(value.match(/^(?:https:\/\/(?:www\.)?online-go\.com\/game\/)?([1-9]\d{0,11})(?:\/?(?:[?#].*)?)$/)?.[1]);
  if(id) openGame(id); else document.querySelector('#game-error').textContent='Enter a numeric game ID or an online-go.com/game link.';
});
app.addEventListener('click',async e=>{
  const el=e.target.closest('button'); if(!el) return;
  if(el.dataset.point && el.getAttribute('aria-disabled')!=='true') {
    const p=el.dataset.point; submit(...p.split(',').map(Number));
    if(e.detail===0) board.querySelector(`[data-point="${p}"]`)?.focus();
  }
  if(el.dataset.move) review(Number(el.dataset.move));
  if(el.dataset.game) openGame(Number(el.dataset.game));
  if(el.dataset.size) { dialog.close(); leaveOnline(); state.size=Number(el.dataset.size); state.localMoves=[]; local=localPosition(state.size);save();render(); }
  const max=history(active()).length, n=state.review??max;
  switch(el.dataset.action) {
    case 'local': setMode('play'); leaveOnline(); setMode('play'); break;
    case 'online': onlineDialog(); break;
    case 'tsumego': setMode('tsumego'); break;
    case 'close': dialog.close(); break;
    case 'new': newGame(); break;
    case 'first': review(0); break;
    case 'prev': review(n-1); break;
    case 'next': review(n+1); break;
    case 'last': review(max); break;
    case 'undo': state.localMoves.pop(); local=localPosition(state.size,state.localMoves);save();notice(''); break;
    case 'pass': submit(-1,-1); break;
    case 'resign': if(state.online&&isPlayer()&&confirm('Resign this OGS game?')) sendMove(state.online,'game/resign'); break;
    case 'logout': try { await api('/api/ogs/logout',{method:'POST'});state.session=null;label.textContent='Connect OGS';leaveOnline();onlineDialog(); } catch(error) { modal('Play on OGS',`<p>${escape(error.message)}</p>`); } break;
  }
});
board.addEventListener('keydown',e=>{
  const pt=e.target.dataset.point, dir={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
  if(!pt||!dir) return; e.preventDefault();
  const [x,y]=pt.split(',').map(Number); const next=board.querySelector(`[data-point="${x+dir[0]},${y+dir[1]}"]`);
  if(next){e.target.tabIndex=-1;next.tabIndex=0;next.focus();}
});
render();
session().catch(()=>{});
const authStatus = new URLSearchParams(location.search).get('ogs');
if(authStatus) {
  historyReplace();
  const messages = new Map([
    ['not-configured','This Worker is missing its OGS settings. Check the deployed Worker secrets.'],
    ['state-mismatch','The sign-in attempt expired or its cookie was missing. Start again from this site in the same tab.'],
    ['access-denied','OGS sign-in was canceled or access was denied. Try again if you want to connect.'],
    ['authorize-rejected','OGS did not authorize this request. Verify the application type and exact redirect URI.'],
    ['client-rejected','OGS rejected the client credentials. Check that the deployed client ID and client secret are a matching pair.'],
    ['grant-rejected','OGS rejected the authorization code. Start a fresh sign-in and verify the exact redirect URI.'],
    ['token-unreachable','The Worker did not get an HTTP response from the OGS token endpoint. Try again shortly.'],
    ['token-timeout','The OGS token exchange took too long. Start a fresh sign-in to retry.'],
    ['token-redirected','The OGS token endpoint sent an unexpected redirect. Sente did not forward your credentials.'],
    ['token-rejected','OGS did not issue an access token. Check that the app uses the authorization code grant.'],
    ['profile-forbidden','OGS issued an access token but refused to let it read your profile.'],
    ['profile-unavailable','OGS issued an access token, but the Worker could not read your OGS profile.']
  ]);
  onlineDialog().then(()=>{
    const error = dialog.querySelector('#game-error');
    if(authStatus!=='connected' && dialog.open && error) error.textContent=messages.get(authStatus) || 'OGS sign-in could not be completed. Please try again.';
  });
}
function historyReplace() { window.history.replaceState(null,'',location.pathname); }
