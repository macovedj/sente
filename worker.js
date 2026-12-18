const OGS = 'https://online-go.com';
const SESSION = 'sente_session';
const STATE = 'sente_oauth';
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
async function getOgs(path,access) {
  const url=OGS+path;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),10000);
  const options={headers:{authorization:`Bearer ${access}`,accept:'application/json'},redirect:'manual',signal:controller.signal};
  try {
    let res=await fetch(url,options);
    const location=res.headers.get('location');
    // Only follow a canonical trailing slash on this exact OGS endpoint.
    if([301,302,303,307,308].includes(res.status)&&location&&new URL(location,url).href===`${url}/`) {
      res=await fetch(`${url}/`,options);
    }
    if(!res.ok) throw new OgsHttpError(res.status);
    return await res.json();
  } finally { clearTimeout(timeout); }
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

export default {
  async fetch(request,env) {
    const url=new URL(request.url);
    if(!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const configured=Boolean(env.OGS_CLIENT_ID&&env.OGS_CLIENT_SECRET&&env.SESSION_SECRET?.length>=32);
    const path=url.pathname;
    if(request.method!==(path==='/api/ogs/logout'?'POST':'GET')) return json({error:'Method not allowed'},405);
    if(path==='/api/ogs/logout') {
      if(request.headers.get('Origin')!==url.origin) return json({error:'Origin not allowed'},403);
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
    if(!['/api/session','/api/ogs/games','/api/ogs/socket'].includes(path)) return json({error:'Not found'},404);
    const session=configured?await unseal(getCookie(request,SESSION),env.SESSION_SECRET):null;
    if(path==='/api/session') return json({configured,user:session?.user||null});
    if(!session) return json({error:'Reconnect your OGS account to continue.'},401);
    try {
      if(path==='/api/ogs/socket') {
        const data=await getOgs('/api/v1/ui/config',session.access);
        if(typeof data.user_jwt!=='string'||!data.user_jwt) throw new Error('Missing socket token');
        return json({jwt:data.user_jwt});
      }
      const data=await getOgs('/api/v1/ui/overview',session.access);
      if(!Array.isArray(data.active_games)) throw new Error('Missing active games');
      return json({games:data.active_games.flatMap(game=>{const id=Number(game.id ?? game.game_id);return Number.isSafeInteger(id)&&id>0?[{id,name:String(game.name||game.game_name||`Game #${id}`).slice(0,160)}]:[];})});
    } catch { return json({error:'OGS did not return the requested data. Try reconnecting or open the game on OGS.'},502); }
  }
};
