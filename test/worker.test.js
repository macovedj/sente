import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { FriendCalls } from '../worker.js';

const host='https://gotogether.example';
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
  const sealed=callback.headers.getSetCookie().find(c=>c.startsWith('gotogether_session='));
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

test('OGS friends, correspondence challenge, and FriendCalls signaling lifecycle',async t=>{
  const doStore=new Map();
  const callsDo=new FriendCalls({storage:{get:k=>doStore.get(k),put:(k,v)=>doStore.set(k,v)}});
  const callsBinding={idFromName:n=>n,get:()=>({fetch:(input,init)=>callsDo.fetch(new Request(input,init))})};
  const fullEnv={...env,FRIEND_CALLS:callsBinding};

  let meId=99, meName='alice';
  let challengedPayload=null;
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    const u=new URL(url);
    if(u.pathname==='/oauth2/token/') return Response.json({access_token:`token-${meId}`,expires_in:1200});
    if(u.pathname==='/api/v1/me') return Response.json({id:meId,username:meName});
    if(u.pathname==='/api/v1/me/friends') {
      return Response.json({results:[{id:200,username:'bob',ranking:22.4,ratings:{overall:{rating:1380,deviation:60}}}]});
    }
    if(u.pathname==='/api/v1/players/200/challenge') {
      assert.equal(init.method,'POST');
      challengedPayload=JSON.parse(init.body);
      return Response.json({challenge:777});
    }
    throw new Error(`Unexpected upstream URL: ${url}`);
  });

  async function signIn(id,name) {
    meId=id; meName=name;
    const login=await worker.fetch(request('/api/ogs/login'),fullEnv);
    const state=new URL(login.headers.get('location')).searchParams.get('state');
    const nonce=login.headers.getSetCookie()[0].split(';')[0];
    const cb=await worker.fetch(request(`/api/ogs/callback?code=abc&state=${state}`,{headers:{cookie:nonce}}),fullEnv);
    return cb.headers.getSetCookie().find(c=>c.startsWith('gotogether_session=')).split(';')[0];
  }

  const aliceCookie=await signIn(99,'alice');
  const bobCookie=await signIn(200,'bob');

  // Friends list
  const fr=await worker.fetch(request('/api/ogs/friends',{headers:{cookie:aliceCookie}}),fullEnv);
  assert.equal(fr.status,200);
  const frData=await fr.json();
  assert.equal(frData.friends.length,1);
  assert.equal(frData.friends[0].username,'bob');

  // Correspondence challenge
  const ch=await worker.fetch(request('/api/ogs/challenge',{method:'POST',headers:{origin:host,cookie:aliceCookie,'content-type':'application/json'},body:JSON.stringify({friendId:200,size:19})}),fullEnv);
  assert.equal(ch.status,200);
  assert.equal(challengedPayload.game.width,19);
  assert.equal(challengedPayload.game.ranked,false);
  assert.equal(challengedPayload.game.time_control_parameters.initial_time,259200);

  // FriendCalls signaling: invite -> offer -> bob polls -> answer -> alice polls -> end
  const callPost=(cookie,body)=>worker.fetch(request('/api/calls',{method:'POST',headers:{origin:host,cookie,'content-type':'application/json'},body:JSON.stringify(body)}),fullEnv);

  // Wrong origin rejected
  assert.equal((await worker.fetch(request('/api/calls',{method:'POST',headers:{origin:'https://evil.example',cookie:aliceCookie,'content-type':'application/json'},body:JSON.stringify({action:'poll'})}),fullEnv)).status,403);
  // Non-friend rejected
  assert.equal((await callPost(aliceCookie,{action:'invite',friendId:999,mode:'audio'})).status,403);

  const inv=await (await callPost(aliceCookie,{action:'invite',friendId:200,mode:'audio'})).json();
  assert.equal(inv.call.state,'ringing');
  assert.equal(inv.call.callee.username,'bob');

  const off=await (await callPost(aliceCookie,{action:'offer',id:inv.call.id,sdp:'v=0-offer'})).json();
  assert.equal(off.call.offer,'v=0-offer');

  const bobPoll=await (await callPost(bobCookie,{action:'poll'})).json();
  assert.equal(bobPoll.call.id,inv.call.id);
  assert.equal(bobPoll.call.offer,'v=0-offer');

  const ans=await (await callPost(bobCookie,{action:'answer',id:inv.call.id,sdp:'v=0-answer'})).json();
  assert.equal(ans.call.state,'active');
  assert.equal(ans.call.answer,'v=0-answer');

  const alicePoll=await (await callPost(aliceCookie,{action:'poll'})).json();
  assert.equal(alicePoll.call.answer,'v=0-answer');

  await callPost(aliceCookie,{action:'end',id:inv.call.id});
  const afterEnd=await (await callPost(bobCookie,{action:'poll'})).json();
  assert.equal(afterEnd.call,null);
});

test('public OGS joseki proxy validates IDs and normalizes OJE position payload',async t=>{
  t.mock.method(globalThis,'fetch',async (url)=>{
    const u=new URL(url);
    assert.equal(u.origin,'https://online-go.com');
    if(u.pathname==='/oje/position'&&u.searchParams.get('id')==='15422') {
      return Response.json({
        node_id:'15422',
        placement:'Q16',
        play:'.root.Q16',
        category:'IDEAL',
        variation_label:'1',
        description:'## 4-4 Point',
        marks:'[{"label":"A","position":"O17"}]',
        parent:{node_id:'15081',placement:'root',category:'IDEAL'},
        joseki_source:{description:'Opening Theory',url:'https://senseis.xmp.net/?OpeningTheoryMadeEasy'},
        tags:[{name:'AI'}],
        child_count:9825,
        see_also:[22997],
        next_moves:[{node_id:'15467',placement:'R14',category:'IDEAL',variation_label:'1'}]
      });
    }
    throw new Error(`Unexpected upstream URL: ${url}`);
  });

  assert.equal((await worker.fetch(request('/api/ogs/joseki?id=bad!'),{})).status,400);
  const res=await worker.fetch(request('/api/ogs/joseki?id=15422'),{});
  assert.equal(res.status,200);
  assert.match(res.headers.get('cache-control')||'',/max-age=3600/);
  const data=await res.json();
  assert.equal(data.node_id,'15422');
  assert.equal(data.placement,'Q16');
  assert.deepEqual(data.marks,[{label:'A',position:'O17'}]);
  assert.deepEqual(data.tags,['AI']);
  assert.equal(data.next_moves.length,1);
  assert.equal(data.next_moves[0].placement,'R14');
});

test('review status, live POST /api/review, and POST /api/review/whatif integrate KataGo + Gemini cleanly',async t=>{
  // 1) Unconfigured status & graceful 503
  const uncfg=await (await worker.fetch(request('/api/review/status'),{})).json();
  assert.equal(uncfg.katagoConfigured,false);
  assert.equal(uncfg.llmConfigured,false);

  const uncfgPost=await worker.fetch(new Request('https://sente.example/api/review',{
    method:'POST',
    headers:{'content-type':'application/json',Origin:'https://sente.example'},
    body:JSON.stringify({ogsGameId:93832994})
  }),{});
  assert.equal(uncfgPost.status,503);

  // 2) Full mocked Modal KataGo + Gemini API pipeline
  const sgf='(;GM[1]FF[4]SZ[19]KM[6.5]PB[djmacovei]PW[kesav]BR[7k]WR[7k]RE[W+R];B[pd];W[dd];B[pp];W[dp];B[qf];W[nc];B[rd])';
  const own=new Array(361).fill(0);
  const env={
    KATAGO_API_URL:'https://example--gotogether-katago.modal.run',
    KATAGO_API_TOKEN:'secret-katago-token',
    GEMINI_API_KEY:'secret-gemini-key',
    GEMINI_MODEL:'gemini-3.5-flash-lite',
  };

  t.mock.method(globalThis,'fetch',async (url,init)=>{
    const u=new URL(url);
    if(u.origin==='https://online-go.com'&&u.pathname==='/api/v1/games/93832994/sgf') {
      return new Response(sgf,{status:200,headers:{'content-type':'text/plain'}});
    }
    if(u.origin==='https://example--gotogether-katago.modal.run'&&u.pathname==='/analyze') {
      assert.equal(init.headers.authorization,'Bearer secret-katago-token');
      return Response.json({
        model:'kata1-b18c384nbt',
        sweep:[
          {turnNumber:0,rootInfo:{scoreLead:0,winrate:0.5},moveInfos:[{move:'Q16'}]},
          {turnNumber:6,rootInfo:{scoreLead:0.4,winrate:0.52},moveInfos:[{move:'D6'}]},
          {turnNumber:7,rootInfo:{scoreLead:-5.2,winrate:0.31},moveInfos:[{move:'D6'}]},
        ],
        momentsRaw:[{
          moveNum:7,
          beforeAnalysis:{rootInfo:{scoreLead:0.4,winrate:0.52},moveInfos:[{move:'D6',scoreLead:0.4,pv:['D6','F3']}],ownership:own},
          playedAnalysis:{rootInfo:{scoreLead:-5.2,winrate:0.31},moveInfos:[{move:'D6',scoreLead:-5.2,pv:['D6','C6']}],ownership:own},
          bestAnalysis:{rootInfo:{scoreLead:0.4,winrate:0.52},ownership:own},
        }],
      });
    }
    if(u.origin==='https://example--gotogether-katago.modal.run'&&u.pathname==='/whatif') {
      assert.equal(init.headers.authorization,'Bearer secret-katago-token');
      return Response.json({
        model:'kata1-b18c384nbt',
        baseAnalysis:{rootInfo:{scoreLead:0.4,winrate:0.52},moveInfos:[{move:'D6',scoreLead:0.4,pv:['D6','F3']}],ownership:own},
        varAnalysis:{rootInfo:{scoreLead:-3.8,winrate:0.36},moveInfos:[{move:'D6',scoreLead:-3.8,pv:['D6','C6']}],ownership:own},
      });
    }
    if(u.origin==='https://generativelanguage.googleapis.com') {
      assert.equal(init.headers['x-goog-api-key'],'secret-gemini-key');
      const bodyObj=JSON.parse(init.body);
      const txt=bodyObj.contents[0].parts[0].text;
      if(txt.includes('VARIATION FACT SHEET JSON')) {
        return Response.json({
          candidates:[{content:{parts:[{text:JSON.stringify({verdict:'Refuted',explanation:'White immediately takes the big point at D6.'})}]}}]
        });
      }
      return Response.json({
        candidates:[{content:{parts:[{text:JSON.stringify({
          headline:'Watch the Big Open Corner',
          unifyingLesson:'Prioritize big points over slow local responses.',
          moments:[{moveNum:7,title:'Tenuki to D6',whatHappened:'S16 was slow.',wiserWhy:'D6 approaches the big corner.',takeaway:'Check whole-board big points first.'}]
        })}]}}]
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  const cfgStatus=await (await worker.fetch(request('/api/review/status'),env)).json();
  assert.equal(cfgStatus.katagoConfigured,true);
  assert.equal(cfgStatus.llmConfigured,true);

  const revRes=await worker.fetch(new Request('https://sente.example/api/review',{
    method:'POST',
    headers:{'content-type':'application/json',Origin:'https://sente.example'},
    body:JSON.stringify({ogsGameId:93832994,playerName:'djmacovei'})
  }),env);
  assert.equal(revRes.status,200);
  const revData=await revRes.json();
  assert.equal(revData.moments.length,1);
  assert.equal(revData.coaching.headline,'Watch the Big Open Corner');
  assert.equal(revData.moments[0].coaching.title,'Tenuki to D6');
  assert.equal(revData.poweredBy.llmModel,'gemini-3.5-flash-lite');

  const wiRes=await worker.fetch(new Request('https://sente.example/api/review/whatif',{
    method:'POST',
    headers:{'content-type':'application/json',Origin:'https://sente.example'},
    body:JSON.stringify({sgf,moveNum:7,variationMoves:['R15'],question:'Does R15 work?'})
  }),env);
  assert.equal(wiRes.status,200);
  const wiData=await wiRes.json();
  assert.equal(wiData.verdict,'Refuted');
  assert.equal(wiData.scoreDiffFromBest,-4.2);
  assert.deepEqual(wiData.continuationPv,['D6','C6']);
});

test('active games endpoint enriches live and correspondence metadata and prioritizes your turn',async t=>{
  t.mock.method(globalThis,'fetch',async (url)=>{
    switch(new URL(url).pathname) {
      case '/oauth2/token/':
        return Response.json({access_token:'test-access-token',expires_in:1200});
      case '/api/v1/me':
        return Response.json({id:99,username:'go-player'});
      case '/api/v1/ui/overview':
        return Response.json({
          active_games:[
            {
              id:100,
              name:'Waiting Live Match',
              width:19,
              height:19,
              ranked:true,
              phase:'play',
              time_per_move:30,
              player_to_move:200,
              black:{id:99,username:'go-player',ranking:22.4},
              white:{id:200,username:'rival',ranking:23.1},
              move_number:45
            },
            {
              id:101,
              name:'Daily Correspondence',
              json:{
                width:19,
                height:19,
                ranked:false,
                phase:'play',
                time_control:{speed:'correspondence',per_move:86400},
                clock:{current_player:99},
                players:{
                  black:{id:300,username:'friend',ranking:20.0},
                  white:{id:99,username:'go-player',ranking:22.4}
                },
                moves:[[3,3],[15,15],[3,15]]
              }
            },
            {
              id:102,
              name:'Waiting Correspondence',
              width:13,
              height:13,
              time_per_move:86400,
              player_to_move:400,
              black:{id:400,username:'other'},
              white:{id:99,username:'go-player'}
            }
          ]
        });
      default:
        throw new Error(`Unexpected URL: ${url}`);
    }
  });
  const login=await worker.fetch(request('/api/ogs/login'),env);
  const state=new URL(login.headers.get('location')).searchParams.get('state');
  const nonce=login.headers.getSetCookie()[0].split(';')[0];
  const cb=await worker.fetch(request(`/api/ogs/callback?code=abc&state=${state}`,{headers:{cookie:nonce}}),env);
  const cookie=cb.headers.getSetCookie().find(c=>c.startsWith('gotogether_session=')).split(';')[0];
  const res=await worker.fetch(request('/api/ogs/games',{headers:{cookie}}),env);
  assert.equal(res.status,200);
  const {games}=await res.json();
  assert.equal(games.length,3);
  // 101 is your turn + correspondence -> sorted first
  assert.equal(games[0].id,101);
  assert.equal(games[0].isYourTurn,true);
  assert.equal(games[0].correspondence,true);
  assert.equal(games[0].speed,'correspondence');
  assert.equal(games[0].yourColor,'W');
  assert.equal(games[0].moveCount,3);
  assert.equal(games[0].ranked,false);
  // 102 is waiting + correspondence -> sorted ahead of waiting live
  assert.equal(games[1].id,102);
  assert.equal(games[1].isYourTurn,false);
  assert.equal(games[1].correspondence,true);
  assert.equal(games[1].width,13);
  // 100 is waiting + live
  assert.equal(games[2].id,100);
  assert.equal(games[2].isYourTurn,false);
  assert.equal(games[2].correspondence,false);
  assert.equal(games[2].yourColor,'B');
  assert.equal(games[2].moveCount,45);
  assert.equal(games[2].ranked,true);
});
