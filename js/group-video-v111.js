/* Mathroom multi-student SFU call v111.
 * Explicit opt-in; loads LiveKit only after a real user's Join click.
 * Old one-to-one call remains enabled for individual lessons.
 */
(() => {
  'use strict';
  // This script may be deployed to the existing Mathroom domain, but the
  // group-video UI is invisible unless the link opts into the pilot.
  // Example for teacher: ?group_video_pilot=1
  // Example for a pupil: ?access=<personal-token>&group_video_pilot=1
  // This is a UI gate, NOT authorization: the server independently checks
  // the authorized pilot lesson IDs and student/teacher identity.
  if(new URLSearchParams(window.location.search).get('group_video_pilot')!=='1')return;
  const MR=window.MR;
  if(!MR?.sb)return;
  const {sb,S,esc}=MR;
  const SDK_URL="https://cdnjs.cloudflare.com/ajax/libs/livekit-client/2.26.2/livekit-client.umd.js";
  let sdkPromise=null,room=null,panel=null,connectedKey="",lastContextKey="",pending=false,joinEpoch=0;
  let micOn=false,camOn=false,collapsed=true,displayName="Вы";

  function ctx(){
    if(S.view==='lesson'&&S.activeLesson?.is_group&&S.user)
      return {lessonId:S.activeLesson.id,role:'teacher',key:`teacher:${S.activeLesson.id}`};
    if(S.access&&S.student?.id&&S.studentGroupLesson){
      const lessonId=S.studentLive?.lesson_id||S.studentPreLesson?.id;
      if(lessonId)return {lessonId,role:'student',key:`student:${lessonId}`};
    }
    return null;
  }
  async function loadSdk(){
    if(window.LivekitClient?.Room)return window.LivekitClient;
    if(sdkPromise)return sdkPromise;
    sdkPromise=new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src=SDK_URL;script.async=true;script.crossOrigin="anonymous";
      script.onload=()=>window.LivekitClient?.Room?resolve(window.LivekitClient):reject(new Error("Видео SDK не загрузился"));
      script.onerror=()=>reject(new Error("Не удалось загрузить видеомодуль"));
      document.head.appendChild(script);
    }).catch(e=>{sdkPromise=null;throw e});
    return sdkPromise;
  }
  function status(s,error=false){
    const target=panel?.querySelector('[data-group-video-status]');
    if(target){target.textContent=s;target.classList.toggle('error',error)}
  }
  function people(){
    if(!room)return [];
    return [room.localParticipant,...room.remoteParticipants.values()];
  }
  function clearAttached(){
    if(!panel)return;
    for(const video of panel.querySelectorAll('video,audio')){
      try{video.srcObject=null}catch{}
    }
  }
  function refreshTiles(){
    const host=panel?.querySelector('[data-group-video-grid]');
    if(!host)return;
    if(!room){
      host.innerHTML='<div class="mr-group-video-empty">Подключитесь, чтобы видеть участников видеозвонка.</div>';
      panel.querySelector('[data-group-video-count]').textContent='0/8';
      return;
    }
    const sdk=window.LivekitClient;
    const users=people();
    host.replaceChildren();
    for(const participant of users){
      const tile=document.createElement('section');
      tile.className='mr-group-video-tile';
      const video=document.createElement('video');
      video.autoplay=true;video.playsInline=true;video.muted=participant===room.localParticipant;
      const fallback=document.createElement('div');fallback.className='mr-group-video-avatar';
      fallback.textContent=participant===room.localParticipant?'Вы':String(participant.name||'У').slice(0,1).toUpperCase();
      const label=document.createElement('div');label.className='mr-group-video-person';
      label.textContent=participant===room.localParticipant?`Вы · ${displayName}`:participant.name||'Участник';
      let videoAttached=false;
      for(const pub of participant.trackPublications.values()){
        if(!pub.track||pub.isMuted)continue;
        if(pub.kind===sdk.Track.Kind.Video&&!videoAttached){
          try{pub.track.attach(video);videoAttached=true}catch(e){console.warn('[group video] video track',e)}
        }
        if(pub.kind===sdk.Track.Kind.Audio&&participant!==room.localParticipant){
          const audio=document.createElement('audio');
          audio.autoplay=true;audio.playsInline=true;
          try{pub.track.attach(audio)}catch(e){console.warn('[group video] audio track',e)}
          tile.appendChild(audio);
        }
      }
      if(videoAttached){tile.appendChild(video)}
      else{tile.appendChild(fallback);tile.classList.add('no-video')}
      tile.appendChild(label);host.appendChild(tile);
    }
    panel.querySelector('[data-group-video-count]').textContent=`${users.length}/8`;
    panel.querySelector('[data-group-video-mic]').textContent=micOn?'Выключить микрофон':'Включить микрофон';
    panel.querySelector('[data-group-video-cam]').textContent=camOn?'Выключить камеру':'Включить камеру';
  }
  function makePanel(context){
    const target=document.createElement('section');
    target.className='mr-group-video-panel';
    target.dataset.groupLesson=context.lessonId;
    target.setAttribute('aria-label','Групповая видеосвязь');
    target.innerHTML=`
      <div class="mr-group-video-head">
        <div><b>Групповая видеосвязь</b><span data-group-video-count>0/8</span></div>
        <div class="mr-group-video-head-actions">
          <button type="button" class="mr-group-video-icon-btn" data-group-video-collapse aria-label="Свернуть или развернуть">⌄</button>
        </div>
      </div>
      <div data-group-video-body>
        <p class="mr-group-video-hint" data-group-video-status role="status">До 7 учеников и 1 преподавателя · общая доска остаётся доступной.</p>
        <div class="mr-group-video-grid" data-group-video-grid><div class="mr-group-video-empty">Нажмите «Подключиться», чтобы начать видеозвонок.</div></div>
        <div class="mr-group-video-controls">
          <button type="button" class="btn primary" data-group-video-join>Подключиться</button>
          <button type="button" class="btn" data-group-video-mic hidden>Включить микрофон</button>
          <button type="button" class="btn" data-group-video-cam hidden>Включить камеру</button>
          <button type="button" class="btn" data-group-video-leave hidden>Выйти из звонка</button>
        </div>
      </div>`;
    document.body.appendChild(target);
    panel=target;
    target.querySelector('[data-group-video-collapse]').onclick=()=>{
      collapsed=!collapsed;
      target.classList.toggle('collapsed',collapsed);
      target.querySelector('[data-group-video-collapse]').textContent=collapsed?'⌃':'⌄';
    };
    target.querySelector('[data-group-video-join]').onclick=()=>join(context);
    target.querySelector('[data-group-video-mic]').onclick=()=>toggleMedia('mic');
    target.querySelector('[data-group-video-cam]').onclick=()=>toggleMedia('cam');
    target.querySelector('[data-group-video-leave]').onclick=()=>leave();
    if(collapsed)target.classList.add('collapsed');
  }
  function buttonMode(joined){
    if(!panel)return;
    panel.querySelector('[data-group-video-join]').hidden=joined;
    panel.querySelector('[data-group-video-mic]').hidden=!joined;
    panel.querySelector('[data-group-video-cam]').hidden=!joined;
    panel.querySelector('[data-group-video-leave]').hidden=!joined;
  }
  async function join(context){
    if(pending||room)return;
    pending=true;const epoch=++joinEpoch;
    const btn=panel?.querySelector('[data-group-video-join]');
    if(btn)btn.disabled=true;
    status('Подключаем к защищённой видеокомнате…');
    try{
      const lk=await loadSdk();
      const {data,error}=await sb.functions.invoke('group-video-token',{
        body:{lessonId:context.lessonId,action:'join',accessToken:context.role==='student'?String(S.access||''):''}
      });
      if(error||!data?.ok)throw new Error(data?.error||error?.message||'Видеосервер недоступен');
      if(epoch!==joinEpoch||ctx()?.key!==context.key)return;
      const next=new lk.Room({
        adaptiveStream:true,dynacast:true,
        publishDefaults:{simulcast:true},
      });
      next.on(lk.RoomEvent.ParticipantConnected,refreshTiles);
      next.on(lk.RoomEvent.ParticipantDisconnected,refreshTiles);
      next.on(lk.RoomEvent.TrackSubscribed,refreshTiles);
      next.on(lk.RoomEvent.TrackUnsubscribed,refreshTiles);
      next.on(lk.RoomEvent.TrackMuted,refreshTiles);
      next.on(lk.RoomEvent.TrackUnmuted,refreshTiles);
      next.on(lk.RoomEvent.LocalTrackPublished,refreshTiles);
      next.on(lk.RoomEvent.LocalTrackUnpublished,refreshTiles);
      next.on(lk.RoomEvent.Disconnected,()=>{
        if(room===next){room=null;connectedKey='';micOn=false;camOn=false;buttonMode(false);status('Соединение завершено');refreshTiles()}
      });
      await next.connect(data.serverUrl,data.token,{autoSubscribe:true});
      if(epoch!==joinEpoch||ctx()?.key!==context.key){await next.disconnect();return}
      room=next;connectedKey=context.key;
      displayName=String(data.displayName||'Участник');
      micOn=false;camOn=false;
      buttonMode(true);status('Соединено · микрофон и камера изначально выключены');
      refreshTiles();
    }catch(error){
      console.warn('[Mathroom group video]',error);
      status(error?.message==='group_video_not_configured'?
        'Видеосвязь ещё не настроена администратором. Общая доска продолжает работать.':
        'Не удалось подключиться: '+String(error?.message||error),true);
    }finally{pending=false;if(btn)btn.disabled=false}
  }
  async function toggleMedia(kind){
    if(!room)return;
    const btn=panel?.querySelector(kind==='mic'?'[data-group-video-mic]':'[data-group-video-cam]');
    if(btn)btn.disabled=true;
    try{
      if(kind==='mic'){
        await room.localParticipant.setMicrophoneEnabled(!micOn);
        micOn=!micOn;
      }else{
        await room.localParticipant.setCameraEnabled(!camOn);
        camOn=!camOn;
      }
      refreshTiles();
    }catch(error){
      status('Не удалось включить устройство: '+String(error?.message||error),true);
    }finally{if(btn)btn.disabled=false}
  }
  async function leave(){
    ++joinEpoch;
    const old=room;room=null;connectedKey='';
    micOn=false;camOn=false;
    if(old)try{await old.disconnect()}catch{}
    clearAttached();buttonMode(false);refreshTiles();
    status('Вы вышли из звонка. Можно подключиться повторно.');
  }
  function scan(){
    const current=ctx();
    const key=current?.key||'';
    if(key===lastContextKey&&panel?.isConnected)return;
    lastContextKey=key;
    if(room||pending)leave().catch(()=>{});
    panel?.remove();panel=null;
    if(current)makePanel(current);
  }
  let scheduled=false;
  const observer=new MutationObserver(()=>{
    if(scheduled)return;scheduled=true;
    requestAnimationFrame(()=>{scheduled=false;scan()});
  });
  const app=document.getElementById('app');
  if(app)observer.observe(app,{childList:true,subtree:true});
  window.addEventListener('mathroom:teacher-lesson-completed',event=>{
    const lessonId=String(event.detail?.lessonId||'');
    if(!lessonId||S.activeLesson?.is_group!==true)return;
    // Teacher closes the SFU room when finishing the group lesson.
    sb.functions.invoke('group-video-token',{body:{action:'end',lessonId}}).catch(()=>{});
    leave().catch(()=>{});
  });
  window.addEventListener('beforeunload',()=>{observer.disconnect();room?.disconnect()});
  scan();
})();
