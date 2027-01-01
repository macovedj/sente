import {
  parseSgfGame,
  buildBoardAtMove,
  summarizeGamePhases,
  buildMomentFactSheet,
  simulatePv,
  analyzeOwnershipDelta,
} from './src/katago-bridge.js';
import {
  DEFAULT_GEMINI_MODEL,
  buildReviewPrompt,
  buildWhatIfPrompt,
  callGeminiJson,
  deterministicWhatIfFallback,
} from './src/coach-llm.js';

const OGS = 'https://online-go.com';
const SESSION = 'gotogether_session';
const STATE = 'gotogether_oauth';
const RING_TTL = 60_000;
const ACTIVE_TTL = 45_000;
const MAX_SDP = 65_536;
const utf8 = new TextEncoder();
const text = new TextDecoder();
const encode = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const decode = s => Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c=>c.charCodeAt(0));
const headers = {'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer'};
const json = (body,status=200,extra={}) => Response.json(body,{status,headers:{...headers,...extra}});
const cookie = (name,value,age,url) => `${name}=${value}; Path=/api; Max-Age=${age}; HttpOnly; SameSite=Lax${url.protocol==='https:'?'; Secure':''}`;
const getCookie = (req,name) => req.headers.get('cookie')?.split(';').map(part=>part.trim()).find(part=>part.startsWith(`${name}=`))?.slice(name.length+1);
const redirect = (location,cookies=[]) => {
  const h = new Headers({...headers,location});
  for (const c of cookies) h.append('Set-Cookie',c);
  return new Response(null,{status:303,headers:h});
};
async function key(secret) {
  return crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',utf8.encode(secret)),'AES-GCM',false,['encrypt','decrypt']);
}
async function seal(data,secret) {
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv},await key(secret),utf8.encode(JSON.stringify(data)));
  return `${encode(iv)}.${encode(new Uint8Array(encrypted))}`;
}
async function unseal(value,secret) {
  if (!value || !secret) return null;
  try {
    const [iv,data]=value.split('.');
    const decoded=await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(iv)},await key(secret),decode(data));
    const session=JSON.parse(text.decode(decoded));
    return session.expires>Date.now()?session:null;
  } catch { return null; }
}
class OgsHttpError extends Error {
  constructor(status) { super('OGS request failed'); this.status=status; }
}
async function fetchOgs(path,access,accept='application/json',extra={}) {
  const url=path.startsWith(`${OGS}/`)?path:OGS+path;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),10000);
  const reqHeaders={accept,...extra.headers};
  if(access) reqHeaders.authorization=`Bearer ${access}`;
  const options={method:extra.method||'GET',body:extra.body,headers:reqHeaders,redirect:'manual',signal:controller.signal};
  try {
    let res=await fetch(url,options);
    const location=res.headers.get('location');
    // Only follow a canonical trailing slash on GET for this exact OGS endpoint.
    if(options.method==='GET'&&[301,302,303,307,308].includes(res.status)&&location&&new URL(location,url).href===`${url}/`) {
      res=await fetch(`${url}/`,options);
    }
    if(!res.ok) throw new OgsHttpError(res.status);
    return res;
  } finally { clearTimeout(timeout); }
}
async function getOgs(path,access) {
  return await (await fetchOgs(path,access,'application/json')).json();
}
function normalizeKataGoUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  try {
    const u = new URL(s);
    const local = u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
    if (u.protocol !== 'https:' && !local) return '';
    return u.href.replace(/\/+$/, '');
  } catch { return ''; }
}
async function callKataGo(env, subPath, payload, timeoutMs = 110_000) {
  const base = normalizeKataGoUrl(env.KATAGO_API_URL);
  if (!base) throw new Error('KATAGO_NOT_CONFIGURED');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const reqHeaders = { 'content-type': 'application/json', accept: 'application/json' };
  if (env.KATAGO_API_TOKEN) reqHeaders.authorization = `Bearer ${env.KATAGO_API_TOKEN}`;
  try {
    const res = await fetch(`${base}${subPath}`, {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || data.error || `KataGo service returned HTTP ${res.status}.`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}
async function postOgs(path,access,payload) {
  const res=await fetchOgs(path,access,'application/json',{
    method:'POST',
    headers:{'content-type':'application/json'},
    body:JSON.stringify(payload)
  });
  return await res.json().catch(()=>({}));
}
async function listFriends(access) {
  const friends=[];
  let nextPath='/api/v1/me/friends?page_size=100';
  for(let page=0; page<5 && nextPath; page++) {
    const data=await getOgs(nextPath,access);
    const rows=Array.isArray(data)?data:Array.isArray(data?.results)?data.results:[];
    for(const item of rows) {
      const id=Number(item?.id);
      if(!Number.isSafeInteger(id)||id<=0||typeof item?.username!=='string'||!item.username) continue;
      friends.push({
        id,
        username:item.username.slice(0,64),
        ranking:Number.isFinite(Number(item.ranking))?Number(item.ranking):undefined,
        rank:Number.isFinite(Number(item.rank))?Number(item.rank):undefined,
        professional:Boolean(item.professional||item.pro),
        ratings:item.ratings?.overall?{overall:{rating:Number(item.ratings.overall.rating),deviation:Number(item.ratings.overall.deviation)}}:undefined
      });
    }
    if(typeof data?.next==='string'&&data.next.startsWith(`${OGS}/api/v1/`)) nextPath=data.next;
    else nextPath='';
  }
  return friends;
}
class OAuthFailure extends Error {
  constructor(reason) { super(reason); this.reason=reason; }
}
async function acceptCode(url,env,code) {
  const basic=btoa(`${env.OGS_CLIENT_ID}:${env.OGS_CLIENT_SECRET}`);
  let res, token;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),10000);
  try {
    const body=new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:`${url.origin}/api/ogs/callback`}).toString();
    res=await fetch(`${OGS}/oauth2/token/`,{method:'POST',redirect:'manual',signal:controller.signal,headers:{authorization:`Basic ${basic}`,accept:'application/json','content-type':'application/x-www-form-urlencoded'},body});
    // Never resend the client credentials or the one-use code to a redirect destination.
    if(res.status>=300&&res.status<400) throw new OAuthFailure('token-redirected');
    token=await res.json().catch(()=>null);
  } catch(error) {
    if(error instanceof OAuthFailure) throw error;
    throw new OAuthFailure(controller.signal.aborted?'token-timeout':'token-unreachable');
  } finally { clearTimeout(timeout); }
  if(controller.signal.aborted) throw new OAuthFailure('token-timeout');
  if(!res.ok) {
    const reason=token?.error;
    if(reason==='invalid_client'||res.status===401) throw new OAuthFailure('client-rejected');
    if(reason==='invalid_grant') throw new OAuthFailure('grant-rejected');
    throw new OAuthFailure('token-rejected');
  }
  if(typeof token?.access_token!=='string'||!token.access_token) throw new OAuthFailure('token-rejected');
  let me;
  try { me=await getOgs('/api/v1/me',token.access_token); }
  catch(error) {
    if(error instanceof OgsHttpError && [401,403].includes(error.status)) throw new OAuthFailure('profile-forbidden');
    throw new OAuthFailure('profile-unavailable');
  }
  if(!Number.isSafeInteger(me?.id)||me.id<=0||typeof me.username!=='string') throw new OAuthFailure('profile-unavailable');
  const age=Math.max(1,Math.min(8*60*60,Number(token.expires_in)||3600));
  return {age, value:await seal({access:token.access_token,user:{id:me.id,username:me.username},expires:Date.now()+age*1000},env.SESSION_SECRET)};
}

// Signaling Durable Object for WebRTC friend audio/video calls.
export class FriendCalls {
  constructor(state) {
    this.state=state;
    this.calls=null;
  }

  async _load() {
    if(this.calls) return this.calls;
    const stored=await this.state?.storage?.get('calls');
    this.calls=new Map(Array.isArray(stored)?stored:[]);
    return this.calls;
  }

  async _save() {
    if(!this.state?.storage||!this.calls) return;
    await this.state.storage.put('calls',[...this.calls.entries()]);
  }

  _prune(now) {
    let changed=false;
    for(const [id,call] of this.calls) {
      const ttl=call.state==='ringing'?RING_TTL:ACTIVE_TTL;
      if(now-call.updatedAt>ttl) { this.calls.delete(id); changed=true; }
    }
    return changed;
  }

  _findForUser(userId) {
    for(const call of this.calls.values()) {
      if(call.caller.id===userId||call.callee.id===userId) return call;
    }
    return null;
  }

  _publicCall(call) {
    if(!call) return null;
    return {
      id:call.id,
      mode:call.mode,
      state:call.state,
      caller:call.caller,
      callee:call.callee,
      offer:call.offer,
      answer:call.answer
    };
  }

  async fetch(request) {
    const body=await request.json().catch(()=>null);
    if(!body||typeof body.action!=='string') return json({error:'Invalid call request.'},400);
    await this._load();
    const now=Date.now();
    let dirty=this._prune(now);

    if(body.action==='poll') {
      const userId=Number(body.user?.id);
      const call=this._findForUser(userId);
      if(call) {
        call.updatedAt=now;
        dirty=true;
      }
      if(dirty) await this._save();
      return json({call:this._publicCall(call)});
    }

    if(body.action==='invite') {
      const {caller,callee,mode}=body;
      if(!caller?.id||!callee?.id||caller.id===callee.id||!['audio','video'].includes(mode)) {
        return json({error:'Invalid call invitation.'},400);
      }
      if(this._findForUser(caller.id)) {
        if(dirty) await this._save();
        return json({error:'Finish the current call first.'},409);
      }
      if(this._findForUser(callee.id)) {
        if(dirty) await this._save();
        return json({error:'Your friend is already on another call.'},409);
      }
      const call={
        id:crypto.randomUUID(),
        mode,
        state:'ringing',
        caller:{id:Number(caller.id),username:String(caller.username)},
        callee:{id:Number(callee.id),username:String(callee.username)},
        offer:null,
        answer:null,
        createdAt:now,
        updatedAt:now
      };
      this.calls.set(call.id,call);
      await this._save();
      return json({call:this._publicCall(call)});
    }

    if(body.action==='offer') {
      const call=this.calls.get(String(body.id||''));
      if(!call||call.caller.id!==Number(body.user?.id)||call.state!=='ringing') {
        if(dirty) await this._save();
        return json({error:'That call is no longer ringing.'},404);
      }
      if(typeof body.sdp!=='string'||!body.sdp||body.sdp.length>MAX_SDP) {
        return json({error:'Invalid call offer.'},400);
      }
      call.offer=body.sdp;
      call.updatedAt=now;
      await this._save();
      return json({call:this._publicCall(call)});
    }

    if(body.action==='answer') {
      const call=this.calls.get(String(body.id||''));
      if(!call||call.callee.id!==Number(body.user?.id)||call.state!=='ringing'||!call.offer) {
        if(dirty) await this._save();
        return json({error:'That call is no longer available.'},404);
      }
      if(typeof body.sdp!=='string'||!body.sdp||body.sdp.length>MAX_SDP) {
        return json({error:'Invalid call answer.'},400);
      }
      call.answer=body.sdp;
      call.state='active';
      call.updatedAt=now;
      await this._save();
      return json({call:this._publicCall(call)});
    }

    if(body.action==='end') {
      const userId=Number(body.user?.id);
      const call=body.id?this.calls.get(String(body.id)):this._findForUser(userId);
      if(call&&(call.caller.id===userId||call.callee.id===userId)) {
        this.calls.delete(call.id);
        dirty=true;
      }
      if(dirty) await this._save();
      return json({ok:true,call:null});
    }

    return json({error:'Unsupported call action.'},400);
  }
}

export default {
  async fetch(request,env) {
    const url=new URL(request.url);
    if(!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const configured=Boolean(env.OGS_CLIENT_ID&&env.OGS_CLIENT_SECRET&&env.SESSION_SECRET?.length>=32);
    const path=url.pathname;
    const postRoutes=['/api/ogs/logout','/api/ogs/challenge','/api/calls','/api/review','/api/review/whatif'];
    const isPost=postRoutes.includes(path);
    if(request.method!==(isPost?'POST':'GET')) return json({error:'Method not allowed'},405);
    if(isPost && request.headers.get('Origin')!==url.origin) return json({error:'Origin not allowed'},403);

    if(path==='/api/ogs/logout') {
      return json({ok:true},200,{'Set-Cookie':cookie(SESSION,'',0,url)});
    }
    if(path==='/api/ogs/login') {
      if(!configured) return json({error:'OGS has not been configured'},503);
      const nonce=encode(crypto.getRandomValues(new Uint8Array(32)));
      const auth=new URL(`${OGS}/oauth2/authorize/`);
      auth.search=new URLSearchParams({client_id:env.OGS_CLIENT_ID,response_type:'code',redirect_uri:`${url.origin}/api/ogs/callback`,state:nonce});
      return redirect(auth.href,[cookie(STATE,nonce,600,url)]);
    }
    if(path==='/api/ogs/callback') {
      const clear=cookie(STATE,'',0,url), nonce=getCookie(request,STATE), code=url.searchParams.get('code');
      const fail = reason => redirect(`/?ogs=${reason}`,[clear]);
      if(!configured) return fail('not-configured');
      if(!nonce||nonce!==url.searchParams.get('state')) return fail('state-mismatch');
      const denied=url.searchParams.get('error');
      if(denied) return fail(denied==='access_denied'?'access-denied':'authorize-rejected');
      if(!code) return fail('authorize-rejected');
      try {
        const {age,value}=await acceptCode(url,env,code);
        return redirect('/?ogs=connected',[clear,cookie(SESSION,value,age,url)]);
      } catch (error) {
        return fail(error instanceof OAuthFailure ? error.reason : 'error');
      }
    }

    const apiRoutes=['/api/session','/api/ogs/games','/api/ogs/socket','/api/ogs/friends','/api/ogs/challenge','/api/calls','/api/ogs/player','/api/ogs/history','/api/ogs/sgf','/api/ogs/joseki','/api/review/status','/api/review','/api/review/whatif'];
    if(!apiRoutes.includes(path)) return json({error:'Not found'},404);
    const session=configured?await unseal(getCookie(request,SESSION),env.SESSION_SECRET):null;
    if(path==='/api/session') return json({configured,user:session?.user||null});

    if(path==='/api/ogs/joseki') {
      const rawId=String(url.searchParams.get('id')||'root').trim();
      if(!/^(root|[1-9]\d{0,9})$/.test(rawId)) return json({error:'Invalid joseki position ID.'},400);
      try {
        const data=await getOgs(`/oje/position?id=${encodeURIComponent(rawId)}`,null);
        let marks=[];
        if(Array.isArray(data?.marks)) marks=data.marks;
        else if(typeof data?.marks==='string'&&data.marks.trim()) {
          try { const parsed=JSON.parse(data.marks); if(Array.isArray(parsed)) marks=parsed; } catch {}
        }
        const cleanMarks=marks.flatMap(m=>m&&typeof m.label==='string'&&typeof m.position==='string'?[{label:m.label.slice(0,8),position:m.position.slice(0,8)}]:[]);
        const nextMoves=Array.isArray(data?.next_moves)?data.next_moves.flatMap(m=>{
          const nid=String(m?.node_id||'');
          if(!/^[1-9]\d{0,9}$/.test(nid)||typeof m?.placement!=='string') return [];
          return [{
            node_id:nid,
            placement:m.placement.slice(0,8),
            category:String(m.category||'GOOD').slice(0,24),
            variation_label:String(m.variation_label||'_').slice(0,8)
          }];
        }):[];
        const parent=data?.parent&&/^(root|[1-9]\d{0,9})$/.test(String(data.parent.node_id||''))
          ? {node_id:String(data.parent.node_id),placement:String(data.parent.placement||'root'),category:String(data.parent.category||'IDEAL')}
          : null;
        const tags=Array.isArray(data?.tags)?data.tags.flatMap(t=>typeof t==='string'?[t.slice(0,60)]:typeof t?.name==='string'?[t.name.slice(0,60)]:[]):[];
        const seeAlso=Array.isArray(data?.see_also)?data.see_also.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0).slice(0,12):[];
        const source=data?.joseki_source&&typeof data.joseki_source.description==='string'
          ? {description:data.joseki_source.description.slice(0,200),url:typeof data.joseki_source.url==='string'&&data.joseki_source.url.startsWith('https://')?data.joseki_source.url:''}
          : null;
        return json({
          node_id:String(data?.node_id||rawId),
          placement:String(data?.placement||'root'),
          play:String(data?.play||'.root'),
          category:String(data?.category||'IDEAL'),
          variation_label:String(data?.variation_label||'_'),
          description:typeof data?.description==='string'?data.description:'',
          marks:cleanMarks,
          parent,
          joseki_source:source,
          tags,
          child_count:Number(data?.child_count)||0,
          see_also:seeAlso,
          next_moves:nextMoves
        },200,{'Cache-Control':'public, max-age=3600'});
      } catch(error) {
        if(error instanceof OgsHttpError && error.status===404) return json({error:'Joseki position not found.'},404);
        if(error instanceof OgsHttpError && error.status===429) return json({error:'OGS rate limit reached. Wait a moment and try again.'},429);
        return json({error:'Could not load joseki position from OGS.'},502);
      }
    }

    if(path==='/api/ogs/player') {
      const username=String(url.searchParams.get('username')||'').trim();
      if(!username||username.length>64||/[\r\n]/.test(username)) return json({error:'Enter a valid OGS username.'},400);
      try {
        const data=await getOgs(`/api/v1/players/?username=${encodeURIComponent(username)}`,session?.access);
        const list=Array.isArray(data.results)?data.results:[];
        const found=list.find(p=>String(p?.username||'').toLowerCase()===username.toLowerCase())||list[0];
        if(!found||!Number.isSafeInteger(Number(found.id))) return json({error:`No OGS player found for "${username}".`},404);
        const rating=found.ratings?.overall?.rating ?? null;
        return json({id:Number(found.id),username:String(found.username),ranking:Number.isFinite(Number(found.ranking))?Number(found.ranking):null,rating:Number.isFinite(Number(rating))?Number(rating):null});
      } catch(error) {
        if(error instanceof OgsHttpError && error.status===429) return json({error:'OGS rate limit reached. Wait a moment and try again.'},429);
        return json({error:'Could not look up that OGS player right now.'},502);
      }
    }
    if(path==='/api/ogs/history') {
      const rawId=url.searchParams.get('player_id');
      const playerId=rawId?Number(rawId):Number(session?.user?.id||0);
      if(!Number.isSafeInteger(playerId)||playerId<=0) return json({error:'Provide an OGS player ID or connect your OGS account.'},400);
      const limit=Math.max(1,Math.min(100,Number(url.searchParams.get('limit'))||50));
      try {
        const games=[];
        let nextPath=`/api/v1/players/${playerId}/games/?ordering=-ended&ended__isnull=false&width=19&height=19&page_size=50`;
        for(let page=0; page<4 && nextPath && games.length<limit; page++) {
          const data=await getOgs(nextPath,session?.access);
          for(const g of Array.isArray(data.results)?data.results:[]) {
            if(g.annulled) continue;
            const outcome=String(g.outcome||'');
            if(outcome.toLowerCase().includes('cancel')) continue;
            if(Number(g.width)!==19||Number(g.height)!==19) continue;
            const id=Number(g.id);
            if(!Number.isSafeInteger(id)||id<=0) continue;
            const black=g.players?.black||{};
            const white=g.players?.white||{};
            const isBlack=Number(black.id)===playerId;
            games.push({
              id,
              name:String(g.name||`${black.username||'Black'} vs. ${white.username||'White'}`).slice(0,160),
              url:`${OGS}/game/${id}`,
              width:19,
              height:19,
              ranked:Boolean(g.ranked),
              ended:String(g.ended||''),
              outcome:outcome.slice(0,60),
              player_color:isBlack?'B':'W',
              won:isBlack?!g.black_lost:!g.white_lost,
              black:String(black.username||'Black').slice(0,64),
              white:String(white.username||'White').slice(0,64)
            });
            if(games.length>=limit) break;
          }
          if(typeof data.next==='string'&&data.next.startsWith(`${OGS}/api/v1/`)) nextPath=data.next;
          else nextPath='';
        }
        return json({player_id:playerId,games});
      } catch(error) {
        if(error instanceof OgsHttpError && error.status===429) return json({error:'OGS rate limit reached. Try fewer games or wait a moment.'},429);
        return json({error:'Could not fetch finished games from OGS.'},502);
      }
    }
    if(path==='/api/ogs/sgf') {
      const id=Number(url.searchParams.get('id'));
      if(!Number.isSafeInteger(id)||id<=0) return json({error:'Invalid OGS game ID.'},400);
      try {
        const res=await fetchOgs(`/api/v1/games/${id}/sgf`,session?.access,'application/x-go-sgf, text/plain');
        const sgf=await res.text();
        if(!sgf.trim().startsWith('(')) return json({error:'OGS did not return a valid SGF.'},502);
        return new Response(sgf,{status:200,headers:{...headers,'Content-Type':'text/plain; charset=utf-8','Cache-Control':session?'private, max-age=3600':'public, max-age=86400'}});
      } catch(error) {
        if(error instanceof OgsHttpError && error.status===429) return json({error:'OGS rate limit reached.'},429);
        if(error instanceof OgsHttpError && (error.status===403||error.status===404)) return json({error:'Game SGF is private or unavailable.'},error.status);
        return json({error:'Could not download game SGF from OGS.'},502);
      }
    }

    if(path==='/api/review/status') {
      return json({
        katagoConfigured: Boolean(normalizeKataGoUrl(env.KATAGO_API_URL)),
        llmConfigured: Boolean(env.GEMINI_API_KEY),
        model: env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
      });
    }

    if(path==='/api/review' && request.method==='POST') {
      if(!normalizeKataGoUrl(env.KATAGO_API_URL)) {
        return json({
          error: 'KataGo GPU endpoint is not configured yet. Deploy modal/katago_service.py and set KATAGO_API_URL, KATAGO_API_TOKEN, and GEMINI_API_KEY secrets on your Worker.',
          code: 'KATAGO_NOT_CONFIGURED',
        }, 503);
      }
      const body = await request.json().catch(() => null);
      if(!body || typeof body !== 'object') return json({error:'Invalid JSON body.'}, 400);

      let ogsGameId = body.ogsGameId ? Number(body.ogsGameId) : null;
      let sgfText = typeof body.sgf === 'string' ? body.sgf.trim() : '';
      if (!sgfText && ogsGameId) {
        if (!Number.isSafeInteger(ogsGameId) || ogsGameId <= 0) return json({error:'Invalid OGS game ID.'}, 400);
        try {
          const res = await fetchOgs(`/api/v1/games/${ogsGameId}/sgf`, session?.access, 'application/x-go-sgf, text/plain');
          sgfText = await res.text();
          if (!sgfText.trim().startsWith('(')) return json({error:'OGS did not return a valid SGF.'}, 502);
        } catch(error) {
          if (error instanceof OgsHttpError && error.status === 429) return json({error:'OGS rate limit reached.'}, 429);
          if (error instanceof OgsHttpError && (error.status === 403 || error.status === 404)) return json({error:'Game SGF is private or unavailable.'}, error.status);
          return json({error:'Could not download game SGF from OGS.'}, 502);
        }
      }
      if (!sgfText || sgfText.length > 200_000 || !sgfText.startsWith('(')) {
        return json({error:'Provide a valid OGS game ID or SGF.'}, 400);
      }

      const game = parseSgfGame(sgfText);
      if (![9, 13, 19].includes(game.size) || game.moves.length < 4) {
        return json({error:'Game must be 9×9, 13×13, or 19×19 with at least 4 moves.'}, 400);
      }

      const requestedPlayer = String(body.playerName || session?.user?.username || '').trim();
      let targetColor = null;
      if (body.targetColor === 'B' || body.targetColor === 1) targetColor = 1;
      else if (body.targetColor === 'W' || body.targetColor === 2) targetColor = 2;
      else if (requestedPlayer) {
        if (game.black.toLowerCase() === requestedPlayer.toLowerCase()) targetColor = 1;
        else if (game.white.toLowerCase() === requestedPlayer.toLowerCase()) targetColor = 2;
      }

      const maxMoments = Math.max(1, Math.min(6, Number(body.maxMoments) || 5));
      try {
        const kg = await callKataGo(env, '/analyze', {
          rules: game.rules,
          komi: game.komi,
          size: game.size,
          initialStones: game.initialStones,
          moves: game.moves.map(m => [m.colorStr, m.gtp]),
          targetColor: targetColor === 1 ? 'B' : targetColor === 2 ? 'W' : null,
          sweepVisits: 30,
          deepVisits: 250,
          maxMoments,
          minLoss: 2.5,
        });

        const sweepByTurn = new Map();
        for (const r of Array.isArray(kg.sweep) ? kg.sweep : []) {
          sweepByTurn.set(r.turnNumber, {
            turnNumber: r.turnNumber,
            scoreLead: r.rootInfo?.scoreLead ?? 0,
            winrate: r.rootInfo?.winrate ?? 0.5,
            topMove: r.moveInfos?.[0]?.move || '',
          });
        }
        const phases = summarizeGamePhases(sweepByTurn, game, targetColor);
        const moments = (Array.isArray(kg.momentsRaw) ? kg.momentsRaw : []).map(mr =>
          buildMomentFactSheet({
            game,
            moveNum: mr.moveNum,
            beforeAnalysis: mr.beforeAnalysis,
            playedAnalysis: mr.playedAnalysis,
            bestAnalysis: mr.bestAnalysis,
          })
        );

        const report = {
          ogsGameId,
          ogsUrl: ogsGameId ? `${OGS}/game/${ogsGameId}` : null,
          sgf: sgfText,
          game: {
            black: game.black,
            blackRank: game.blackRank,
            white: game.white,
            whiteRank: game.whiteRank,
            size: game.size,
            komi: game.komi,
            rules: game.rules,
            result: game.result,
            date: game.date,
            totalMoves: game.moves.length,
          },
          targetPlayer: targetColor === 1 ? game.black : targetColor === 2 ? game.white : 'Both',
          targetColor: targetColor === 1 ? 'Black' : targetColor === 2 ? 'White' : 'Both',
          phases,
          josekiAlerts: [],
          moments,
          coaching: null,
          poweredBy: { katagoModel: kg.model || 'b18c384nbt', llmModel: null },
        };

        if (env.GEMINI_API_KEY && moments.length) {
          try {
            const llmModel = env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
            const llmRes = await callGeminiJson({
              apiKey: env.GEMINI_API_KEY,
              model: llmModel,
              prompt: buildReviewPrompt(report),
              thinkingLevel: 'medium',
            });
            if (llmRes && typeof llmRes === 'object') {
              report.coaching = {
                headline: String(llmRes.headline || '').slice(0, 200),
                unifyingLesson: String(llmRes.unifyingLesson || '').slice(0, 800),
              };
              const byMove = new Map(
                (Array.isArray(llmRes.moments) ? llmRes.moments : []).map(cm => [Number(cm.moveNum), cm])
              );
              for (const m of report.moments) {
                const cm = byMove.get(m.moveNum);
                if (cm) {
                  m.coaching = {
                    title: String(cm.title || '').slice(0, 140),
                    whatHappened: String(cm.whatHappened || '').slice(0, 600),
                    wiserWhy: String(cm.wiserWhy || '').slice(0, 600),
                    takeaway: String(cm.takeaway || '').slice(0, 300),
                  };
                }
              }
              report.poweredBy.llmModel = llmModel;
            }
          } catch(err) {
            report.poweredBy.llmError = String(err?.message || 'Gemini request failed').slice(0, 240);
          }
        }

        return json(report);
      } catch(error) {
        return json({error: error?.message || 'Could not complete KataGo game review.'}, 502);
      }
    }

    if(path==='/api/review/whatif' && request.method==='POST') {
      if(!normalizeKataGoUrl(env.KATAGO_API_URL)) {
        return json({
          error: 'KataGo GPU endpoint is not configured yet. Deploy modal/katago_service.py and set KATAGO_API_URL on your Worker.',
          code: 'KATAGO_NOT_CONFIGURED',
        }, 503);
      }
      const body = await request.json().catch(() => null);
      const sgfText = typeof body?.sgf === 'string' ? body.sgf.trim() : '';
      const moveNum = Number(body?.moveNum);
      const rawVar = Array.isArray(body?.variationMoves) ? body.variationMoves : [];
      const userQuestion = typeof body?.question === 'string' ? body.question.trim().slice(0, 240) : '';
      if (!sgfText || !sgfText.startsWith('(') || sgfText.length > 200_000) {
        return json({error:'Valid game SGF is required.'}, 400);
      }
      const game = parseSgfGame(sgfText);
      if (!Number.isInteger(moveNum) || moveNum < 1 || moveNum > game.moves.length) {
        return json({error:'Invalid move number for variation.'}, 400);
      }
      const cleanVar = rawVar
        .map(s => String(s || '').trim())
        .filter(s => /^(pass|[A-HJ-T](?:1[0-9]|[1-9]))$/i.test(s))
        .slice(0, 20);
      if (!cleanVar.length) return json({error:'Provide at least one valid variation move.'}, 400);

      const mv = game.moves[moveNum - 1];
      const prefixMoves = game.moves.slice(0, moveNum - 1).map(m => [m.colorStr, m.gtp]);
      let c = mv.color;
      const variationPairs = cleanVar.map(gtp => {
        const pair = [c === 2 ? 'W' : 'B', gtp.toLowerCase() === 'pass' ? 'pass' : gtp.toUpperCase()];
        c = 3 - c;
        return pair;
      });

      try {
        const kg = await callKataGo(env, '/whatif', {
          rules: game.rules,
          komi: game.komi,
          size: game.size,
          initialStones: game.initialStones,
          prefixMoves,
          variationMoves: variationPairs,
          visits: 220,
        }, 60_000);

        const sign = mv.color === 2 ? -1 : 1;
        const scoreBefore = Number(((kg.baseAnalysis?.rootInfo?.scoreLead ?? 0) * sign).toFixed(1));
        const scoreAfterHypothesis = Number(((kg.varAnalysis?.rootInfo?.scoreLead ?? 0) * sign).toFixed(1));
        const scoreDiffFromBest = Number((scoreAfterHypothesis - scoreBefore).toFixed(1));
        const bestMove = kg.baseAnalysis?.moveInfos?.[0]?.move || '';
        const bestPv = (kg.baseAnalysis?.moveInfos?.[0]?.pv || []).slice(0, 6);
        const continuationPv = (kg.varAnalysis?.moveInfos?.[0]?.pv || []).slice(0, 6);

        const boardBefore = buildBoardAtMove(game, moveNum - 1);
        const sim = simulatePv(boardBefore, [...cleanVar, ...continuationPv.slice(0, 4)], mv.color, { maxPlies: cleanVar.length + 4 });
        const ownershipImpact = analyzeOwnershipDelta(boardBefore, kg.baseAnalysis?.ownership, kg.varAnalysis?.ownership, mv.color);

        let verdict = '';
        let explanation = '';
        let llmUsed = null;
        let llmError = null;
        const llmArgs = {
          game,
          moveNum,
          mover: mv.color === 2 ? 'White' : 'Black',
          hypothesisMoves: cleanVar,
          scoreBefore,
          scoreAfterHypothesis,
          scoreDiffFromBest,
          bestMove,
          bestPv,
          continuationPv,
          captures: sim.totalCaptures,
          ownershipImpact,
          userQuestion,
        };

        if (env.GEMINI_API_KEY) {
          try {
            const llmModel = env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
            const llmRes = await callGeminiJson({
              apiKey: env.GEMINI_API_KEY,
              model: llmModel,
              prompt: buildWhatIfPrompt(llmArgs),
            });
            if (llmRes?.explanation) {
              verdict = String(llmRes.verdict || '').slice(0, 60);
              explanation = String(llmRes.explanation || '').slice(0, 800);
              llmUsed = llmModel;
            }
          } catch(err) {
            llmError = String(err?.message || 'Gemini request failed').slice(0, 240);
          }
        }
        if (!explanation) {
          const fb = deterministicWhatIfFallback(llmArgs);
          verdict = fb.verdict;
          explanation = fb.explanation;
        }

        return json({
          ok: true,
          moveNum,
          mover: mv.color === 2 ? 'White' : 'Black',
          hypothesisMoves: cleanVar,
          scoreBefore,
          scoreAfterHypothesis,
          scoreDiffFromBest,
          bestMove,
          bestPv,
          continuationPv,
          captures: sim.totalCaptures,
          ownershipImpact: ownershipImpact.map(({ cells, ...rest }) => rest),
          verdict,
          explanation,
          llmUsed,
          llmError,
        });
      } catch(error) {
        return json({error: error?.message || 'Could not evaluate this variation right now.'}, 502);
      }
    }

    if(!session) return json({error:'Reconnect your OGS account to continue.'},401);

    if(path==='/api/calls') {
      if(!env.FRIEND_CALLS) return json({error:'Friend calls are not configured on this deployment.'},503);
      const body=await request.json().catch(()=>null);
      if(!body||typeof body.action!=='string') return json({error:'Invalid call request.'},400);
      const stub=env.FRIEND_CALLS.get(env.FRIEND_CALLS.idFromName('global'));
      try {
        if(body.action==='invite') {
          const friendId=Number(body.friendId);
          const mode=body.mode;
          if(!Number.isSafeInteger(friendId)||friendId<=0||friendId===session.user.id||!['audio','video'].includes(mode)) {
            return json({error:'Choose a valid friend and call mode.'},400);
          }
          const friends=await listFriends(session.access);
          const friend=friends.find(f=>f.id===friendId);
          if(!friend) return json({error:'You can only call players on your OGS friends list.'},403);
          return await stub.fetch('https://friend-calls/internal',{
            method:'POST',
            headers:{'content-type':'application/json'},
            body:JSON.stringify({action:'invite',caller:session.user,callee:{id:friend.id,username:friend.username},mode})
          });
        }
        return await stub.fetch('https://friend-calls/internal',{
          method:'POST',
          headers:{'content-type':'application/json'},
          body:JSON.stringify({...body,user:session.user})
        });
      } catch { return json({error:'Could not reach the call service right now.'},502); }
    }

    if(path==='/api/ogs/challenge') {
      const body=await request.json().catch(()=>null);
      const friendId=Number(body?.friendId), size=Number(body?.size);
      if(!Number.isSafeInteger(friendId)||friendId<=0||friendId===session.user.id||![9,13,19].includes(size)) {
        return json({error:'Choose a valid friend and board size.'},400);
      }
      try {
        const result=await postOgs(`/api/v1/players/${friendId}/challenge`,session.access,{
          game:{
            name:'GoTogether correspondence',
            rules:'japanese',
            ranked:false,
            width:size,
            height:size,
            handicap:0,
            komi_auto:'automatic',
            disable_analysis:false,
            time_control:'fischer',
            time_control_parameters:{
              system:'fischer',
              speed:'correspondence',
              time_control:'fischer',
              initial_time:259200,
              time_increment:86400,
              max_time:604800,
              pause_on_weekends:false
            }
          },
          initialized:false,
          challenger_color:'automatic'
        });
        return json({ok:true,challenge:result?.challenge ?? null,game:result?.game ?? null});
      } catch(error) {
        if(error instanceof OgsHttpError && error.status===403) return json({error:'OGS refused the challenge. Check your friend’s challenge settings.'},403);
        return json({error:'OGS did not accept the challenge. Try sending it on OGS.'},502);
      }
    }

    try {
      if(path==='/api/ogs/friends') {
        const friends=await listFriends(session.access);
        return json({friends});
      }
      if(path==='/api/ogs/socket') {
        const data=await getOgs('/api/v1/ui/config',session.access);
        if(typeof data.user_jwt!=='string'||!data.user_jwt) throw new Error('Missing socket token');
        return json({jwt:data.user_jwt});
      }
      const data=await getOgs('/api/v1/ui/overview',session.access);
      if(!Array.isArray(data.active_games)) throw new Error('Missing active games');
      const uid=Number(session.user.id);
      const games=data.active_games.flatMap(game=>{
        const id=Number(game.id ?? game.game_id);
        if(!Number.isSafeInteger(id)||id<=0) return [];
        const entry={id,name:String(game.name||game.game_name||`Game #${id}`).slice(0,160)};
        const j=game.json&&typeof game.json==='object'?game.json:null;
        const w=Number(game.width ?? j?.width);
        const h=Number(game.height ?? j?.height);
        if(Number.isInteger(w)&&w>0) entry.width=w;
        if(Number.isInteger(h)&&h>0) entry.height=h;
        const bSrc=game.black ?? j?.players?.black ?? game.players?.black;
        const wSrc=game.white ?? j?.players?.white ?? game.players?.white;
        const packPlayer=p=>p&&typeof p==='object'&&(p.username||p.name||p.id)?{
          ...(Number.isSafeInteger(Number(p.id))?{id:Number(p.id)}:{}),
          ...(typeof (p.username||p.name)==='string'?{username:String(p.username||p.name).slice(0,64)}:{}),
          ...(Number.isFinite(Number(p.ranking ?? p.rank))?{ranking:Number(p.ranking ?? p.rank)}:{})
        }:null;
        const black=packPlayer(bSrc), white=packPlayer(wSrc);
        if(black) entry.black=black;
        if(white) entry.white=white;
        if(black?.id===uid) entry.yourColor='B';
        else if(white?.id===uid) entry.yourColor='W';
        const turnPlayer=Number(j?.clock?.current_player ?? game.player_to_move ?? game.current_player);
        if(Number.isSafeInteger(turnPlayer)&&turnPlayer>0) entry.isYourTurn=turnPlayer===uid;
        const speedStr=String(j?.time_control?.speed ?? game.speed ?? '').toLowerCase();
        const tpm=Number(game.time_per_move ?? j?.time_control?.per_move ?? j?.time_control?.time_increment ?? 0);
        if(speedStr==='correspondence'||tpm>=3600) { entry.correspondence=true; entry.speed='correspondence'; }
        else if(speedStr==='blitz'||speedStr==='live'||speedStr==='rapid') { entry.correspondence=false; entry.speed=speedStr; }
        else if(game.time_per_move!==undefined||j?.time_control) { entry.correspondence=false; entry.speed='live'; }
        const phase=game.phase ?? j?.phase;
        if(typeof phase==='string'&&phase) entry.phase=phase.slice(0,32);
        const moveCount=Array.isArray(j?.moves)?j.moves.length:(Number.isInteger(Number(game.move_number))?Number(game.move_number):null);
        if(moveCount!==null) entry.moveCount=moveCount;
        if(typeof (game.ranked ?? j?.ranked)==='boolean') entry.ranked=Boolean(game.ranked ?? j?.ranked);
        return [entry];
      });
      games.sort((a,b)=>Number(Boolean(b.isYourTurn))-Number(Boolean(a.isYourTurn))||Number(Boolean(b.correspondence))-Number(Boolean(a.correspondence))||a.id-b.id);
      return json({games});
    } catch { return json({error:'OGS did not return the requested data. Try reconnecting or open the game on OGS.'},502); }
  }
};
