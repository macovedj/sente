import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';

const host='https://sente.example';
const request=(path,options)=>new Request(host+path,options);
const env={OGS_CLIENT_ID:'test-id',OGS_CLIENT_SECRET:'test-secret',SESSION_SECRET:'test-session-key-at-least-32-characters'};

test('unconfigured site still reports a guest session',async()=>{
  const res=await worker.fetch(request('/api/session'),{});
  assert.deepEqual(await res.json(),{configured:false,user:null});
  assert.equal((await worker.fetch(request('/api/ogs/games'),{})).status,401);
});

test('OAuth state, token exchange, encrypted session, OGS data and logout',async t=>{
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    switch(new URL(url).pathname) {
      case '/oauth2/token/':
        assert.equal(init.redirect,'manual');
        assert.equal(init.headers['content-type'],'application/x-www-form-urlencoded');
        assert.equal(new URLSearchParams(init.body).get('redirect_uri'),`${host}/api/ogs/callback`);
        assert.equal(new URLSearchParams(init.body).get('code'),'abc');
        return Response.json({access_token:'test-access-token',expires_in:1200});
      case '/api/v1/me':
        assert.equal(init.headers.authorization,'Bearer test-access-token');
        return Response.json({id:99,username:'go-player'});
      case '/api/v1/ui/overview': return Response.redirect('https://online-go.com/api/v1/ui/overview/',301);
      case '/api/v1/ui/overview/': return Response.json({active_games:[{id:42,name:'Test game'}]});
      case '/api/v1/ui/config': return Response.json({user_jwt:'test-session-jwt', unrelated:'do not send'});
      default: throw new Error('Unexpected upstream request');
    }
  });
  const login=await worker.fetch(request('/api/ogs/login'),env);
  assert.equal(login.status,303);
  const location=new URL(login.headers.get('location'));
  assert.equal(location.origin,'https://online-go.com');
  const state=location.searchParams.get('state');
  const nonce=login.headers.getSetCookie()[0].split(';')[0];
  const bad=await worker.fetch(request('/api/ogs/callback?code=abc&state=wrong',{headers:{cookie:nonce}}),env);
  assert.equal(bad.headers.get('location'),'/?ogs=state-mismatch');
  assert.equal(globalThis.fetch.mock.callCount(),0);
  const callback=await worker.fetch(request(`/api/ogs/callback?code=abc&state=${state}`,{headers:{cookie:nonce}}),env);
  assert.equal(callback.headers.get('location'),'/?ogs=connected');
  const sealed=callback.headers.getSetCookie().find(c=>c.startsWith('sente_session='));
  assert.match(sealed,/HttpOnly; SameSite=Lax; Secure/);
  assert.ok(!sealed.includes('test-access-token'));
  const cookie=sealed.split(';')[0];
  const call=path=>worker.fetch(request(path,{headers:{cookie}}),env);
  assert.deepEqual(await (await call('/api/session')).json(),{configured:true,user:{id:99,username:'go-player'}});
  assert.deepEqual(await (await call('/api/ogs/games')).json(),{games:[{id:42,name:'Test game'}]});
  assert.deepEqual(await (await call('/api/ogs/socket')).json(),{jwt:'test-session-jwt'});
  const logout=origin=>worker.fetch(request('/api/ogs/logout',{method:'POST',headers:{origin,cookie}}),env);
  assert.equal((await logout('https://other.example')).status,403);
  assert.match((await logout(host)).headers.get('set-cookie'),/Max-Age=0/);
});

test('OAuth failure identifies the failing stage without returning upstream details',async t=>{
  const login=await worker.fetch(request('/api/ogs/login'),env);
  const state=new URL(login.headers.get('location')).searchParams.get('state');
  const cookie=login.headers.getSetCookie()[0].split(';')[0];
  const callback=(query)=>worker.fetch(request(`/api/ogs/callback?state=${state}&${query}`,{headers:{cookie}}),env);
  let scenario='invalid_client';
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(new URL(url).origin,'https://online-go.com');
    if(new URL(url).pathname==='/api/v1/me') {
      if(scenario==='profile-redirect') return Response.redirect('https://example.com/private-details',307);
      return Response.json({error:'private details'},{status:403});
    }
    if(scenario==='network') throw new Error('private details');
    if(scenario==='redirect') return Response.redirect('https://example.com/private-details',307);
    if(scenario.startsWith('profile')) return Response.json({access_token:'opaque-token'});
    return Response.json({error:scenario,error_description:'private details'},{status:400});
  });
  assert.equal((await callback('error=access_denied')).headers.get('location'),'/?ogs=access-denied');
  assert.equal(globalThis.fetch.mock.callCount(),0);
  for(const [value,expected] of [['invalid_client','client-rejected'],['invalid_grant','grant-rejected'],['network','token-unreachable'],['redirect','token-redirected'],['profile','profile-forbidden'],['profile-redirect','profile-unavailable']]) {
    scenario=value;
    const result=await callback('code=abc');
    assert.equal(result.headers.get('location'),`/?ogs=${expected}`);
    assert.match(result.headers.get('set-cookie'),/Max-Age=0/);
    assert.equal(await result.text(),'');
  }
});

test('public OGS player, history, and SGF proxy endpoints validate inputs and filter games',async t=>{
  t.mock.method(globalThis,'fetch',async (url)=>{
    const u=new URL(url);
    assert.equal(u.origin,'https://online-go.com');
    if(u.pathname==='/api/v1/players/') {
      return Response.json({results:[{id:849403,username:'djmacovei',ranking:22.4,ratings:{overall:{rating:1383}}}]});
    }
    if(u.pathname==='/api/v1/players/849403/games/') {
      return Response.json({
        next:null,
        results:[
          {id:101,name:'Good Game',width:19,height:19,ranked:true,ended:'2026-12-20T00:00:00Z',outcome:'Resignation',black_lost:false,white_lost:true,players:{black:{id:849403,username:'djmacovei'},white:{id:2,username:'opp'}}},
          {id:102,name:'Cancelled',width:19,height:19,ranked:true,ended:'2026-12-19T00:00:00Z',outcome:'Cancellation',players:{black:{id:849403,username:'djmacovei'},white:{id:3,username:'opp2'}}},
          {id:103,name:'9x9 Game',width:9,height:9,ranked:true,ended:'2026-12-18T00:00:00Z',outcome:'Resignation',players:{black:{id:849403,username:'djmacovei'},white:{id:4,username:'opp3'}}}
        ]
      });
    }
    if(u.pathname==='/api/v1/games/101/sgf') {
      return new Response('(;GM[1]SZ[19];B[pd];W[dd])',{status:200,headers:{'content-type':'text/plain'}});
    }
    throw new Error(`Unexpected upstream URL: ${url}`);
  });

  assert.equal((await worker.fetch(request('/api/ogs/player'),{})).status,400);
  const pRes=await worker.fetch(request('/api/ogs/player?username=djmacovei'),{});
  assert.equal(pRes.status,200);
  assert.deepEqual(await pRes.json(),{id:849403,username:'djmacovei',ranking:22.4,rating:1383});

  assert.equal((await worker.fetch(request('/api/ogs/history'),{})).status,400);
  const hRes=await worker.fetch(request('/api/ogs/history?player_id=849403&limit=25'),{});
  assert.equal(hRes.status,200);
  const hData=await hRes.json();
  assert.equal(hData.player_id,849403);
  assert.equal(hData.games.length,1);
  assert.equal(hData.games[0].id,101);
  assert.equal(hData.games[0].player_color,'B');
  assert.equal(hData.games[0].won,true);

  assert.equal((await worker.fetch(request('/api/ogs/sgf?id=abc'),{})).status,400);
  const sRes=await worker.fetch(request('/api/ogs/sgf?id=101'),{});
  assert.equal(sRes.status,200);
  assert.equal(await sRes.text(),'(;GM[1]SZ[19];B[pd];W[dd])');
});
