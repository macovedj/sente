const iceServers=[{urls:'stun:stun.cloudflare.com:3478'}];

async function description(peer, method) {
  await peer.setLocalDescription(await peer[method]());
  if(peer.iceGatheringState!=='complete') await new Promise(resolve=>{
    const finish=()=>{clearTimeout(timer);peer.removeEventListener('icegatheringstatechange',changed);resolve();};
    const changed=()=>{if(peer.iceGatheringState==='complete') finish();};
    const timer=setTimeout(finish,12000);
    peer.addEventListener('icegatheringstatechange',changed);
    changed();
  });
  if(peer.signalingState==='closed'||!peer.localDescription?.sdp) throw new Error('The call ended.');
  return peer.localDescription.sdp;
}

export function friendCalls(panel, request, onIncoming=()=>{}) {
  const text=panel.querySelector('[data-call-status]');
  const title=panel.querySelector('h2');
  const localView=panel.querySelector('[data-call-local]');
  const remoteView=panel.querySelector('[data-call-remote]');
  const audio=panel.querySelector('[data-call-audio]');
  const accept=panel.querySelector('[data-call-action="accept"]');
  const end=panel.querySelector('[data-call-action="end"]');
  const mute=panel.querySelector('[data-call-action="mute"]');
  let user=null, call=null, peer=null, local=null, generation=0, timer, busy=false, polling=false, error='', online=false, failedPolls=0;
  const inbound=()=>call&&call.callee.id===user?.id;
  const post=(action, fields={})=>request('/api/calls',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,...fields}),signal:AbortSignal.timeout(12000),keepalive:action==='end'});
  const render=()=>{
    panel.hidden=!call&&!busy&&!error;
    const friend=inbound()?call?.caller:call?.callee;
    title.textContent=friend?`${call.mode==='video'?'Video':'Audio'} call with ${friend.username}`:'Friend call';
    text.textContent=error||(online?'Connected':busy?'Setting up your call…':inbound()&&!peer?'Incoming call':call?'Waiting for your friend…':'');
    accept.hidden=!inbound()||Boolean(local)||call.state!=='ringing';
    accept.disabled=busy||!call?.offer;
    accept.textContent=call?.mode==='video'?'Accept video call':'Accept audio call';
    end.textContent=inbound()&&!local?'Decline':call||busy?'Hang up':'Dismiss';
    const track=local?.getAudioTracks()[0];
    mute.hidden=!track;
    mute.textContent=track?.enabled?'Mute':'Unmute';
    localView.hidden=!local||call?.mode!=='video';
    remoteView.hidden=!remoteView.srcObject;
  };
  const release=()=>{
    generation++;
    if(peer) {peer.onconnectionstatechange=null;peer.close();peer=null;}
    local?.getTracks().forEach(track=>track.stop());
    local=null; localView.srcObject=null; remoteView.srcObject=null; audio.srcObject=null;
    call=null; busy=false; online=false;
  };
  const terminate=async (message='')=>{
    const id=call?.id;
    release(); error=message; render();
    if(id) {try{await post('end',{id});}catch{/* the server also expires calls */}}
  };
  async function media(mode) {
    if(!globalThis.RTCPeerConnection||!navigator.mediaDevices?.getUserMedia) throw new Error('Calls require camera/mic support and an HTTPS page.');
    try { return await navigator.mediaDevices.getUserMedia({audio:true,video:mode==='video'}); }
    catch { throw new Error('Could not use your microphone or camera. Check browser permissions.'); }
  }
  function connect() {
    const connection=new RTCPeerConnection({iceServers});
    local.getTracks().forEach(track=>connection.addTrack(track,local));
    connection.ontrack=event=>{
      const stream=event.streams[0]||new MediaStream([event.track]);
      if(call?.mode==='video') remoteView.srcObject=stream;
      else audio.srcObject=stream;
      render();
    };
    connection.onconnectionstatechange=()=>{
      if(peer!==connection) return;
      if(connection.connectionState==='failed') void terminate('Could not connect directly. Try another network.');
      online=connection.connectionState==='connected'; render();
    };
    return connection;
  }
  async function poll() {
    if(!user||busy||polling||(document.hidden&&!call)) return;
    const attempt=generation;
    polling=true;
    try {
      const result=await post('poll');
      if(attempt!==generation||busy) return;
      failedPolls=0;
      if(call&&result.call?.id!==call.id) {release();error='Call ended.';}
      else if(result.call) {
        // Only a deliberate accept click starts media. Don't resume calls from other tabs.
        if(!call&&(result.call.caller.id===user.id||result.call.state!=='ringing')) return;
        const isNew=!call;
        call=result.call;
        if(isNew&&inbound()&&call.state==='ringing') onIncoming();
        if(!inbound()&&peer&&call.answer&&!peer.currentRemoteDescription) await peer.setRemoteDescription({type:'answer',sdp:call.answer});
      }
      render();
    } catch {
      if(attempt!==generation) return;
      if(++failedPolls>=4 && call) {release();error='Lost contact with the call service.';render();}
    } finally {polling=false;}
  }
  async function start(friendId,mode) {
    if(!user||busy||call) {error='Finish the current call first.';render();return;}
    const attempt=++generation;
    busy=true;error='';render();
    try {
      const stream=await media(mode);
      if(attempt!==generation) {stream.getTracks().forEach(track=>track.stop());return;}
      local=stream; localView.srcObject=stream;
      const result=await post('invite',{friendId,mode});
      if(attempt!==generation) {if(result.call) void post('end',{id:result.call.id}).catch(()=>{});return;}
      call=result.call; peer=connect();render();
      const sdp=await description(peer,'createOffer');
      if(attempt!==generation) return;
      const offered=await post('offer',{id:call.id,sdp});
      if(attempt===generation) call=offered.call;
    } catch(e) { if(attempt===generation) await terminate(e.message||'Could not start the call.'); }
    finally { if(attempt===generation){busy=false;render();} }
  }
  async function answer() {
    if(!inbound()||!call.offer||busy||local) return;
    const attempt=++generation;
    busy=true;error='';render();
    try {
      const stream=await media(call.mode);
      if(attempt!==generation) {stream.getTracks().forEach(track=>track.stop());return;}
      local=stream;localView.srcObject=stream;
      peer=connect();
      await peer.setRemoteDescription({type:'offer',sdp:call.offer});
      const sdp=await description(peer,'createAnswer');
      if(attempt!==generation) return;
      const answered=await post('answer',{id:call.id,sdp});
      if(attempt===generation) call=answered.call;
    } catch(e) {if(attempt===generation) await terminate(e.message||'Could not accept the call.');}
    finally {if(attempt===generation){busy=false;render();}}
  }
  panel.addEventListener('click',e=>{
    switch(e.target.closest('button')?.dataset.callAction) {
      case 'accept':void answer();break;
      case 'end':void terminate();break;
      case 'mute':{const track=local?.getAudioTracks()[0];if(track)track.enabled=!track.enabled;render();break;}
    }
  });
  let ticking=false, suspended=false;
  window.addEventListener('pagehide',()=>{suspended=true; clearTimeout(timer); void terminate();});
  window.addEventListener('pageshow',()=>{suspended=false; void tick();});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden) void poll();});
  async function tick() {
    if(ticking||suspended||!user) return;
    clearTimeout(timer); ticking=true;
    try { await poll(); }
    finally { ticking=false; if(user&&!suspended) timer=setTimeout(tick,call?1500:5000); }
  }
  return {start,hangUp:terminate,setAccount(account){
    if(user?.id===account?.id) return;
    release();error='';user=account;clearTimeout(timer);render();
    if(user) void tick();
  }};
}
