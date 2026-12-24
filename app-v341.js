(() => {
const {app,configured,sb,S,AUTH_STORAGE_KEY,authStorage,authStorageAvailable,esc,nl,token,dateLong,dateShort,diffLabel,statusLabel,statusClass,toast,fail,copyText,modal,cleanupAll,cleanupBoard,cleanupLive,studentLink,configScreen,avg,shuffle}=window.MR;
const {mountBoard,mountSnapshot}=window.MathroomBoard;

const AUTH_SESSION_TTL_MS=24*60*60*1000;
const AUTH_SESSION_EXPIRY_KEY='mathroom.authSessionExpiresAt';
async function authSessionExpiry(){
  try{return Number(await authStorage.getItem(AUTH_SESSION_EXPIRY_KEY))||0}catch{return 0}
}
async function rememberAuthSession(){
  try{await authStorage.setItem(AUTH_SESSION_EXPIRY_KEY,String(Date.now()+AUTH_SESSION_TTL_MS))}catch(e){console.warn('[Mathroom auth ttl:set]',e)}
}
async function clearAuthSession(){
  try{await authStorage.removeItem(AUTH_SESSION_EXPIRY_KEY)}catch(e){console.warn('[Mathroom auth ttl:remove]',e)}
}
async function authSessionIsFresh(){
  const expiresAt=await authSessionExpiry();
  return expiresAt>Date.now();
}

let teacherAccessWatch=null;
let teacherAccessCheckBusy=false;
function teacherAccessDisabledError(message='Доступ к Mathroom отключён администратором.'){
  const e=new Error(message);
  e.code='MATHROOM_ACCESS_DISABLED';
  return e;
}
function isTeacherAccessDisabledError(error){
  const text=String(error?.message||error||'').toLocaleLowerCase('ru');
  return error?.code==='MATHROOM_ACCESS_DISABLED'||/bann|заблок|доступ.*отключ|user.*disabled/.test(text);
}
async function clearTeacherLogin(){
  if(teacherAccessWatch){clearInterval(teacherAccessWatch);teacherAccessWatch=null}
  try{await clearAuthSession()}catch{}
  try{await authStorage.removeItem(AUTH_STORAGE_KEY)}catch{}
  try{await sb.auth.signOut()}catch{}
  S.user=S.teacher=null;
  teacherFullReady=false;
}
function renderTeacherAccessDisabled(){
  app.innerHTML=`<div class="center-page"><div class="auth-card mr-access-disabled-card"><div class="brand">Mathroom</div><span class="pill warn">Доступ отключён</span><h1>Вход в кабинет приостановлен</h1><p>Администратор временно отключил доступ к Mathroom. Ученики, уроки, доски и история сохранены.</p><div class="actions"><button class="btn primary" id="disabledAccessLogin">Вернуться ко входу</button></div><div class="small muted" style="margin-top:12px">После повторного включения доступа можно войти тем же email и паролем.</div></div></div>`;
  document.getElementById('disabledAccessLogin').onclick=()=>renderAuth();
}
async function verifyTeacherAccess({kick=false}={}){
  if(S.access||!S.user||teacherAccessCheckBusy)return true;
  teacherAccessCheckBusy=true;
  try{
    const {data,error}=await sb.from('teachers').select('access_enabled').eq('id',S.user.id).maybeSingle();
    const denied=!data||data.access_enabled===false;
    const authDenied=!!error&&/jwt|unauthor|bann|session|token/i.test(String(error.message||''));
    if(denied||authDenied){
      if(kick){
        cleanupAll();
        forgetActiveLesson();
        await clearTeacherLogin();
        renderTeacherAccessDisabled();
      }
      return false;
    }
    return true;
  }catch{
    return true;
  }finally{
    teacherAccessCheckBusy=false;
  }
}
function startTeacherAccessWatch(){
  if(teacherAccessWatch)clearInterval(teacherAccessWatch);
  teacherAccessWatch=setInterval(()=>verifyTeacherAccess({kick:true}),30000);
}
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden&&S.user&&!S.access)verifyTeacherAccess({kick:true});
});

const TEACHER_VIEW_STORAGE_PREFIX='mathroom.teacherView.';
const RESTORABLE_TEACHER_VIEWS=new Set(['dashboard','schedule','students','topics','textbooks','bank','assignments','history','scratch','board']);
function teacherViewStorageKey(){
  return S.user?.id?`${TEACHER_VIEW_STORAGE_PREFIX}${S.user.id}`:`${TEACHER_VIEW_STORAGE_PREFIX}anonymous`;
}
function rememberTeacherView(view=S.view){
  if(!RESTORABLE_TEACHER_VIEWS.has(view)||!S.user)return;
  try{sessionStorage.setItem(teacherViewStorageKey(),view)}catch{}
}
function restoreTeacherView(){
  if(!S.user)return false;
  try{
    const view=sessionStorage.getItem(teacherViewStorageKey())||'';
    if(!RESTORABLE_TEACHER_VIEWS.has(view))return false;
    S.view=view;
    return true;
  }catch{return false}
}

function activeLessonStorageKey(){return S.user?.id?`mathroom.activeLesson.${S.user.id}`:'mathroom.activeLesson'}
function activeLessonSessionKey(){return S.user?.id?`mathroom.activeLesson.session.${S.user.id}`:'mathroom.activeLesson.session'}
function lessonIdFromHash(){
  try{
    const m=String(location.hash||'').match(/^#lesson=(.+)$/);
    return m?decodeURIComponent(m[1]):'';
  }catch{return ''}
}
function rememberActiveLesson(id){
  if(!id)return;
  const value=String(id);
  try{localStorage.setItem(activeLessonStorageKey(),value)}catch{}
  try{sessionStorage.setItem(activeLessonSessionKey(),value)}catch{}
  /* Keep the active lesson in the URL as well. This makes a browser refresh
     deterministic even if storage is cleared or delayed by the browser. */
  if(!S.access){
    try{
      const next=`${location.pathname}${location.search}#lesson=${encodeURIComponent(value)}`;
      if(location.hash!==`#lesson=${encodeURIComponent(value)}`)history.replaceState(history.state,'',next);
    }catch{}
  }
}
function forgetActiveLesson(){
  try{localStorage.removeItem(activeLessonStorageKey())}catch{}
  try{sessionStorage.removeItem(activeLessonSessionKey())}catch{}
  if(!S.access&&lessonIdFromHash()){
    try{history.replaceState(history.state,'',`${location.pathname}${location.search}`)}catch{}
  }
}
function restoreActiveLesson(){
  try{
    const candidates=[
      lessonIdFromHash(),
      sessionStorage.getItem(activeLessonSessionKey())||'',
      localStorage.getItem(activeLessonStorageKey())||''
    ].filter(Boolean);
    const id=[...new Set(candidates.map(String))].find(v=>(S.lessons||[]).some(x=>String(x.id)===v&&x.status==='in_progress'));
    if(!id){
      /* Only clear stale storage. Do not erase a valid #lesson route before
         loadTeacher has had a chance to populate S.lessons. */
      if((S.lessons||[]).length){
        try{localStorage.removeItem(activeLessonStorageKey())}catch{}
        try{sessionStorage.removeItem(activeLessonSessionKey())}catch{}
        if(lessonIdFromHash())try{history.replaceState(history.state,'',`${location.pathname}${location.search}`)}catch{}
      }
      return false;
    }
    const l=S.lessons.find(x=>String(x.id)===String(id)&&x.status==='in_progress');
    if(!l)return false;
    S.activeLesson=l;
    S.selectedStudent=l.student_id;
    S.topic=S.topics.find(x=>x.id===l.topic_id)||null;
    S.view='lesson';
    rememberActiveLesson(l.id);
    return true;
  }catch{return false}
}

async function ensureTeacher(){
  const {data:{user},error:userError}=await sb.auth.getUser();
  if(userError){
    if(isTeacherAccessDisabledError(userError))throw teacherAccessDisabledError();
    throw userError;
  }
  if(!user||user.is_anonymous)return null;
  const {data,error}=await sb.from('teachers').select('*').eq('id',user.id).maybeSingle();
  if(error)throw error;
  if(!data)throw new Error('Нет доступа преподавателя. Попроси администратора Mathroom добавить этот аккаунт.');
  if(data.access_enabled===false)throw teacherAccessDisabledError();
  return data;
}
// The dashboard, schedule and history need only a handful of tables.
// Load these first so signing in does not wait for the full task bank,
// textbooks, material library and topic pagination.
const FAST_ENTRY_VIEWS=new Set(['dashboard']);
let teacherFullReady=false,teacherFullLoadPromise=null;
async function loadTeacherQuick(){
  teacherFullReady=false;
  const reqs=await Promise.all([
    sb.from('students').select('id,name,grade,active,teacher_id,group_name,access_token').order('created_at'),
    sb.from('lessons').select('id,teacher_id,student_id,topic_id,scheduled_at,duration_minutes,status,started_at,completed_at,lesson_type,students(name,grade),topics(title)').order('scheduled_at',{ascending:true}),
    sb.from('homeworks').select('id,student_id,status,due_at,revision_requested_at').order('created_at',{ascending:false})
  ]);
  const err=reqs.find(x=>x.error)?.error;
  if(err)throw err;
  [S.students,S.lessons,S.homeworks]=reqs.map(x=>x.data||[]);
  S.tests=[];
  S.groups=[];S.groupMembers=[];S.groupSlots=[];
  // Do not display another teacher's old in-memory bank data during re-login.
  S.topics=[];S.exercises=[];S.versions=[];S.sharedMaterials=[];
  S.textbooks=[];S.textbookLinks=[];S.teacherTextbookLibrary=[];
  S.savedTaskSets=[];S.taskSetRecipes=[];S.topicExerciseCounts=null;
  S.bankLargeMode=false;
  if(!S.students.some(s=>s.id===S.selectedStudent))
    S.selectedStudent=S.students[0]?.id||'';
}
async function ensureTeacherFullyLoaded(){
  if(teacherFullReady)return;
  if(!teacherFullLoadPromise){
    teacherFullLoadPromise=loadTeacher()
      .then(()=>{teacherFullReady=true;})
      .finally(()=>{teacherFullLoadPromise=null;});
  }
  return teacherFullLoadPromise;
}
// Finishing large datasets does not prevent the teacher dashboard painting.
function warmTeacherData(){
  if(teacherFullReady||teacherFullLoadPromise)return;
  const work=()=>{
    if(!S.user||S.access||teacherFullReady||teacherFullLoadPromise)return;
    ensureTeacherFullyLoaded()
      .then(()=>{if(S.user&&!S.bankLargeMode)syncCurriculumBank();})
      .catch(e=>console.warn('[Mathroom background data]',e));
  };
  // Give the browser a chance to paint the dashboard before opening heavy
  // queries. requestIdleCallback is optional (Yandex/older Chromium fallback).
  if(typeof requestIdleCallback==='function')requestIdleCallback(work,{timeout:2500});
  else setTimeout(work,1800);
}
async function withTeacherFullData(action){
  if(!teacherFullReady){
    toast('Подготавливаем инструменты раздела…');
    try{await ensureTeacherFullyLoaded();}
    catch(e){renderTeacherLoadError(e);return;}
  }
  if(S.user)return action();
}
async function loadTeacher(){
  const reqs=await Promise.all([
    sb.from('students').select('*').order('created_at'),
    sb.from('topics').select('*').order('grade').order('section').order('title'),
    sb.from('exercises').select('*').order('created_at'),
    sb.from('lessons').select('*,students(name,grade),topics(title)').order('scheduled_at',{ascending:true}),
    sb.from('homeworks').select('*,students(name,grade),topics(title)').order('created_at',{ascending:false}),
    sb.from('tests').select('*,students(name,grade),topics(title)').order('created_at',{ascending:false}),
    Promise.resolve({data:[]}),
    sb.from('shared_materials').select('*').order('created_at',{ascending:false}),
    sb.from('mathroom_groups').select('*').order('name'),
    sb.from('mathroom_group_members').select('*').order('joined_at'),
  ]);
  const err=reqs.find(x=>x.error)?.error;if(err)throw err;
  [S.students,S.topics,S.exercises,S.lessons,S.homeworks,S.tests,S.versions,S.sharedMaterials,S.groups,S.groupMembers]=reqs.map(x=>x.data||[]);
  // PostgREST may cap a query at 1000 rows; load the complete personal bank.
  // Otherwise the topic lookup displays "? кл." even for imported tasks.
  const loadFullPersonalTable=async(table,firstPage)=>{
    if(firstPage.length<1000)return firstPage;
    const collected=[];
    for(let offset=0;offset<100000;offset+=1000){
      const {data,error}=await sb.from(table).select('*')
        .eq('teacher_id',S.user.id).order('id').range(offset,offset+999);
      if(error)throw error;
      collected.push(...(data||[]));
      if(!data||data.length<1000)return collected;
    }
    throw new Error('Слишком много строк в '+table+'; загрузка остановлена');
  };
  // The exercise table may contain tens of thousands of rich tasks. Never
  // download them all before the dashboard can render. Bank pages are fetched
  // on demand, using server-side filters, with exact counts.
  S.topics=await loadFullPersonalTable('topics',S.topics);
  S.exercises=S.exercises||[];
  S.bankLargeMode=S.exercises.length>=1000;
  // Counts are computed in Postgres for the entire personal collection, not
  // from the first 1,000 downloaded exercise rows.
  const topicCounts=await sb.rpc('mathroom_topic_exercise_counts');
  if(topicCounts.error){
    console.warn('[Mathroom topic exercise counts]',topicCounts.error);
    S.topicExerciseCounts=null;
  }else S.topicExerciseCounts=topicCounts.data||{};
  const bank=window.MathroomCurriculumBank;if(bank?.compareTopics)S.topics.sort(bank.compareTopics);
  try{
    const [tb,tl,lib]=await Promise.all([
      sb.from('textbooks').select('*').order('created_at',{ascending:false}),
      sb.from('textbook_topic_links').select('*'),
      sb.from('teacher_textbook_library').select('*')
    ]);
    S.textbooksFeatureAvailable=!tb.error&&!tl.error&&!lib.error;S.textbooks=tb.data||[];S.textbookLinks=tl.data||[];S.teacherTextbookLibrary=lib.data||[];
  }catch{S.textbooksFeatureAvailable=false;S.textbooks=[];S.textbookLinks=[];S.teacherTextbookLibrary=[]}
  if(window.MathroomSavedSetsV84)await window.MathroomSavedSetsV84.load({S,sb});
  else {S.savedTaskSetsFeatureAvailable=false;S.savedTaskSets=[]}
  if(window.MathroomSetRecipesV86)await window.MathroomSetRecipesV86.load({S,sb});
  else {S.taskSetRecipesFeatureAvailable=false;S.taskSetRecipes=[]}
  if(!S.selectedStudent&&S.students[0])S.selectedStudent=S.students[0].id;
}
let curriculumSyncPromise=null;
function curriculumSeeded(){
  const bank=window.MathroomCurriculumBank,tag=bank?.SYNC_TAG||bank?.BANK_TAG;
  return !!tag && (S.exercises||[]).some(x=>(x.tags||[]).includes(tag));
}
async function syncCurriculumBank({manual=false}={}){
  const bank=window.MathroomCurriculumBank;
  if(!bank||!S.user)return null;
  if(curriculumSyncPromise)return curriculumSyncPromise;
  if(!manual&&curriculumSeeded())return null;
  curriculumSyncPromise=(async()=>{
    if(manual)toast('Обновляю готовую базу тем и задач…');
    try{
      const result=await bank.seed({sb,teacherId:S.user.id,topics:S.topics,exercises:S.exercises});
      if(result.topicsAdded||result.tasksAdded||result.theoriesAdded){
        await loadTeacher();
        if(['topics','bank','dashboard'].includes(S.view))renderTeacher();
        toast(`База готова · ${result.totalTopics} тем · ${result.totalTasks} задач`);
      }else if(manual)toast('База уже загружена и актуальна');
      return result;
    }catch(e){
      console.error('curriculum seed',e);
      if(manual)fail(e); else toast('Готовую базу не удалось загрузить автоматически. Открой «Банк задач» и нажми «Обновить базу».');
      return null;
    }finally{curriculumSyncPromise=null}
  })();
  return curriculumSyncPromise;
}
function curriculumBank(){return window.MathroomCurriculumBank||null}
function topicMeta(t){return curriculumBank()?.metaFor?.(t)||null}
function topicSourceMeta(t){return curriculumBank()?.sourceFor?.(t)||''}
function textbookAutoSyncPlan({bookIds=null}={}){
  const engine=window.MathroomTextbookSyncV290;if(!engine)return {rows:[],recognized:[],unrecognized:[],exactPages:0};
  const ids=bookIds?new Set(bookIds.map(String)):null;
  const books=(S.textbooks||[]).filter(b=>String(b.teacher_id)===String(S.user?.id)).filter(b=>!ids||ids.has(String(b.id)));
  return engine.buildCandidates({books,topics:S.topics||[],sourceFor:topicSourceMeta});
}
async function syncTextbooksWithTopics({silent=false,bookIds=null}={}){
  if(!S.textbooksFeatureAvailable)throw new Error('Библиотека учебников не подключена');
  const plan=textbookAutoSyncPlan({bookIds}),existing=S.textbookLinks||[],existingByKey=new Map(existing.map(x=>[`${x.textbook_id}|${x.topic_id}`,x]));
  const bodies=[];let skippedManual=0,created=0,updated=0;
  for(const row of plan.rows){
    const key=`${row.book.id}|${row.topic.id}`,old=existingByKey.get(key),autoOld=old&&String(old.note||'').startsWith('Автопривязка ·');
    if(old&&!autoOld){skippedManual++;continue}
    const pageFrom=row.page_from ?? (autoOld?old.page_from:null),pageTo=row.page_to ?? (autoOld?old.page_to:null);
    const body={teacher_id:S.user.id,textbook_id:row.book.id,topic_id:row.topic.id,page_from:pageFrom||null,page_to:pageTo||null,note:row.note||'Автопривязка'};
    if(!old)created++;else if(String(old.page_from||'')!==String(body.page_from||'')||String(old.page_to||'')!==String(body.page_to||'')||String(old.note||'')!==String(body.note||''))updated++;
    bodies.push(body);
  }
  for(let i=0;i<bodies.length;i+=150){const {error}=await sb.from('textbook_topic_links').upsert(bodies.slice(i,i+150),{onConflict:'textbook_id,topic_id'});if(error)throw error}
  // v29.1: удаляем только устаревшие АВТО-связи. Ручные связи пользователя не трогаем.
  const plannedKeys=new Set(plan.rows.map(r=>`${r.book.id}|${r.topic.id}`));
  const targetBookIds=new Set(plan.recognized.map(x=>String(x.book.id)));
  const staleAuto=existing.filter(x=>targetBookIds.has(String(x.textbook_id))&&String(x.note||'').startsWith('Автопривязка ·')&&!plannedKeys.has(`${x.textbook_id}|${x.topic_id}`));
  let removed=0;
  for(let i=0;i<staleAuto.length;i+=100){const ids=staleAuto.slice(i,i+100).map(x=>x.id).filter(Boolean);if(!ids.length)continue;const {error}=await sb.from('textbook_topic_links').delete().in('id',ids);if(error)throw error;removed+=ids.length}
  await loadTeacher();
  const result={...plan,created,updated,removed,skippedManual,total:bodies.length};
  if(!silent){
    const unknown=plan.unrecognized.length,unresolved=plan.rows.filter(r=>!r.exactPages);
    const unresolvedHtml=unresolved.length?`<details class="card" style="margin-top:14px"><summary><b>Без точных страниц: ${unresolved.length}</b></summary><div style="margin-top:10px">${unresolved.map(r=>`<div class="muted" style="padding:6px 0;border-bottom:1px solid var(--line,#e8e8e8)">${esc(r.bookMeta?.label||'Учебник')} · ${Number(r.bookMeta?.grade)||'—'} класс${r.bookMeta?.part?` · часть ${r.bookMeta.part}`:''} — <b>${esc(r.topic?.title||'Тема')}</b></div>`).join('')}</div></details>`:`<div class="notice" style="margin-top:14px"><b>Все ${plan.rows.length} автоматических связей имеют точные страницы PDF.</b></div>`;
    const text=`<h2>Синхронизация завершена</h2><div class="grid cols3"><div class="card"><div class="muted">Распознано учебников</div><div class="metric">${plan.recognized.length}</div></div><div class="card"><div class="muted">Связей с темами</div><div class="metric">${plan.rows.length}</div></div><div class="card"><div class="muted">С точными страницами</div><div class="metric">${plan.exactPages}</div></div></div><div class="notice">Создано новых связей: <b>${created}</b> · обновлено: <b>${updated}</b>${removed?` · удалено устаревших авто-связей: <b>${removed}</b>`:''}${skippedManual?` · ручные связи сохранены: <b>${skippedManual}</b>`:''}${unknown?`<br>Не распознано учебников: <b>${unknown}</b> — их можно привязать вручную.`:''}</div>${unresolvedHtml}<p class="muted">v29.2 закрывает карту физических PDF-страниц для текущего набора Петерсон, Виленкина и Дорофеева–Петерсон. Для тем, распределённых по всему учебнику, используется проверенный основной или репрезентативный блок. Номера относятся именно к страницам PDF.</p>`;
    modal(text,'wide-modal');
  }
  return result;
}
function topicTrack(t){return topicMeta(t)?.track||curriculumBank()?.schoolTrack?.(t)||'Математика'}
function nextCurriculumTopic(t){return curriculumBank()?.nextTopic?.(t,S.topics||[])||null}
function firstCurriculumTopic(grade,track=''){return curriculumBank()?.firstTopic?.(grade,S.topics||[],track)||null}
function topicPosition(t){
  const track=topicTrack(t),rows=(S.topics||[]).filter(x=>Number(x.grade)===Number(t.grade)&&topicTrack(x)===track).sort(curriculumBank()?.compareTopics||(()=>0));
  const ix=rows.findIndex(x=>String(x.id)===String(t.id));return {index:ix>=0?ix+1:0,total:rows.length,track};
}
function parseTheoryBlocks(raw=''){
  const text=String(raw||'').trim();
  if(!text)return [];
  const blocks=[];let title='',lines=[];
  const flush=()=>{if(title||lines.length){blocks.push({title:(title||'').trim(),body:lines.join('\n').trim()});title='';lines=[]}};
  for(const line of text.split(/\r?\n/)){
    const m=line.match(/^##\s+(.+)$/);
    if(m){flush();title=m[1].trim();}
    else lines.push(line);
  }
  flush();
  if(!blocks.length&&text) return [{title:'',body:text}];
  return blocks.filter(b=>b.title||b.body);
}
function theoryCardKind(title='',i=0){
  const q=String(title||'').toLocaleLowerCase('ru');
  if(/суть|смысл|идея/.test(q))return 'essence';
  if(/как действовать|алгоритм|шаг/.test(q))return 'steps';
  if(/пример/.test(q))return 'example';
  if(/запомни|что запомнить|важно/.test(q))return 'remember';
  if(/ошиб/.test(q))return 'error';
  return i===0?'essence':'note';
}
function theoryCardIcon(kind){
  const common='class="mr-theory-v2-svg" viewBox="0 0 24 24" aria-hidden="true"';
  if(kind==='essence')return `<svg ${common}><circle cx="12" cy="12" r="7.5"/><circle class="accent" cx="12" cy="12" r="3.5"/><path class="accent" d="M12 2.5v3M21.5 12h-3M12 21.5v-3M2.5 12h3"/></svg>`;
  if(kind==='steps')return `<svg ${common}><circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/><path class="accent" d="M10 12h4"/></svg>`;
  if(kind==='example')return `<svg ${common}><path d="M4.5 8h15M4.5 16h15"/><path class="accent" d="M8 4.5v7M16 12.5v7"/></svg>`;
  if(kind==='remember')return `<svg ${common}><path d="M7 4h10v16l-5-3-5 3V4Z"/><path class="accent" d="M10 8h4"/></svg>`;
  if(kind==='error')return `<svg ${common}><path d="m12 3 9 16H3L12 3Z"/><path class="accent" d="M12 9v4M12 16h.01"/></svg>`;
  return `<svg ${common}><rect x="5" y="4" width="14" height="16" rx="3"/><path class="accent" d="M8 9h8M8 13h5"/></svg>`;
}
function theoryCardVisual(kind,body=''){
  const text=String(body||'');
  const eq=text.match(/(\d+\s*=\s*\d+\s*[+\-×:·]\s*\d+)/);
  const two=text.match(/\b(\d{2,3})\b/);
  if((kind==='example'||kind==='steps')&&eq){
    const formula=eq[1].replace(/\s+/g,' ');
    const parts=formula.match(/(\d+)\s*=\s*(\d+)\s*([+\-×:·])\s*(\d+)/);
    if(parts)return `<div class="mr-theory-v2-formula"><b>${esc(parts[2])}</b><span>${esc(parts[3])}</span><b>${esc(parts[4])}</b><i>= ${esc(parts[1])}</i></div>`;
    return `<div class="mr-theory-v2-formula single"><strong>${esc(formula)}</strong></div>`;
  }
  if(kind==='remember'&&two){
    const n=two[1],a=n.slice(0,-1),b=n.slice(-1);
    return `<div class="mr-theory-v2-digits"><b>${esc(a)}</b><b>${esc(b)}</b><small>десятки&nbsp;&nbsp;&nbsp;единицы</small></div>`;
  }
  if(kind==='error')return `<div class="mr-theory-v2-warning">!</div>`;
  if(kind==='essence')return `<div class="mr-theory-v2-orbit"><i></i><i></i><i></i></div>`;
  return '';
}
function theoryHtml(raw=''){
  const blocks=parseTheoryBlocks(raw);
  if(!blocks.length)return '<div class="empty">Теория пока не добавлена.</div>';
  if(blocks.length<=1&&!blocks[0]?.title)return `<div class="prewrap">${nl(blocks[0].body||'')}</div>`;
  return `<div class="mr-theory-grid">${blocks.map((b,i)=>{
    const kind=theoryCardKind(b.title,i),visual=theoryCardVisual(kind,b.body);
    return `<section class="mr-theory-block mr-theory-v2-block kind-${kind} ${i===0?'lead':''}">
      <div class="mr-theory-v2-copy">
        <div class="mr-theory-v2-title">${b.title?`<span class="mr-theory-v2-icon">${theoryCardIcon(kind)}</span><h3>${esc(b.title)}</h3>`:''}</div>
        <div class="mr-theory-body">${nl(b.body)}</div>
      </div>
      ${visual?`<div class="mr-theory-v2-art">${visual}</div>`:''}
    </section>`;
  }).join('')}</div>`;
}
function plainTheory(raw=''){return parseTheoryBlocks(raw).map(b=>[b.title,b.body].filter(Boolean).join('\n')).join('\n\n').trim()}
function sendTheoryToBoard(ctrl,topic){
  if(!ctrl||!topic)return;
  if(typeof ctrl.addTheoryCards==='function') return ctrl.addTheoryCards(topic.title, parseTheoryBlocks(topic.theory||''));
  return ctrl.addText(`${topic.title}\n\n${plainTheory(topic.theory)}`,{fontSize:24});
}
function lastCompletedLessonForStudent(studentId){return (S.lessons||[]).filter(x=>x.student_id===studentId&&x.status==='completed'&&x.topic_id).sort((a,b)=>String(b.completed_at||b.scheduled_at||'').localeCompare(String(a.completed_at||a.scheduled_at||'')))[0]||null}
function suggestedTopicForStudent(studentId){
  const st=(S.students||[]).find(x=>x.id===studentId);if(!st)return null;
  const last=lastCompletedLessonForStudent(studentId),current=last?S.topics.find(t=>t.id===last.topic_id):null;
  if(current){const next=nextCurriculumTopic(current);if(next)return {topic:next,after:current}}
  const first=firstCurriculumTopic(st.grade);return first?{topic:first,after:null}:null;
}
function textbookLinksForTopic(topicId){
  const topic=(S.topics||[]).find(t=>String(t.id)===String(topicId));if(!topic)return [];
  const booksById=new Map((S.textbooks||[]).map(b=>[String(b.id),b]));
  const direct=(S.textbookLinks||[])
    .filter(x=>String(x.topic_id)===String(topicId))
    .map(l=>({...l,textbook:booksById.get(String(l.textbook_id)),shared_master:false}))
    .filter(x=>x.textbook);
  const directBookIds=new Set(direct.map(x=>String(x.textbook_id)));
  const inherited=(S.textbookLinks||[])
    .map(l=>({link:l,book:booksById.get(String(l.textbook_id))}))
    .filter(({link,book})=>
      !!book&&book.is_shared&&!textbookIsMine(book)&&
      String(link.teacher_id)===String(book.teacher_id)&&
      !directBookIds.has(String(book.id))&&
      String(localTopicForSharedLink(link)?.id||'')===String(topic.id)
    )
    .map(({link,book})=>({...link,textbook:book,shared_master:true}));
  return [...direct,...inherited];
}
function textbookIsMine(book){return String(book?.teacher_id||'')===String(S.user?.id||'')}
function textbookInPersonalLibrary(book){
  if(!book)return false;
  return textbookIsMine(book)||(S.teacherTextbookLibrary||[]).some(x=>String(x.textbook_id)===String(book.id)&&String(x.teacher_id)===String(S.user?.id));
}
function textbookMasterLinks(book){
  if(!book?.is_shared)return [];
  return (S.textbookLinks||[]).filter(x=>String(x.textbook_id)===String(book.id)&&String(x.teacher_id)===String(book.teacher_id));
}
function textbookPersonalLinks(book){
  if(!book)return [];
  return (S.textbookLinks||[]).filter(x=>String(x.textbook_id)===String(book.id)&&String(x.teacher_id)===String(S.user?.id));
}
function topicIdentityValue(v){return String(v||'').trim().toLocaleLowerCase('ru').replace(/ё/g,'е').replace(/\s+/g,' ')}
function localTopicForSharedLink(link){
  const grade=Number(link?.topic_grade)||0,title=topicIdentityValue(link?.topic_title),section=topicIdentityValue(link?.topic_section);
  let rows=(S.topics||[]).filter(t=>!grade||Number(t.grade)===grade);
  if(title){const exact=rows.find(t=>topicIdentityValue(t.title)===title&&(!section||topicIdentityValue(t.section)===section));if(exact)return exact}
  if(title){const byTitle=rows.find(t=>topicIdentityValue(t.title)===title);if(byTitle)return byTitle}
  return null;
}
async function addSharedTextbookToPersonalLibrary(book,{refresh=true,render=true,notify=true}={}){
  if(!book||textbookIsMine(book)||!book.is_shared)return false;
  if(textbookInPersonalLibrary(book)){if(notify)toast('Учебник уже в личной библиотеке');return true}
  const {error}=await sb.from('teacher_textbook_library').insert({teacher_id:S.user.id,textbook_id:book.id});
  if(error)return fail(error);
  if(refresh)await loadTeacher();
  if(render)renderTextbooks();
  if(notify)toast('Учебник добавлен · используется общий PDF и общая карта страниц');
  return true;
}
async function removeSharedTextbookFromPersonalLibrary(book){
  if(!book||textbookIsMine(book))return;
  if(!confirm(`Убрать «${book.title}» из моей библиотеки? Личные изменения страниц и тем для этого учебника будут удалены.`))return;
  const personalIds=textbookPersonalLinks(book).map(x=>x.id).filter(Boolean);
  for(let i=0;i<personalIds.length;i+=100){
    const {error}=await sb.from('textbook_topic_links').delete().in('id',personalIds.slice(i,i+100));
    if(error)return fail(error);
  }
  const {error}=await sb.from('teacher_textbook_library').delete().eq('teacher_id',S.user.id).eq('textbook_id',book.id);
  if(error)return fail(error);
  await loadTeacher();renderTextbooks();toast('Учебник убран из личной библиотеки');
}
async function signedTextbookUrl(book,page=0){
  const {data,error}=await sb.storage.from('textbooks').createSignedUrl(book.file_path,3600);if(error)throw error;
  return data.signedUrl+(page?`#page=${Number(page)}`:'');
}
async function openTextbook(book,page=0){try{const url=await signedTextbookUrl(book,page);window.open(url,'_blank','noopener,noreferrer')}catch(e){fail(e)}}
async function downloadTextbookBlob(book){
  const {data,error}=await sb.storage.from('textbooks').download(book.file_path);
  if(error)throw error;
  return data;
}
async function waitForBoardController(timeout=10000){
  const started=Date.now();
  while(Date.now()-started<timeout){
    if(S.boardController?.importTextbookPages||S.boardController?.importPdfBlob)return S.boardController;
    await new Promise(r=>setTimeout(r,120));
  }
  throw new Error('Доска не успела загрузиться. Попробуй ещё раз.');
}
async function textbookPagesToBoardModal(link,{controller=null}={}){
  const book=link?.textbook||(S.textbooks||[]).find(x=>String(x.id)===String(link?.textbook_id));
  if(!book)return toast('Учебник не найден');
  const initialFrom=Math.max(1,Number(link?.page_from)||1),initialTo=Math.max(initialFrom,Number(link?.page_to)||initialFrom);
  const m=modal(`<div class="mr-card-head"><div><span class="pill">PDF → доска</span><h2>${esc(book.title)}</h2><p class="muted">Выбери, какие страницы добавить. На доске страницы будут отображаться как изображения, но без создания лишних копий в хранилище — поверх можно писать, выделять и рисовать.</p></div></div><div class="grid cols2"><div class="field"><label>Страница от</label><input id="tbBoardFrom" type="number" min="1" value="${initialFrom}"></div><div class="field"><label>Страница до</label><input id="tbBoardTo" type="number" min="1" value="${initialTo}"></div></div><div class="notice">До 20 страниц за одну вставку. Во время урока страницы попадут на текущую онлайн-доску. Из раздела «Темы» — в Черновик. «На новый лист» создаст отдельный лист и разместит выбранные страницы вертикально.</div><div class="actions mr-textbook-board-actions"><button class="btn" data-tb-board-mode="single">Эта страница</button><button class="btn primary" data-tb-board-mode="range">Страницы темы</button><button class="btn" data-tb-board-mode="new">На новый лист</button></div><div class="small muted" id="tbBoardState"></div>`,'wide-modal');
  const state=m.querySelector('#tbBoardState'),buttons=[...m.querySelectorAll('[data-tb-board-mode]')];
  const run=async mode=>{
    const from=Math.max(1,Number(m.querySelector('#tbBoardFrom').value)||1);
    let to=Math.max(from,Number(m.querySelector('#tbBoardTo').value)||from);
    if(mode==='single')to=from;
    if(to-from+1>20)return toast('Выбери не больше 20 страниц за одну вставку');
    buttons.forEach(b=>b.disabled=true);state.textContent='Подготавливаем страницы учебника…';
    try{
      let ctrl=controller;
      if(!ctrl?.importTextbookPages){
        state.textContent='Открываем доску…';
        m.remove();S.boardController=null;S.selectedStudent='__scratch__';S.view='scratch';renderTeacher();
        ctrl=await waitForBoardController();
      }
      if(!ctrl?.importTextbookPages)throw new Error('Обнови страницу: новый модуль учебников на доске не загрузился');
      state.textContent='Добавляем страницы на доску…';
      await ctrl.importTextbookPages(book,{pageFrom:from,pageTo:to,newSheet:mode==='new',maxPages:20,sheetTitle:`${book.title} · стр. ${from}${to!==from?`–${to}`:''}`});
      if(m.isConnected)m.remove();
    }catch(e){buttons.forEach(b=>b.disabled=false);state.textContent='';fail(e)}
  };
  buttons.forEach(b=>b.onclick=()=>run(b.dataset.tbBoardMode));
}
async function linkTextbookModal({topicId='',textbookId='',sourceLink=null}={}){
  if(!S.textbooksFeatureAvailable)return toast('Сначала подключи библиотеку учебников через SQL v28.2');
  if(!(S.textbooks||[]).length)return toast('В библиотеке пока нет PDF');
  const topics=(S.topics||[]).slice().sort(curriculumBank()?.compareTopics||(()=>0));
  const books=(S.textbooks||[]).filter(b=>textbookIsMine(b)||b.is_shared);
  const bookLabel=b=>`${esc(b.title)}${b.author?` · ${esc(b.author)}`:''}${!textbookIsMine(b)?(textbookInPersonalLibrary(b)?' · из общей / моя копия':' · общая библиотека'):''}`;
  const initialFrom=Number(sourceLink?.page_from)||'',initialTo=Number(sourceLink?.page_to)||'',initialNote=sourceLink?.note||'';
  const m=modal(`<h2>Привязать учебник к теме</h2><div class="grid cols2"><div class="field"><label>Учебник</label><select id="ltBook">${books.map(x=>`<option value="${x.id}" ${String(x.id)===String(textbookId)?'selected':''}>${bookLabel(x)}</option>`).join('')}</select></div><div class="field"><label>Тема</label><select id="ltTopic">${topics.map(x=>`<option value="${x.id}" ${String(x.id)===String(topicId)?'selected':''}>${x.grade} кл. · ${esc(topicTrack(x))} · ${esc(x.title)}</option>`).join('')}</select></div></div><div class="grid cols3"><div class="field"><label>Страница от</label><input id="ltFrom" type="number" min="1" placeholder="42" value="${initialFrom}"></div><div class="field"><label>Страница до</label><input id="ltTo" type="number" min="1" placeholder="47" value="${initialTo}"></div><div class="field"><label>Комментарий</label><input id="ltNote" placeholder="§ 12, примеры 1–3" value="${esc(initialNote)}"></div></div><div class="notice" id="ltMappingHint">Общий учебник можно использовать сразу. Если для темы уже есть общая привязка, страницы подставятся автоматически. Сохранение создаёт вашу независимую копию.</div><button class="btn primary" id="ltSave">Сохранить мою привязку</button>`,'wide-modal');
  const fillFromSharedMapping=({force=false}={})=>{
    if(sourceLink&&!force)return;
    const book=(S.textbooks||[]).find(x=>String(x.id)===String(m.querySelector('#ltBook').value));
    const topic=(S.topics||[]).find(x=>String(x.id)===String(m.querySelector('#ltTopic').value));
    const from=m.querySelector('#ltFrom'),to=m.querySelector('#ltTo'),note=m.querySelector('#ltNote'),hint=m.querySelector('#ltMappingHint');
    if(!book||!topic||!book.is_shared){if(hint)hint.textContent='Укажи страницы, на которых раскрывается эта тема.';return}
    const master=textbookMasterLinks(book).find(link=>String(localTopicForSharedLink(link)?.id||'')===String(topic.id));
    if(!master){if(hint)hint.textContent='В общей карте для этой темы страницы не указаны — можно задать свою привязку вручную.';return}
    if(force||!from.value)from.value=master.page_from||'';
    if(force||!to.value)to.value=master.page_to||master.page_from||'';
    if(force||!note.value)note.value=master.note||'';
    if(hint)hint.innerHTML=`Найдена общая привязка: <b>${master.page_from?`стр. ${master.page_from}${master.page_to&&master.page_to!==master.page_from?`–${master.page_to}`:''}`:'страницы не указаны'}</b>. Можно использовать её как есть или изменить в личной копии.`;
  };
  m.querySelector('#ltBook').addEventListener('change',()=>fillFromSharedMapping({force:true}));
  m.querySelector('#ltTopic').addEventListener('change',()=>fillFromSharedMapping({force:true}));
  fillFromSharedMapping();
  m.querySelector('#ltSave').onclick=async()=>{
    const book=(S.textbooks||[]).find(x=>String(x.id)===String(m.querySelector('#ltBook').value));
    const topic=(S.topics||[]).find(x=>String(x.id)===String(m.querySelector('#ltTopic').value));
    if(!book||!topic)return toast('Выбери учебник и тему');
    if(!textbookIsMine(book)&&book.is_shared&&!textbookInPersonalLibrary(book)){
      const ok=await addSharedTextbookToPersonalLibrary(book,{refresh:true,render:false,notify:false});if(!ok)return;
    }
    const body={teacher_id:S.user.id,textbook_id:book.id,topic_id:topic.id,page_from:Number(m.querySelector('#ltFrom').value)||null,page_to:Number(m.querySelector('#ltTo').value)||null,note:m.querySelector('#ltNote').value.trim(),topic_grade:Number(topic.grade)||null,topic_section:topic.section||'',topic_title:topic.title||''};
    const {error}=await sb.from('textbook_topic_links').upsert(body,{onConflict:'textbook_id,topic_id'});if(error)return fail(error);
    m.remove();await loadTeacher();if(S.topic)S.topic=S.topics.find(x=>x.id===S.topic.id)||S.topic;renderTeacher();toast('Личная привязка сохранена');
  };
}

async function boot(){
  if(!configured)return configScreen();
  if(S.access)return bootStudent();
  if(!(await authStorageAvailable?.())){
    app.innerHTML=`<div class="center-page"><div class="auth-card"><div class="brand">Mathroom</div><h1>Браузер не сохраняет вход</h1><p>Для работы кабинета разреши локальное хранилище / данные сайта для Mathroom.</p></div></div>`;
    return;
  }
  const {data:{session},error:sessionError}=await sb.auth.getSession();
  if(sessionError)console.warn('[Mathroom getSession]',sessionError);
  if(!session||session.user.is_anonymous){
    await clearAuthSession();
    return renderAuth();
  }
  /* Older sessions existed before the 24-hour policy. Keep the currently signed-in
     teacher instead of unexpectedly logging them out, and start the 24-hour window now. */
  if(!(await authSessionExpiry()))await rememberAuthSession();
  if(!(await authSessionIsFresh())){
    await clearAuthSession();
    try{await sb.auth.signOut()}catch{}
    return renderAuth();
  }
  S.user=session.user;
  try{
    S.teacher=await ensureTeacher();
    await loadTeacherQuick();
    const lessonRestored=restoreActiveLesson();
    if(!lessonRestored){
      // A fast home screen is preferable to automatically reopening a
      // heavy bank/PDF workspace after a browser refresh.
      restoreTeacherView();
      if(!FAST_ENTRY_VIEWS.has(S.view))S.view='dashboard';
    }
    if(lessonRestored||!FAST_ENTRY_VIEWS.has(S.view)){
      await ensureTeacherFullyLoaded();
      if(lessonRestored)S.topic=S.topics.find(x=>x.id===S.activeLesson?.topic_id)||null;
    }
    renderTeacher();
    startTeacherAccessWatch();
    if(!teacherFullReady)warmTeacherData();
    else if(!S.bankLargeMode)syncCurriculumBank();
  }catch(e){
    console.error('[Mathroom teacher boot]',e);
    if(isTeacherAccessDisabledError(e)){
      await clearTeacherLogin();
      return renderTeacherAccessDisabled();
    }
    renderTeacherLoadError(e);
  }
}
function renderTeacherLoadError(error){
  const message=error?.message||'Не удалось загрузить кабинет.';
  app.innerHTML=`<div class="center-page"><div class="auth-card"><div class="brand">Mathroom</div><h1>Не удалось открыть кабинет</h1><p>${esc(message)}</p><div class="actions"><button class="btn primary" id="retryTeacherBoot">Повторить</button><button class="btn" id="loadErrorLogout">Выйти</button></div><div class="small muted" style="margin-top:12px">Авторизация сохранена. Повторно вводить пароль из-за ошибки загрузки не нужно.</div></div></div>`;
  document.getElementById('retryTeacherBoot').onclick=()=>boot().catch(e=>renderTeacherLoadError(e));
  document.getElementById('loadErrorLogout').onclick=async()=>{await clearAuthSession();try{await sb.auth.signOut()}catch{}S.user=S.teacher=null;renderAuth()};
}
function renderAuth(){
  app.innerHTML=`<div class="center-page"><div class="auth-card"><div class="brand">Mathroom</div><h1>Вход для преподавателя</h1><p>Доступ выдаётся администратором Mathroom.</p><form id="loginForm"><div class="field"><label>Email</label><input id="email" type="email" autocomplete="username" required></div><div class="field"><label>Пароль</label><input id="password" type="password" autocomplete="current-password" minlength="6" required></div><div class="actions"><button class="btn primary">Войти</button></div></form><div id="authMsg" class="small muted" style="margin-top:12px"></div></div></div>`;
  document.getElementById('loginForm').onsubmit=async e=>{
    e.preventDefault();
    const form=e.currentTarget;
    const submit=form.querySelector('button[type="submit"],button:not([type])');
    const email=document.getElementById('email').value,password=document.getElementById('password').value,msg=document.getElementById('authMsg');
    if(submit?.disabled)return;
    if(!(await authStorageAvailable?.()))return msg.textContent='Браузер не дал открыть защищённое хранилище Mathroom. Разреши данные сайта и повтори вход.';
    if(submit){submit.disabled=true;submit.textContent='Входим…'}
    msg.textContent='';
    try{
      const {data,error}=await sb.auth.signInWithPassword({email,password});
      if(error){
        if(isTeacherAccessDisabledError(error))throw teacherAccessDisabledError();
        throw error;
      }
      if(!data.session?.access_token||!data.session?.refresh_token)throw new Error('Supabase не вернул сессию входа');
      // signInWithPassword already persists the session when persistSession=true.
      // Calling setSession again here can serialize on the same auth lock and make
      // the UI look frozen after a successful password request.
      await new Promise(r=>setTimeout(r,0));
      const stored=await authStorage.getItem(AUTH_STORAGE_KEY);
      if(!stored)throw new Error('Браузер не сохранил сессию Mathroom в IndexedDB.');
      await rememberAuthSession();
      S.user=data.session.user||data.user;
      S.teacher=await ensureTeacher();
      await loadTeacherQuick();
      const lessonRestored=restoreActiveLesson();
      if(!lessonRestored){
        restoreTeacherView();
        if(!FAST_ENTRY_VIEWS.has(S.view))S.view='dashboard';
      }
      if(lessonRestored||!FAST_ENTRY_VIEWS.has(S.view)){
        await ensureTeacherFullyLoaded();
        if(lessonRestored)S.topic=S.topics.find(x=>x.id===S.activeLesson?.topic_id)||null;
      }
      renderTeacher();
      startTeacherAccessWatch();
      if(!teacherFullReady)warmTeacherData();
      else if(!S.bankLargeMode)syncCurriculumBank();
    }catch(err){
      console.error('[Mathroom teacher login]',err);
      if(isTeacherAccessDisabledError(err)){
        await clearTeacherLogin();
        return renderTeacherAccessDisabled();
      }
      msg.textContent=err?.message||'Не удалось открыть кабинет';
      if(submit){submit.disabled=false;submit.textContent='Войти'}
    }
  };
}

const nav=[['dashboard','Главная'],['schedule','Расписание'],['students','Ученики'],['groups','Группы'],['topics','Темы'],['textbooks','Библиотека'],['bank','Банк задач'],['assignments','Задания'],['history','История'],['scratch','Черновик']];
function shell(content,title,sub='',topActions=''){
  const workspace=['scratch','board','lesson'].includes(S.view);
  return `<div class="layout auto-sidebar ${workspace?'workspace-mode':''} view-${S.view}"><aside class="sidebar" aria-label="Главное меню"><div class="brand">Mathroom <span class="cloud-badge">☁ cloud</span></div><nav class="nav">${nav.map(([id,n])=>`<button data-nav="${id}" class="${S.view===id?'active':''}">${n}</button>`).join('')}</nav><div class="sidebar-footer"><button class="btn ghost sm sidebar-help" id="sidebarHelp" type="button">? Справка</button><button class="btn ghost sm" id="logout">Выйти</button></div></aside><main class="content"><div class="topbar"><div><h1>${esc(title)}</h1>${sub?`<p>${esc(sub)}</p>`:''}</div>${topActions||''}</div>${content}</main></div>`;
}
function bindShell(){
  document.querySelectorAll('[data-nav]').forEach(b=>b.onclick=async()=>{
    cleanupAll();forgetActiveLesson();
    const target=b.dataset.nav;
    S.view=target;S.topic=null;S.activeLesson=null;
    if(!FAST_ENTRY_VIEWS.has(target)&&!teacherFullReady){
      // A teacher can navigate immediately; the heavy workspace is loaded
      // only when it is actually requested.
      app.innerHTML=shell('<div class="notice">Загружаем данные раздела…</div>','Открываем раздел');
      bindShell();
      try{await ensureTeacherFullyLoaded();}
      catch(e){if(S.view===target)renderTeacherLoadError(e);return;}
      if(S.user&&S.view===target)renderTeacher();
      return;
    }
    renderTeacher();
  });
  const l=document.getElementById('logout');if(l)l.onclick=async()=>{cleanupAll();forgetActiveLesson();if(teacherAccessWatch){clearInterval(teacherAccessWatch);teacherAccessWatch=null}await clearAuthSession();await sb.auth.signOut();S.user=S.teacher=null;teacherFullReady=false;renderAuth()};
}
function renderTaskBuilder(){
  const mod=window.MathroomTaskBuilderV60;
  if(!mod?.render)return toast('Конструктор задач не загрузился');
  return mod.render({
    app,shell,bindShell,S,sb,esc,nl,toast,fail,loadTeacher,
    renderBank,renderTopic,renderTopics,
    sharedMaterialForExercise,sharedMaterialUserTags,
    exerciseSystemTags,curriculumBank
  });
}

// v102: AI pages are intentionally unavailable. Old saved views redirect to Bank.
function renderTaskPipeline(){
  S.view='bank';
  return renderBank();
}
function renderTaskSupply(){
  S.view='bank';
  return renderBank();
}

function renderTeacher(){
  cleanupAll();
  if(S.view!=='lesson')rememberTeacherView(S.view);
  if(S.view==='students')return renderStudents();
  if(S.view==='groups'){if(window.MathroomGroups?.render)return window.MathroomGroups.render({shell,bindShell,loadTeacher,renderTeacher});return renderStudents()}
  if(S.view==='profile')return renderStudentProfile(S.selectedStudent);
  if(S.view==='topics')return S.topic?renderTopic():renderTopics();
  if(S.view==='textbooks')return renderTextbooks();
  if(S.view==='task-builder')return renderTaskBuilder();
  if(S.view==='task-pipeline'||S.view==='task-supply'){S.view='bank';return renderBank();}
  if(S.view==='bank')return renderBank();
  if(S.view==='schedule')return renderSchedule();
  if(S.view==='assignments')return renderAssignments();
  if(S.view==='history')return renderHistory();
  if(S.view==='scratch'){S.selectedStudent='__scratch__';return renderBoardPage()}
  if(S.view==='board'){S.view='scratch';S.selectedStudent='__scratch__';return renderBoardPage();}
  if(S.view==='lesson')return renderLesson();
  return renderDashboard();
}

function renderDashboard(){
  const now=Date.now();
  const sameDay=(a,b)=>a&&b&&a.getFullYear()===b.getFullYear()&&a.getMonth()===b.getMonth()&&a.getDate()===b.getDate();
  const clock=v=>new Date(v).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
  const shortDate=v=>new Date(v).toLocaleDateString('ru-RU',{day:'numeric',month:'long'});
  const initials=name=>String(name||'У').trim().split(/\s+/).filter(Boolean).slice(0,2).map(x=>x[0]?.toUpperCase()||'').join('')||'У';
  const stById=id=>(S.students||[]).find(x=>String(x.id)===String(id));
  const tpById=id=>(S.topics||[]).find(x=>String(x.id)===String(id));
  const studentName=l=>l?.students?.name||stById(l?.student_id)?.name||'Ученик';
  const grade=l=>l?.students?.grade||stById(l?.student_id)?.grade||'';
  const topic=l=>l?.topics?.title||tpById(l?.topic_id)?.title||'Без темы';
  const icon=body=>`<span class="mr-dash-icon"><svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg></span>`;
  const iPlus=icon('<path d="M12 5v14M5 12h14"/>');
  const iClock=icon('<circle cx="12" cy="12" r="8"/><path d="M12 8v5l3 2"/>');
  const iWarn=icon('<path d="M12 3 22 20H2L12 3Z"/><path d="M12 9v4M12 17h.01"/>');
  const iCalendar=icon('<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/>');
  const iPlay=icon('<path d="m8 5 11 7-11 7z"/>');
  const iBook=icon('<path d="M4 5c3.2-1.2 5.9-.7 8 1.1V20c-2.1-1.8-4.8-2.3-8-1.1V5Z"/><path d="M20 5c-3.2-1.2-5.9-.7-8 1.1V20c2.1-1.8 4.8-2.3 8-1.1V5Z"/>');
  const iArrow=icon('<path d="M5 12h14M14 7l5 5-5 5"/>');

  const current=(S.lessons||[]).filter(l=>{
    if(!l.scheduled_at||l.status==='cancelled'||l.status==='completed')return false;
    return l.status==='in_progress'||new Date(l.scheduled_at).getTime()>=now;
  }).sort((a,b)=>{
    if(a.status==='in_progress'&&b.status!=='in_progress')return -1;
    if(b.status==='in_progress'&&a.status!=='in_progress')return 1;
    return new Date(a.scheduled_at)-new Date(b.scheduled_at);
  })[0]||null;

  const todayStart=new Date();todayStart.setHours(0,0,0,0);
  const tomorrow=new Date(todayStart);tomorrow.setDate(tomorrow.getDate()+1);
  const today=(S.lessons||[]).filter(l=>{
    if(!l.scheduled_at||l.status==='cancelled')return false;
    const d=new Date(l.scheduled_at);
    return d>=todayStart&&d<tomorrow;
  }).sort((a,b)=>new Date(a.scheduled_at)-new Date(b.scheduled_at));

  const attention=[];
  const pushAttention=(studentId,kind,reason,meta)=>{
    const st=stById(studentId),name=st?.name||'Ученик';
    const key=`${studentId}|${kind}|${reason}`;
    if(attention.some(x=>x.key===key))return;
    attention.push({key,kind,name,reason,meta});
  };
  (S.homeworks||[]).forEach(h=>{
    if(h.status==='assigned'&&!h.revision_requested_at&&h.due_at&&new Date(h.due_at).getTime()<now){
      const days=Math.max(1,Math.ceil((now-new Date(h.due_at).getTime())/86400000));
      pushAttention(h.student_id,'assignments','Не сдано домашнее задание',`${days} ${days===1?'день':'дн.'} просрочки`);
    }else if(h.status==='submitted')pushAttention(h.student_id,'assignments','Домашняя ждёт проверки','На проверке');
    else if(h.status==='assigned'&&h.revision_requested_at)pushAttention(h.student_id,'assignments','Работа на доработке','Нужна повторная сдача');
  });
  (S.lessons||[]).forEach(l=>{
    if(['missed','absent','no_show'].includes(String(l.status||'')))pushAttention(l.student_id,'history','Пропущено занятие',shortDate(l.scheduled_at||new Date()));
  });
  const attentionTop=attention.slice(0,3);

  const teacherRaw=String(S.teacher?.name||S.teacher?.full_name||S.teacher?.display_name||S.teacher?.email||'').trim();
  const teacherName=teacherRaw?(teacherRaw.includes('@')?teacherRaw.split('@')[0]:teacherRaw.split(/\s+/)[0]):'';
  const title=teacherName?`Привет, ${esc(teacherName)}!`:'Главная';

  const when=l=>{
    if(l?.status==='in_progress')return 'Идёт сейчас';
    const d=new Date(l.scheduled_at),diff=d.getTime()-now;
    if(diff>=0&&diff<3600000){
      const min=Math.max(1,Math.round(diff/60000));
      return `Через ${min} ${min%10===1&&min%100!==11?'минуту':min%10>=2&&min%10<=4&&(min%100<10||min%100>=20)?'минуты':'минут'}`;
    }
    if(sameDay(d,new Date(now)))return `Сегодня · ${clock(l.scheduled_at)}`;
    return `${shortDate(l.scheduled_at)} · ${clock(l.scheduled_at)}`;
  };

  const nextHtml=current?`
    <section class="mr-dash-next">
      <div class="mr-dash-card-head"><div class="mr-dash-card-title">${iClock}<h2>Ближайший урок</h2></div><span class="mr-dash-next-time">${esc(when(current))}</span></div>
      <div class="mr-dash-next-body">
        <div class="mr-dash-avatar large">${esc(initials(studentName(current)))}</div>
        <div class="mr-dash-next-copy"><h3>${esc(studentName(current))}</h3><p>${esc(grade(current)?grade(current)+' класс · ':'')}${esc(topic(current))}</p><span>${iCalendar}${esc(clock(current.scheduled_at))} · ${Number(current.duration_minutes||50)} мин</span></div>
        <div class="mr-dash-next-actions"><button class="mr-dash-primary" data-dash-start="${esc(current.id)}">${iPlay}${current.status==='in_progress'?'Продолжить урок':'Начать урок'}</button>${current.topic_id?`<button class="mr-dash-secondary" data-dash-topic="${esc(current.topic_id)}">${iBook}Открыть тему</button>`:''}</div>
      </div>
    </section>`:`
    <section class="mr-dash-next mr-dash-empty-card">
      <div class="mr-dash-card-title">${iClock}<h2>Ближайший урок</h2></div>
      <div class="mr-dash-empty-copy"><b>Пока ничего не запланировано</b><span>Создай занятие прямо с главной — оно сразу появится в расписании.</span></div>
      <button class="mr-dash-primary" id="mrDashCreateEmpty">${iPlus}Создать урок сейчас</button>
    </section>`;

  const attentionHtml=`
    <section class="mr-dash-attention">
      <div class="mr-dash-card-head"><div class="mr-dash-card-title">${iWarn}<h2>Требуют внимания</h2></div>${attentionTop.length?`<button class="mr-dash-link" id="mrDashAttentionAll">Смотреть все ${iArrow}</button>`:''}</div>
      ${attentionTop.length?`<div class="mr-dash-attention-list">${attentionTop.map(x=>`<button class="mr-dash-attention-row" data-dash-attention="${esc(x.kind)}"><span class="mr-dash-avatar">${esc(initials(x.name))}</span><span class="mr-dash-attention-copy"><b>${esc(x.name)}</b><small>${esc(x.reason)}</small></span><em>${esc(x.meta)}</em></button>`).join('')}</div>`:`<div class="mr-dash-calm"><b>Всё спокойно</b><span>Просроченных ДЗ и других срочных сигналов сейчас нет.</span></div>`}
    </section>`;

  const dateLabel=new Date().toLocaleDateString('ru-RU',{weekday:'long',day:'numeric',month:'long'});
  const todayHtml=`
    <section class="mr-dash-today">
      <div class="mr-dash-card-head"><div class="mr-dash-card-title">${iCalendar}<h2>Сегодня</h2><span class="mr-dash-date">${esc(dateLabel)}</span></div><button class="mr-dash-link" id="mrDashSchedule">Открыть расписание ${iArrow}</button></div>
      ${today.length?`<div class="mr-dash-today-list">${today.map(l=>{
        const done=l.status==='completed',active=l.status==='in_progress';
        return `<article class="mr-dash-today-row ${active?'active ':''}${done?'done':''}"><div class="mr-dash-today-time"><b>${esc(clock(l.scheduled_at))}</b><span>${Number(l.duration_minutes||50)} мин</span></div><span class="mr-dash-avatar">${esc(initials(studentName(l)))}</span><div class="mr-dash-today-copy"><b>${esc(studentName(l))}</b><span>${esc((grade(l)?grade(l)+' класс · ':'')+topic(l))}</span></div><div class="mr-dash-today-action">${done?'<span class="mr-dash-status">Завершён</span>':`<button class="${active?'mr-dash-primary':'mr-dash-secondary'}" data-dash-start="${esc(l.id)}">${iPlay}${active?'Продолжить':'Начать урок'}</button>`}</div></article>`;
      }).join('')}</div>`:`<div class="mr-dash-calm"><b>На сегодня занятий нет</b><span>Можно спокойно готовиться к следующему уроку или создать новый.</span></div>`}
    </section>`;

  const dashboardActions=`<div class="mr-dash-top-actions mr-topbar-tools"><button class="mr-dash-primary" id="mrDashQuickRoom">${iPlay}Быстрая комната</button><button class="mr-dash-secondary" id="mrDashCreateNow">${iPlus}Урок по расписанию</button><button class="mr-dash-secondary" id="mrDashHelp">?&nbsp;&nbsp;Инструкция</button></div>`;
  app.innerHTML=shell(`<div class="mr-dashboard"><div class="mr-dash-grid">${nextHtml}${attentionHtml}</div>${todayHtml}</div>`,title,'Хорошего дня и продуктивных уроков!',dashboardActions);
  bindShell();

  const openScheduleCreator=()=>withTeacherFullData(()=>{
    S.view='schedule';renderTeacher();
    let tries=0;
    const timer=setInterval(()=>{
      const b=document.querySelector('[data-v48-add-main]');
      if(b){clearInterval(timer);b.click();return}
      if(++tries>40)clearInterval(timer);
    },80);
  });
  document.getElementById('mrDashQuickRoom')?.addEventListener('click',()=>withTeacherFullData(()=>openQuickRoom()));
  document.getElementById('mrDashCreateNow')?.addEventListener('click',openScheduleCreator);
  document.getElementById('mrDashCreateEmpty')?.addEventListener('click',openScheduleCreator);
  document.getElementById('mrDashHelp')?.addEventListener('click',()=>document.getElementById('sidebarHelp')?.click());
  document.getElementById('mrDashSchedule')?.addEventListener('click',()=>withTeacherFullData(()=>{S.view='schedule';renderTeacher()}));
  document.getElementById('mrDashAttentionAll')?.addEventListener('click',()=>withTeacherFullData(()=>{S.view='assignments';renderTeacher()}));
  document.querySelectorAll('[data-dash-attention]').forEach(b=>b.addEventListener('click',()=>withTeacherFullData(()=>{S.view=b.dataset.dashAttention==='history'?'history':'assignments';renderTeacher()})));
  document.querySelectorAll('[data-dash-topic]').forEach(b=>b.addEventListener('click',()=>withTeacherFullData(()=>{S.topic=(S.topics||[]).find(x=>String(x.id)===String(b.dataset.dashTopic))||null;if(S.topic){S.view='topics';renderTeacher()}})));
  document.querySelectorAll('[data-dash-start]').forEach(b=>b.addEventListener('click',()=>withTeacherFullData(async()=>{const l=(S.lessons||[]).find(x=>String(x.id)===String(b.dataset.dashStart));if(l)await startLesson(l)})));
}

/* ===== Быстрая комната (v105): урок без темы и расписания — ученик, ссылка, общая доска ===== */
function quickRoomInviteModal(st){
  const link=studentLink(st);
  const text=`${st.name||'Привет'}, подключайся к уроку математики: ${link}`;
  const m=modal(`<div class="mr-qr">
    <span class="koto-eyebrow">КОМНАТА ГОТОВА</span>
    <h2>Пригласите ученика</h2>
    <p class="muted">Отправьте эту ссылку ученику${st.name?` (${esc(st.name)})`:''}. По ней он сразу попадает на урок: общая доска и видеосвязь — без логина и пароля.</p>
    <div class="mr-qr-link"><input id="mrQrLink" readonly value="${esc(link)}"><button class="btn primary" id="mrQrCopy" type="button">Копировать</button></div>
    <div class="mr-qr-share">
      <a class="btn" target="_blank" rel="noopener" href="https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent((st.name||'Привет')+', подключайся к уроку математики')}">Отправить в Telegram</a>
      <a class="btn" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(text)}">Отправить в WhatsApp</a>
    </div>
    <p class="small muted">Ученик может свободно писать на доске. Ограничить его можно в настройках доски: «Режим ученика».</p>
    <div class="actions"><button class="btn primary" id="mrQrDone" type="button">Перейти к доске</button></div>
  </div>`,'mr-qr-modal');
  m.querySelector('#mrQrCopy').onclick=async()=>{await copyText(link);toast('Ссылка скопирована');m.querySelector('#mrQrCopy').textContent='Скопировано ✓'};
  m.querySelector('#mrQrLink').onclick=e=>e.target.select();
  m.querySelector('#mrQrDone').onclick=()=>m.remove();
  return m;
}
function openQuickRoom(){
  const activeGroups=(S.groups||[]).filter(g=>g.active!==false&&(S.groupMembers||[]).some(m=>m.group_id===g.id));
  const students=(S.students||[]).filter(x=>x.active!==false).sort((a,b)=>String(a.name||'').localeCompare(String(b.name||''),'ru'));
  const row=s=>`<label class="mr-qr-student" data-qr-name="${esc(String(s.name||'').toLowerCase())}"><input type="radio" name="mrQrStudent" value="${esc(s.id)}"><span class="mr-qr-avatar">${esc(String(s.name||'У').trim().charAt(0).toUpperCase())}</span><span><b>${esc(s.name||'Ученик')}</b><small>${s.grade?esc(s.grade)+' класс':''}${s.group_name?' · '+esc(s.group_name):''}</small></span></label>`;
  const m=modal(`<form class="mr-qr" id="mrQrForm">
    <span class="koto-eyebrow">БЫСТРАЯ КОМНАТА</span>
    <h2>Новый урок прямо сейчас</h2>
    <p class="muted">Без темы и расписания: выберите ученика — откроется общая доска, а ссылку для ученика вы сразу сможете отправить.</p>
    <div class="mr-qr-tabs" role="tablist"><button type="button" class="active" data-qr-tab="existing">Мой ученик</button><button type="button" data-qr-tab="new">Новый ученик</button><button type="button" data-qr-tab="group">Группа</button></div>
    <div data-qr-pane="existing">
      ${students.length?`<input class="mr-qr-search" id="mrQrSearch" placeholder="Поиск по имени" autocomplete="off"><div class="mr-qr-list">${students.map(row).join('')}</div>`:`<p class="muted">Учеников пока нет — добавьте нового во вкладке «Новый ученик».</p>`}
    </div>
    <div data-qr-pane="new" hidden>
      <div class="field"><label>Имя ученика</label><input id="mrQrName" placeholder="Например, Анна" autocomplete="off"></div>
      <div class="field"><label>Класс</label><select id="mrQrGrade">${Array.from({length:11},(_,i)=>`<option value="${i+1}" ${i+1===7?'selected':''}>${i+1} класс</option>`).join('')}</select></div>
      <p class="small muted">Ученик появится в разделе «Ученики» с постоянной личной ссылкой.</p>
    </div>
    <div data-qr-pane="group" hidden><p class="small muted">Выберите постоянную группу. Все ученики подключатся к одному занятию по своим личным ссылкам.</p>${activeGroups.length?`<div class="mr-qr-list">${activeGroups.map(g=>`<label class="mr-qr-student"><input type="radio" name="mrQrGroup" value="${esc(g.id)}"><span class="mr-qr-avatar">Г</span><span><b>${esc(g.name)}</b><small>${(S.groupMembers||[]).filter(m=>m.group_id===g.id).length} из 7 учеников · ${g.grade} класс</small></span></label>`).join('')}</div>`:'<p class="muted">Групп с учениками пока нет. Создайте группу в разделе «Группы».</p>'}</div>
    <div class="actions"><button class="btn primary" type="submit" id="mrQrCreate">Создать комнату</button><button class="btn" type="button" id="mrQrCancel">Отмена</button></div>
  </form>`,'mr-qr-modal');
  let tab=students.length?'existing':'new';
  const setTab=v=>{tab=v;m.querySelectorAll('[data-qr-tab]').forEach(b=>b.classList.toggle('active',b.dataset.qrTab===v));m.querySelectorAll('[data-qr-pane]').forEach(p=>p.hidden=p.dataset.qrPane!==v);if(v==='new')setTimeout(()=>m.querySelector('#mrQrName')?.focus(),0)};
  setTab(tab);
  m.querySelectorAll('[data-qr-tab]').forEach(b=>b.onclick=()=>setTab(b.dataset.qrTab));
  m.querySelector('#mrQrSearch')?.addEventListener('input',e=>{const q=e.target.value.trim().toLowerCase();m.querySelectorAll('.mr-qr-student').forEach(r=>r.hidden=!!q&&!r.dataset.qrName.includes(q))});
  m.querySelector('#mrQrCancel').onclick=()=>m.remove();
  m.querySelector('#mrQrForm').onsubmit=async e=>{
    e.preventDefault();
    const btn=m.querySelector('#mrQrCreate');
    if(tab==='group'){
      const gid=m.querySelector('input[name="mrQrGroup"]:checked')?.value;
      if(!gid)return toast('Выберите группу');
      btn.disabled=true;btn.textContent='Создаём групповой урок…';
      try{await window.MathroomGroups.startQuickGroup(gid);m.remove()}
      catch(err){fail(err);btn.disabled=false;btn.textContent='Создать комнату'}
      return;
    }
    let st=null;
    if(tab==='existing'){
      const id=m.querySelector('input[name="mrQrStudent"]:checked')?.value;
      if(!id)return toast('Выберите ученика');
      st=S.students.find(x=>String(x.id)===String(id));
    }else{
      const name=m.querySelector('#mrQrName').value.trim();
      if(!name)return toast('Укажите имя ученика');
      btn.disabled=true;btn.textContent='Создаём…';
      const {data,error}=await sb.from('students').insert({teacher_id:S.user.id,name,grade:Number(m.querySelector('#mrQrGrade').value),group_name:'',access_token:token()}).select('*').single();
      if(error){btn.disabled=false;btn.textContent='Создать комнату';return fail(error)}
      st=data;
    }
    if(!st)return toast('Ученик не найден');
    btn.disabled=true;btn.textContent='Открываем…';
    try{
      let lesson=(S.lessons||[]).find(x=>String(x.student_id)===String(st.id)&&x.status==='in_progress');
      if(!lesson){
        const {data,error}=await sb.from('lessons').insert({teacher_id:S.user.id,student_id:st.id,topic_id:null,status:'in_progress',started_at:new Date().toISOString(),duration_minutes:60}).select('*,students(name,grade),topics(title)').single();
        if(error)throw error;
        lesson=data;
        // в быстрой комнате ученик сразу может свободно писать на доске
        try{localStorage.setItem(`mathroom.board.classroom.${lesson.id}`,JSON.stringify({mode:'open',follow:true}))}catch{}
      }else toast('У ученика уже идёт урок — открываем его');
      await loadTeacher();
      st=S.students.find(x=>String(x.id)===String(st.id))||st;
      m.remove();
      await startLesson(lesson);
      quickRoomInviteModal(st);
    }catch(err){btn.disabled=false;btn.textContent='Создать комнату';fail(err)}
  };
}
window.MathroomQuickRoom={open:openQuickRoom,invite:quickRoomInviteModal};
function renderStudents(){
  const all=(S.students||[]).slice();
  const classes=[...new Set(all.map(s=>Number(s.grade)).filter(Boolean))].sort((a,b)=>a-b);
  const namedGroups=[...new Set(all.map(s=>String(s.group_name||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ru'));
  const activeCount=all.filter(s=>s.active!==false).length;
  const activePct=all.length?Math.round(activeCount*100/all.length):0;
  const state={query:'',grade:'all',group:'all',status:'all',sort:'grade',collapsed:new Set()};

  const initials=name=>String(name||'?').trim().split(/\s+/).filter(Boolean).slice(0,2).map(x=>x.charAt(0).toUpperCase()).join('')||'?';
  const studentLessons=id=>(S.lessons||[]).filter(l=>String(l.student_id)===String(id));
  const studentMeta=st=>{
    const lessons=studentLessons(st.id);
    const completed=lessons.filter(l=>l.status==='completed');
    const total=lessons.filter(l=>['assigned','in_progress','completed'].includes(l.status)).length;
    const progress=total?Math.round(completed.length*100/total):0;
    const dates=lessons.map(l=>l.completed_at||l.started_at||l.scheduled_at).filter(Boolean).map(v=>new Date(v)).filter(d=>!Number.isNaN(d.getTime())).sort((a,b)=>b-a);
    return {completed:completed.length,total,progress,last:dates[0]||null};
  };
  const ago=d=>{
    if(!d)return 'Нет занятий';
    const ms=Date.now()-d.getTime();
    if(ms<0)return dateLong(d.toISOString());
    const min=Math.floor(ms/60000);
    if(min<2)return 'Только что';
    if(min<60)return `${min} мин назад`;
    const h=Math.floor(min/60);
    if(h<24)return `${h} ч назад`;
    const days=Math.floor(h/24);
    if(days<30)return `${days} дн. назад`;
    return d.toLocaleDateString('ru-RU',{day:'2-digit',month:'short',year:d.getFullYear()!==new Date().getFullYear()?'numeric':undefined});
  };
  const gradeTone=()=> 'brand';
  const studentStatIcon=kind=>{
    const common='class="mr-stat-icon-svg" viewBox="0 0 56 56" aria-hidden="true" focusable="false"';
    if(kind==='people')return `<svg ${common}>
      <circle class="mr-stat-orange-fill" cx="22" cy="20" r="8"/>
      <circle class="mr-stat-orange-fill" cx="36" cy="20" r="8"/>
      <path class="mr-stat-orange-fill" d="M10 45c1.2-10.2 7.1-15.5 14.5-15.5S37.8 34.8 39 45H10Z"/>
      <circle class="mr-stat-ink" cx="19" cy="18" r="7"/>
      <circle class="mr-stat-ink" cx="35" cy="18" r="7"/>
      <path class="mr-stat-ink" d="M8.5 44c.9-10 6.3-15.2 13.6-15.2 4.6 0 8.3 1.9 10.7 5.7"/>
      <path class="mr-stat-ink" d="M28.3 34.5c2.4-3.8 5.7-5.7 9.7-5.7 6.2 0 10.7 4.4 11.5 15.2"/>
      <path class="mr-stat-ink" d="M8.5 44h41"/>
    </svg>`;
    if(kind==='class')return `<svg ${common}>
      <rect class="mr-stat-orange-fill" x="29" y="8" width="17" height="40" rx="5"/>
      <rect class="mr-stat-orange-fill" x="21" y="12" width="17" height="40" rx="5" opacity=".72"/>
      <path class="mr-stat-ink" d="M8 12.5c7.8-2.8 15.2-1.7 20 2.4v32.2c-4.8-4.1-12.2-5.2-20-2.4V12.5Z"/>
      <path class="mr-stat-ink" d="M48 12.5c-7.8-2.8-15.2-1.7-20 2.4v32.2c4.8-4.1 12.2-5.2 20-2.4V12.5Z"/>
      <path class="mr-stat-ink" d="M28 15v32"/>
    </svg>`;
    if(kind==='group')return `<svg ${common}>
      <circle class="mr-stat-orange" cx="37.5" cy="18" r="7"/>
      <circle class="mr-stat-orange" cx="41" cy="35" r="10"/>
      <circle class="mr-stat-ink" cx="20" cy="18" r="7"/>
      <circle class="mr-stat-ink" cx="34" cy="19" r="6"/>
      <path class="mr-stat-ink" d="M7.5 44c1-9.3 5.7-14 12.7-14 7.2 0 11.9 4.7 12.8 14H7.5Z"/>
      <path class="mr-stat-ink" d="M29.5 32.4c1.8-2.2 4.4-3.4 7.5-3.4 6.2 0 10.3 4.7 11.2 14.1"/>
    </svg>`;
    return `<svg ${common}>
      <rect class="mr-stat-ink" x="7" y="30" width="9" height="17" rx="4.5"/>
      <rect class="mr-stat-ink" x="21" y="21" width="9" height="26" rx="4.5"/>
      <rect class="mr-stat-orange-fill" x="35" y="8" width="10" height="39" rx="5"/>
      <rect class="mr-stat-ink" x="38" y="16" width="9" height="31" rx="4.5"/>
    </svg>`;
  };
  const studentUiIcon=kind=>{
    const common='class="mr-student-ui-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"';
    if(kind==='chevron')return `<svg ${common}><path d="M9 6l6 6-6 6"/></svg>`;
    if(kind==='collapse')return `<svg ${common}><path d="M6 14l6-6 6 6"/></svg>`;
    if(kind==='link')return `<svg ${common}><path d="M9.4 14.6l5.2-5.2"/><path d="M7.1 17.8l-1 .9a4 4 0 0 1-5.7-5.6l3.1-3.2a4 4 0 0 1 5.7 0"/><path d="M16.9 6.2l1-.9a4 4 0 0 1 5.7 5.6l-3.1 3.2a4 4 0 0 1-5.7 0"/></svg>`;
    if(kind==='profile')return `<svg ${common}><circle cx="10" cy="8" r="3"/><path d="M4 19c.7-4 2.7-6 6-6s5.3 2 6 6"/><path class="mr-ui-icon-accent" d="M18 9v6M15 12h6"/></svg>`;
    if(kind==='refresh')return `<svg ${common}><path d="M19 7V3l-2 2a8 8 0 1 0 2.2 8"/><path class="mr-ui-icon-accent" d="M19 3h-4"/></svg>`;
    if(kind==='more')return `<svg ${common}><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>`;
    return '';
  };

  const filterGlyph=kind=>{
    const common='class="mr-student-filter-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false"';
    if(kind==='grade')return `<svg ${common}><path d="M3 9.5 12 5l9 4.5-9 4.5-9-4.5Z"/><path d="M7 12v4.2c2.8 1.8 7.2 1.8 10 0V12"/><path class="accent" d="M20 10v5"/></svg>`;
    if(kind==='group')return `<svg ${common}><circle cx="9" cy="8" r="3"/><circle class="accent" cx="16.5" cy="9" r="2.5"/><path d="M3.5 19c.7-4 2.6-6 5.7-6 3.2 0 5.2 2 5.8 6"/><path class="accent" d="M14 14c3.6-.5 5.8 1.2 6.5 5"/></svg>`;
    return `<svg ${common}><circle cx="12" cy="12" r="7.5"/><path class="accent" d="m8.7 12.2 2.1 2.1 4.6-5"/></svg>`;
  };
  const classFilterRows=[{value:'all',label:'Все классы',count:all.length},...classes.map(g=>({value:String(g),label:`${g} класс`,count:all.filter(s=>Number(s.grade)===g).length}))];
  const groupFilterRows=[{value:'all',label:'Все группы',count:all.length},{value:'__none__',label:'Без группы',count:all.filter(s=>!String(s.group_name||'').trim()).length},...namedGroups.map(g=>({value:g,label:g,count:all.filter(s=>String(s.group_name||'').trim()===g).length}))];
  const statusFilterRows=[
    {value:'all',label:'Все ученики',count:all.length},
    {value:'active',label:'Активные',count:activeCount},
    {value:'inactive',label:'Неактивные',count:all.length-activeCount}
  ];
  const filterControlHtml=(id,kind,title,rows)=>`<div class="mr-student-segment-filter" data-student-filter="${kind}">
    <span class="mr-student-filter-label">${title}</span>
    <select id="${id}" class="mr-student-filter-native" tabindex="-1" aria-hidden="true">${rows.map(r=>`<option value="${esc(r.value)}">${esc(r.label)}</option>`).join('')}</select>
    <button class="mr-student-filter-trigger" type="button" data-student-filter-trigger aria-expanded="false">
      <span class="mr-student-filter-trigger-icon">${filterGlyph(kind)}</span>
      <span class="mr-student-filter-trigger-copy"><b data-student-filter-value>${esc(rows[0]?.label||'')}</b><small>${kind==='grade'?'Фильтр по классу':kind==='group'?'Фильтр по группе':'Фильтр по статусу'}</small></span>
      <span class="mr-student-filter-chevron">⌄</span>
    </button>
    <div class="mr-student-filter-popover" data-student-filter-popover hidden>
      <div class="mr-student-filter-pop-head"><span>${filterGlyph(kind)}</span><div><b>${title}</b><small>${rows.length} вариантов</small></div></div>
      <div class="mr-student-filter-segments">${rows.map((r,i)=>`<button type="button" class="${i===0?'active':''}" data-student-filter-option="${esc(r.value)}"><span>${esc(r.label)}</span><em>${r.count}</em></button>`).join('')}</div>
    </div>
  </div>`;

  const content=`
    <div class="mr-students-directory">
      <section class="mr-students-commandbar">
        <label class="mr-students-search"><span aria-hidden="true">⌕</span><input id="studentDirectorySearch" type="search" autocomplete="off" placeholder="Поиск по имени, классу или группе..."><kbd>Ctrl K</kbd></label>
        <button class="btn" type="button" id="mrStudentsOpenGroups">Группы (${(S.groups||[]).filter(g=>g.active!==false).length})</button><button class="btn primary mr-students-add" id="addStudentDirectory">+&nbsp;&nbsp;Добавить ученика</button>
      </section>
      <section class="mr-students-overview">
        <div class="mr-student-stat"><span class="icon people">${studentStatIcon('people')}</span><div><b>${all.length}</b><small>Всего учеников</small></div></div>
        <div class="mr-student-stat"><span class="icon class">${studentStatIcon('class')}</span><div><b>${classes.length}</b><small>Классов</small></div></div>
        <div class="mr-student-stat"><span class="icon group">${studentStatIcon('group')}</span><div><b>${(S.groups||[]).filter(g=>g.active!==false).length}</b><small>Учебных групп</small></div></div>
        <div class="mr-student-stat"><span class="icon active">${studentStatIcon('active')}</span><div><b>${activePct}%</b><small>Активных</small></div></div>
        <div class="mr-student-filters mr-student-filters-v5">
          ${filterControlHtml('studentGradeFilter','grade','Класс',classFilterRows)}
          ${filterControlHtml('studentGroupFilter','group','Группа',groupFilterRows)}
          ${filterControlHtml('studentStatusFilter','status','Статус',statusFilterRows)}
        </div>
      </section>
      <section class="mr-students-classes">
        <div class="mr-students-section-head"><div><h2>Классы</h2><span class="mr-students-count">${classes.length}</span></div><label class="mr-students-sort">Сортировка<select id="studentSort"><option value="grade">По классу</option><option value="name">По имени</option><option value="activity">По активности</option></select></label></div>
        <div class="mr-class-card-grid" id="studentClassCards"></div>
      </section>
      <section class="mr-students-list-section">
        <div class="mr-students-section-head"><div><h2>Список учеников</h2><span class="mr-students-count" id="studentFoundCount">${all.length}</span></div><button class="mr-students-clear-filter" id="studentClearFilters" type="button">Сбросить фильтры</button></div>
        <div id="studentDirectoryResults"></div>
      </section>
    </div>`;

  app.innerHTML=shell(content,'Ученики','Управляйте учениками, классами, группами и доступами к Mathroom');
  bindShell();
  document.getElementById('mrStudentsOpenGroups')?.addEventListener('click',()=>{S.view='groups';renderTeacher()});

  const search=document.getElementById('studentDirectorySearch');
  const gradeFilter=document.getElementById('studentGradeFilter');
  const groupFilter=document.getElementById('studentGroupFilter');
  const statusFilter=document.getElementById('studentStatusFilter');
  const sort=document.getElementById('studentSort');
  const results=document.getElementById('studentDirectoryResults');
  const classCards=document.getElementById('studentClassCards');
  const found=document.getElementById('studentFoundCount');

  const closeStudentMoreMenus=(except=null)=>{
    document.querySelectorAll('.mr-student-more.is-open').forEach(menu=>{
      if(menu===except)return;
      menu.classList.remove('is-open');
      const trigger=menu.querySelector('[data-student-more-trigger]');
      const panel=menu.querySelector('[data-student-more-panel]');
      if(trigger)trigger.setAttribute('aria-expanded','false');
      if(panel)panel.hidden=true;
    });
  };
  if(window.__mrStudentMoreOutsideHandler){
    document.removeEventListener('pointerdown',window.__mrStudentMoreOutsideHandler,true);
    document.removeEventListener('focusin',window.__mrStudentMoreOutsideHandler,true);
  }
  if(window.__mrStudentMoreEscapeHandler){
    document.removeEventListener('keydown',window.__mrStudentMoreEscapeHandler,true);
  }
  window.__mrStudentMoreOutsideHandler=function studentMoreOutside(e){
    if(S.view!=='students')return;
    if(e.target?.closest?.('[data-student-more-trigger]'))return;
    if(e.target?.closest?.('[data-student-more-panel]'))return;
    closeStudentMoreMenus();
  };
  window.__mrStudentMoreEscapeHandler=function studentMoreEscape(e){
    if(S.view==='students'&&e.key==='Escape')closeStudentMoreMenus();
  };
  document.addEventListener('pointerdown',window.__mrStudentMoreOutsideHandler,true);
  document.addEventListener('focusin',window.__mrStudentMoreOutsideHandler,true);
  document.addEventListener('keydown',window.__mrStudentMoreEscapeHandler,true);

  const filterRowsByKind={grade:classFilterRows,group:groupFilterRows,status:statusFilterRows};
  const syncStudentFilterWidget=(select)=>{
    const widget=select?.closest('.mr-student-segment-filter');if(!widget)return;
    const rows=filterRowsByKind[widget.dataset.studentFilter]||[];
    const current=rows.find(r=>String(r.value)===String(select.value))||rows[0];
    const valueEl=widget.querySelector('[data-student-filter-value]');if(valueEl)valueEl.textContent=current?.label||'';
    widget.querySelectorAll('[data-student-filter-option]').forEach(b=>b.classList.toggle('active',String(b.dataset.studentFilterOption)===String(select.value)));
  };
  const bindStudentFilterWidget=(select)=>{
    const widget=select?.closest('.mr-student-segment-filter');if(!widget)return;
    const trigger=widget.querySelector('[data-student-filter-trigger]');
    const pop=widget.querySelector('[data-student-filter-popover]');
    const close=()=>{pop.hidden=true;trigger.classList.remove('open');trigger.setAttribute('aria-expanded','false')};
    const open=()=>{document.querySelectorAll('.mr-student-filter-popover:not([hidden])').forEach(x=>{if(x!==pop)x.hidden=true});document.querySelectorAll('.mr-student-filter-trigger.open').forEach(x=>{if(x!==trigger){x.classList.remove('open');x.setAttribute('aria-expanded','false')}});pop.hidden=false;trigger.classList.add('open');trigger.setAttribute('aria-expanded','true')};
    trigger.onclick=()=>pop.hidden?open():close();
    widget.querySelectorAll('[data-student-filter-option]').forEach(b=>b.onclick=()=>{select.value=b.dataset.studentFilterOption;select.dispatchEvent(new Event('change',{bubbles:true}));syncStudentFilterWidget(select);close()});
    document.addEventListener('pointerdown',function outside(e){if(!document.body.contains(widget)){document.removeEventListener('pointerdown',outside);return}if(!widget.contains(e.target))close()});
    syncStudentFilterWidget(select);
  };
  [gradeFilter,groupFilter,statusFilter].forEach(bindStudentFilterWidget);
  const syncAllStudentFilters=()=>[gradeFilter,groupFilter,statusFilter].forEach(syncStudentFilterWidget);

  const openStudentEditor=(st=null)=>{
    const groupOptions=[...new Set((S.students||[]).map(x=>String(x.group_name||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ru'));
    const m=modal(`
      <div class="mr-card-head"><div><span class="pill">${st?'Профиль':'Новый ученик'}</span><h2>${st?'Изменить ученика':'Добавить ученика'}</h2><p class="muted">Имя, класс и группа используются для быстрого поиска и организации списка.</p></div></div>
      <form id="studentDirectoryForm" class="mr-student-edit-form">
        <div class="field"><label>Имя</label><input id="sdName" required autocomplete="off" value="${st?esc(st.name):''}" placeholder="Иван Петров"></div>
        <div class="grid cols2">
          <div class="field"><label>Класс</label><select id="sdGrade">${Array.from({length:11},(_,i)=>`<option value="${i+1}" ${Number(st?.grade)===i+1?'selected':''}>${i+1} класс</option>`).join('')}</select></div>
          <div class="field"><label>Метка группы (старый формат)</label><input id="sdGroup" list="studentGroupNames" value="${st?esc(st.group_name||''):''}" placeholder="Например, ОГЭ или Олимпиада"><datalist id="studentGroupNames">${groupOptions.map(g=>`<option value="${esc(g)}"></option>`).join('')}</datalist></div>
        </div>
        ${st?`<div class="field"><label>Статус</label><select id="sdActive"><option value="1" ${st.active!==false?'selected':''}>Активный ученик</option><option value="0" ${st.active===false?'selected':''}>Неактивный</option></select></div>`:''}
        <div class="actions"><button class="btn primary" type="submit">${st?'Сохранить':'Добавить ученика'}</button><button class="btn" type="button" id="studentDirectoryCancel">Отмена</button></div>
      </form>`,'wide-modal');
    m.querySelector('#studentDirectoryCancel').onclick=()=>m.remove();
    m.querySelector('#studentDirectoryForm').onsubmit=async e=>{
      e.preventDefault();
      const name=m.querySelector('#sdName').value.trim();
      if(!name)return toast('Укажи имя ученика');
      const body={name,grade:Number(m.querySelector('#sdGrade').value),group_name:m.querySelector('#sdGroup').value.trim()};
      if(st)body.active=m.querySelector('#sdActive').value==='1';
      else{body.teacher_id=S.user.id;body.access_token=token()}
      const req=st?sb.from('students').update(body).eq('id',st.id):sb.from('students').insert(body);
      const {error}=await req;
      if(error)return fail(error);
      m.remove();await loadTeacher();renderStudents();toast(st?'Ученик обновлён':'Ученик создан');
    };
    setTimeout(()=>m.querySelector('#sdName')?.focus(),0);
  };

  const bindRowActions=()=>{
    results.querySelectorAll('.mr-student-more').forEach(menu=>{
      const trigger=menu.querySelector('[data-student-more-trigger]');
      const panel=menu.querySelector('[data-student-more-panel]');
      if(!trigger||!panel)return;
      trigger.onclick=e=>{
        e.preventDefault();e.stopPropagation();
        const wasOpen=menu.classList.contains('is-open');
        closeStudentMoreMenus();
        if(!wasOpen){
          menu.classList.add('is-open');
          trigger.setAttribute('aria-expanded','true');
          panel.hidden=false;
        }
      };
    });
    results.querySelectorAll('[data-profile]').forEach(b=>b.onclick=()=>{closeStudentMoreMenus();S.selectedStudent=b.dataset.profile;S.view='profile';renderTeacher()});
    results.querySelectorAll('[data-copy]').forEach(b=>b.onclick=async()=>{closeStudentMoreMenus();const st=S.students.find(x=>x.id===b.dataset.copy);if(!st)return;await copyText(studentLink(st));toast('Ссылка скопирована')});
    results.querySelectorAll('[data-edit-student]').forEach(b=>b.onclick=()=>{closeStudentMoreMenus();const st=S.students.find(x=>x.id===b.dataset.editStudent);if(st)openStudentEditor(st)});
    results.querySelectorAll('[data-rotate]').forEach(b=>b.onclick=async()=>{if(!confirm('Старая ссылка перестанет работать. Продолжить?'))return;const {error}=await sb.rpc('rotate_student_access',{p_student_id:b.dataset.rotate});if(error)return fail(error);await loadTeacher();renderStudents();toast('Новая ссылка создана')});
    results.querySelectorAll('[data-delete]').forEach(b=>b.onclick=async()=>{if(!confirm('Удалить ученика и его данные?'))return;const {error}=await sb.from('students').delete().eq('id',b.dataset.delete);if(error)return fail(error);await loadTeacher();renderStudents();toast('Ученик удалён')});
    results.querySelectorAll('[data-class-toggle]').forEach(b=>b.onclick=()=>{const g=String(b.dataset.classToggle);if(state.collapsed.has(g))state.collapsed.delete(g);else state.collapsed.add(g);paint()});
  };

  const paint=()=>{
    syncAllStudentFilters();
    const q=state.query.trim().toLocaleLowerCase('ru');
    let rows=(S.students||[]).filter(st=>{
      const group=String(st.group_name||'').trim();
      const hay=[st.name,`${st.grade} класс`,`${st.grade} кл`,group].join(' ').toLocaleLowerCase('ru');
      if(q&&!hay.includes(q))return false;
      if(state.grade!=='all'&&Number(st.grade)!==Number(state.grade))return false;
      if(state.group==='__none__'&&group)return false;
      if(state.group!=='all'&&state.group!=='__none__'&&group!==state.group)return false;
      if(state.status==='active'&&st.active===false)return false;
      if(state.status==='inactive'&&st.active!==false)return false;
      return true;
    });
    rows.sort((a,b)=>{
      if(state.sort==='name')return String(a.name).localeCompare(String(b.name),'ru');
      if(state.sort==='activity'){const am=studentMeta(a).last?.getTime()||0,bm=studentMeta(b).last?.getTime()||0;return bm-am||String(a.name).localeCompare(String(b.name),'ru')}
      return Number(a.grade)-Number(b.grade)||String(a.name).localeCompare(String(b.name),'ru');
    });
    found.textContent=String(rows.length);

    classCards.innerHTML=classes.map(g=>{
      const members=(S.students||[]).filter(s=>Number(s.grade)===g);
      const active=members.filter(s=>s.active!==false).length;
      const pct=members.length?Math.round(active*100/members.length):0;
      const selected=state.grade!=='all'&&Number(state.grade)===g;
      return `<button class="mr-class-card tone-${gradeTone(g)} ${selected?'selected':''}" data-grade-card="${g}" type="button"><span class="mr-class-icon">${g}</span><span class="mr-class-copy"><b>${g} класс</b><small>${members.length} ${members.length===1?'ученик':members.length<5?'ученика':'учеников'}</small><em><i style="width:${pct}%"></i></em><small>${pct}% активных</small></span><span class="mr-class-arrow">${studentUiIcon('chevron')}</span></button>`;
    }).join('')||'<div class="empty">Классов пока нет.</div>';
    classCards.querySelectorAll('[data-grade-card]').forEach(b=>b.onclick=()=>{const g=b.dataset.gradeCard;state.grade=state.grade===g?'all':g;gradeFilter.value=state.grade;paint()});

    const grouped=new Map();
    for(const st of rows){const g=Number(st.grade)||0;if(!grouped.has(g))grouped.set(g,[]);grouped.get(g).push(st)}
    results.innerHTML=rows.length?[...grouped.entries()].map(([g,members])=>{
      const collapsed=state.collapsed.has(String(g));
      return `<section class="mr-student-grade-block ${collapsed?'collapsed':''}">
        <button class="mr-student-grade-head" data-class-toggle="${g}" type="button"><span class="mr-grade-chip tone-${gradeTone(g)}">${g}</span><span><b>${g} класс</b><small>${members.length} ${members.length===1?'ученик':members.length<5?'ученика':'учеников'}</small></span><span class="mr-grade-chevron">${studentUiIcon('collapse')}</span></button>
        <div class="mr-student-table">
          <div class="mr-student-table-head"><span>Ученик</span><span>Группа</span><span>Прогресс</span><span>Последняя активность</span><span>Доступ</span><span>Действия</span></div>
          ${members.map(st=>{
            const meta=studentMeta(st),group=String(st.group_name||'').trim();
            return `<article class="mr-student-directory-row ${st.active===false?'inactive':''}">
              <div class="mr-student-identity"><span class="mr-student-avatar tone-${gradeTone(st.grade)}">${esc(initials(st.name))}</span><div><b>${esc(st.name)}</b><small>${st.grade} класс${st.active===false?' · неактивен':''}</small></div></div>
              <div class="mr-student-group-cell">${group?`<span>${esc(group)}</span>`:'<span class="empty-group">Без группы</span>'}</div>
              <div class="mr-student-progress-cell"><b>${meta.completed} завершено</b><div><i style="width:${meta.progress}%"></i></div><small>${meta.total?meta.progress+'%':'нет уроков'}</small></div>
              <div class="mr-student-activity-cell"><span class="${st.active===false?'off':'on'}"></span><div><b>${esc(ago(meta.last))}</b><small>${meta.last?meta.last.toLocaleDateString('ru-RU',{day:'2-digit',month:'short'}):'—'}</small></div></div>
              <div class="mr-student-link-cell"><button type="button" data-copy="${st.id}" title="Скопировать персональную ссылку" aria-label="Скопировать персональную ссылку">${studentUiIcon('link')}</button></div>
              <div class="mr-student-row-actions"><button class="btn sm primary mr-student-profile-action" data-profile="${st.id}">${studentUiIcon('profile')}<span>Профиль</span></button><button class="btn sm mr-student-refresh-action" data-rotate="${st.id}">${studentUiIcon('refresh')}<span>Новая ссылка</span></button><div class="mr-student-more"><button type="button" class="mr-student-more-trigger" data-student-more-trigger aria-haspopup="menu" aria-expanded="false" title="Ещё" aria-label="Ещё действия">${studentUiIcon('more')}</button><div class="mr-student-more-popover" data-student-more-panel role="menu" hidden><button type="button" data-edit-student="${st.id}" role="menuitem">Редактировать</button><button type="button" data-copy="${st.id}" role="menuitem">Копировать ссылку</button><button type="button" class="danger" data-delete="${st.id}" role="menuitem">Удалить ученика</button></div></div></div>
            </article>`;
          }).join('')}
        </div>
      </section>`;
    }).join(''):'<div class="mr-students-empty"><span>⌕</span><h3>Ничего не найдено</h3><p>Измени запрос или сбрось фильтры.</p></div>';
    bindRowActions();
  };

  search.oninput=()=>{state.query=search.value;paint()};
  gradeFilter.onchange=()=>{state.grade=gradeFilter.value;paint()};
  groupFilter.onchange=()=>{state.group=groupFilter.value;paint()};
  statusFilter.onchange=()=>{state.status=statusFilter.value;paint()};
  sort.onchange=()=>{state.sort=sort.value;paint()};
  document.getElementById('studentClearFilters').onclick=()=>{state.query='';state.grade='all';state.group='all';state.status='all';state.sort='grade';search.value='';gradeFilter.value='all';groupFilter.value='all';statusFilter.value='all';sort.value='grade';syncAllStudentFilters();paint()};
  document.getElementById('addStudentDirectory').onclick=()=>openStudentEditor();
  document.addEventListener('keydown',function studentDirectoryShortcut(e){if(S.view!=='students'){document.removeEventListener('keydown',studentDirectoryShortcut);return}if((e.ctrlKey||e.metaKey)&&String(e.key).toLowerCase()==='k'){e.preventDefault();search.focus();search.select()}});
  paint();
}

async function profileAnalytics(studentId){
  const hs=S.homeworks.filter(x=>x.student_id===studentId),ts=S.tests.filter(x=>x.student_id===studentId),ls=S.lessons.filter(x=>x.student_id===studentId);
  const idsH=hs.map(x=>x.id),idsT=ts.map(x=>x.id);let items=[];
  if(idsH.length){const {data}=await sb.from('homework_items').select('homework_id,is_correct,category,tags,difficulty').in('homework_id',idsH);items.push(...(data||[]))}
  if(idsT.length){const {data}=await sb.from('test_items').select('test_id,is_correct,category,tags,difficulty').in('test_id',idsT);items.push(...(data||[]))}
  const {data:reportsRaw,error:reportsError}=await sb.from('lesson_reports').select('*').eq('student_id',studentId).order('created_at',{ascending:true});
  const reports=reportsError?[]:(reportsRaw||[]);
  const cats={};for(const x of items.filter(x=>x.is_correct!==null)){const key=x.category||'Без категории';cats[key]??={ok:0,total:0};cats[key].total++;if(x.is_correct)cats[key].ok++}
  const weak=Object.entries(cats).map(([name,v])=>({name,score:Math.round(v.ok*100/v.total),total:v.total})).sort((a,b)=>a.score-b.score).slice(0,5);
  const liveCats={},liveTags={};
  for(const r of reports){
    for(const [name,v] of Object.entries(r.category_stats||{})){const a=liveCats[name]??={solved:0,hard:0,later:0,pending:0,total:0};for(const k of ['solved','hard','later','pending','total'])a[k]+=Number(v?.[k]||0)}
    for(const [name,v] of Object.entries(r.tag_stats||{})){const a=liveTags[name]??={solved:0,hard:0,later:0,pending:0,total:0};for(const k of ['solved','hard','later','pending','total'])a[k]+=Number(v?.[k]||0)}
  }
  const rankFocus=map=>Object.entries(map).map(([name,v])=>{const reviewed=v.solved+v.hard+v.later;const confidence=reviewed?Math.round(v.solved*100/reviewed):0;const attention=v.hard+v.later;return{name,...v,reviewed,confidence,attention}}).filter(x=>x.reviewed>0).sort((a,b)=>b.attention-a.attention||a.confidence-b.confidence).slice(0,6);
  const weakLive=rankFocus(liveCats),weakTags=rankFocus(liveTags);
  const vals=reports.map(r=>Number(r.solved_percent||0));
  const recent=vals.slice(-3),previous=vals.slice(-6,-3);
  const mean=a=>a.length?Math.round(a.reduce((x,y)=>x+y,0)/a.length):null;
  const recentAvg=mean(recent),previousAvg=mean(previous),trendDelta=recentAvg!=null&&previousAvg!=null?recentAvg-previousAvg:null;
  const totalSeconds=reports.reduce((sum,r)=>sum+Number(r.duration_seconds||0),0);
  return {hs,ts,ls,reports,weak,weakLive,weakTags,avgHw:avg(hs.map(x=>x.score)),avgTest:avg(ts.map(x=>x.score)),completed:ls.filter(x=>x.status==='completed').length,recentAvg,previousAvg,trendDelta,totalSeconds};
}
function reportTrendHtml(a){
  const recent=(a.reports||[]).slice(-8);if(!recent.length)return '<div class="empty">Динамика появится после завершённых уроков.</div>';
  return `<div class="mr-trend-chart">${recent.map(r=>{const pct=Math.max(0,Math.min(100,Number(r.solved_percent||0)));const lesson=S.lessons.find(l=>l.id===r.lesson_id);const label=lesson?.topics?.title||'Урок';return `<div class="mr-trend-col" title="${esc(label)} · ${pct}%"><span>${pct}%</span><div class="mr-trend-track"><i style="height:${Math.max(4,pct)}%"></i></div><small>${new Date(r.created_at).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit'})}</small></div>`}).join('')}</div>`;
}
async function renderStudentProfile(studentId){
  const st=S.students.find(x=>x.id===studentId);if(!st){S.view='students';return renderTeacher()}
  const a=await profileAnalytics(studentId);const upcoming=S.lessons.filter(x=>x.student_id===studentId&&x.status==='assigned'&&x.scheduled_at&&new Date(x.scheduled_at)>new Date()).slice(0,3);
  const focusCats=a.weakLive.length?a.weakLive.map(x=>x.name):a.weak.map(x=>x.name);
  const focusTags=a.weakTags.map(x=>x.name);
  const recommendations=S.exercises.filter(e=>e.kind==='task'&&(focusCats.includes(e.category)||(e.tags||[]).some(t=>focusTags.includes(t)))).sort((x,y)=>(x.use_count||0)-(y.use_count||0)).slice(0,6);
  const trend=a.trendDelta==null?'Недостаточно данных':`${a.trendDelta>0?'↑':a.trendDelta<0?'↓':'→'} ${a.trendDelta>0?'+':''}${a.trendDelta} п.п.`;
  const trendClass=a.trendDelta==null?'':a.trendDelta>0?'good':a.trendDelta<0?'warn':'';
  const hours=(a.totalSeconds/3600).toFixed(a.totalSeconds>=36000?0:1);
  const focusHtml=a.weakLive.length?a.weakLive.map(w=>`<div class="progress-row"><div class="progress-head"><b>${esc(w.name)}</b><b>${w.confidence}% уверенно</b></div><div class="progress-track"><div class="progress-fill" style="width:${w.confidence}%"></div></div><div class="small muted">На уроках: ${w.reviewed} · сложно/позже: ${w.attention}</div></div>`).join(''):(a.weak.length?a.weak.map(w=>`<div class="progress-row"><div class="progress-head"><b>${esc(w.name)}</b><b>${w.score}%</b></div><div class="progress-track"><div class="progress-fill" style="width:${w.score}%"></div></div><div class="small muted">${w.total} проверенных задач</div></div>`).join(''):'<div class="empty">Статистика появится после выполненных работ и уроков.</div>');
  const pathSuggestion=suggestedTopicForStudent(studentId);
  app.innerHTML=shell(`<div class="actions" style="margin-bottom:14px"><button class="btn" id="backStudents">← Ученики</button><button class="btn" id="profileLink">Скопировать ссылку</button><button class="btn primary" id="profileHistory">История уроков</button></div><div class="card student-profile-head"><div><span class="pill">${st.grade} класс</span><h2>${esc(st.name)}</h2></div><div class="profile-edit"><input id="profileName" value="${esc(st.name)}"><select id="profileGrade">${Array.from({length:11},(_,i)=>`<option ${i+1===st.grade?'selected':''}>${i+1}</option>`).join('')}</select><input id="profileGroup" value="${esc(st.group_name||'')}" placeholder="Группа"><button class="btn sm" id="saveProfile">Сохранить</button></div></div><div class="grid cols4 profile-metrics"><div class="card"><div class="muted">Уроков завершено</div><div class="metric">${a.completed}</div></div><div class="card"><div class="muted">Уверенно за 3 урока</div><div class="metric">${a.recentAvg==null?'—':a.recentAvg+'%'}</div><div class="small ${trendClass}">${trend}</div></div><div class="card"><div class="muted">Средний тест</div><div class="metric">${a.avgTest==null?'—':a.avgTest+'%'}</div></div><div class="card"><div class="muted">Времени занятий</div><div class="metric">${a.totalSeconds?hours+' ч':'—'}</div></div></div>${pathSuggestion?`<div class="card mr-profile-next-topic"><div><span class="pill">Следующая тема по программе</span><h2>${esc(pathSuggestion.topic.title)}</h2><p class="muted">${pathSuggestion.topic.grade} класс · ${esc(topicTrack(pathSuggestion.topic))}${pathSuggestion.after?` · после «${esc(pathSuggestion.after.title)}»`:''}</p></div><div class="actions"><button class="btn" id="profileNextTopic">Открыть тему</button><button class="btn primary" id="profileScheduleNext">Запланировать</button></div></div>`:''}<div class="grid cols2" style="margin-top:16px"><div class="card"><div class="mr-card-head"><h2>Динамика уроков</h2><span class="pill">последние ${Math.min(8,a.reports.length)}</span></div>${reportTrendHtml(a)}</div><div class="card"><h2>Что требует внимания</h2>${focusHtml}${a.weakTags.length?`<div class="mr-tag-cloud">${a.weakTags.slice(0,8).map(t=>`<span class="pill">#${esc(t.name)} · ${t.attention}</span>`).join('')}</div>`:''}</div></div><div class="grid cols2" style="margin-top:16px"><div class="card"><h2>Рекомендации на следующий урок</h2>${recommendations.length?recommendations.map(e=>`<div class="item-box"><b>${esc(e.title||'Задача')}</b><div class="small muted">${esc(e.category||'')} · ${diffLabel(e.difficulty)} ${(e.tags||[]).map(t=>'#'+esc(t)).join(' ')}</div><div class="prewrap">${nl(e.content)}</div></div>`).join(''):'<div class="empty">Пока нет данных для рекомендаций.</div>'}</div><div class="card"><h2>Последние отчёты</h2>${a.reports.length?a.reports.slice(-5).reverse().map(r=>{const l=S.lessons.find(x=>x.id===r.lesson_id);return `<div class="mr-report-mini"><div><b>${esc(l?.topics?.title||'Урок')}</b><span>${new Date(r.created_at).toLocaleDateString('ru-RU')}</span></div><div class="actions"><span class="pill">✓ ${r.solved_count}/${r.queue_total}</span><span class="pill">${Math.round(Number(r.solved_percent||0))}% уверенно</span></div>${r.public_focus?`<p class="small muted">Повторить: ${esc(r.public_focus)}</p>`:''}</div>`}).join(''):'<div class="empty">Отчётов пока нет.</div>'}</div></div><div class="section-title"><h2>Ближайшие уроки</h2></div><div class="list">${upcoming.length?upcoming.map(l=>`<div class="row"><div><h3>${esc(l.topics?.title||'Урок')}</h3><p>${dateLong(l.scheduled_at)}</p></div></div>`).join(''):'<div class="empty">Нет запланированных уроков.</div>'}</div>`,'Профиль ученика','Динамика считается по урокам, домашним и тестам');bindShell();
  document.getElementById('backStudents').onclick=()=>{S.view='students';renderTeacher()};document.getElementById('profileLink').onclick=async()=>{await copyText(studentLink(st));toast('Ссылка скопирована')};document.getElementById('profileHistory').onclick=()=>{S.historyStudentFilter=String(st.id);S.view='history';renderTeacher()};
  document.getElementById('profileNextTopic')?.addEventListener('click',()=>{S.topic=pathSuggestion.topic;S.topicGradeFilter=Number(pathSuggestion.topic.grade);S.view='topics';renderTeacher()});document.getElementById('profileScheduleNext')?.addEventListener('click',()=>{S.schedulePrefill={studentId:st.id,topicId:pathSuggestion.topic.id};S.view='schedule';renderTeacher()});
  document.getElementById('saveProfile').onclick=async()=>{const {error}=await sb.from('students').update({name:document.getElementById('profileName').value.trim(),grade:Number(document.getElementById('profileGrade').value),group_name:document.getElementById('profileGroup').value.trim()}).eq('id',st.id);if(error)return fail(error);await loadTeacher();renderStudentProfile(st.id);toast('Профиль сохранён')};
}

function exerciseSystemTags(tags=[]){return (tags||[]).filter(t=>String(t).startsWith('mathroom-core-bank-v')||String(t).startsWith('mrseed:'))}
function exerciseEditableTags(tags=[]){return (tags||[]).filter(t=>!String(t).startsWith('mathroom-core-bank-v')&&!String(t).startsWith('mrseed:')&&!String(t).startsWith('класс-')&&!String(t).startsWith('тема:'))}
function isSeededExercise(x){return (x?.tags||[]).some(t=>String(t).startsWith('mrseed:')||String(t).startsWith('mathroom-core-bank-v'))}
function editTopicModal(t,{returnToTopic=false}={}){
  const m=modal(`<h2>Редактировать тему</h2><div class="grid cols3"><div class="field"><label>Класс</label><select id="etGrade">${Array.from({length:11},(_,i)=>`<option ${i+1===Number(t.grade)?'selected':''}>${i+1}</option>`).join('')}</select></div><div class="field"><label>Раздел</label><input id="etSection" value="${esc(t.section||'')}"></div><div class="field"><label>Название темы</label><input id="etTitle" value="${esc(t.title||'')}"></div></div><div class="field"><label>Теория</label><textarea id="etTheory" rows="8">${esc(t.theory||'')}</textarea></div><div class="actions"><button class="btn primary" id="saveTopicEdit">Сохранить</button></div>`,'wide-modal');
  m.querySelector('#saveTopicEdit').onclick=async()=>{const title=m.querySelector('#etTitle').value.trim();if(!title)return toast('Укажи название темы');const {error}=await sb.from('topics').update({grade:Number(m.querySelector('#etGrade').value),section:m.querySelector('#etSection').value.trim(),title,theory:m.querySelector('#etTheory').value}).eq('id',t.id);if(error)return fail(error);m.remove();await loadTeacher();if(returnToTopic){S.topic=S.topics.find(x=>x.id===t.id)||null;S.topic?renderTopic():renderTopics()}else renderTopics();toast('Тема обновлена')};
}
async function deleteTopicRow(t,{returnToTopics=true}={}){
  if(!confirm(`Удалить тему «${t.title}» и все связанные с ней задачи?`))return false;
  const {error}=await sb.from('topics').delete().eq('id',t.id);if(error)return fail(error);
  await loadTeacher();if(S.topic?.id===t.id)S.topic=null;if(returnToTopics){S.view='topics';renderTopics()}toast('Тема удалена');return true;
}
function editExerciseModal(x,{onDone}={}){
  if(x?.kind==='task'){
    S.taskBuilderExerciseId=x.id;
    S.taskBuilderReturn={view:S.view==='topics'?'topics':'bank',topicId:S.topic?.id||null};
    S.view='task-builder';
    return renderTaskBuilder();
  }
  const topic=S.topics.find(t=>t.id===x.topic_id),userTags=exerciseEditableTags(x.tags).join(', ');
  const m=modal(`<h2>Редактировать ${x.kind==='example'?'пример':'задачу'}</h2><p class="muted">${esc(topic?.grade||'')} класс · ${esc(topic?.title||'Без темы')}</p><div class="grid cols3"><div class="field"><label>Тип</label><select id="eeKind"><option value="task" ${x.kind==='task'?'selected':''}>Задача</option><option value="example" ${x.kind==='example'?'selected':''}>Пример</option></select></div><div class="field"><label>Сложность</label><select id="eeDiff"><option value="basic" ${x.difficulty==='basic'?'selected':''}>Базовая</option><option value="medium" ${x.difficulty==='medium'?'selected':''}>Средняя</option><option value="advanced" ${x.difficulty==='advanced'?'selected':''}>Сложная</option></select></div><div class="field"><label>Категория</label><input id="eeCat" value="${esc(x.category||'')}"></div></div><div class="field"><label>Название</label><input id="eeTitle" value="${esc(x.title||'')}"></div><div class="field"><label>Условие</label><textarea id="eeContent" rows="7">${esc(x.content||'')}</textarea></div><div class="grid cols2"><div class="field"><label>Ответ</label><input id="eeAnswer" value="${esc(x.answer||'')}"></div><div class="field"><label>Теги через запятую</label><input id="eeTags" value="${esc(userTags)}"></div></div><div class="actions"><button class="btn primary" id="saveExerciseEdit">Сохранить</button></div>`,'wide-modal');
  m.querySelector('#saveExerciseEdit').onclick=async()=>{const content=m.querySelector('#eeContent').value.trim();if(!content)return toast('Условие не может быть пустым');const tags=[...exerciseSystemTags(x.tags)];if(topic){tags.push(`класс-${topic.grade}`,`тема:${topic.title}`)}for(const tag of m.querySelector('#eeTags').value.split(',').map(v=>v.trim()).filter(Boolean)){if(!tags.includes(tag))tags.push(tag)}const body={kind:m.querySelector('#eeKind').value,title:m.querySelector('#eeTitle').value.trim(),content,answer:m.querySelector('#eeAnswer').value.trim(),difficulty:m.querySelector('#eeDiff').value,category:m.querySelector('#eeCat').value.trim(),tags};const {error}=await sb.from('exercises').update(body).eq('id',x.id);if(error)return fail(error);m.remove();await loadTeacher();if(S.topic)S.topic=S.topics.find(t=>t.id===S.topic.id)||S.topic;onDone?.();toast('Материал обновлён')};
}
async function deleteExerciseRow(x,{onDone}={}){
  if(!confirm(`Удалить «${x.title||'задачу'}»?`))return;
  let error;if(isSeededExercise(x)){({error}=await sb.from('exercises').update({kind:'deleted'}).eq('id',x.id))}else({error}=await sb.from('exercises').delete().eq('id',x.id));
  if(error)return fail(error);await loadTeacher();if(S.topic)S.topic=S.topics.find(t=>t.id===S.topic.id)||S.topic;onDone?.();toast('Удалено')
}
function renderTopics(){
  if(!S.topicGradeFilter){try{S.topicGradeFilter=Number(localStorage.getItem('mathroom.topicGradeFilter'))||Number(S.students?.[0]?.grade)||1}catch{S.topicGradeFilter=Number(S.students?.[0]?.grade)||1}}
  const grade=Math.min(11,Math.max(1,Number(S.topicGradeFilter)||1));
  const gradeTopics=(S.topics||[]).filter(t=>Number(t.grade)===grade).slice().sort(curriculumBank()?.compareTopics||(()=>0));
  const groups=new Map();for(const t of gradeTopics){const tr=topicTrack(t);if(!groups.has(tr))groups.set(tr,[]);groups.get(tr).push(t)}
  const topicCardIcon=t=>{
    const q=(String(t.title||'')+' '+String(t.section||'')).toLocaleLowerCase('ru');
    const common='class="mr-topic-card-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false"';
    if(/сравнен/.test(q))return `<svg ${common}><circle cx="7" cy="7" r="2.2"/><circle cx="7" cy="17" r="2.2"/><path class="accent" d="m12 7 5-3v6l-5-3Zm0 10 5-3v6l-5-3Z"/></svg>`;
    if(/состав чис/.test(q))return `<svg ${common}><circle cx="12" cy="6" r="2.5"/><circle cx="7" cy="16" r="2.5"/><circle class="accent" cx="17" cy="16" r="2.5"/><path d="m10.7 8.2-2.3 4.6m4.9-4.6 2.3 4.6"/></svg>`;
    if(/сложен|вычитан/.test(q))return `<svg ${common}><path d="M4 8h7M7.5 4.5v7"/><path class="accent" d="M14 16h6"/></svg>`;
    if(/переход|десят/.test(q))return `<svg ${common}><path d="M4.5 17.5a7.5 7.5 0 0 1 15 0"/><path d="M8 17.5a4 4 0 0 1 8 0"/><path class="accent" d="M12 17.5h.01"/></svg>`;
    if(/100|сот/.test(q))return `<svg ${common}><text x="3" y="16.5" class="mr-topic-svg-text">100</text></svg>`;
    if(/задач/.test(q))return `<svg ${common}><path d="M6 3.8h9l3 3V20H6z"/><path class="accent" d="M15 3.8V7h3M9 11h6M9 15h5"/></svg>`;
    if(/длина|метр|сантим/.test(q))return `<svg ${common}><path d="m5 17 12-12 3 3L8 20z"/><path class="accent" d="m10 12 2 2m1-5 2 2m-8 4 2 2"/></svg>`;
    if(/время|час/.test(q))return `<svg ${common}><circle cx="12" cy="12" r="8"/><path class="accent" d="M12 7v5l3 2"/></svg>`;
    if(/периметр|фигур|геометр/.test(q))return `<svg ${common}><path d="m12 3 7 4v10l-7 4-7-4V7z"/><path class="accent" d="m5 7 7 4 7-4M12 11v10"/></svg>`;
    return `<svg ${common}><rect x="5" y="4" width="14" height="16" rx="3"/><path class="accent" d="M8 9h8M8 13h5"/></svg>`;
  };
  const routeIcon=`<svg class="mr-topic-route-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5c3.3-1.2 6-.6 8 1.1v12c-2-1.7-4.7-2.3-8-1.1v-12Z"/><path d="M20 5.5c-3.3-1.2-6-.6-8 1.1v12c2-1.7 4.7-2.3 8-1.1v-12Z"/><path class="accent" d="M12 6.6v12"/></svg>`;
  const editTopicIcon=`<svg class="mr-topic-action-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19l3.8-.9L18 8.9 15.1 6 5.9 15.2 5 19Z"/><path class="accent" d="m13.7 7.4 2.9 2.9"/></svg>`;
  const deleteTopicIcon=`<svg class="mr-topic-action-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M9 7V4.8h6V7M7.5 7l.7 12h7.6l.7-12"/><path class="accent" d="M10 11v4M14 11v4"/></svg>`;
  const countTopicIcon=`<svg class="mr-topic-count-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 4 7 4-7 4-7-4 7-4Z"/><path d="m5 12 7 4 7-4"/><path class="accent" d="m5 16 7 4 7-4"/></svg>`;
  const gradeTabs=Array.from({length:11},(_,i)=>i+1).map(g=>`<button class="mr-topic-grade-tab ${g===grade?'active':''}" data-topic-grade="${g}">${g}</button>`).join('');
  const groupsHtml=[...groups.entries()].map(([track,rows])=>`<section class="mr-curriculum-track mr-topic-track-v2">
    <div class="mr-curriculum-track-head mr-topic-track-head-v2"><div><span class="mr-topic-track-kicker">${esc(track)}</span><h2>${grade} класс</h2></div><span class="mr-topic-count">${countTopicIcon}<b>${rows.length} тем</b></span></div>
    <div class="mr-curriculum-list mr-topic-card-grid">${rows.map((t,i)=>{const count=S.topicExerciseCounts===null?'—':Number(S.topicExerciseCounts?.[t.id]?.tasks||0),meta=topicMeta(t);return `<article class="mr-curriculum-row mr-topic-card-v2 ${meta?'':'custom'}" data-topic="${t.id}">
      <div class="mr-topic-seq">${meta?String(i+1).padStart(2,'0'):'+'}</div>
      <div class="mr-topic-card-icon">${topicCardIcon(t)}</div>
      <div class="mr-curriculum-main mr-topic-card-main"><div class="small muted">${esc(t.section||track)}</div><h3>${esc(t.title)}</h3><div class="small mr-topic-card-meta"><span>${count} задач</span><span>${t.theory?'теория готова':'без теории'}</span>${meta?'':'<span>своя тема</span>'}</div></div>
      <div class="actions mr-topic-card-actions"><button class="btn sm mr-topic-edit" data-edit-topic="${t.id}">${editTopicIcon}<span>Редактировать</span></button><button class="btn sm danger mr-topic-delete" data-delete-topic="${t.id}">${deleteTopicIcon}<span>Удалить</span></button><span class="mr-row-arrow">→</span></div>
    </article>`}).join('')}</div>
  </section>`).join('');
  app.innerHTML=shell(`<div class="card mr-curriculum-head mr-topic-route-card">
    <div class="mr-topic-route-main"><span class="mr-topic-route-icon">${routeIcon}</span><div><h2>Школьный маршрут</h2><p class="muted">Темы идут в учебной последовательности. В 7–11 классах алгебра и геометрия идут отдельными линиями, чтобы их можно было чередовать по расписанию.</p></div></div>
    <div class="mr-grade-tabs mr-topic-grade-tabs">${gradeTabs}</div>
  </div>
  ${groupsHtml||'<div class="empty">Для этого класса тем пока нет.</div>'}
  <details class="form-card mr-topic-create"><summary><b>+ Добавить свою тему</b><span class="small muted">Она появится после готовой школьной последовательности</span></summary><form id="topicForm"><div class="grid cols3"><div class="field"><label>Класс</label><select id="tpGrade">${Array.from({length:11},(_,i)=>`<option ${i+1===grade?'selected':''}>${i+1}</option>`).join('')}</select></div><div class="field"><label>Раздел</label><input id="tpSection" placeholder="Алгебра"></div><div class="field"><label>Тема</label><input id="tpTitle" required placeholder="Квадратные уравнения"></div></div><div class="field"><label>Теория</label><textarea id="tpTheory" rows="6" placeholder="Можно использовать блоки: ## Суть, ## Как действовать, ## Пример, ## Запомни, ## Частая ошибка"></textarea></div><button class="btn primary">Создать тему</button></form></details>`,'Темы',`${grade} класс · последовательная программа`);bindShell();
  document.querySelectorAll('[data-topic-grade]').forEach(b=>b.onclick=()=>{S.topicGradeFilter=Number(b.dataset.topicGrade);try{localStorage.setItem('mathroom.topicGradeFilter',S.topicGradeFilter)}catch{}renderTopics()});
  document.getElementById('topicForm').onsubmit=async e=>{e.preventDefault();const {error}=await sb.from('topics').insert({teacher_id:S.user.id,grade:Number(document.getElementById('tpGrade').value),section:document.getElementById('tpSection').value.trim(),title:document.getElementById('tpTitle').value.trim(),theory:document.getElementById('tpTheory').value});if(error)return fail(error);await loadTeacher();S.topicGradeFilter=Number(document.getElementById('tpGrade').value);renderTopics()};
  document.querySelectorAll('[data-topic]').forEach(x=>x.onclick=e=>{if(e.target.closest('button'))return;S.topic=S.topics.find(t=>t.id===x.dataset.topic);renderTopic()});
  document.querySelectorAll('[data-edit-topic]').forEach(b=>b.onclick=e=>{e.stopPropagation();const t=S.topics.find(x=>x.id===b.dataset.editTopic);if(t)editTopicModal(t)});
  document.querySelectorAll('[data-delete-topic]').forEach(b=>b.onclick=async e=>{e.stopPropagation();const t=S.topics.find(x=>x.id===b.dataset.deleteTopic);if(t)await deleteTopicRow(t)});
}

const taskImageUrlCache=new Map(),taskImageUrlPending=new Map();
function taskBuilderImages(meta){
  return Array.isArray(meta?.images)?meta.images.filter(x=>x&&(x.path||
    (typeof x.data_uri==='string'&&/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(x.data_uri)&&x.data_uri.length<300000))):[];
}
function taskBuilderTables(meta){
  return Array.isArray(meta?.tables)?meta.tables.filter(x=>x&&Array.isArray(x.cells)&&x.cells.length):[];
}
function taskBuilderGeometries(meta){
  return Array.isArray(meta?.geometries)?meta.geometries.filter(x=>x&&["triangle","rectangle","circle","coordinate","segment","line","ray","angle","parallelogram","rhombus","trapezoid","function"].includes(x.type)):[];
}
function taskGeometryPoints(raw){
  const out=[],re=/([^();\n]+?)\s*\(\s*(-?\d+(?:[.,]\d+)?)\s*[,;]\s*(-?\d+(?:[.,]\d+)?)\s*\)/g;
  let m;
  while((m=re.exec(String(raw||"")))){
    const x=Number(m[2].replace(",",".")),y=Number(m[3].replace(",","."));
    if(Number.isFinite(x)&&Number.isFinite(y))out.push({label:m[1].trim().replace(/^[;,\s]+/,""),x,y});
  }
  return out;
}
function taskGeometrySvg(g){
  const txt=(x,y,v,anchor="middle",cls="label")=>'<text x="'+x+'" y="'+y+'" text-anchor="'+anchor+'" class="'+cls+'">'+esc(String(v||""))+'</text>';

  const plotFunction=(expr,x0,x1,y0,y1)=>{
    const left=52,right=354,top=28,bottom=232,w=right-left,h=bottom-top;
    const sx=x=>left+(x-x0)/(x1-x0)*w,sy=y=>bottom-(y-y0)/(y1-y0)*h;
    const span=Math.max(x1-x0,y1-y0),step=span<=12?1:span<=24?2:5;
    const xAxisY=sy(0),yAxisX=sx(0);
    let grid="",ticks="";
    const firstX=Math.ceil(x0/step)*step,firstY=Math.ceil(y0/step)*step;
    for(let x=firstX;x<=x1+1e-9;x+=step){
      if(Math.abs(x)<1e-9)continue;
      const px=sx(x);
      grid+='<line x1="'+px+'" y1="'+top+'" x2="'+px+'" y2="'+bottom+'" class="coord-grid"/>';
      ticks+='<line x1="'+px+'" y1="'+(xAxisY-4)+'" x2="'+px+'" y2="'+(xAxisY+4)+'" class="coord-tick"/>'+txt(px,xAxisY+19,Number(x.toFixed(6)),"middle","coord-tick-label");
    }
    for(let y=firstY;y<=y1+1e-9;y+=step){
      if(Math.abs(y)<1e-9)continue;
      const py=sy(y);
      grid+='<line x1="'+left+'" y1="'+py+'" x2="'+right+'" y2="'+py+'" class="coord-grid"/>';
      ticks+='<line x1="'+(yAxisX-4)+'" y1="'+py+'" x2="'+(yAxisX+4)+'" y2="'+py+'" class="coord-tick"/>'+txt(yAxisX-11,py+4,Number(y.toFixed(6)),"end","coord-tick-label");
    }
    const axes=
      '<line x1="'+left+'" y1="'+xAxisY+'" x2="'+(right-7)+'" y2="'+xAxisY+'" class="coord-axis"/>'+
      '<path d="M '+(right-7)+' '+(xAxisY-5)+' L '+right+' '+xAxisY+' L '+(right-7)+' '+(xAxisY+5)+'" class="coord-arrow"/>'+
      '<line x1="'+yAxisX+'" y1="'+bottom+'" x2="'+yAxisX+'" y2="'+(top+7)+'" class="coord-axis"/>'+
      '<path d="M '+(yAxisX-5)+' '+(top+7)+' L '+yAxisX+' '+top+' L '+(yAxisX+5)+' '+(top+7)+'" class="coord-arrow"/>'+
      txt(right-1,xAxisY-11,"x","end","coord-axis-name")+txt(yAxisX+11,top+2,"y","start","coord-axis-name")+
      txt(yAxisX-10,xAxisY+18,"0","end","coord-origin");
    let d="",drawing=false,lastY=null;
    for(let i=0;i<=220;i++){
      const x=x0+(x1-x0)*i/220;
      let y=NaN;
      try{y=Number(window.math?.evaluate?window.math.evaluate(String(expr||"x"),{x}):NaN)}catch{}
      const visible=Number.isFinite(y)&&y>=y0&&y<=y1;
      if(!visible){drawing=false;lastY=null;continue}
      const px=sx(x),py=sy(y);
      if(lastY!==null&&Math.abs(py-lastY)>h*.55)drawing=false;
      d+=(drawing?" L ":"M ")+px.toFixed(2)+" "+py.toFixed(2);
      drawing=true;lastY=py;
    }
    const curve=d?'<path d="'+d+'" class="function-curve"/>':'';
    return '<svg viewBox="0 0 406 264" role="img" aria-label="График функции"><rect x="'+left+'" y="'+top+'" width="'+w+'" height="'+h+'" rx="12" class="coord-plot-bg"/>'+grid+axes+ticks+curve+'</svg>';
  };
  if(["segment","line","ray"].includes(g.type)){
    const a=g.linear?.a_label||"A",b=g.linear?.b_label||"B",value=g.linear?.value_label||"";
    const left=g.type==="segment"?78:42,right=g.type==="segment"?282:318,y=116;
    let arrows="";
    if(g.type==="line")arrows='<path d="M52 108 L42 116 L52 124" class="coord-arrow"/><path d="M308 108 L318 116 L308 124" class="coord-arrow"/>';
    if(g.type==="ray")arrows='<path d="M308 108 L318 116 L308 124" class="coord-arrow"/>';
    const ax=g.type==="ray"?78:112,bx=g.type==="ray"?215:248;
    const dots=g.type==="segment"?'<circle cx="78" cy="'+y+'" r="4.5" class="point"/><circle cx="282" cy="'+y+'" r="4.5" class="point"/>':
      g.type==="ray"?'<circle cx="78" cy="'+y+'" r="4.5" class="point"/><circle cx="215" cy="'+y+'" r="3.5" class="point"/>':
      '<circle cx="112" cy="'+y+'" r="3.5" class="point"/><circle cx="248" cy="'+y+'" r="3.5" class="point"/>';
    return '<svg viewBox="0 0 360 200" role="img" aria-label="'+(g.type==="segment"?"Отрезок":g.type==="ray"?"Луч":"Прямая")+'"><line x1="'+left+'" y1="'+y+'" x2="'+right+'" y2="'+y+'" class="shape"/>'+arrows+dots+
      txt(ax,y+30,a)+txt(bx,y+30,b)+(value?txt((ax+bx)/2,y-18,value):"")+'</svg>';
  }
  if(g.type==="angle"){
    const a=g.angle?.left_label||"A",o=g.angle?.vertex_label||"O",b=g.angle?.right_label||"B",value=g.angle?.value_label||"";
    return '<svg viewBox="0 0 360 230" role="img" aria-label="Угол"><line x1="180" y1="168" x2="76" y2="72" class="shape"/><line x1="180" y1="168" x2="292" y2="82" class="shape"/>'+
      '<circle cx="180" cy="168" r="4" class="point"/><path d="M148 139 Q180 112 216 140" class="angle-arc"/>'+
      txt(62,65,a,"end")+txt(180,194,o)+txt(304,76,b,"start")+(value?txt(181,124,value):"")+'</svg>';
  }
  if(["parallelogram","rhombus","trapezoid"].includes(g.type)){
    const v=Array.isArray(g.quad?.vertices)?g.quad.vertices:["A","B","C","D"],sd=Array.isArray(g.quad?.sides)?g.quad.sides:["","","",""];
    const pts=g.type==="parallelogram"?[[90,174],[270,174],[312,58],[132,58]]:
      g.type==="rhombus"?[[180,42],[306,116],[180,190],[54,116]]:
      [[70,176],[290,176],[250,62],[120,62]];
    const poly=pts.map(p=>p.join(",")).join(" ");
    const labelPos=g.type==="rhombus"?[[180,28],[322,116],[180,210],[38,116]]:
      [[pts[0][0]-14,pts[0][1]+20],[pts[1][0]+14,pts[1][1]+20],[pts[2][0]+14,pts[2][1]-12],[pts[3][0]-14,pts[3][1]-12]];
    const sidePos=g.type==="rhombus"?[[247,72],[247,164],[113,164],[113,72]]:
      [[180,199],[294,116],[190,43],[96,116]];
    return '<svg viewBox="0 0 360 230" role="img" aria-label="'+(g.type==="parallelogram"?"Параллелограмм":g.type==="rhombus"?"Ромб":"Трапеция")+'"><polygon points="'+poly+'" class="shape"/>'+
      v.map((x,i)=>txt(labelPos[i][0],labelPos[i][1],x)).join("")+
      sd.map((x,i)=>x?txt(sidePos[i][0],sidePos[i][1],x):"").join("")+'</svg>';
  }
  if(g.type==="function"){
    const fg=g.function_graph||{};
    return plotFunction(fg.expression||"x^2",Number(fg.x_min)||-5,Number(fg.x_max)||5,Number(fg.y_min)||-5,Number(fg.y_max)||5);
  }
  if(g.type==="rectangle"){
    const v=Array.isArray(g.rectangle?.vertices)?g.rectangle.vertices:["A","B","C","D"];
    return '<svg viewBox="0 0 360 230" role="img" aria-label="Прямоугольник"><rect x="72" y="48" width="216" height="134" class="shape"/>'+
      txt(60,43,v[0],"end")+txt(300,43,v[1],"start")+txt(300,202,v[2],"start")+txt(60,202,v[3],"end")+
      (g.rectangle?.width_label?txt(180,34,g.rectangle.width_label):"")+(g.rectangle?.height_label?txt(314,118,g.rectangle.height_label,"start"):"")+'</svg>';
  }
  if(g.type==="circle"){
    return '<svg viewBox="0 0 360 230" role="img" aria-label="Окружность"><circle cx="180" cy="115" r="72" class="shape"/><circle cx="180" cy="115" r="3.5" class="point"/><line x1="180" y1="115" x2="252" y2="115" class="shape"/>'+
      txt(169,108,g.circle?.center_label||"O","end")+txt(216,104,g.circle?.radius_label||"r")+'</svg>';
  }
  if(g.type==="coordinate"){
    const x0=Number(g.coordinate?.x_min)||-5,x1=Number(g.coordinate?.x_max)||5,y0=Number(g.coordinate?.y_min)||-5,y1=Number(g.coordinate?.y_max)||5;
    const left=52,right=354,top=28,bottom=232,w=right-left,h=bottom-top;
    const sx=x=>left+(x-x0)/(x1-x0)*w,sy=y=>bottom-(y-y0)/(y1-y0)*h;
    const span=Math.max(x1-x0,y1-y0),step=span<=12?1:span<=24?2:5;
    const xAxisY=sy(0),yAxisX=sx(0);
    let grid="",ticks="";
    const firstX=Math.ceil(x0/step)*step,firstY=Math.ceil(y0/step)*step;
    for(let x=firstX;x<=x1+1e-9;x+=step){
      if(Math.abs(x)<1e-9)continue;
      const px=sx(x);
      grid+='<line x1="'+px+'" y1="'+top+'" x2="'+px+'" y2="'+bottom+'" class="coord-grid"/>';
      ticks+='<line x1="'+px+'" y1="'+(xAxisY-4)+'" x2="'+px+'" y2="'+(xAxisY+4)+'" class="coord-tick"/>'+txt(px,xAxisY+19,Number(x.toFixed(6)),"middle","coord-tick-label");
    }
    for(let y=firstY;y<=y1+1e-9;y+=step){
      if(Math.abs(y)<1e-9)continue;
      const py=sy(y);
      grid+='<line x1="'+left+'" y1="'+py+'" x2="'+right+'" y2="'+py+'" class="coord-grid"/>';
      ticks+='<line x1="'+(yAxisX-4)+'" y1="'+py+'" x2="'+(yAxisX+4)+'" y2="'+py+'" class="coord-tick"/>'+txt(yAxisX-11,py+4,Number(y.toFixed(6)),"end","coord-tick-label");
    }
    const axes=
      '<line x1="'+left+'" y1="'+xAxisY+'" x2="'+(right-7)+'" y2="'+xAxisY+'" class="coord-axis"/>'+
      '<path d="M '+(right-7)+' '+(xAxisY-5)+' L '+right+' '+xAxisY+' L '+(right-7)+' '+(xAxisY+5)+'" class="coord-arrow"/>'+
      '<line x1="'+yAxisX+'" y1="'+bottom+'" x2="'+yAxisX+'" y2="'+(top+7)+'" class="coord-axis"/>'+
      '<path d="M '+(yAxisX-5)+' '+(top+7)+' L '+yAxisX+' '+top+' L '+(yAxisX+5)+' '+(top+7)+'" class="coord-arrow"/>'+
      txt(right-1,xAxisY-11,"x","end","coord-axis-name")+txt(yAxisX+11,top+2,"y","start","coord-axis-name")+
      txt(yAxisX-10,xAxisY+18,"0","end","coord-origin");
    const pts=taskGeometryPoints(g.coordinate?.points).filter(p=>p.x>=x0&&p.x<=x1&&p.y>=y0&&p.y<=y1).map(p=>{
      const px=sx(p.x),py=sy(p.y);
      const dx=px>right-45?-10:10,anchor=px>right-45?"end":"start",dy=py<top+28?18:-11;
      return '<circle cx="'+px+'" cy="'+py+'" r="7" class="coord-point-halo"/><circle cx="'+px+'" cy="'+py+'" r="4.8" class="coord-point"/>'+txt(px+dx,py+dy,p.label,anchor,"coord-point-label");
    }).join("");
    return '<svg viewBox="0 0 406 264" role="img" aria-label="Координатная плоскость"><rect x="'+left+'" y="'+top+'" width="'+w+'" height="'+h+'" rx="12" class="coord-plot-bg"/>'+grid+axes+ticks+pts+'</svg>';
  }
  const v=Array.isArray(g.triangle?.vertices)?g.triangle.vertices:["A","B","C"],sd=Array.isArray(g.triangle?.sides)?g.triangle.sides:["","",""],right=String(g.triangle?.right_angle??"");
  const marker=right==="0"?'<path d="M88 160h18v-18" class="right-angle"/>':right==="1"?'<path d="M272 160h-18v-18" class="right-angle"/>':right==="2"?'<path d="M173 54l11 14 14-11" class="right-angle"/>':"";
  return '<svg viewBox="0 0 360 230" role="img" aria-label="Треугольник"><polygon points="82,170 278,170 180,48" class="shape"/>'+marker+
    txt(70,188,v[0],"end")+txt(290,188,v[1],"start")+txt(180,34,v[2])+
    (sd[0]?txt(180,193,sd[0]):"")+(sd[1]?txt(244,103,sd[1],"start"):"")+(sd[2]?txt(116,103,sd[2],"end"):"")+'</svg>';
}
function taskGeometryHtml(g,{compact=false}={}){
  const width=Math.min(100,Math.max(45,Number(g.display_width)||80));
  return '<figure class="mr-task-geometry '+(compact?'compact':'')+'" style="width:'+width+'%">'+
    (g.caption?'<figcaption>'+esc(String(g.caption))+'</figcaption>':'')+
    '<div class="mr-geometry-svg">'+taskGeometrySvg(g)+'</div></figure>';
}
function taskTableHtml(table,{compact=false}={}){
  const rows=(table.cells||[]).map((row,r)=>'<tr>'+((Array.isArray(row)?row:[]).map((cell,c)=>{
    const tag=(table.header_row&&r===0)||(table.header_col&&c===0)?'th':'td';
    return '<'+tag+'>'+((String(cell??'').trim())?nl(String(cell)):'&nbsp;')+'</'+tag+'>';
  }).join(''))+'</tr>').join('');
  if(!rows)return '';
  return '<figure class="mr-task-table '+(compact?'compact':'')+'">'+
    (table.caption?'<figcaption>'+esc(String(table.caption))+'</figcaption>':'')+
    '<div class="mr-task-table-scroll"><table>'+rows+'</table></div></figure>';
}
function taskMediaHtml(meta,{compact=false}={}){
  const images=taskBuilderImages(meta),tables=taskBuilderTables(meta),geometries=taskBuilderGeometries(meta);
  if(!images.length&&!tables.length&&!geometries.length)return '';
  const imageHtml=images.length?'<div class="mr-task-media '+(compact?'compact':'')+'">'+images.map(img=>{
    const width=Math.min(100,Math.max(30,Number(img.display_width)||100));
    return '<figure style="width:'+width+'%"><img data-task-image-path="'+esc(String(img.path))+'" alt="'+esc(String(img.alt||img.name||'Изображение к задаче'))+'">'+(img.alt?'<figcaption>'+esc(String(img.alt))+'</figcaption>':'')+'</figure>';
  }).join('')+'</div>':'';
  const tableHtml=tables.length?'<div class="mr-task-tables '+(compact?'compact':'')+'">'+tables.map(t=>taskTableHtml(t,{compact})).join('')+'</div>':'';
  const geometryHtml=geometries.length?'<div class="mr-task-geometries '+(compact?'compact':'')+'">'+geometries.map(g=>taskGeometryHtml(g,{compact})).join('')+'</div>':'';
  return imageHtml+tableHtml+geometryHtml;
}
function taskTextBlocks(prompt,meta){
  const blocks=Array.isArray(meta?.text_blocks)?meta.text_blocks.map((b,i)=>({id:String(b?.id||("txt"+i)),text:String(b?.text||"")})).filter(b=>b.id):[];
  if(blocks.length)return blocks;
  return [{id:"legacy",text:String(prompt||"")}];
}
function taskConditionOrder(prompt,meta){
  const texts=taskTextBlocks(prompt,meta),images=taskBuilderImages(meta),tables=taskBuilderTables(meta),geometries=taskBuilderGeometries(meta);
  const valid=[...texts.map(x=>"text:"+x.id),...images.map(x=>"image:"+x.id),...tables.map(x=>"table:"+x.id),...geometries.map(x=>"geometry:"+x.id)];
  const validSet=new Set(valid),seen=new Set(),order=[];
  const firstText=texts[0]?"text:"+texts[0].id:"";
  for(let key of Array.isArray(meta?.content_order)?meta.content_order:[]){
    key=String(key);if(key==="text")key=firstText;
    if(key&&validSet.has(key)&&!seen.has(key)){seen.add(key);order.push(key)}
  }
  for(const key of valid)if(!seen.has(key)){seen.add(key);order.push(key)}
  return order;
}
function taskConditionHtml(prompt,meta,{compact=false,textClass="mr-task-text-block",prefix=""}={}){
  const texts=taskTextBlocks(prompt,meta),images=taskBuilderImages(meta),tables=taskBuilderTables(meta),geometries=taskBuilderGeometries(meta);
  const byText=new Map(texts.map(x=>[String(x.id),x])),byImage=new Map(images.map(x=>[String(x.id),x])),byTable=new Map(tables.map(x=>[String(x.id),x])),byGeometry=new Map(geometries.map(x=>[String(x.id),x]));
  let prefixUsed=false;
  return '<div class="mr-task-condition '+(compact?'compact':'')+'">'+taskConditionOrder(prompt,meta).map(key=>{
    const [type,id]=key.split(":");
    if(type==="text"){
      const body=String(byText.get(id)?.text||'').trim();
      if(!body)return '';
      const usePrefix=prefix&&!prefixUsed;prefixUsed=true;
      return '<div class="'+textClass+'">'+(usePrefix?'<b class="mr-task-text-prefix">'+esc(prefix)+'</b>':'')+'<div class="mr-task-text-body">'+nl(body)+'</div></div>';
    }
    if(type==="image"){
      const img=byImage.get(id);if(!img)return '';
      const width=Math.min(100,Math.max(30,Number(img.display_width)||100));
      const embedded=typeof img.data_uri==='string'&&/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(img.data_uri)&&img.data_uri.length<300000;
      const imageAttr=embedded?'src="'+esc(img.data_uri)+'"':'data-task-image-path="'+esc(String(img.path||''))+'"';
      return '<div class="mr-task-media '+(compact?'compact':'')+'"><figure style="width:'+width+'%"><img '+imageAttr+' alt="'+esc(String(img.alt||img.name||'Изображение к задаче'))+'">'+(img.alt?'<figcaption>'+esc(String(img.alt))+'</figcaption>':'')+'</figure></div>';
    }
    if(type==="table"){const table=byTable.get(id);return table?'<div class="mr-task-tables '+(compact?'compact':'')+'">'+taskTableHtml(table,{compact})+'</div>':''}
    if(type==="geometry"){const g=byGeometry.get(id);return g?'<div class="mr-task-geometries '+(compact?'compact':'')+'">'+taskGeometryHtml(g,{compact})+'</div>':''}
    return '';
  }).join('')+'</div>';
}
async function signedTaskImageUrl(path){
  if(!path)return '';
  if(taskImageUrlCache.has(path))return taskImageUrlCache.get(path);
  if(taskImageUrlPending.has(path))return taskImageUrlPending.get(path);
  const promise=(async()=>{
    let lastError=null;
    for(const delay of [0,180,420,900]){
      if(delay)await new Promise(r=>setTimeout(r,delay));
      const {data,error}=await sb.storage.from('task-images').createSignedUrl(path,3600);
      if(!error&&data?.signedUrl){taskImageUrlCache.set(path,data.signedUrl);return data.signedUrl}
      lastError=error||new Error('Не удалось получить ссылку на изображение');
    }
    throw lastError;
  })().finally(()=>taskImageUrlPending.delete(path));
  taskImageUrlPending.set(path,promise);
  return promise;
}
function typesetTaskMath(root=document){
  if(!root||typeof window.renderMathInElement!=="function")return;
  try{
    window.renderMathInElement(root,{delimiters:[
      {left:"\\[",right:"\\]",display:true},
      {left:"\\(",right:"\\)",display:false}
    ],throwOnError:false,strict:"ignore"});
  }catch(e){console.warn("[Mathroom formula render]",e)}
}
async function hydrateTaskMedia(root=document){
  typesetTaskMath(root);
  const nodes=[...(root||document).querySelectorAll?.('[data-task-image-path]')||[]];
  await Promise.all(nodes.map(async img=>{
    const path=String(img.dataset.taskImagePath||'');if(!path)return;
    try{
      const url=await signedTaskImageUrl(path);
      if(img.isConnected&&url){img.src=url;img.closest('figure')?.classList.remove('load-error')}
    }catch(e){console.warn('[Mathroom task media]',e);img.closest('figure')?.classList.add('load-error')}
  }));
}

function taskTemplateVars(meta){
  return Array.isArray(meta?.template_vars)?meta.template_vars.filter(v=>v&&v.name):[];
}
function taskTemplateEval(expr,scope){
  if(!window.math?.evaluate)throw new Error("Математический движок не загружен");
  const exactScope={};
  for(const [k,v] of Object.entries(scope||{})){
    try{exactScope[k]=window.math.fraction?window.math.fraction(v):v}catch{exactScope[k]=v}
  }
  return window.math.evaluate(expr,exactScope);
}
function taskTemplateFormat(value){
  if(value&&typeof value==="object"){
    const n=Number(value.n),d=Number(value.d),sign=Number(value.s??1);
    if(Number.isFinite(n)&&Number.isFinite(d)&&d!==0){
      if(d===1)return String(sign*n);
      let rest=Math.abs(d);while(rest%2===0)rest/=2;while(rest%5===0)rest/=5;
      if(rest===1)return String(Number((sign*n/d).toPrecision(15)));
      return (sign<0?"-":"")+n+"/"+d;
    }
    if(typeof value.toString==="function")return value.toString();
  }
  if(typeof value==="number"&&Number.isFinite(value)){
    if(Math.abs(value-Math.round(value))<1e-12)return String(Math.round(value));
    return String(Number(value.toPrecision(15)));
  }
  return String(value??"");
}
function taskTemplateCandidateValid(v,value){
  if(!Number.isFinite(value))return false;
  if(v.nonZero&&Math.abs(value)<1e-12)return false;
  if(v.multipleOf>0){
    const ratio=value/v.multipleOf;
    if(Math.abs(ratio-Math.round(ratio))>1e-10)return false;
  }
  if(v.parity!=="any"){
    if(Math.abs(value-Math.round(value))>1e-10)return false;
    const even=Math.abs(Math.round(value)%2)===0;
    if(v.parity==="even"&&!even)return false;
    if(v.parity==="odd"&&even)return false;
  }
  return true;
}
function taskTemplateNormalizeVar(raw,index){
  const name=String(raw?.name||("v"+(index+1))).replace(/[^A-Za-z0-9_]/g,"");
  let min=Number(raw?.min),max=Number(raw?.max),step=Math.max(1e-9,Math.abs(Number(raw?.step)||1));
  let multipleOf=Math.max(0,Math.abs(Number(raw?.multiple_of)||0));
  if(!Number.isFinite(min))min=1;if(!Number.isFinite(max))max=10;if(min>max)[min,max]=[max,min];
  if(!Number.isFinite(multipleOf))multipleOf=0;
  return {name,min,max,step,multipleOf,parity:["any","even","odd"].includes(raw?.parity)?raw.parity:"any",nonZero:!!raw?.non_zero};
}
function taskTemplateCandidates(v,limit=5000){
  const count=Math.max(0,Math.floor((v.max-v.min)/v.step+1e-10)),out=[];
  if(count<=limit){
    for(let i=0;i<=count;i++){const value=v.min+i*v.step;if(taskTemplateCandidateValid(v,value))out.push(value)}
    return out;
  }
  const seen=new Set();
  for(let tries=0;tries<Math.min(limit*3,15000)&&out.length<limit;tries++){
    const i=Math.floor(Math.random()*(count+1)),value=v.min+i*v.step,key=String(value);
    if(seen.has(key))continue;seen.add(key);
    if(taskTemplateCandidateValid(v,value))out.push(value);
  }
  return out;
}
function taskTemplateAnswerExpressions(answer){
  const out=[],re=/{{\s*([^{}]+?)\s*}}/g;let m;
  while((m=re.exec(String(answer||""))))out.push(m[1]);
  return out;
}
function taskTemplateIntegerAnswerOk(answer,scope){
  const exprs=taskTemplateAnswerExpressions(answer);
  for(const expr of exprs){
    try{
      const value=taskTemplateEval(expr,scope);
      if(value&&typeof value==="object"&&Number.isFinite(Number(value.d))){
        if(Number(value.d)!==1)return false;
        continue;
      }
      const n=typeof value==="number"?value:Number(value?.toString?.()??value);
      if(Number.isFinite(n)&&Math.abs(n-Math.round(n))>1e-10)return false;
    }catch{return false}
  }
  return true;
}
function taskTemplateScope(meta,answer){
  const vars=taskTemplateVars(meta).map(taskTemplateNormalizeVar);
  if(!vars.length)return {};
  const settings=meta?.template_settings&&typeof meta.template_settings==="object"?meta.template_settings:{};
  const condition=String(settings.condition||"").trim(),integerAnswers=!!settings.integer_answers;
  const candidates=vars.map(v=>taskTemplateCandidates(v));
  for(let i=0;i<candidates.length;i++)if(!candidates[i].length)throw new Error("Нет допустимых значений для "+vars[i].name);
  for(let attempt=0;attempt<1200;attempt++){
    const scope={};
    vars.forEach((v,i)=>{const list=candidates[i];scope[v.name]=list[Math.floor(Math.random()*list.length)]});
    let ok=true;
    if(condition){
      // XLSX uses JS-style boolean operators; math.js expects 'and'/'or'.
      const normalized=condition.replace(/&&/g," and ").replace(/\|\|/g," or ");
      try{ok=!!taskTemplateEval(normalized,scope)}
      catch(error){throw new Error('Ошибка ограничения генератора: '+String(error?.message||error))}
    }
    if(ok&&integerAnswers)ok=taskTemplateIntegerAnswerOk(answer,scope);
    if(ok)return scope;
  }
  throw new Error("Не удалось подобрать числа под ограничения шаблона");
}
function taskTemplateRender(value,scope){
  const src=String(value??"");
  if(!src.includes("{{"))return src;
  return src.replace(/{{\s*([^{}]+?)\s*}}/g,(full,expr)=>{
    try{
      if(window.math?.evaluate)return taskTemplateFormat(taskTemplateEval(expr,scope));
      if(Object.prototype.hasOwnProperty.call(scope,expr.trim()))return taskTemplateFormat(scope[expr.trim()]);
    }catch{}
    return full;
  });
}
function taskTemplateDeep(value,scope){
  if(typeof value==="string")return taskTemplateRender(value,scope);
  if(Array.isArray(value))return value.map(x=>taskTemplateDeep(x,scope));
  if(value&&typeof value==="object"){
    const out={};for(const [k,v] of Object.entries(value))out[k]=taskTemplateDeep(v,scope);return out;
  }
  return value;
}
function instantiateExercise(exercise){
  const meta=exercise?.builder_meta&&typeof exercise.builder_meta==="object"?exercise.builder_meta:{};
  const vars=taskTemplateVars(meta);
  if(!vars.length)return {
    content:String(exercise?.content||""),
    answer:String(exercise?.answer||""),
    builder_meta:meta
  };
  const scope=taskTemplateScope(meta,exercise?.answer||"");
  const materialized=taskTemplateDeep(meta,scope);
  materialized.template_values=scope;
  return {
    content:taskTemplateRender(exercise?.content||"",scope),
    answer:taskTemplateRender(exercise?.answer||"",scope),
    builder_meta:materialized
  };
}

function isTemplateExercise(exercise){
  const meta=exercise?.builder_meta&&typeof exercise.builder_meta==="object"?exercise.builder_meta:{};
  return taskTemplateVars(meta).length>0;
}
function previewTemplateExercise(exercise){
  if(!isTemplateExercise(exercise))return {
    content:String(exercise?.content||""),
    answer:String(exercise?.answer||""),
    builder_meta:exercise?.builder_meta&&typeof exercise.builder_meta==="object"?exercise.builder_meta:{}
  };
  S.templatePreviewScopes=S.templatePreviewScopes&&typeof S.templatePreviewScopes==="object"?S.templatePreviewScopes:{};
  const key=String(exercise?.id||exercise?.source_exercise_id||exercise?.title||"template");
  let scope=S.templatePreviewScopes[key];
  const meta=exercise?.builder_meta&&typeof exercise.builder_meta==="object"?exercise.builder_meta:{};
  if(!scope){
    try{scope=taskTemplateScope(meta,exercise?.answer||"");S.templatePreviewScopes[key]=scope}
    catch{return {content:String(exercise?.content||""),answer:String(exercise?.answer||""),builder_meta:meta}}
  }
  const materialized=taskTemplateDeep(meta,scope);materialized.template_values=scope;
  return {
    content:taskTemplateRender(exercise?.content||"",scope),
    answer:taskTemplateRender(exercise?.answer||"",scope),
    builder_meta:materialized
  };
}
function openExerciseAnswerPreview(exercise){
  if(!exercise)return;
  const view=previewTemplateExercise(exercise);
  const m=modal(`<h2>${esc(exercise.title||'Ответ')}</h2><div class="notice mono mr-template-answer-preview">${nl(view.answer||'Ответ не заполнен')}</div>`);
  typesetTaskMath(m);
}

function taskVariantFingerprint(view){
  const norm=v=>String(v??"").replace(/\s+/g," ").trim().toLocaleLowerCase("ru");
  let renderedMeta="";
  try{
    const meta=view?.builder_meta&&typeof view.builder_meta==="object"?view.builder_meta:{};
    renderedMeta=JSON.stringify({
      blocks:Array.isArray(meta.blocks)?meta.blocks:[],
      table:meta.table||null,
      geometry:meta.geometry||null,
      media:meta.media||null
    });
  }catch{}
  return norm(view?.content)+"\u241f"+norm(view?.answer)+"\u241f"+renderedMeta;
}

function taskVariantHasUnresolved(view){
  let renderedMeta="";
  try{
    const meta=view?.builder_meta&&typeof view.builder_meta==="object"?view.builder_meta:{};
    renderedMeta=JSON.stringify({
      blocks:Array.isArray(meta.blocks)?meta.blocks:[],
      table:meta.table||null,
      geometry:meta.geometry||null,
      media:meta.media||null,
      hints:Array.isArray(meta.hints)?meta.hints:[]
    });
  }catch{}
  return [view?.content,view?.answer,renderedMeta].some(v=>String(v??"").includes("{{"));
}

function generateExerciseVariants(exercise,count=10){
  const requested=Math.max(1,Math.min(30,Math.round(Number(count)||10)));
  const variants=[],seen=new Set();
  let attempts=0,rejected=0,duplicates=0,lastError="",consecutiveErrors=0;
  const maxAttempts=Math.min(360,Math.max(80,requested*24));
  while(variants.length<requested&&attempts<maxAttempts){
    attempts++;
    let inst;
    try{
      inst=instantiateExercise(exercise);
      consecutiveErrors=0;
    }catch(error){
      rejected++;consecutiveErrors++;
      lastError=String(error?.message||error||"Ошибка генерации");
      if(consecutiveErrors>=4)break;
      continue;
    }
    const content=String(inst?.content||"").trim();
    const answer=String(inst?.answer||"").trim();
    const blocks=Array.isArray(inst?.builder_meta?.blocks)?inst.builder_meta.blocks:[];
    if((!content&&!blocks.length)||(exercise?.kind==="task"&&!answer)||taskVariantHasUnresolved(inst)){
      rejected++;
      continue;
    }
    const fingerprint=taskVariantFingerprint(inst);
    if(seen.has(fingerprint)){
      duplicates++;
      continue;
    }
    seen.add(fingerprint);
    variants.push({...inst,index:variants.length+1});
  }
  return {
    requested,variants,attempts,rejected,duplicates,lastError,
    complete:variants.length===requested
  };
}

function templateVariantValues(meta){
  const values=meta?.template_values&&typeof meta.template_values==="object"?meta.template_values:{};
  return Object.entries(values).map(([name,value])=>{
    let out;
    try{out=taskTemplateFormat(value)}catch{out=String(value)}
    return `${name} = ${out}`;
  }).join(" · ");
}

function openExerciseVariants(exercise){
  if(!exercise||!isTemplateExercise(exercise))return toast("У этой задачи нет генератора вариантов");
  const root=modal(`
    <section class="mr-variant-lab" data-variant-lab>
      <div class="mr-variant-lab-head">
        <div>
          <span class="pill mr-template-pill">↻ генератор</span>
          <h2>${esc(exercise.title||"Варианты задачи")}</h2>
          <p class="muted">Проверяем генератор на уникальность и сразу показываем готовые условия с ответами.</p>
        </div>
        <div class="mr-variant-lab-actions">
          <div class="mr-variant-counts" aria-label="Количество вариантов">
            <button class="btn sm" data-variant-count="5">5</button>
            <button class="btn sm active" data-variant-count="10">10</button>
            <button class="btn sm" data-variant-count="20">20</button>
          </div>
          <button class="btn sm" data-variant-refresh>↻ Новые</button>
          <button class="btn sm primary" data-variant-copy>Скопировать комплект</button>
        </div>
      </div>
      <div class="mr-variant-status" data-variant-status></div>
      <div class="mr-variant-grid" data-variant-list></div>
    </section>
  `,"mr-variant-lab-modal");
  const status=root.querySelector("[data-variant-status]");
  const list=root.querySelector("[data-variant-list]");
  const countButtons=[...root.querySelectorAll("[data-variant-count]")];
  const refresh=root.querySelector("[data-variant-refresh]");
  const copy=root.querySelector("[data-variant-copy]");
  let selected=10,lastBatch=null;
  const render=count=>{
    selected=Number(count)||10;
    countButtons.forEach(b=>b.classList.toggle("active",Number(b.dataset.variantCount)===selected));
    const batch=generateExerciseVariants(exercise,selected);
    lastBatch=batch;
    const got=batch.variants.length;
    status.className="mr-variant-status "+(batch.complete?"good":"warn");
    status.innerHTML=batch.complete
      ?`<b>Готово: ${got}/${batch.requested} уникальных.</b> Попыток: ${batch.attempts}${batch.duplicates?` · дублей отброшено: ${batch.duplicates}`:""}${batch.rejected?` · некорректных: ${batch.rejected}`:""}.`
      :`<b>Удалось собрать ${got}/${batch.requested} уникальных вариантов.</b> Попыток: ${batch.attempts}${batch.duplicates?` · дублей: ${batch.duplicates}`:""}${batch.rejected?` · некорректных: ${batch.rejected}`:""}.${batch.lastError?`<div class="small">Последняя ошибка: ${esc(batch.lastError)}</div>`:""}<div class="small">Скорее всего, ограничения переменных дают слишком мало разных комбинаций или часть комбинаций не проходит условия.</div>`;
    list.innerHTML=got?batch.variants.map((variant,index)=>{
      const values=templateVariantValues(variant.builder_meta);
      return `<article class="mr-variant-card">
        <div class="mr-variant-card-top"><b>Вариант ${index+1}</b>${values?`<span class="small muted">${esc(values)}</span>`:""}</div>
        ${taskConditionHtml(variant.content,variant.builder_meta,{textClass:"mr-template-variant-prompt"})}
        <div class="mr-variant-answer"><span>Ответ</span><b>${nl(variant.answer||"—")}</b></div>
      </article>`;
    }).join(""):`<div class="empty">Не удалось получить корректный вариант. Проверь ограничения генератора.</div>`;
    hydrateTaskMedia(list);
    typesetTaskMath(list);
    copy.disabled=!got;
  };
  countButtons.forEach(b=>b.onclick=()=>render(Number(b.dataset.variantCount)));
  refresh.onclick=()=>render(selected);
  copy.onclick=async()=>{
    if(!lastBatch?.variants?.length)return;
    const body=lastBatch.variants.map((variant,index)=>{
      const values=templateVariantValues(variant.builder_meta);
      return `Вариант ${index+1}${values?` (${values})`:""}\n${variant.content}\nОтвет: ${variant.answer||"—"}`;
    }).join("\n\n");
    await copyText(body);
    toast("Комплект вариантов скопирован");
  };
  render(10);
}


function smartSetDifficultySlots(count,mode){
  const n=Math.max(1,Math.round(Number(count)||10));
  if(["basic","medium","advanced"].includes(mode))return Array(n).fill(mode);
  const weights={basic:.3,medium:.5,advanced:.2};
  const keys=["basic","medium","advanced"];
  const raw=keys.map(k=>({key:k,raw:n*weights[k]}));
  const counts=Object.fromEntries(raw.map(x=>[x.key,Math.floor(x.raw)]));
  let left=n-keys.reduce((s,k)=>s+counts[k],0);
  raw.sort((a,b)=>(b.raw-Math.floor(b.raw))-(a.raw-Math.floor(a.raw)));
  for(let i=0;i<left;i++)counts[raw[i%raw.length].key]++;
  return keys.flatMap(k=>Array(counts[k]).fill(k));
}

function buildSmartTaskSet({topicId,count=10,difficulty="balanced",allowTemplates=true}={}){
  const requested=Math.max(1,Math.min(30,Math.round(Number(count)||10)));
  const pool=(S.exercises||[]).filter(x=>
    String(x.topic_id)===String(topicId) &&
    x.kind==="task" &&
    !x.is_draft &&
    String(x.answer||"").trim()
  );
  const slots=smartSetDifficultySlots(requested,difficulty);
  const items=[],seen=new Set(),sourceUse=new Map();
  let attempts=0,duplicates=0,rejected=0,fallbacks=0,lastError="";
  const canUse=source=>{
    const templated=isTemplateExercise(source);
    if(templated&&!allowTemplates)return false;
    if(!templated&&(sourceUse.get(String(source.id))||0)>0)return false;
    return true;
  };
  for(const desired of slots){
    const exact=pool.filter(x=>x.difficulty===desired&&canUse(x));
    const other=difficulty==="balanced"?pool.filter(x=>x.difficulty!==desired&&canUse(x)):[];
    const candidates=shuffle([...exact,...other]).sort((a,b)=>
      (sourceUse.get(String(a.id))||0)-(sourceUse.get(String(b.id))||0)
    );
    let chosen=null;
    for(const source of candidates){
      const templated=isTemplateExercise(source);
      const tries=templated?7:1;
      for(let retry=0;retry<tries;retry++){
        attempts++;
        let inst;
        try{inst=instantiateExercise(source)}
        catch(error){rejected++;lastError=String(error?.message||error||"Ошибка генерации");continue}
        const content=String(inst?.content||"").trim();
        const answer=String(inst?.answer||"").trim();
        const blocks=Array.isArray(inst?.builder_meta?.blocks)?inst.builder_meta.blocks:[];
        if((!content&&!blocks.length)||!answer||taskVariantHasUnresolved(inst)){rejected++;continue}
        const fingerprint=taskVariantFingerprint(inst);
        if(seen.has(fingerprint)){duplicates++;continue}
        seen.add(fingerprint);
        chosen={
          source,
          content:inst.content,
          answer:inst.answer,
          builder_meta:inst.builder_meta,
          generated:templated,
          difficulty:source.difficulty||desired,
          category:source.category||"",
          tags:source.tags||[]
        };
        if(source.difficulty!==desired)fallbacks++;
        break;
      }
      if(chosen)break;
    }
    if(!chosen)continue;
    const key=String(chosen.source.id);
    sourceUse.set(key,(sourceUse.get(key)||0)+1);
    items.push(chosen);
  }
  const counts={
    basic:items.filter(x=>x.difficulty==="basic").length,
    medium:items.filter(x=>x.difficulty==="medium").length,
    advanced:items.filter(x=>x.difficulty==="advanced").length
  };
  return {
    requested,items,attempts,duplicates,rejected,fallbacks,lastError,
    generated:items.filter(x=>x.generated).length,
    uniqueSources:new Set(items.map(x=>String(x.source.id))).size,
    counts,
    complete:items.length===requested
  };
}

async function assignSmartTaskSetHomework(batch,topicId,studentId,{title=""}={}){
  if(!batch?.items?.length)return toast("Сначала собери комплект");
  if(!studentId)return toast("Выбери ученика");
  const topic=(S.topics||[]).find(x=>String(x.id)===String(topicId));
  const student=(S.students||[]).find(x=>String(x.id)===String(studentId));
  if(!student)return toast("Не найден ученик");
  if(!batch?.multiTopic&&!topic)return toast("Не найдена тема");
  const topicSnapshots=Array.isArray(batch?.topicSnapshots)?batch.topicSnapshots:[];
  const homeworkTitle=String(title||(batch?.multiTopic?`Домашняя работа · Повторение ${topicSnapshots.length||"нескольких"} тем`:`Домашняя работа · ${topic?.title||"Математика"}`)).trim();
  const {data:parent,error}=await sb.from("homeworks").insert({
    teacher_id:S.user.id,student_id:student.id,topic_id:batch?.multiTopic?null:(topic?.id||null),title:homeworkTitle,source:"smart_set",
    smart_meta:{multi_topic:!!batch?.multiTopic,topic_snapshots:topicSnapshots,topic_quotas:batch?.topicQuotas||[],saved_set_id:batch?.savedSetId||null}
  }).select().single();
  if(error)return fail(error);
  const rows=batch.items.map((item,index)=>({
    homework_id:parent.id,prompt:item.content,correct_answer:item.answer,position:index,
    source_exercise_id:(S.exercises||[]).some(x=>String(x.id)===String(item.source?.id))?item.source.id:null,
    difficulty:item.difficulty,category:item.category||"",tags:item.tags||[],
    builder_meta:{...(item.builder_meta||{}),smart_topic:item.topic_id?{id:item.topic_id,title:item.topic_title||"",grade:item.topic_grade||null,section:item.topic_section||""}:undefined}
  }));
  const {error:itemError}=await sb.from("homework_items").insert(rows);
  if(itemError)return fail(itemError);
  await loadTeacher();toast(`Домашняя назначена: ${student.name} · ${rows.length} задач`);return parent;
}

function openSmartTaskSetBuilder(prefill={}){
  const taskTopics=(S.topics||[]).filter(topic=>
    (S.exercises||[]).some(x=>
      String(x.topic_id)===String(topic.id) &&
      x.kind==="task" &&
      !x.is_draft &&
      String(x.answer||"").trim()
    )
  );
  if(!taskTopics.length)return toast("В личном банке пока нет задач с ответами");
  const grades=[...new Set(taskTopics.map(x=>Number(x.grade)).filter(Boolean))].sort((a,b)=>a-b);
  let initialGrade=Number(prefill.grade);
  if(!grades.includes(initialGrade))initialGrade=grades[0];
  const initialDiff=["basic","medium","advanced"].includes(prefill.difficulty)?prefill.difficulty:"balanced";
  const students=S.students||[];
  const root=modal(`
    <section class="mr-smart-set">
      <div class="mr-smart-set-head">
        <div>
          <span class="pill mr-smart-set-pill">✦ умный комплект</span>
          <h2>Собрать готовый набор задач</h2>
          <p class="muted">Mathroom берёт задачи из личного банка, балансирует сложность и разворачивает генераторы в уникальные варианты.</p>
        </div>
      </div>
      <div class="mr-smart-set-controls">
        <label><span>Класс</span><select id="smartSetGrade">${grades.map(g=>`<option value="${g}" ${g===initialGrade?"selected":""}>${g} класс</option>`).join("")}</select></label>
        <label class="wide"><span>Тема</span><select id="smartSetTopic"></select></label>
        <label><span>Сложность</span><select id="smartSetDifficulty">
          <option value="balanced" ${initialDiff==="balanced"?"selected":""}>Сбалансировано</option>
          <option value="basic" ${initialDiff==="basic"?"selected":""}>Только базовые</option>
          <option value="medium" ${initialDiff==="medium"?"selected":""}>Только средние</option>
          <option value="advanced" ${initialDiff==="advanced"?"selected":""}>Только сложные</option>
        </select></label>
        <label><span>Количество</span><select id="smartSetCount">${[5,8,10,15,20].map(n=>`<option value="${n}" ${n===10?"selected":""}>${n} задач</option>`).join("")}</select></label>
        <label class="mr-smart-set-check"><input type="checkbox" id="smartSetTemplates" checked><span><b>Использовать генераторы</b><small>Один шаблон можно взять несколько раз, если варианты уникальны</small></span></label>
        <label><span>Ученик для ДЗ</span><select id="smartSetStudent"><option value="">Не выбран</option>${students.map(s=>`<option value="${s.id}">${esc(s.name)} · ${s.grade||"?"} кл.</option>`).join("")}</select></label>
      </div>
      <div class="mr-smart-set-run">
        <div class="small muted">Обычная задача не повторяется. Для генераторов система отдельно проверяет уникальность готового условия.</div>
        <button class="btn primary" id="smartSetGenerate">✦ Собрать комплект</button>
      </div>
      <div id="smartSetStatus" class="mr-smart-set-status" hidden></div>
      <div id="smartSetActions" class="mr-smart-set-actions" hidden>
        <button class="btn sm" id="smartSetCopy">Скопировать без ответов</button>
        <button class="btn sm" id="smartSetCopyAnswers">Скопировать с ответами</button>
        <button class="btn sm mr-smart-set-sheet" id="smartSetWorksheet">A4 / PDF</button>
        <button class="btn sm mr-save-smart-set" id="smartSetSave" ${S.savedTaskSetsFeatureAvailable?"":"disabled"}>Сохранить комплект</button>
        <button class="btn sm primary" id="smartSetHomework" ${students.length?"":"disabled"}>Назначить как ДЗ</button>
      </div>
      <div id="smartSetList" class="mr-smart-set-list"></div>
    </section>
  `,"mr-smart-set-modal");
  const q=s=>root.querySelector(s);
  const grade=q("#smartSetGrade"),topic=q("#smartSetTopic"),difficulty=q("#smartSetDifficulty"),count=q("#smartSetCount");
  const templates=q("#smartSetTemplates"),student=q("#smartSetStudent"),status=q("#smartSetStatus"),actions=q("#smartSetActions"),list=q("#smartSetList");
  const generate=q("#smartSetGenerate"),copy=q("#smartSetCopy"),copyAnswers=q("#smartSetCopyAnswers"),worksheet=q("#smartSetWorksheet"),saveSet=q("#smartSetSave"),homework=q("#smartSetHomework");
  let lastBatch=null;
  const fillTopics=()=>{
    const g=Number(grade.value);
    const rows=taskTopics.filter(x=>Number(x.grade)===g);
    const current=topic.value;
    topic.innerHTML=rows.map(x=>`<option value="${x.id}">${esc(x.section||"Математика")} · ${esc(x.title)}</option>`).join("");
    if(rows.some(x=>String(x.id)===String(current)))topic.value=current;
  };
  const copyBatch=async withAnswers=>{
    if(!lastBatch?.items?.length)return;
    const tp=taskTopics.find(x=>String(x.id)===String(topic.value));
    const body=[
      tp?`${tp.grade} класс · ${tp.title}`:"Комплект задач",
      "",
      ...lastBatch.items.flatMap((item,index)=>{
        const rows=[`${index+1}. ${item.content}`];
        if(withAnswers)rows.push(`Ответ: ${item.answer||"—"}`);
        rows.push("");
        return rows;
      })
    ].join("\n").trim();
    await copyText(body);
    toast(withAnswers?"Комплект с ответами скопирован":"Листок без ответов скопирован");
  };
  const render=()=>{
    const batch=buildSmartTaskSet({
      topicId:topic.value,
      count:Number(count.value)||10,
      difficulty:difficulty.value,
      allowTemplates:templates.checked
    });
    lastBatch=batch;
    const got=batch.items.length;
    status.hidden=false;
    status.className="mr-smart-set-status "+(batch.complete?"good":"warn");
    status.innerHTML=batch.complete
      ?`<div><b>Готово: ${got}/${batch.requested}</b><span>${batch.counts.basic} базовых · ${batch.counts.medium} средних · ${batch.counts.advanced} сложных</span></div><div><span>Источников: ${batch.uniqueSources}</span><span>Сгенерировано: ${batch.generated}</span>${batch.duplicates?`<span>Дублей отброшено: ${batch.duplicates}</span>`:""}</div>`
      :`<div><b>Собрано ${got}/${batch.requested}</b><span>Не хватило подходящих уникальных задач под выбранные ограничения.</span></div><div><span>Источников: ${batch.uniqueSources}</span><span>Дублей: ${batch.duplicates}</span><span>Некорректных: ${batch.rejected}</span>${batch.lastError?`<span>${esc(batch.lastError)}</span>`:""}</div>`;
    actions.hidden=!got;
    copy.disabled=!got;copyAnswers.disabled=!got;homework.disabled=!got||!students.length;
    list.innerHTML=got?batch.items.map((item,index)=>{
      const values=item.generated?templateVariantValues(item.builder_meta):"";
      return `<article class="mr-smart-set-card">
        <div class="mr-smart-set-card-num">${String(index+1).padStart(2,"0")}</div>
        <div class="mr-smart-set-card-main">
          <div class="mr-smart-set-card-meta">
            <span class="pill">${diffLabel(item.difficulty)}</span>
            ${item.generated?'<span class="pill mr-template-pill">↻ вариант генератора</span>':""}
            <span class="small muted">${esc(item.source.title||"Задача")}</span>
          </div>
          ${taskConditionHtml(item.content,item.builder_meta,{textClass:"mr-smart-set-prompt"})}
          ${values?`<div class="small muted mr-smart-set-values">${esc(values)}</div>`:""}
          <div class="mr-smart-set-answer"><span>Ответ</span><b>${nl(item.answer||"—")}</b></div>
        </div>
      </article>`;
    }).join(""):'<div class="empty">Под выбранные настройки комплект собрать не удалось.</div>';
    hydrateTaskMedia(list);
    typesetTaskMath(list);
  };
  grade.onchange=()=>{fillTopics();lastBatch=null;actions.hidden=true;status.hidden=true;list.innerHTML=""};
  generate.onclick=render;
  copy.onclick=()=>copyBatch(false);
  copyAnswers.onclick=()=>copyBatch(true);
  worksheet.onclick=()=>{
    if(!lastBatch?.items?.length)return toast("Сначала собери комплект");
    openSmartWorksheetBuilder(lastBatch,topic.value,{studentId:student.value});
  };
  saveSet.onclick=()=>{
    if(!lastBatch?.items?.length)return toast("Сначала собери комплект");
    window.MathroomSavedSetsV84?.save?.({S,sb,esc,modal,toast,fail},lastBatch,topic.value,{difficultyMode:difficulty.value,allowTemplates:templates.checked});
  };
  homework.onclick=async()=>{
    if(!lastBatch?.items?.length)return;
    if(!student.value)return toast("Выбери ученика для домашней работы");
    homework.disabled=true;
    const result=await assignSmartTaskSetHomework(lastBatch,topic.value,student.value);
    if(!result)homework.disabled=false;
    else homework.textContent="✓ Домашняя назначена";
  };
  fillTopics();
}

function smartWorksheetDateLabel(value){
  const raw=String(value||"").trim();
  if(!raw)return "";
  const d=new Date(raw+"T12:00:00");
  if(Number.isNaN(d.getTime()))return raw;
  return d.toLocaleDateString("ru-RU",{day:"2-digit",month:"2-digit",year:"numeric"});
}

function smartWorksheetMarkup(batch,topicId,options={}){
  const topic=(S.topics||[]).find(x=>String(x.id)===String(topicId))||batch?.topicSnapshot||null;
  const title=String(options.title||`Практика · ${topic?.title||"Математика"}`).trim();
  const studentName=String(options.studentName||"").trim();
  const dateLabel=smartWorksheetDateLabel(options.date);
  const answers=!!options.answers;
  const compact=options.density==="compact";
  const metaParts=[topic?.grade?`${topic.grade} класс`:"",topic?.section||"",dateLabel].filter(Boolean);
  const tasks=(batch?.items||[]).map((item,index)=>`
    <section class="mr-worksheet-task ${compact?"compact":""}">
      <div class="mr-worksheet-task-number">${index+1}</div>
      <div class="mr-worksheet-task-body">
        ${taskConditionHtml(item.content,item.builder_meta,{compact,textClass:"mr-worksheet-task-text"})}
        ${answers
          ?`<div class="mr-worksheet-task-answer"><span>Ответ</span><b>${nl(item.answer||"—")}</b></div>`
          :`<div class="mr-worksheet-answer-line"><span>Ответ:</span><i></i></div>`
        }
      </div>
    </section>`).join("");
  return `
    <article class="mr-worksheet-sheet ${answers?"teacher-version":"student-version"} ${compact?"compact-layout":""}">
      <header class="mr-worksheet-header">
        <div class="mr-worksheet-brand">
          <span class="mr-worksheet-brand-mark">K</span>
          <div><b>KOTOMATIKA</b><small>Mathroom worksheet</small></div>
        </div>
        <div class="mr-worksheet-version">${answers?"Версия преподавателя":"Лист ученика"}</div>
      </header>
      <div class="mr-worksheet-title-block">
        <div>
          <div class="mr-worksheet-kicker">${esc(metaParts.join(" · ")||"Математика")}</div>
          <h1>${esc(title)}</h1>
        </div>
        <div class="mr-worksheet-student">
          <span>Ученик</span>
          <b>${studentName?esc(studentName):"____________________________"}</b>
        </div>
      </div>
      <div class="mr-worksheet-rule"></div>
      <main class="mr-worksheet-tasks">${tasks}</main>
      <footer class="mr-worksheet-footer">
        <span>kotomatika.ru</span>
        <span>${answers?"Ключ с ответами":"Удачи! Решай аккуратно и проверяй себя."}</span>
      </footer>
    </article>`;
}

function smartWorksheetPrintCss(){
  return `
    *{box-sizing:border-box}
    html,body{margin:0;padding:0;background:#fff;color:#17191c;font-family:Inter,Arial,Helvetica,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    body{padding:0}
    .mr-worksheet-sheet{width:210mm;min-height:297mm;margin:0 auto;padding:15mm 16mm 13mm;background:#fff;color:#17191c}
    .mr-worksheet-header{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:12mm}
    .mr-worksheet-brand{display:flex;align-items:center;gap:10px}
    .mr-worksheet-brand-mark{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:#ff6b2c;color:#fff;font-size:19px;font-weight:900}
    .mr-worksheet-brand div{display:grid;gap:1px}.mr-worksheet-brand b{font-size:13px;letter-spacing:.08em}.mr-worksheet-brand small{font-size:9px;color:#777}
    .mr-worksheet-version{font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:.08em;color:#777;border:1px solid #dadada;border-radius:999px;padding:6px 9px}
    .mr-worksheet-title-block{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:16mm;align-items:end}
    .mr-worksheet-kicker{font-size:9px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#e75d22;margin-bottom:4px}
    .mr-worksheet-title-block h1{font-size:24px;line-height:1.08;margin:0;max-width:135mm}
    .mr-worksheet-student{min-width:52mm;display:grid;gap:6px}.mr-worksheet-student span{font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:.07em;color:#777}.mr-worksheet-student b{font-size:11px;white-space:nowrap}
    .mr-worksheet-rule{height:2px;background:#17191c;margin:7mm 0 8mm}
    .mr-worksheet-tasks{display:grid;gap:6mm}
    .mr-worksheet-task{display:grid;grid-template-columns:9mm 1fr;gap:4mm;break-inside:avoid-page;page-break-inside:avoid}
    .mr-worksheet-task-number{display:grid;place-items:center;width:8mm;height:8mm;border-radius:50%;background:#17191c;color:#fff;font-size:10px;font-weight:900;margin-top:.5mm}
    .mr-worksheet-task-body{min-width:0}
    .mr-worksheet-task-text{font-size:12px;line-height:1.5}
    .mr-task-condition{display:grid;gap:3mm}.mr-task-condition.compact{gap:2mm}
    .mr-task-text-body{font-size:12px;line-height:1.5}
    .mr-task-media{display:flex;justify-content:center;margin:2mm 0}.mr-task-media figure{margin:0;max-width:100%}.mr-task-media img{max-width:100%;max-height:74mm;display:block;margin:0 auto;object-fit:contain}.mr-task-media figcaption{text-align:center;font-size:8px;color:#777;margin-top:2mm}
    .mr-task-tables{overflow:visible}.mr-task-tables table{border-collapse:collapse;width:auto;max-width:100%;font-size:10px}.mr-task-tables th,.mr-task-tables td{border:1px solid #777;padding:2.5mm 3mm;text-align:center}
    .mr-task-geometries svg{max-width:100%;max-height:80mm}
    .mr-worksheet-answer-line{display:flex;align-items:end;gap:7px;margin-top:4mm;font-size:9px;font-weight:800;color:#777}.mr-worksheet-answer-line i{display:block;flex:1;border-bottom:1px solid #bdbdbd;height:4mm}
    .mr-worksheet-task-answer{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-top:3mm;padding:2.5mm 3mm;border-radius:3mm;background:#fff1e9;border:1px solid #f4c2a7}.mr-worksheet-task-answer span{font-size:8px;font-weight:900;text-transform:uppercase;letter-spacing:.07em;color:#d95116}.mr-worksheet-task-answer b{font-size:10px;text-align:right}
    .mr-worksheet-footer{display:flex;justify-content:space-between;gap:12px;margin-top:10mm;padding-top:4mm;border-top:1px solid #ddd;font-size:8px;color:#8a8a8a}
    .compact-layout .mr-worksheet-tasks{gap:4mm}.compact-layout .mr-worksheet-task{gap:3mm}.compact-layout .mr-task-text-body{font-size:11px;line-height:1.4}.compact-layout .mr-task-media img{max-height:58mm}
    .katex{font-size:1em}.katex-display{margin:2.5mm 0;overflow:visible}
    @page{size:A4;margin:0}
    @media print{html,body{width:210mm}.mr-worksheet-sheet{margin:0;box-shadow:none}}
  `;
}

async function printSmartWorksheet(batch,topicId,options={}){
  const popup=window.open("","_blank");
  if(!popup)return toast("Браузер заблокировал окно печати. Разреши всплывающие окна для Mathroom.");
  popup.document.open();
  popup.document.write('<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Подготовка листка…</title></head><body style="font-family:Arial;padding:32px">Готовим листок…</body></html>');
  popup.document.close();
  const staging=document.createElement("div");
  staging.className="mr-worksheet-staging";
  staging.style.position="fixed";staging.style.left="-200vw";staging.style.top="0";staging.style.width="210mm";staging.style.background="#fff";
  staging.innerHTML=smartWorksheetMarkup(batch,topicId,options);
  document.body.appendChild(staging);
  try{
    await hydrateTaskMedia(staging);
    await new Promise(resolve=>setTimeout(resolve,80));
    const sheet=staging.querySelector(".mr-worksheet-sheet");
    const html=sheet?.outerHTML||staging.innerHTML;
    const title=String(options.title||"Mathroom worksheet").replace(/[<>]/g,"");
    popup.document.open();
    popup.document.write(`<!doctype html>
      <html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>${esc(title)}</title>
      <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css" crossorigin="anonymous">
      <style>${smartWorksheetPrintCss()}</style></head>
      <body>${html}<script>
        window.addEventListener('load',()=>{
          const imgs=[...document.images];
          Promise.all(imgs.map(img=>img.complete?Promise.resolve():new Promise(r=>{img.onload=img.onerror=r})))
            .then(()=>setTimeout(()=>window.print(),120));
        });
      <\/script></body></html>`);
    popup.document.close();
  }catch(error){
    try{popup.close()}catch{}
    fail(error);
  }finally{staging.remove()}
}

function openSmartWorksheetBuilder(batch,topicId,{studentId=""}={}){
  if(!batch?.items?.length)return toast("Сначала собери комплект задач");
  const topic=(S.topics||[]).find(x=>String(x.id)===String(topicId))||batch?.topicSnapshot||null;
  const students=S.students||[];
  const selected=students.find(x=>String(x.id)===String(studentId));
  const today=(()=>{const d=new Date(),p=n=>String(n).padStart(2,"0");return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`})();
  const root=modal(`
    <section class="mr-worksheet-builder">
      <div class="mr-worksheet-builder-head">
        <div><span class="pill mr-smart-set-pill">A4 · PDF</span><h2>Оформить листок</h2><p class="muted">Один и тот же набор можно распечатать как чистый лист ученику или как ключ преподавателю.</p></div>
        <div class="mr-worksheet-builder-actions"><button class="btn primary" id="worksheetPrint">Печать / PDF</button></div>
      </div>
      <div class="mr-worksheet-toolbar">
        <label class="wide"><span>Название</span><input id="worksheetTitle" value="${esc(`Практика · ${topic?.title||"Математика"}`)}"></label>
        <label><span>Ученик</span><select id="worksheetStudent"><option value="">Без имени</option>${students.map(s=>`<option value="${s.id}" ${String(s.id)===String(selected?.id||"")?"selected":""}>${esc(s.name)} · ${s.grade||"?"} кл.</option>`).join("")}</select></label>
        <label><span>Дата</span><input id="worksheetDate" type="date" value="${today}"></label>
        <label><span>Версия</span><select id="worksheetVersion"><option value="student">Для ученика</option><option value="teacher">Для преподавателя</option></select></label>
        <label><span>Плотность</span><select id="worksheetDensity"><option value="normal">Обычная</option><option value="compact">Компактная</option></select></label>
      </div>
      <div class="mr-worksheet-preview-wrap"><div id="worksheetPreview" class="mr-worksheet-preview"></div></div>
      <div class="small muted">Кнопка «Печать / PDF» откроет системное окно печати. Там можно выбрать принтер или «Сохранить как PDF».</div>
    </section>
  `,"mr-worksheet-builder-modal");
  const q=s=>root.querySelector(s);
  const title=q("#worksheetTitle"),student=q("#worksheetStudent"),date=q("#worksheetDate"),version=q("#worksheetVersion"),density=q("#worksheetDensity"),preview=q("#worksheetPreview");
  const options=()=>({
    title:title.value.trim()||`Практика · ${topic?.title||"Математика"}`,
    studentName:(students.find(x=>String(x.id)===String(student.value))?.name||""),
    date:date.value,
    answers:version.value==="teacher",
    density:density.value
  });
  let renderToken=0;
  const render=async()=>{
    const token=++renderToken;
    preview.innerHTML=smartWorksheetMarkup(batch,topicId,options());
    await hydrateTaskMedia(preview);
    if(token!==renderToken)return;
    typesetTaskMath(preview);
  };
  [title,student,date,version,density].forEach(el=>{
    el.addEventListener(el.tagName==="INPUT"?"input":"change",()=>render());
    if(el.tagName==="INPUT")el.addEventListener("change",()=>render());
  });
  q("#worksheetPrint").onclick=()=>printSmartWorksheet(batch,topicId,options());
  render();
}

async function createAssignment(kind,studentId,topicId,count){
  const tasks=shuffle(S.exercises.filter(x=>{
    if(x.topic_id!==topicId||x.kind!=='task'||!x.answer.trim())return false;
    if(kind==='test'){
      const meta=x.builder_meta&&typeof x.builder_meta==='object'?x.builder_meta:{};
      if(meta?.settings?.allow_tests===false)return false;
      if(meta?.task_type==='open')return false;
    }
    return true;
  })).slice(0,count);if(!tasks.length)return toast(kind==='test'?'В теме нет задач, доступных для теста':'В теме нет задач с заполненными ответами');
  const t=S.topics.find(x=>x.id===topicId),base={teacher_id:S.user.id,student_id:studentId,topic_id:topicId,title:`${kind==='homework'?'Домашняя работа':'Мини-тест'} · ${t?.title||''}`};
  const table=kind==='homework'?'homeworks':'tests',itemsTable=kind==='homework'?'homework_items':'test_items';
  const {data:parent,error}=await sb.from(table).insert(base).select().single();if(error)return fail(error);
  const rows=tasks.map((x,i)=>{const inst=instantiateExercise(x);return {[kind==='homework'?'homework_id':'test_id']:parent.id,prompt:inst.content,correct_answer:inst.answer,position:i,source_exercise_id:x.id,difficulty:x.difficulty,category:x.category||'',tags:x.tags||[],builder_meta:inst.builder_meta}});
  const {error:e2}=await sb.from(itemsTable).insert(rows);if(e2)return fail(e2);await loadTeacher();toast(kind==='homework'?'Домашняя назначена':'Тест назначен');
}

function sharedMaterialForExercise(exerciseId){
  return (S.sharedMaterials||[]).find(x=>
    String(x.source_exercise_id||'')===String(exerciseId||'') &&
    String(x.published_by||'')===String(S.user?.id||'')
  )||null;
}
function sharedMaterialUserTags(tags=[]){
  return (tags||[]).filter(tag=>{
    const v=String(tag||'');
    return v&&!v.startsWith('mathroom-core-bank-v')&&!v.startsWith('mrseed:')&&!v.startsWith('класс-')&&!v.startsWith('тема:');
  });
}
async function publishExerciseToSharedLibrary(exercise,{onDone}={}){
  if(!exercise||!S.user)return;
  if(exercise.is_draft)return toast('Черновики нельзя публиковать. Сначала проверь задание и ответ в конструкторе.');
  if(exercise.kind==='task'&&!String(exercise.answer||'').trim())return toast('Для публикации задачи необходимо заполнить ответ.');
  const importedPdf=(exercise.tags||[]).includes('mathroom-pdf-import-v91');
  if(importedPdf&&!confirm('Опубликовать задачу из PDF в общей библиотеке? Подтверди, что проверил условие, решение, чертежи и права на использование.'))return;
  const topic=(S.topics||[]).find(t=>String(t.id)===String(exercise.topic_id));
  if(!topic)return toast('Не найдена тема материала');
  const old=sharedMaterialForExercise(exercise.id);
  const body={
    published_by:S.user.id,
    source_exercise_id:exercise.id,
    kind:exercise.kind==='example'?'example':'task',
    title:exercise.title||'',
    content:exercise.content||'',
    answer:exercise.answer||'',
    difficulty:exercise.difficulty||'basic',
    category:exercise.category||'',
    tags:sharedMaterialUserTags(exercise.tags),
    grade:Number(topic.grade)||null,
    section:topic.section||'',
    topic_title:topic.title||'',
    builder_meta:importedPdf?{...(exercise.builder_meta||{}),pdf_import:{...(exercise.builder_meta?.pdf_import||{}),verified:true,verified_at:new Date().toISOString()}}:(exercise.builder_meta&&typeof exercise.builder_meta==='object'?exercise.builder_meta:{})
  };
  const q=old
    ? sb.from('shared_materials').update({...body,updated_at:new Date().toISOString()}).eq('id',old.id)
    : sb.from('shared_materials').insert(body);
  const {error}=await q;if(error)return fail(error);
  await loadTeacher();onDone?.();
  toast(old?'Версия в общей библиотеке обновлена':'Материал добавлен в общую библиотеку');
}
async function unpublishExerciseFromSharedLibrary(exercise,{onDone}={}){
  const old=sharedMaterialForExercise(exercise?.id);if(!old)return;
  if(!confirm('Убрать этот материал из общей библиотеки? Личные копии других преподавателей останутся у них.'))return;
  const {error}=await sb.from('shared_materials').delete().eq('id',old.id);if(error)return fail(error);
  await loadTeacher();onDone?.();toast('Материал убран из общей библиотеки');
}
function importSharedMaterial(shared,{onDone}={}){
  if(!shared)return;
  const topics=(S.topics||[]).slice().sort(curriculumBank()?.compareTopics||(()=>0));
  const sameGrade=topics.filter(t=>Number(t.grade)===Number(shared.grade));
  const ordered=[...sameGrade,...topics.filter(t=>Number(t.grade)!==Number(shared.grade))];
  if(!ordered.length)return toast('Сначала создай тему, куда добавить материал');
  const m=modal(`<div class="mr-card-head"><div><span class="pill">Общая библиотека</span><h2>Добавить себе</h2><p class="muted">Создаст независимую копию. Дальнейшие изменения не затронут других преподавателей.</p></div></div>
    <div class="card mr-library-import-preview"><span class="pill">${shared.kind==='example'?'Пример':'Задача'} · ${shared.grade||'?'} класс</span><h3>${esc(shared.title||'Материал')}</h3><div class="prewrap">${nl(shared.content||'')}</div></div>
    <div class="field"><label>В какую мою тему добавить</label><select id="sharedImportTopic">${ordered.map(t=>`<option value="${t.id}">${t.grade} кл. · ${esc(t.section||'Математика')} · ${esc(t.title)}</option>`).join('')}</select></div>
    <div class="actions"><button class="btn primary" id="sharedImportSave">Добавить личную копию</button></div>`,'wide-modal');
  m.querySelector('#sharedImportSave').onclick=async()=>{
    const topic=(S.topics||[]).find(t=>String(t.id)===String(m.querySelector('#sharedImportTopic').value));
    if(!topic)return toast('Выбери тему');
    const tags=[`класс-${topic.grade}`,`тема:${topic.title}`,...sharedMaterialUserTags(shared.tags)];
    const body={
      teacher_id:S.user.id,topic_id:topic.id,kind:shared.kind==='example'?'example':'task',
      title:shared.title||'',content:shared.content||'',answer:shared.answer||'',
      difficulty:shared.difficulty||'basic',category:shared.category||'',tags:[...new Set(tags)],
      builder_meta:shared.builder_meta&&typeof shared.builder_meta==='object'?shared.builder_meta:{}
    };
    const {error}=await sb.from('exercises').insert(body);if(error)return fail(error);
    m.remove();await loadTeacher();onDone?.();toast('Личная копия добавлена');
  };
}

let topicRenderSequence=0;
async function renderTopic(){
  const t=S.topic;
  if(!t)return renderTopics();
  const token=++topicRenderSequence;
  app.innerHTML=shell('<div class="card muted" role="status">Загружаем материалы темы…</div>','Тема',String(t.grade)+' класс');
  bindShell();
  const items=[];
  try{
    for(let offset=0;offset<100000;offset+=500){
      const {data,error}=await sb.from('exercises').select('*')
        .eq('teacher_id',S.user.id).eq('topic_id',t.id)
        .order('created_at',{ascending:true}).order('id',{ascending:true})
        .range(offset,offset+499);
      if(error)throw error;
      items.push(...(data||[]));
      if((data||[]).length<500)break;
      if(offset>=99500)throw new Error('Слишком много материалов в теме');
    }
  }catch(error){
    if(token!==topicRenderSequence||S.view!=='topics'||S.topic?.id!==t.id)return;
    console.error('[Mathroom topic exercises]',error);
    app.innerHTML=shell('<div class="card"><h3>Не удалось загрузить материалы темы</h3><p class="muted" id="topicLoadError"></p><button class="btn primary" id="retryTopicLoad">Повторить</button><button class="btn" id="backTopicLoad">К темам</button></div>','Тема');
    bindShell();
    document.getElementById('topicLoadError').textContent=String(error?.message||error);
    document.getElementById('retryTopicLoad').onclick=()=>renderTopic();
    document.getElementById('backTopicLoad').onclick=()=>{S.topic=null;renderTopics()};
    return;
  }
  if(token!==topicRenderSequence||S.view!=='topics'||S.topic?.id!==t.id)return;
  // Store the active topic's tasks for edit, assign, and board actions.
  // Keep only a small cache of unrelated tasks to avoid loading all 26k.
  const others=(S.exercises||[]).filter(x=>String(x.topic_id)!==String(t.id))
    .slice(-Math.max(0,1500-items.length));
  S.exercises=[...others,...items];
  if(S.topicExerciseCounts){
    S.topicExerciseCounts[t.id]={tasks:items.filter(x=>x.kind==='task').length,examples:items.filter(x=>x.kind==='example').length};
  }
  const tasks=items.filter(x=>x.kind==='task'),examples=items.filter(x=>x.kind==='example'),next=nextCurriculumTopic(t),pos=topicPosition(t),sources=textbookLinksForTopic(t.id),curriculumSource=topicSourceMeta(t);
  const studentOpts=S.students.map(s=>`<option value="${s.id}">${esc(s.name)} · ${s.grade} кл.</option>`).join('');
  const topicMaterialIcon=kind=>{
    const common='class="mr-topic-material-svg" viewBox="0 0 24 24" aria-hidden="true"';
    if(kind==='example')return `<svg ${common}><path d="M5 8h14M5 16h14"/><path class="accent" d="M8 5v6M16 13v6"/></svg>`;
    if(kind==='task')return `<svg ${common}><rect x="5" y="4" width="14" height="16" rx="3"/><path d="M8 9h8M8 13h5"/><path class="accent" d="m8 16 1.5 1.5L12 15"/></svg>`;
    if(kind==='book')return `<svg ${common}><path d="M4 5.5c3.4-1.3 6.1-.7 8 1v12c-1.9-1.7-4.6-2.3-8-1V5.5Z"/><path class="accent" d="M20 5.5c-3.4-1.3-6.1-.7-8 1v12c1.9-1.7 4.6-2.3 8-1V5.5Z"/></svg>`;
    if(kind==='edit')return `<svg ${common}><path d="M5 19l3.8-.9L18 8.9 15.1 6 5.9 15.2 5 19Z"/><path class="accent" d="m13.7 7.4 2.9 2.9"/></svg>`;
    if(kind==='trash')return `<svg ${common}><path d="M5 7h14M9 7V4.8h6V7M7.5 7l.7 12h7.6l.7-12"/><path class="accent" d="M10 11v4M14 11v4"/></svg>`;
    if(kind==='board')return `<svg ${common}><rect x="4" y="5" width="16" height="11" rx="2.5"/><path class="accent" d="M9 20h6M12 16v4"/></svg>`;
    if(kind==='pdf')return `<svg ${common}><path d="M6 4h9l3 3v13H6z"/><path class="accent" d="M15 4v4h4M9 12h6M9 16h4"/></svg>`;
    return '';
  };
  const examplesHtml=examples.length?examples.map((x,i)=>`<article class="mr-topic-practice-card example">
    <div class="mr-topic-practice-index">${String(i+1).padStart(2,'0')}</div>
    <div class="mr-topic-practice-icon">${topicMaterialIcon('example')}</div>
    <div class="mr-topic-practice-main"><span class="mr-topic-practice-kicker">Пример</span><h3>${esc(x.title||`Пример ${i+1}`)}</h3><div class="prewrap">${nl(x.content)}</div></div>
    <div class="mr-topic-practice-actions">${sharedMaterialForExercise(x.id)?`<button type="button" class="library" data-share-material="${x.id}"><span>↻</span><span>Обновить общую</span></button><button type="button" class="danger subtle" data-unshare-material="${x.id}"><span>×</span><span>Убрать из общей</span></button>`:`<button type="button" class="library" data-share-material="${x.id}"><span>＋</span><span>В общую</span></button>`}<button type="button" data-edit-material="${x.id}">${topicMaterialIcon('edit')}<span>Редактировать</span></button><button type="button" class="danger" data-delete-material="${x.id}">${topicMaterialIcon('trash')}<span>Удалить</span></button></div>
  </article>`).join(''):`<div class="mr-topic-empty-state"><span>${topicMaterialIcon('example')}</span><div><b>Примеров пока нет</b><small>Добавь первый пример через редактор ниже.</small></div></div>`;
  const tasksHtml=tasks.length?tasks.map((x,i)=>`<article class="mr-topic-practice-card task">
    <div class="mr-topic-practice-index">${String(i+1).padStart(2,'0')}</div>
    <div class="mr-topic-practice-icon">${topicMaterialIcon('task')}</div>
    <div class="mr-topic-practice-main">
      <div class="mr-topic-practice-meta"><span>${diffLabel(x.difficulty)}</span>${x.category?`<span>${esc(x.category)}</span>`:''}</div>
      <h3>${esc(x.title||`Задача ${i+1}`)}</h3><div class="prewrap">${nl(x.content)}</div>
      <div class="mr-topic-practice-answer"><b>Ответ</b><span>${esc(x.answer||'—')}</span>${exerciseEditableTags(x.tags).length?`<small>${exerciseEditableTags(x.tags).map(z=>'#'+esc(z)).join(' ')}</small>`:''}</div>
    </div>
    <div class="mr-topic-practice-actions">${sharedMaterialForExercise(x.id)?`<button type="button" class="library" data-share-material="${x.id}"><span>↻</span><span>Обновить общую</span></button><button type="button" class="danger subtle" data-unshare-material="${x.id}"><span>×</span><span>Убрать из общей</span></button>`:`<button type="button" class="library" data-share-material="${x.id}"><span>＋</span><span>В общую</span></button>`}<button type="button" data-edit-material="${x.id}">${topicMaterialIcon('edit')}<span>Редактировать</span></button><button type="button" class="danger" data-delete-material="${x.id}">${topicMaterialIcon('trash')}<span>Удалить</span></button></div>
  </article>`).join(''):`<div class="mr-topic-empty-state"><span>${topicMaterialIcon('task')}</span><div><b>Задач пока нет</b><small>Добавь первую задачу в редакторе материала.</small></div></div>`;
  const sourcesHtml=sources.length?sources.map(x=>{
    const inherited=!!x.shared_master,added=textbookInPersonalLibrary(x.textbook);
    const extraAction=inherited
      ? (added?`<button type="button" data-personalize-source="${x.id}">${topicMaterialIcon('edit')}<span>Настроить у себя</span></button>`:`<button type="button" class="library" data-add-source-book="${x.textbook.id}"><span>＋</span><span>В мою библиотеку</span></button>`)
      : `<button type="button" class="danger" data-unlink-source="${x.id}">${topicMaterialIcon('trash')}<span>Убрать</span></button>`;
    return `<article class="mr-topic-source-card">
      <div class="mr-topic-source-cover">${topicMaterialIcon('book')}<small>PDF</small></div>
      <div class="mr-topic-source-main"><span class="mr-topic-source-kicker">${inherited?'Общая библиотека':'Учебник'}</span><h3>${esc(x.textbook.title)}</h3>${x.textbook.author?`<p>${esc(x.textbook.author)}</p>`:''}<div class="mr-topic-source-tags"><span>${x.page_from?`стр. ${x.page_from}${x.page_to&&x.page_to!==x.page_from?`–${x.page_to}`:''}`:'страницы не указаны'}</span>${x.note?`<span>${esc(x.note)}</span>`:''}${inherited?'<span>общая привязка</span>':''}</div></div>
      <div class="mr-topic-source-actions"><button type="button" data-open-source="${x.textbook.id}" data-page="${x.page_from||''}">${topicMaterialIcon('pdf')}<span>Открыть PDF</span></button><button type="button" class="primary" data-board-source="${x.id}">${topicMaterialIcon('board')}<span>На доску</span></button>${extraAction}</div>
    </article>`;
  }).join(''):`<div class="mr-topic-empty-state source"><span>${topicMaterialIcon('book')}</span><div><b>Учебники по теме не найдены</b><small>Можно привязать свой PDF или выбрать учебник из общей библиотеки вручную.</small></div></div>`;
  const topicUiIcon=kind=>{
    const common='class="mr-topic-detail-icon" viewBox="0 0 24 24" aria-hidden="true"';
    if(kind==='edit')return `<svg ${common}><path d="M5 19l3.8-.9L18 8.9 15.1 6 5.9 15.2 5 19Z"/><path class="accent" d="m13.7 7.4 2.9 2.9"/></svg>`;
    if(kind==='trash')return `<svg ${common}><path d="M5 7h14M9 7V4.8h6V7M7.5 7l.7 12h7.6l.7-12"/><path class="accent" d="M10 11v4M14 11v4"/></svg>`;
    if(kind==='play')return `<svg ${common}><rect x="4" y="4" width="16" height="16" rx="5"/><path class="accent-fill" d="m10 8.5 6 3.5-6 3.5z"/></svg>`;
    if(kind==='book')return `<svg ${common}><path d="M4 5.5c3.4-1.3 6.1-.7 8 1v12c-1.9-1.7-4.6-2.3-8-1V5.5Z"/><path class="accent" d="M20 5.5c-3.4-1.3-6.1-.7-8 1v12c1.9-1.7 4.6-2.3 8-1V5.5Z"/></svg>`;
    if(kind==='task')return `<svg ${common}><rect x="5" y="4" width="14" height="16" rx="3"/><path d="M8 9h8M8 13h5"/><path class="accent" d="m8 16 1.5 1.5L12 15"/></svg>`;
    if(kind==='example')return `<svg ${common}><path d="M5 8h14M5 16h14"/><path class="accent" d="M8 5v6M16 13v6"/></svg>`;
    if(kind==='source')return `<svg ${common}><path d="M6 4h9l3 3v13H6z"/><path class="accent" d="M15 4v4h4M9 12h6M9 16h4"/></svg>`;
    if(kind==='board')return `<svg ${common}><rect x="4" y="5" width="16" height="11" rx="2.5"/><path class="accent" d="M9 20h6M12 16v4"/></svg>`;
    return '';
  };
  app.innerHTML=shell(`
    <div class="mr-topic-detail-v2">
      <section class="mr-topic-detail-hero">
        <div class="mr-topic-detail-hero-top">
          <button class="mr-topic-detail-back" id="backTopics">← <span>Темы</span></button>
          <div class="mr-topic-detail-hero-actions">
            <button class="mr-topic-detail-action" id="editCurrentTopic">${topicUiIcon('edit')}<span>Редактировать</span></button>
            <button class="mr-topic-detail-action danger" id="deleteCurrentTopic">${topicUiIcon('trash')}<span>Удалить</span></button>
            <button class="mr-topic-detail-action primary" id="startLesson">${topicUiIcon('play')}<span>Начать урок</span></button>
          </div>
        </div>
        <div class="mr-topic-detail-hero-main">
          <div class="mr-topic-detail-title">
            <div class="mr-topic-detail-badges"><span>${t.grade} класс</span><span>${esc(pos.track)}</span>${pos.index?`<span>Тема ${pos.index} из ${pos.total}</span>`:''}</div>
            <h1>${esc(t.title)}</h1>
            <p>${esc(t.section||'')}</p>
          </div>
          <div class="mr-topic-detail-art"><span>x²</span><i></i><b>${t.grade}</b></div>
        </div>
        ${next?`<div class="mr-topic-next-v2"><span class="mr-topic-next-icon">${topicUiIcon('book')}</span><div><small>Дальше по программе</small><b>${esc(next.title)}</b></div><div class="mr-topic-next-actions"><button id="openNextTopic">Открыть</button><button class="primary" id="scheduleNextTopic">В расписание</button><span>→</span></div></div>`:''}
      </section>

      <section class="mr-topic-detail-toolbar">
        <div class="mr-topic-detail-tabs">
          <button class="active" data-topic-scroll="topicTheory">${topicUiIcon('book')}<span>Теория</span></button>
          <button data-topic-scroll="topicTasks">${topicUiIcon('task')}<span>Задачи</span></button>
          <button data-topic-scroll="topicExamples">${topicUiIcon('example')}<span>Примеры</span></button>
          <button data-topic-scroll="topicSources">${topicUiIcon('source')}<span>Учебники</span></button>
        </div>
        <button class="mr-topic-board-btn" id="theoryBoardTopic">${topicUiIcon('board')}<span>На доску</span></button>
      </section>

      <section class="card mr-theory-card mr-topic-theory-v2" id="topicTheory">
        <div class="mr-topic-section-head">
          <div><span class="mr-topic-section-kicker">Короткий конспект</span><h2>Теория <em class="mr-topic-private-label">личная</em></h2><p>Смысл → алгоритм → пример → что запомнить. Изменения видишь только ты.</p></div>
          ${curriculumSource?`<div class="mr-topic-source-pill">${topicUiIcon('book')}<span><b>Основа конспекта</b><small>${esc(curriculumSource)}</small></span></div>`:''}
        </div>
        ${theoryHtml(t.theory)}
      </section>

      <section class="card mr-topic-sources mr-topic-sources-v2" id="topicSources">
        <div class="mr-topic-section-head compact">
          <div><span class="mr-topic-section-kicker">Материалы</span><h2>Учебники и источники</h2><p>PDF и конкретные страницы, связанные с этой темой.</p></div>
          <button class="mr-topic-secondary-btn" id="linkTextbookTopic">+ Привязать учебник</button>
        </div>
        ${curriculumSource?`<div class="mr-curriculum-source"><span class="pill">Учебный маршрут</span><div><b>${esc(curriculumSource)}</b><small>Конспект адаптирован для Mathroom, а не скопирован из учебника дословно.</small></div></div>`:''}
        ${sourcesHtml}
      </section>

      <section class="mr-topic-content-section" id="topicExamples">
        <div class="mr-topic-section-title"><div><span class="mr-topic-section-kicker">Практика</span><h2>Примеры</h2></div><span>${examples.length}</span></div>
        <div class="list mr-topic-list-v2">${examplesHtml}</div>
      </section>

      <section class="form-card mr-topic-material-create">
        <div class="mr-topic-editor-head">
          <div><span class="mr-topic-section-kicker">Редактор</span><h2>Добавить материал</h2><p>Собери задачу или пример — без системных белых селектов.</p></div>
          <div class="mr-topic-editor-mark"><span>+</span><small>новый<br>материал</small></div>
        </div>
        <form id="itemForm" class="mr-topic-editor-form">
          <div class="mr-topic-editor-top">
            <div class="mr-topic-editor-choice">
              <label>Тип материала</label>
              <select id="itKind" class="mr-topic-hidden-select" tabindex="-1" aria-hidden="true"><option value="task">Задача</option><option value="example">Пример</option></select>
              <div class="mr-topic-editor-segments" data-editor-choice="itKind">
                <button type="button" class="active" data-value="task">${topicMaterialIcon('task')}<span><b>Задача</b><small>Для банка и назначений</small></span></button>
                <button type="button" data-value="example">${topicMaterialIcon('example')}<span><b>Пример</b><small>Для разбора на уроке</small></span></button>
              </div>
            </div>
            <div class="mr-topic-editor-choice">
              <label>Сложность</label>
              <select id="itDiff" class="mr-topic-hidden-select" tabindex="-1" aria-hidden="true"><option value="basic">Базовая</option><option value="medium">Средняя</option><option value="advanced">Сложная</option></select>
              <div class="mr-topic-difficulty-segments" data-editor-choice="itDiff">
                <button type="button" class="active" data-value="basic"><i></i><span>Базовая</span></button>
                <button type="button" data-value="medium"><i></i><span>Средняя</span></button>
                <button type="button" data-value="advanced"><i></i><span>Сложная</span></button>
              </div>
            </div>
            <div class="mr-topic-editor-field">
              <label>Категория</label>
              <div class="mr-topic-input-shell"><span>#</span><input id="itCat" placeholder="Например: Разряды"></div>
            </div>
          </div>
          <div class="mr-topic-editor-field wide"><label>Название</label><input id="itTitle" placeholder="Короткое понятное название"></div>
          <div class="mr-topic-editor-field wide statement"><label>Условие</label><textarea id="itContent" rows="4" required placeholder="Напиши условие задачи или текст примера..."></textarea><span class="mr-topic-editor-corner">↘</span></div>
          <div class="mr-topic-editor-bottom">
            <div class="mr-topic-editor-field"><label>Ответ</label><div class="mr-topic-input-shell answer"><span>=</span><input id="itAnswer" placeholder="Ответ"></div></div>
            <div class="mr-topic-editor-field"><label>Теги</label><div class="mr-topic-input-shell"><span>#</span><input id="itTags" placeholder="разряды, числа, базовая"></div></div>
          </div>
          <div class="mr-topic-editor-footer"><span>Материал сразу появится в текущей теме.</span><button class="mr-topic-editor-submit" type="submit"><b>+</b> Добавить материал</button></div>
        </form>
      </section>

      <section class="mr-topic-content-section" id="topicTasks">
        <div class="mr-topic-section-title"><div><span class="mr-topic-section-kicker">Банк</span><h2>Задачи</h2></div><span>${tasks.length}</span></div>
        <div class="list mr-topic-list-v2">${tasksHtml}</div>
      </section>

      <section class="mr-topic-assignment-bar mr-topic-assignment-v2">
        <div class="mr-topic-assignment-copy"><span class="mr-topic-assignment-icon">${topicUiIcon('task')}</span><div><b>Назначить по теме</b><small>Ученик, количество и формат — в одной панели.</small></div></div>
        <div class="mr-topic-student-picker" data-topic-student-picker>
          <select id="assignStudent" class="mr-topic-hidden-select" tabindex="-1" aria-hidden="true">${studentOpts}</select>
          <button type="button" class="mr-topic-student-trigger" data-topic-student-trigger>
            <span class="avatar">${S.students[0]?esc(String(S.students[0].name||'?').trim().charAt(0).toUpperCase()):'?'}</span>
            <span class="copy"><b>${S.students[0]?esc(S.students[0].name):'Нет учеников'}</b><small>${S.students[0]?`${S.students[0].grade} класс`:'Добавь ученика'}</small></span><span class="chev">⌄</span>
          </button>
          <div class="mr-topic-student-popover" data-topic-student-popover hidden>
            <label class="mr-topic-student-search"><span>⌕</span><input type="search" placeholder="Поиск ученика или класса..." data-topic-student-search></label>
            <div class="mr-topic-student-results" data-topic-student-results>${S.students.map((s,i)=>`<button type="button" class="${i===0?'selected':''}" data-student-id="${esc(s.id)}" data-student-name="${esc(s.name)}" data-student-grade="${esc(s.grade)}"><span>${esc(String(s.name||'?').trim().charAt(0).toUpperCase())}</span><div><b>${esc(s.name)}</b><small>${esc(s.grade)} класс</small></div><i>${i===0?'✓':''}</i></button>`).join('')||'<div class="mr-topic-empty-mini">Учеников пока нет</div>'}</div>
          </div>
        </div>
        <div class="mr-topic-count-stepper"><button type="button" data-count-minus>−</button><div><b id="assignCountDisplay">5</b><small>заданий</small></div><button type="button" data-count-plus>+</button><input id="assignCount" type="number" min="1" max="20" value="5" hidden></div>
        <button class="mr-topic-assign-btn homework" id="makeHw"><span>⌂</span><div><b>Домашняя</b><small>назначить</small></div></button>
        <button class="mr-topic-assign-btn test" id="makeTest"><span>✓</span><div><b>Тест</b><small>создать</small></div></button>
      </section>
    </div>`,'Тема',`${t.grade} класс · ${pos.track}`);bindShell();
    document.querySelectorAll('[data-topic-scroll]').forEach(b=>b.onclick=()=>{
      const target=document.getElementById(b.dataset.topicScroll);
      if(!target)return;
      document.querySelectorAll('[data-topic-scroll]').forEach(x=>x.classList.toggle('active',x===b));
      target.scrollIntoView({behavior:'smooth',block:'start'});
    });
    document.querySelectorAll('[data-editor-choice]').forEach(group=>{
      const select=document.getElementById(group.dataset.editorChoice);if(!select)return;
      group.querySelectorAll('[data-value]').forEach(btn=>btn.onclick=()=>{
        select.value=btn.dataset.value;
        select.dispatchEvent(new Event('change',{bubbles:true}));
        group.querySelectorAll('[data-value]').forEach(x=>x.classList.toggle('active',x===btn));
      });
    });
    const studentPicker=document.querySelector('[data-topic-student-picker]');
    if(studentPicker){
      const select=document.getElementById('assignStudent'),trigger=studentPicker.querySelector('[data-topic-student-trigger]'),pop=studentPicker.querySelector('[data-topic-student-popover]'),search=studentPicker.querySelector('[data-topic-student-search]'),results=studentPicker.querySelector('[data-topic-student-results]');
      const close=()=>{pop.hidden=true;trigger.classList.remove('open')};
      const applyRow=row=>{
        select.value=row.dataset.studentId;
        const av=trigger.querySelector('.avatar'),copy=trigger.querySelector('.copy');
        av.textContent=String(row.dataset.studentName||'?').trim().charAt(0).toUpperCase();
        copy.querySelector('b').textContent=row.dataset.studentName||'Ученик';
        copy.querySelector('small').textContent=`${row.dataset.studentGrade||''} класс`;
        results.querySelectorAll('[data-student-id]').forEach(x=>{x.classList.toggle('selected',x===row);x.querySelector('i').textContent=x===row?'✓':''});
        close();
      };
      trigger.onclick=()=>{const opening=pop.hidden;if(opening){pop.hidden=false;trigger.classList.add('open');setTimeout(()=>search?.focus(),0)}else close()};
      results?.addEventListener('click',e=>{const row=e.target.closest('[data-student-id]');if(row)applyRow(row)});
      search?.addEventListener('input',()=>{
        const q=search.value.trim().toLocaleLowerCase('ru');
        results.querySelectorAll('[data-student-id]').forEach(row=>{const hay=(row.dataset.studentName+' '+row.dataset.studentGrade+' класс').toLocaleLowerCase('ru');row.hidden=!!q&&!hay.includes(q)});
      });
      document.addEventListener('pointerdown',function outside(e){if(!document.body.contains(studentPicker)){document.removeEventListener('pointerdown',outside);return}if(!studentPicker.contains(e.target))close()});
    }
    const countInput=document.getElementById('assignCount'),countDisplay=document.getElementById('assignCountDisplay');
    const syncCount=()=>{const v=Math.max(1,Math.min(20,Number(countInput.value)||1));countInput.value=String(v);countDisplay.textContent=String(v)};
    document.querySelector('[data-count-minus]')?.addEventListener('click',()=>{countInput.value=String((Number(countInput.value)||1)-1);syncCount()});
    document.querySelector('[data-count-plus]')?.addEventListener('click',()=>{countInput.value=String((Number(countInput.value)||1)+1);syncCount()});
    syncCount();
  document.getElementById('backTopics').onclick=()=>{S.topic=null;S.view='topics';S.topicGradeFilter=Number(t.grade);renderTeacher()};
  document.getElementById('editCurrentTopic').onclick=()=>editTopicModal(t,{returnToTopic:true});
  document.getElementById('deleteCurrentTopic').onclick=()=>deleteTopicRow(t,{returnToTopics:true});
  document.getElementById('theoryBoardTopic').onclick=()=>{S.view='scratch';renderTeacher();setTimeout(()=>sendTheoryToBoard(S.boardController,t),250)};
  document.getElementById('linkTextbookTopic').onclick=()=>linkTextbookModal({topicId:t.id});
  document.querySelectorAll('[data-open-source]').forEach(b=>b.onclick=()=>{const book=S.textbooks.find(x=>String(x.id)===String(b.dataset.openSource));if(book)openTextbook(book,Number(b.dataset.page)||0)});
  document.querySelectorAll('[data-board-source]').forEach(b=>b.onclick=()=>{const link=sources.find(x=>String(x.id)===String(b.dataset.boardSource));if(link)textbookPagesToBoardModal(link)});
  document.querySelectorAll('[data-add-source-book]').forEach(b=>b.onclick=async()=>{const book=S.textbooks.find(x=>String(x.id)===String(b.dataset.addSourceBook));if(!book)return;const ok=await addSharedTextbookToPersonalLibrary(book,{refresh:true,render:false,notify:true});if(!ok)return;S.topic=S.topics.find(x=>x.id===t.id)||t;renderTopic()});
  document.querySelectorAll('[data-personalize-source]').forEach(b=>b.onclick=()=>{const link=sources.find(x=>String(x.id)===String(b.dataset.personalizeSource));if(link)linkTextbookModal({topicId:t.id,textbookId:link.textbook.id,sourceLink:link})});
  document.querySelectorAll('[data-unlink-source]').forEach(b=>b.onclick=async()=>{if(!confirm('Убрать привязку учебника к этой теме?'))return;const {error}=await sb.from('textbook_topic_links').delete().eq('id',b.dataset.unlinkSource);if(error)return fail(error);await loadTeacher();S.topic=S.topics.find(x=>x.id===t.id)||t;renderTopic()});
  if(next){document.getElementById('openNextTopic').onclick=()=>{S.topic=next;renderTopic()};document.getElementById('scheduleNextTopic').onclick=()=>{S.schedulePrefill={studentId:document.getElementById('assignStudent').value||S.students?.[0]?.id||'',topicId:next.id};S.view='schedule';S.topic=null;renderTeacher()}};
  document.getElementById('itemForm').onsubmit=async e=>{e.preventDefault();const tags=document.getElementById('itTags').value.split(',').map(x=>x.trim()).filter(Boolean);tags.unshift(`тема:${t.title}`);tags.unshift(`класс-${t.grade}`);const {error}=await sb.from('exercises').insert({teacher_id:S.user.id,topic_id:t.id,kind:document.getElementById('itKind').value,title:document.getElementById('itTitle').value.trim(),content:document.getElementById('itContent').value,answer:document.getElementById('itAnswer').value,difficulty:document.getElementById('itDiff').value,category:document.getElementById('itCat').value.trim(),tags:[...new Set(tags)]});if(error)return fail(error);await loadTeacher();S.topic=S.topics.find(x=>x.id===t.id);renderTopic()};
  const rerender=()=>{S.topic=S.topics.find(x=>x.id===t.id)||null;S.topic?renderTopic():renderTopics()};
  document.querySelectorAll('[data-share-material]').forEach(b=>b.onclick=()=>{const x=S.exercises.find(e=>e.id===b.dataset.shareMaterial);if(x)publishExerciseToSharedLibrary(x,{onDone:rerender})});
  document.querySelectorAll('[data-unshare-material]').forEach(b=>b.onclick=()=>{const x=S.exercises.find(e=>e.id===b.dataset.unshareMaterial);if(x)unpublishExerciseFromSharedLibrary(x,{onDone:rerender})});
  document.querySelectorAll('[data-edit-material]').forEach(b=>b.onclick=()=>{const x=S.exercises.find(e=>e.id===b.dataset.editMaterial);if(x)editExerciseModal(x,{onDone:rerender})});
  document.querySelectorAll('[data-delete-material]').forEach(b=>b.onclick=()=>{const x=S.exercises.find(e=>e.id===b.dataset.deleteMaterial);if(x)deleteExerciseRow(x,{onDone:rerender})});
  document.getElementById('startLesson').onclick=async()=>{if(!S.students.length)return toast('Сначала добавь ученика');S.selectedStudent=document.getElementById('assignStudent').value||S.students[0].id;await startLesson(null,t.id,S.selectedStudent)};
  document.getElementById('makeHw').onclick=()=>createAssignment('homework',document.getElementById('assignStudent').value,t.id,Number(document.getElementById('assignCount').value));
  document.getElementById('makeTest').onclick=()=>createAssignment('test',document.getElementById('assignStudent').value,t.id,Number(document.getElementById('assignCount').value));
}


function mrFormatBytes(bytes=0){
  const n=Number(bytes)||0;if(n<1024)return `${n} Б`;if(n<1024*1024)return `${(n/1024).toFixed(1)} КБ`;if(n<1024*1024*1024)return `${(n/1024/1024).toFixed(1)} МБ`;return `${(n/1024/1024/1024).toFixed(2)} ГБ`;
}
function mrFormatEta(seconds){
  if(!Number.isFinite(seconds)||seconds<0)return '—';const s=Math.ceil(seconds);if(s<60)return `${s} сек`;const m=Math.floor(s/60),r=s%60;if(m<60)return `${m} мин ${r?`${r} сек`:''}`.trim();const h=Math.floor(m/60),rm=m%60;return `${h} ч ${rm} мин`;
}
function textbookTusEndpoint(){
  try{const u=new URL(CFG.SUPABASE_URL);if(u.hostname.endsWith('.supabase.co'))return `https://${u.hostname.replace(/\.supabase\.co$/,'.storage.supabase.co')}/storage/v1/upload/resumable`;}catch{}
  return `${String(CFG.SUPABASE_URL||'').replace(/\/$/,'')}/storage/v1/upload/resumable`;
}
function textbookResumeKey(file){return `mathroom:textbook-upload:${S.user?.id||'teacher'}:${file.name}:${file.size}:${file.lastModified||0}`}
async function uploadTextbookPdf(file,{onProgress=()=>{},onState=()=>{},onController=()=>{}}={}){
  const key=textbookResumeKey(file);
  let path='';try{path=localStorage.getItem(key)||''}catch{}
  if(!path){path=`${S.user.id}/${Date.now()}-${token()}.pdf`;try{localStorage.setItem(key,path)}catch{}}
  const useTus=file.size>6*1024*1024&&window.tus?.Upload;
  if(!useTus){
    onState(window.tus?.Upload?'Загружаем PDF…':'Загружаем обычным способом…');
    onProgress(0,file.size,{mode:'standard'});
    const up=await sb.storage.from('textbooks').upload(path,file,{contentType:'application/pdf',upsert:false,cacheControl:'3600'});
    if(up.error)throw up.error;onProgress(file.size,file.size,{mode:'standard'});try{localStorage.removeItem(key)}catch{};return {path,resumed:false,mode:'standard'};
  }
  const {data:{session},error:sessionError}=await sb.auth.getSession();if(sessionError)throw sessionError;if(!session?.access_token)throw new Error('Сессия истекла. Войди в кабинет ещё раз.');
  onState('Подготавливаем возобновляемую загрузку…');
  return await new Promise((resolve,reject)=>{
    let paused=false,resumed=false,finished=false;
    const upload=new window.tus.Upload(file,{
      endpoint:textbookTusEndpoint(),
      retryDelays:[0,3000,5000,10000,20000],
      headers:{authorization:`Bearer ${session.access_token}`},
      uploadDataDuringCreation:true,
      removeFingerprintOnSuccess:true,
      metadata:{bucketName:'textbooks',objectName:path,contentType:'application/pdf',cacheControl:'3600'},
      chunkSize:6*1024*1024,
      onError(error){if(paused)return;reject(error)},
      onProgress(bytesUploaded,bytesTotal){onProgress(bytesUploaded,bytesTotal,{mode:'tus',resumed})},
      onSuccess(){finished=true;try{localStorage.removeItem(key)}catch{};resolve({path,resumed,mode:'tus',url:upload.url})}
    });
    const controller={
      pause:async()=>{if(finished||paused)return;paused=true;await upload.abort(false);onState('Пауза · прогресс сохранён');},
      resume:()=>{if(finished||!paused)return;paused=false;onState('Продолжаем загрузку…');upload.start()},
      get paused(){return paused}
    };
    onController(controller);
    upload.findPreviousUploads().then(previous=>{
      if(previous?.length){upload.resumeFromPreviousUpload(previous[0]);resumed=true;onState('Найдена незавершённая загрузка · продолжаем с сохранённого места…')}
      else onState('Загружаем PDF частями по 6 МБ…');
      upload.start();
    }).catch(reject);
  });
}


function renderTextbooks(){
  if(!S.textbooksFeatureAvailable){app.innerHTML=shell(`<div class="card mr-textbook-setup"><span class="pill warn">Нужна настройка Supabase</span><h2>Библиотека учебников готова в интерфейсе</h2><p>Чтобы PDF хранились в облаке и открывались на любом устройстве, один раз выполни файл <b>supabase/upgrade-v28.2-textbooks.sql</b> в Supabase SQL Editor.</p><div class="notice">После этого обнови страницу — появится загрузка PDF, привязка к темам и страницы-источники.</div></div>`,'Учебники','PDF-библиотека преподавателя');bindShell();return}
  const allBooks=(S.textbooks||[]),ownedBooks=allBooks.filter(textbookIsMine),addedSharedBooks=allBooks.filter(b=>!textbookIsMine(b)&&textbookInPersonalLibrary(b)),books=[...ownedBooks,...addedSharedBooks],sharedBooks=allBooks.filter(b=>b.is_shared&&!textbookIsMine(b)),links=S.textbookLinks||[],syncPlan=textbookAutoSyncPlan();
  const syncSummary=ownedBooks.length?`<div class="card mr-textbook-sync-card"><div><span class="pill">Автопривязка</span><h2>Синхронизировать мои учебники с темами</h2><p class="muted">Mathroom распознаёт загруженные вами PDF по автору, классу, части и названию, затем связывает их с темами и известными страницами.</p><div class="actions"><span class="pill">Распознано ${syncPlan.recognized.length}/${ownedBooks.length}</span><span class="pill">Совпадений ${syncPlan.rows.length}</span><span class="pill">Точные страницы ${syncPlan.exactPages}</span><span class="pill">Без страниц ${Math.max(0,syncPlan.rows.length-syncPlan.exactPages)}</span></div></div><div class="actions"><button class="btn primary" id="syncTextbooksTopics">Синхронизировать с темами</button></div></div>`:'';
  const list=books.length?books.map(book=>{
    const mine=textbookIsMine(book),ls=textbookPersonalLinks(book),meta=window.MathroomTextbookSyncV290?.detectBook?.(book);
    const linked=ls.slice(0,5).map(l=>{const t=S.topics.find(x=>String(x.id)===String(l.topic_id));return t?`<span class="pill">${t.grade} кл. · ${esc(t.title)}${l.page_from?` · с.${l.page_from}${l.page_to&&l.page_to!==l.page_from?`–${l.page_to}`:''}`:''}</span>`:''}).join('');
    const actions=mine
      ? `<button class="btn sm primary" data-book-open="${book.id}">Открыть</button><button class="btn sm" data-book-link="${book.id}">Привязать вручную</button><button class="btn sm library" data-book-share="${book.id}">${book.is_shared?'Убрать из общей':'＋ В общую библиотеку'}</button><button class="btn sm danger" data-book-delete="${book.id}">Удалить</button>`
      : `<button class="btn sm primary" data-book-open="${book.id}">Открыть</button><button class="btn sm" data-book-link="${book.id}">Изменить мои темы/страницы</button><button class="btn sm danger" data-book-remove-personal="${book.id}">Убрать из моей</button>`;
    return `<article class="card mr-textbook-card"><div class="mr-card-head"><div><span class="pill">${mine?'Мой PDF':'Из общей'}</span>${meta?.recognized?`<span class="pill good">${esc(meta.label)} · ${meta.grade} кл.${meta.part?` · ч.${meta.part}`:''}</span>`:'<span class="pill warn">Нужно уточнить данные</span>'}<h3>${esc(book.title)}</h3><p class="muted">${book.author?esc(book.author)+' · ':''}${esc(book.subject||'Математика')}${book.grade_from?` · ${book.grade_from}${book.grade_to&&book.grade_to!==book.grade_from?`–${book.grade_to}`:''} класс`:''}</p></div><div class="actions">${actions}</div></div><div class="mr-textbook-links">${linked||'<span class="small muted">Пока не привязан ни к одной моей теме.</span>'}${ls.length>5?`<span class="small muted">+ ещё ${ls.length-5}</span>`:''}</div></article>`;
  }).join(''):'<div class="empty">Учебников пока нет. Добавь свой PDF или возьми учебник из общей библиотеки.</div>';
  const sharedList=sharedBooks.length?sharedBooks.map(book=>{
    const master=textbookMasterLinks(book),added=textbookInPersonalLibrary(book);
    const shown=master.slice(0,7).map(l=>`<span class="pill">${l.topic_grade||'?'} кл. · ${esc(l.topic_title||'Тема')}${l.page_from?` · с.${l.page_from}${l.page_to&&l.page_to!==l.page_from?`–${l.page_to}`:''}`:''}</span>`).join('');
    return `<article class="card mr-textbook-card mr-shared-textbook-card">
      <div class="mr-card-head"><div><span class="pill library">Общая библиотека</span><span class="pill">PDF</span>${added?'<span class="pill good">Добавлен мне</span>':''}<h3>${esc(book.title)}</h3><p class="muted">${book.author?esc(book.author)+' · ':''}${esc(book.subject||'Математика')}${book.grade_from?` · ${book.grade_from}${book.grade_to&&book.grade_to!==book.grade_from?`–${book.grade_to}`:''} класс`:''}</p></div>
      <div class="actions"><button class="btn sm primary" data-book-open="${book.id}">Открыть</button>${added?`<button class="btn sm" data-book-link="${book.id}">Мои настройки</button><button class="btn sm danger" data-book-remove-personal="${book.id}">Убрать из моей</button>`:`<button class="btn sm library" data-book-add-personal="${book.id}">＋ Добавить в мою библиотеку</button>`}</div></div>
      <div class="mr-textbook-links">${shown||'<span class="small muted">У общего учебника пока нет привязанных тем.</span>'}${master.length>7?`<span class="small muted">+ ещё ${master.length-7}</span>`:''}</div>
      <div class="small muted" style="margin-top:10px">${added?'Эти связи уже скопированы в вашу личную версию: их можно менять независимо.':'Показаны общие темы и страницы автора библиотеки. При добавлении они скопируются в вашу личную версию.'}</div>
    </article>`;
  }).join(''):'<div class="empty">Другие преподаватели пока не добавили учебники в общую библиотеку.</div>';
  app.innerHTML=shell(`${syncSummary}<div class="form-card mr-textbook-upload"><h2>Добавить учебник</h2><form id="textbookForm"><div class="grid cols3"><div class="field"><label>Название</label><input id="tbTitle" required placeholder="Математика. 6 класс"></div><div class="field"><label>Автор</label><input id="tbAuthor" placeholder="Автор / издательство"></div><div class="field"><label>Предмет</label><select id="tbSubject"><option>Математика</option><option>Алгебра</option><option>Геометрия</option></select></div></div><div class="grid cols3"><div class="field"><label>С класса</label><select id="tbFrom">${Array.from({length:11},(_,i)=>`<option>${i+1}</option>`).join('')}</select></div><div class="field"><label>По класс</label><select id="tbTo">${Array.from({length:11},(_,i)=>`<option>${i+1}</option>`).join('')}</select></div><div class="field"><label>PDF</label><input id="tbFile" type="file" accept="application/pdf,.pdf" required></div></div><div class="small muted">PDF хранится в закрытом Supabase Storage. Файлы больше 6 МБ загружаются частями и могут продолжиться после обрыва связи. OCR страниц отключён: PDF используется напрямую, без лишней фоновой обработки.</div><div class="mr-upload-progress" id="tbUploadProgress" hidden><div class="mr-upload-progress-head"><b id="tbUploadState">Подготовка…</b><span id="tbUploadPercent">0%</span></div><div class="mr-upload-track"><i id="tbUploadBar"></i></div><div class="mr-upload-meta"><span id="tbUploadBytes">0 МБ</span><span id="tbUploadSpeed">—</span><span id="tbUploadEta">осталось —</span></div><div class="actions"><button class="btn sm" type="button" id="tbUploadPause" hidden>Пауза</button></div></div><button class="btn primary" id="tbUploadSubmit">Загрузить PDF</button></form></div><div class="section-title"><h2>Моя библиотека · ${books.length}</h2><span class="small muted">Личные учебники и ваши настройки</span></div><div class="grid cols2">${list}</div><section class="mr-shared-books-section"><div class="section-title"><div><span class="mr-topic-section-kicker">Для команды</span><h2>Общая библиотека · ${sharedBooks.length}</h2></div></div><div class="notice mr-library-note"><b>Общий PDF + общая эталонная карта тем.</b> До добавления вы видите те же темы и страницы, что задал автор. После «Добавить в мою библиотеку» карта копируется вам и дальше редактируется независимо.</div><div class="grid cols2">${sharedList}</div></section>`,'Учебники','PDF автоматически связываются с темами и страницами; ручная привязка остаётся доступна');bindShell();
  document.getElementById('syncTextbooksTopics')?.addEventListener('click',async()=>{
    const btn=document.getElementById('syncTextbooksTopics');btn.disabled=true;btn.textContent='Синхронизируем…';
    try{await syncTextbooksWithTopics();renderTextbooks()}catch(e){fail(e);btn.disabled=false;btn.textContent='Синхронизировать с темами'}
  });
  const tbFile=document.getElementById('tbFile');
  tbFile?.addEventListener('change',()=>{
    const file=tbFile.files?.[0];if(!file)return;
    const detected=window.MathroomTextbooks56V286?.detectFile?.(file.name);
    if(detected){
      const title=document.getElementById('tbTitle'),author=document.getElementById('tbAuthor'),from=document.getElementById('tbFrom'),to=document.getElementById('tbTo'),subject=document.getElementById('tbSubject');
      if(title&&!title.value.trim())title.value=detected.title||`Математика. ${detected.grade} класс${detected.part?`. Часть ${detected.part}`:''}`;
      if(author&&!author.value.trim())author.value=detected.author||'';
      if(from)from.value=String(detected.grade);if(to)to.value=String(detected.grade);if(subject)subject.value=detected.subject||'Математика';
      toast(`Распознано: ${detected.series||'учебник'} · ${detected.grade} класс${detected.part?`, часть ${detected.part}`:''}`);
      return;
    }
    const n=file.name.toLowerCase();let grade=null,part=null;
    let m=n.match(/matematika[_ -]?(\d+)[_ -]?klass.*(?:ch|част)[_ -]?(\d+)/i);
    if(m){grade=Number(m[1]);part=Number(m[2]);}
    if(!grade){m=n.match(/mat(\d)k0?([123])/i);if(m){grade=Number(m[1]);part=Number(m[2]);}}
    if(!grade){m=n.match(/mat(\d+)[-_ ]([123])/i);if(m){grade=Number(m[1]);part=Number(m[2]);}}
    if(!grade){m=n.match(/mat(\d+).*?(?:ch|част)[-_ ]?([123])/i);if(m){grade=Number(m[1]);part=Number(m[2]);}}
    if(grade>=1&&grade<=11){
      const title=document.getElementById('tbTitle'),author=document.getElementById('tbAuthor'),from=document.getElementById('tbFrom'),to=document.getElementById('tbTo'),subject=document.getElementById('tbSubject');
      if(title&&!title.value.trim())title.value=`Математика. ${grade} класс${part?`. Часть ${part}`:''}`;
      if(author&&!author.value.trim())author.value='Л. Г. Петерсон';
      if(from)from.value=String(grade);if(to)to.value=String(grade);if(subject)subject.value='Математика';
      toast(`Распознано: ${grade} класс${part?`, часть ${part}`:''}`);
    }
  });

  document.getElementById('textbookForm').onsubmit=async e=>{
    e.preventDefault();
    const file=document.getElementById('tbFile').files?.[0];if(!file)return toast('Выбери PDF');
    if(file.type&&file.type!=='application/pdf'&&!file.name.toLowerCase().endsWith('.pdf'))return toast('Нужен файл PDF');
    if(file.size>50*1024*1024)return toast('PDF больше 50 МБ. Сожми файл перед загрузкой.');
    const form=e.currentTarget,submit=document.getElementById('tbUploadSubmit'),box=document.getElementById('tbUploadProgress'),bar=document.getElementById('tbUploadBar'),percent=document.getElementById('tbUploadPercent'),bytesEl=document.getElementById('tbUploadBytes'),speedEl=document.getElementById('tbUploadSpeed'),etaEl=document.getElementById('tbUploadEta'),stateEl=document.getElementById('tbUploadState'),pauseBtn=document.getElementById('tbUploadPause');
    box.hidden=false;submit.disabled=true;submit.textContent='Загружаем…';
    let controller=null,lastBytes=null,lastAt=null,speed=0;
    const setState=msg=>{if(stateEl)stateEl.textContent=msg};
    const setProgress=(uploaded,total,meta={})=>{
      const pct=total?Math.max(0,Math.min(100,uploaded/total*100)):0;if(bar)bar.style.width=`${pct}%`;if(percent)percent.textContent=`${pct.toFixed(pct<10?1:0)}%`;if(bytesEl)bytesEl.textContent=`${mrFormatBytes(uploaded)} / ${mrFormatBytes(total)}`;
      const now=performance.now();if(lastBytes!=null&&lastAt!=null&&uploaded>=lastBytes){const dt=(now-lastAt)/1000,delta=uploaded-lastBytes;if(dt>.15&&delta>0){const inst=delta/dt;speed=speed?speed*.72+inst*.28:inst}}lastBytes=uploaded;lastAt=now;
      if(speedEl)speedEl.textContent=speed?`${mrFormatBytes(speed)}/с`:(meta.resumed?'возобновление':'—');if(etaEl)etaEl.textContent=`осталось ${speed?mrFormatEta((total-uploaded)/speed):'—'}`;
    };
    const setController=c=>{controller=c;if(!pauseBtn)return;pauseBtn.hidden=!c;pauseBtn.textContent='Пауза';pauseBtn.onclick=async()=>{if(!controller)return;if(controller.paused){controller.resume();pauseBtn.textContent='Пауза'}else{await controller.pause();pauseBtn.textContent='Продолжить'}}};
    let path='';
    try{
      const uploaded=await uploadTextbookPdf(file,{onProgress:setProgress,onState:setState,onController:setController});path=uploaded.path;
      setState('PDF загружен · сохраняем учебник…');if(pauseBtn)pauseBtn.hidden=true;
      const titleValue=document.getElementById('tbTitle').value.trim();
      let gradeFrom=Number(document.getElementById('tbFrom').value),gradeTo=Number(document.getElementById('tbTo').value);
      const explicitGrade=titleValue.match(/(?:^|[^0-9])(10|11|[1-9])\s*(?:класс(?:а|ы|ов)?|кл\.?)(?:[^0-9]|$)/i);
      if(explicitGrade&&gradeFrom===gradeTo&&gradeFrom!==Number(explicitGrade[1])){
        gradeFrom=gradeTo=Number(explicitGrade[1]);
        const fromEl=document.getElementById('tbFrom'),toEl=document.getElementById('tbTo');
        if(fromEl)fromEl.value=String(gradeFrom);if(toEl)toEl.value=String(gradeTo);
      }
      const body={teacher_id:S.user.id,title:titleValue,author:document.getElementById('tbAuthor').value.trim(),subject:document.getElementById('tbSubject').value,grade_from:gradeFrom,grade_to:gradeTo,file_path:path,file_name:file.name,file_size:file.size};
      const {data:createdBook,error}=await sb.from('textbooks').insert(body).select('*').single();if(error){await sb.storage.from('textbooks').remove([path]);throw error}
      setState('PDF загружен · связываем с темами…');await loadTeacher();let autoResult=null;try{autoResult=await syncTextbooksWithTopics({silent:true,bookIds:[createdBook.id]})}catch(syncErr){console.warn('textbook auto sync',syncErr)}
      setState('Готово');if(bar)bar.style.width='100%';if(percent)percent.textContent='100%';renderTextbooks();const linked=autoResult?.created||0;toast(`${uploaded.resumed?'Учебник загружен · загрузка успешно продолжена':'Учебник загружен'}${linked?` · автоматически привязано тем: ${linked}`:''}`);
    }catch(err){console.error(err);setState('Не удалось завершить загрузку');submit.disabled=false;submit.textContent='Продолжить загрузку';if(pauseBtn)pauseBtn.hidden=true;fail(err)}
  };
  document.querySelectorAll('[data-book-open]').forEach(b=>b.onclick=()=>{const book=allBooks.find(x=>String(x.id)===String(b.dataset.bookOpen));if(book)openTextbook(book)});
  document.querySelectorAll('[data-book-link]').forEach(b=>b.onclick=()=>linkTextbookModal({textbookId:b.dataset.bookLink}));
  document.querySelectorAll('[data-book-add-personal]').forEach(b=>b.onclick=()=>{const book=allBooks.find(x=>String(x.id)===String(b.dataset.bookAddPersonal));if(book)addSharedTextbookToPersonalLibrary(book)});
  document.querySelectorAll('[data-book-remove-personal]').forEach(b=>b.onclick=()=>{const book=allBooks.find(x=>String(x.id)===String(b.dataset.bookRemovePersonal));if(book)removeSharedTextbookFromPersonalLibrary(book)});
  document.querySelectorAll('[data-book-share]').forEach(b=>b.onclick=async()=>{
    const book=ownedBooks.find(x=>String(x.id)===String(b.dataset.bookShare));if(!book)return;
    const next=!book.is_shared;
    if(!next&&!confirm('Убрать учебник из общей библиотеки? Привязки других преподавателей к этому общему учебнику будут удалены.'))return;
    const {error}=await sb.from('textbooks').update({is_shared:next,shared_at:next?new Date().toISOString():null}).eq('id',book.id);
    if(error)return fail(error);await loadTeacher();renderTextbooks();toast(next?'Учебник добавлен в общую библиотеку':'Учебник убран из общей библиотеки');
  });
  document.querySelectorAll('[data-book-delete]').forEach(b=>b.onclick=async()=>{const book=ownedBooks.find(x=>String(x.id)===String(b.dataset.bookDelete));if(!book)return;if(book.is_shared)return toast('Сначала убери учебник из общей библиотеки');if(!confirm(`Удалить учебник «${book.title}»?`))return;try{await sb.storage.from('textbooks').remove([book.file_path]);const {error}=await sb.from('textbooks').delete().eq('id',book.id);if(error)throw error;await loadTeacher();renderTextbooks();toast('Учебник удалён')}catch(err){fail(err)}});
  try{window.MathroomLibraryV2?.enhance?.()}catch(err){console.error('[Mathroom library v2 hook]',err)}
}


function renderBank(){
  const bank=window.MathroomCurriculumBank;
  const isSystemBankTag=z=>String(z).startsWith('mathroom-core-bank-v')||String(z).startsWith('mrseed:');
  // v97: retain the bank view and its current filters when a single item is deleted.
  // Refresh the array in place rather than rebuilding the entire page.
  let own=S.exercises||[];
  const remoteBankEnabled=!!S.bankLargeMode;
  const remoteBankPageSize=80;
  let remoteBankPage=0,remoteBankTotal=0,remoteBankRequest=0;
  // Multi-select is local UI state: nothing is deleted until explicit confirmation.
  const selectedDraftIds=new Set();
  let draftDeleteBusy=false;
  let shared=S.sharedMaterials||[];
  let sharedTotal=Number.isFinite(S.sharedBankTotal)?S.sharedBankTotal:shared.length;
  let sharedPage=0,sharedRequest=0;
  const sharedPageSize=80;
  const mode=S.bankLibraryMode==='shared'?'shared':'mine';
  const builtIn=own.filter(x=>x.kind==='task'&&(x.tags||[]).some(t=>String(t).startsWith('mathroom-core-bank-v'))).length;
  const categories=[...new Set([...own.map(x=>x.category),...(S.sharedBankFacets?.categories||shared.map(x=>x.category))].filter(Boolean))].sort((a,b)=>String(a).localeCompare(String(b),'ru'));
  const tags=[...new Set([...own.flatMap(x=>x.tags||[]),...(S.sharedBankFacets?.tags||shared.flatMap(x=>x.tags||[]))].filter(x=>x&&!isSystemBankTag(x)&&!String(x).startsWith('класс-')&&!String(x).startsWith('тема:')))].sort((a,b)=>String(a).localeCompare(String(b),'ru'));
  const grades=[...new Set([...(S.topics||[]).map(x=>Number(x.grade)),...(S.sharedBankFacets?.grades||shared.map(x=>Number(x.grade)))].filter(Boolean))].sort((a,b)=>a-b);
  const publishedByMe=shared.filter(x=>String(x.published_by)===String(S.user?.id)).length;
  app.innerHTML=shell(`
    <section class="mr-library-hero mr-bank-hero">
      <div class="mr-bank-hero-main">
        <span class="mr-bank-hero-icon" aria-hidden="true"><svg class="mr-bank-hero-svg" viewBox="2.5 2.5 19 19"><rect x="5" y="5.5" width="14" height="15" rx="3"/><path d="M9 5.5V4h6v1.5"/><path d="M9.2 10.2h5.8M9.2 14h4.2"/><path class="accent" d="m14.2 16.7 1.5 1.5 3-3"/></svg></span>
        <div><span class="mr-bank-kicker">БАНК ЗАДАЧ</span><h1>Банк задач по математике</h1><p>Большая коллекция задач для уроков и домашних работ. Ищи по теме, классу, типу и сложности, сохраняй свои задачи и публикуй лучшие в общую библиотеку.</p></div>
      </div>
      <div class="mr-library-hero-stats mr-bank-hero-stats">
        <div><b>${own.filter(x=>x.kind==='task').length}</b><small>задач</small></div>
        <div><b>${categories.length}</b><small>категорий</small></div>
        <div><b>${tags.length}</b><small>тегов</small></div>
      </div>
    </section>
    <div class="mr-library-tabs mr-bank-library-tabs">
      <button class="${mode==='mine'?'active':''}" data-library-mode="mine"><span>Мои материалы</span><b>${own.length}</b></button>
      <button class="${mode==='shared'?'active':''}" data-library-mode="shared"><span>Общая библиотека</span><b>${sharedTotal}</b></button>
    </div>
    <div class="actions bank-summary mr-library-summary mr-bank-summary">
      <span class="pill">${own.filter(x=>x.kind==='task').length} задач</span>
      <span class="pill">${own.filter(x=>x.kind==='example').length} примеров</span>
      <span class="pill">${builtIn} из готовой базы</span>
      <button class="btn sm" id="openPdfImport">Импорт PDF</button>
      <button class="btn sm mr-bank-draft-shortcut" id="bankOnlyDrafts" type="button" aria-pressed="${!!S.bankDraftOnly}">${S.bankDraftOnly?'✓ Черновики · '+own.filter(x=>x.is_draft).length+' (показаны)':'Черновики · '+own.filter(x=>x.is_draft).length}</button>
      <button class="btn sm mr-smart-set-launch" id="openSmartSet">Собрать комплект</button>
      <button class="btn sm" id="openAdaptiveSet">Подобрать ученику</button>
      <button class="btn sm mr-saved-sets-launch" id="openSavedSets">Мои комплекты</button>
      <button class="btn sm mr-set-recipes-launch" id="openSetRecipes">Рецепты <b>${(S.taskSetRecipes||[]).length}</b></button>
      ${mode==='mine'?'<button class="btn sm library" id="publishAllMyTasks" type="button">↑ Опубликовать мои задачи</button>':''}
      <button class="btn sm primary" id="createBankTask">＋ Создать задачу</button>
      <button class="btn sm" id="syncCurriculumBank">Обновить базу 1–11</button>
    </div>
    <div class="form-card mr-library-filters mr-bank-filter-card">
      <div class="mr-bank-filter-head">
        <div class="mr-bank-filter-title"><span aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/><path d="M8 10.5h5M10.5 8v5"/></svg></span><div><h2>Поиск и фильтры</h2><p>Найди нужные задачи с помощью фильтров</p></div></div>
        <button type="button" id="bankReset" class="mr-bank-reset">↻&nbsp; Сбросить фильтры</button>
      </div>
      <div class="grid cols4">
        <div class="field mr-bank-field"><label>Поиск</label><span class="mr-bank-field-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg></span><input id="bankSearch" placeholder="условие, тег, тема..."></div>
        <div class="field mr-bank-field"><label>Тип</label><span class="mr-bank-field-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="4" y="4" width="6" height="6" rx="1.5"/><rect x="14" y="4" width="6" height="6" rx="1.5"/><rect x="4" y="14" width="6" height="6" rx="1.5"/><path d="M14 17h6M17 14v6"/></svg></span><select id="bankKind"><option value="">Все</option><option value="task">Задачи</option><option value="example">Примеры</option></select></div>
        <div class="field mr-bank-field"><label>Класс</label><span class="mr-bank-field-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m3 9 9-5 9 5-9 5-9-5Z"/><path d="M7 12.2V17c2.8 2 7.2 2 10 0v-4.8"/><path d="M21 9v6"/></svg></span><select id="bankGrade"><option value="">Все</option>${grades.map(x=>`<option value="${x}">${x}</option>`).join('')}</select></div>
        <div class="field mr-bank-field"><label>Сложность</label><span class="mr-bank-field-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 19V14M12 19V9M19 19V4"/><path d="M3 19h18"/></svg></span><select id="bankDiff"><option value="">Все</option><option value="basic">Базовые</option><option value="medium">Средние</option><option value="advanced">Сложные</option></select></div>
      </div>
      <div class="grid cols2" style="margin-top:12px">
        <div class="field mr-bank-field"><label>Категория</label><span class="mr-bank-field-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3.5 7.5h7l2-2h8v13h-17v-11Z"/><path d="M3.5 9.5h17"/></svg></span><select id="bankCat"><option value="">Все</option>${categories.map(x=>`<option>${esc(x)}</option>`).join('')}</select></div>
        <div class="field mr-bank-field"><label>Тег</label><span class="mr-bank-field-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 5h8l8 8-7 7-8-8V5Z"/><circle cx="8.5" cy="9.5" r="1.3"/></svg></span><select id="bankTag"><option value="">Все</option>${tags.map(x=>`<option>${esc(x)}</option>`).join('')}</select></div>
      </div>
    </div>
    <div id="bankList" class="mr-bank-results"></div>`,'Банк задач','Ищите, сохраняйте и используйте задачи на занятиях');
  bindShell();
  document.getElementById('openPdfImport').onclick=()=>window.MathroomPdfImportV91?.open?.({
    S,sb,modal,toast,fail,loadTeacher,openBank:()=>{S.bankLibraryMode='mine';S.view='bank';renderBank()}
  });
  document.getElementById('openSmartSet').onclick=()=>{
    const prefill={
      grade:document.getElementById('bankGrade')?.value||'',
      difficulty:document.getElementById('bankDiff')?.value||'balanced'
    };
    if(window.MathroomMultiTopicSetsV85)return window.MathroomMultiTopicSetsV85.openBuilder({
      S,sb,esc,nl,modal,toast,fail,copyText,diffLabel,taskConditionHtml,hydrateTaskMedia,typesetTaskMath,
      buildSmartTaskSet,taskVariantFingerprint,templateVariantValues,openSmartWorksheetBuilder,assignSmartTaskSetHomework
    },prefill);
    return openSmartTaskSetBuilder(prefill);
  };
  document.getElementById('openAdaptiveSet').onclick=()=>window.MathroomAdaptiveV90?.open?.({
    S,sb,modal,toast,
    openBuilder:prefill=>window.MathroomMultiTopicSetsV85?.openBuilder?.({
      S,sb,esc,nl,modal,toast,fail,copyText,diffLabel,taskConditionHtml,hydrateTaskMedia,typesetTaskMath,
      buildSmartTaskSet,taskVariantFingerprint,templateVariantValues,openSmartWorksheetBuilder,assignSmartTaskSetHomework
    },prefill)
  });
  document.getElementById('openSavedSets').onclick=()=>window.MathroomSavedSetsV84?.openLibrary?.({S,sb,esc,nl,modal,toast,fail,copyText,diffLabel,taskConditionHtml,hydrateTaskMedia,typesetTaskMath,openSmartWorksheetBuilder,assignSmartTaskSetHomework});
  document.getElementById('openSetRecipes').onclick=()=>window.MathroomSetRecipesV86?.openLibrary?.({
    S,sb,esc,modal,toast,fail,
    openBuilder:(prefill)=>window.MathroomMultiTopicSetsV85?.openBuilder?.({S,sb,esc,nl,modal,toast,fail,copyText,diffLabel,taskConditionHtml,hydrateTaskMedia,typesetTaskMath,buildSmartTaskSet,taskVariantFingerprint,templateVariantValues,openSmartWorksheetBuilder,assignSmartTaskSetHomework},prefill),
    openParallel:(row)=>window.MathroomParallelVariantsV87?.open?.({S,sb,esc,nl,modal,toast,fail,copyText,diffLabel,taskConditionHtml,hydrateTaskMedia,typesetTaskMath,buildSmartTaskSet,taskVariantFingerprint,openSmartWorksheetBuilder,assignSmartTaskSetHomework,loadTeacher},row)
  });
  document.getElementById('createBankTask').onclick=()=>{
    S.taskBuilderExerciseId=null;
    S.taskBuilderReturn={view:'bank',topicId:null};
    S.view='task-builder';
    renderTaskBuilder();
  };
  const publishAllMyTasksButton=document.getElementById('publishAllMyTasks');
  if(publishAllMyTasksButton)publishAllMyTasksButton.onclick=async()=>{
    if(publishAllMyTasksButton.disabled||!S.user?.id)return;
    if(!confirm('Опубликовать все НЕОПУБЛИКОВАННЫЕ собственные задачи в общей библиотеке? Личные оригиналы останутся у тебя. Системная база 1–11 классов, уже опубликованные, черновики и неполные задания будут пропущены. Убедись, что проверил ответы, рисунки и права на использование.'))return;
    const label=publishAllMyTasksButton.textContent;
    publishAllMyTasksButton.disabled=true;
    let added=0,already=0,drafts=0,incomplete=0,system=0,failed=0,processed=0;
    const errors=[];
    const fetchAll=async(table,columns,configure)=>{
      const rows=[];
      for(let offset=0;offset<100000;offset+=500){
        let q=sb.from(table).select(columns).range(offset,offset+499);
        q=configure(q);
        const {data,error}=await q;
        if(error)throw error;
        rows.push(...(data||[]));
        if((data||[]).length<500)return rows;
      }
      throw new Error('Превышен лимит безопасной загрузки записей (100 000)');
    };
    try{
      // Fetch the entire personal collection: in-memory S.exercises may be capped at 1,000.
      const [all,topics,previous]=await Promise.all([
        fetchAll('exercises','*',q=>q.eq('teacher_id',S.user.id).eq('kind','task').order('id')),
        fetchAll('topics','id,grade,section,title',q=>q.eq('teacher_id',S.user.id).order('id')),
        fetchAll('shared_materials','source_exercise_id',q=>q.eq('published_by',S.user.id).order('id'))
      ]);
      const topicById=new Map(topics.map(t=>[String(t.id),t]));
      const publishedIds=new Set(previous.map(x=>String(x.source_exercise_id)));
      const ready=[];
      for(const x of all){
        if((x.tags||[]).some(t=>String(t).startsWith('mathroom-core-bank-v')||String(t).startsWith('mrseed:'))){system++;continue}
        if(x.is_draft===true){drafts++;continue}
        if(publishedIds.has(String(x.id))){already++;continue}
        const topic=topicById.get(String(x.topic_id));
        if(!topic||!String(x.content||'').trim()||!String(x.answer||'').trim()){incomplete++;continue}
        const pdf=(x.tags||[]).includes('mathroom-pdf-import-v91');
        const meta=x.builder_meta&&typeof x.builder_meta==='object'?x.builder_meta:{};
        ready.push({
          published_by:S.user.id,source_exercise_id:x.id,
          kind:'task',title:x.title||'',content:x.content||'',answer:x.answer||'',
          difficulty:x.difficulty||'basic',category:x.category||'',
          tags:sharedMaterialUserTags(x.tags),
          grade:Number(topic.grade)||null,section:topic.section||'',topic_title:topic.title||'',
          builder_meta:pdf?{...meta,pdf_import:{...(meta.pdf_import||{}),verified:true,verified_at:new Date().toISOString()}}:meta
        });
      }
      if(!ready.length){
        toast('Новых задач нет · уже в общей: '+already+' · системных: '+system+' · черновиков: '+drafts+' · неполных: '+incomplete);
        return;
      }
      // Small batches limit request size. Retry individual rows if a batch has bad data.
      for(let offset=0;offset<ready.length;offset+=50){
        const batch=ready.slice(offset,offset+50);
        const {error}=await sb.from('shared_materials').insert(batch);
        if(!error){added+=batch.length}
        else{
          for(const row of batch){
            const {error:singleError}=await sb.from('shared_materials').insert(row);
            if(singleError){
              failed++;
              if(errors.length<3)errors.push(singleError.message);
            }else added++;
          }
        }
        processed+=batch.length;
        publishAllMyTasksButton.textContent='Публикуем '+processed+' / '+ready.length+'…';
      }
      // Keep personal exercises intact and refresh shared-library view.
      const fresh=await fetchAll('shared_materials','*',q=>q.order('created_at',{ascending:false}));
      S.sharedMaterials=fresh;
      toast('Добавлено: '+added+' · уже были: '+already+' · системных: '+system+' · черновиков: '+drafts+' · неполных: '+incomplete+(failed?' · ошибок: '+failed+' ('+errors[0]+')':''));
      if(S.view==='bank')renderBank();
    }catch(error){fail(error)}
    finally{
      publishAllMyTasksButton.disabled=false;
      publishAllMyTasksButton.textContent=label;
    }
  };
  document.getElementById('syncCurriculumBank').onclick=()=>syncCurriculumBank({manual:true});
  document.getElementById('bankReset').onclick=()=>{
    S.bankDraftOnly=false;
    refreshDraftUI();
    ['bankSearch','bankKind','bankGrade','bankDiff','bankCat','bankTag'].forEach(id=>{
      const el=document.getElementById(id);
      if(el)el.value='';
    });
    if(S.bankLibraryMode==='shared'){sharedPage=0;loadSharedBankPage()}
    else if(remoteBankEnabled){remoteBankPage=0;loadRemoteBankPage()}
    else draw();
  };
  document.querySelectorAll('[data-library-mode]').forEach(b=>b.onclick=()=>{
    S.bankLibraryMode=b.dataset.libraryMode;
    if(S.bankLibraryMode==='shared')S.bankDraftOnly=false;
    renderBank();
  });

  const reconcileDeletedBankRow=(deletedId,previousRows,reloadedRows)=>{
    // loadTeacher may receive only the first 1,000 exercise records
    // (PostgREST's default page size). Keep the complete bank that was
    // already shown and merge fresh records into it, excluding ONLY the
    // successfully deleted exercise.
    const byId=new Map();
    for(const row of previousRows||[]){
      if(String(row.id)!==String(deletedId))byId.set(String(row.id),row);
    }
    for(const row of reloadedRows||[]){
      if(String(row.id)!==String(deletedId))byId.set(String(row.id),row);
    }
    return [...byId.values()];
  };
  const refreshDraftUI=()=>{
    const count=own.filter(x=>x.is_draft).length;
    const button=document.getElementById('bankOnlyDrafts');
    if(button){
      button.textContent=S.bankDraftOnly?'✓ Черновики · '+count+' (показаны)':'Черновики · '+count;
      button.setAttribute('aria-pressed',String(!!S.bankDraftOnly));
      button.title=S.bankDraftOnly?'Показать все задачи':'Показать только черновики';
    }
    // Update visible bank counters without recreating the page: this also
    // preserves the search text, grade filters and current scroll position.
    const tasks=own.filter(x=>x.kind==='task').length;
    const examples=own.filter(x=>x.kind==='example').length;
    const heroTask=app.querySelector('.mr-bank-hero-stats > div:first-child b');
    if(heroTask)heroTask.textContent=String(tasks);
    const myTab=app.querySelector('[data-library-mode="mine"] b');
    if(myTab)myTab.textContent=String(own.length);
    const pills=app.querySelectorAll('.mr-bank-summary > .pill');
    if(pills[0])pills[0].textContent=tasks+' задач';
    if(pills[1])pills[1].textContent=examples+' примеров';
  };
  const readFilters=()=>({
    q:document.getElementById('bankSearch').value.trim().toLocaleLowerCase('ru'),
    kind:document.getElementById('bankKind').value,
    grade:document.getElementById('bankGrade').value,
    diff:document.getElementById('bankDiff').value,
    cat:document.getElementById('bankCat').value,
    tag:document.getElementById('bankTag').value,
    draftOnly:!!S.bankDraftOnly
  });
  const loadSharedBankFacets=async()=>{
    if(S.sharedBankFacets)return;
    try{
      const {data,error}=await sb.rpc('mathroom_shared_bank_facets');
      if(error)throw error;
      if(!data||!Array.isArray(data.categories))return;
      S.sharedBankFacets=data;
      for(const [id,values] of [
        ['bankCat',[...new Set([...own.map(x=>x.category),...data.categories].filter(Boolean))].sort((a,b)=>String(a).localeCompare(String(b),'ru'))],
        ['bankTag',[...new Set([...own.flatMap(x=>x.tags||[]),...(data.tags||[])].filter(x=>x&&!isSystemBankTag(x)&&!String(x).startsWith('класс-')&&!String(x).startsWith('тема:')))].sort((a,b)=>String(a).localeCompare(String(b),'ru'))],
        ['bankGrade',[...new Set([...(S.topics||[]).map(x=>Number(x.grade)),...(data.grades||[])].filter(Boolean))].sort((a,b)=>a-b)]
      ]){
        const select=document.getElementById(id);
        if(!select||S.view!=='bank')continue;
        const previous=select.value;
        const initial=select.options[0]?.cloneNode(true);
        select.replaceChildren(initial);
        for(const value of values){
          if(value==null||value==='')continue;
          const option=document.createElement('option');
          option.value=String(value);
          option.textContent=String(value);
          select.append(option);
        }
        if([...select.options].some(o=>o.value===previous))select.value=previous;
      }
    }catch(error){console.warn('[Mathroom shared bank facets]',error)}
  };
  const loadSharedBankPage=async()=>{
    if(S.bankLibraryMode!=='shared'||S.view!=='bank')return;
    const token=++sharedRequest;
    const f=readFilters(),host=document.getElementById('bankList');
    if(!host)return;
    host.innerHTML='<div class="card muted" role="status">Загружаем задачи из общей библиотеки…</div>';
    try{
      let q=sb.from('shared_materials').select('*',{count:'exact'});
      if(f.kind)q=q.eq('kind',f.kind);
      if(f.grade)q=q.eq('grade',Number(f.grade));
      if(f.diff)q=q.eq('difficulty',f.diff);
      if(f.cat)q=q.eq('category',f.cat);
      if(f.tag)q=q.contains('tags',[f.tag]);
      if(f.q){
        const term=f.q.replace(/[(),.%*\\]/g,' ').trim().slice(0,100);
        if(term)q=q.or('title.ilike.%'+term+'%,content.ilike.%'+term+'%,category.ilike.%'+term+'%,section.ilike.%'+term+'%,topic_title.ilike.%'+term+'%');
      }
      const start=sharedPage*sharedPageSize;
      const {data,count,error}=await q.order('created_at',{ascending:false}).order('id',{ascending:false})
        .range(start,start+sharedPageSize-1);
      if(token!==sharedRequest||S.view!=='bank'||S.bankLibraryMode!=='shared')return;
      if(error)throw error;
      shared=data||[];
      const matchingTotal=Number(count)||0;
      if(sharedPage>0&&!shared.length&&matchingTotal){
        sharedPage=Math.max(0,Math.ceil(matchingTotal/sharedPageSize)-1);
        return loadSharedBankPage();
      }
      // The tab always shows the whole library, while the result header shows filtered totals.
      const tab=document.querySelector('[data-library-mode="shared"] b');
      if(tab)tab.textContent=String(sharedTotal);
      draw();
      const head=host.querySelector('.mr-bank-results-head b');
      if(head)head.textContent=String(matchingTotal);
      const nav=document.createElement('div');
      nav.className='mr-bank-remote-pagination actions';
      nav.style.cssText='display:flex;align-items:center;gap:12px;justify-content:space-between;flex-wrap:wrap;margin:12px 0';
      const back=document.createElement('button');
      back.className='btn sm';back.textContent='← Предыдущая';
      back.disabled=sharedPage===0;
      back.onclick=()=>{sharedPage--;loadSharedBankPage()};
      const label=document.createElement('span');label.className='muted';
      label.textContent='Показано '+(matchingTotal?start+1:0)+'–'+Math.min(start+shared.length,matchingTotal)+' из '+matchingTotal+' · страница '+(sharedPage+1);
      const next=document.createElement('button');
      next.className='btn sm';next.textContent='Следующая →';
      next.disabled=(sharedPage+1)*sharedPageSize>=matchingTotal;
      next.onclick=()=>{sharedPage++;loadSharedBankPage()};
      nav.append(back,label,next);
      const heading=host.querySelector('.mr-bank-results-head');
      if(heading)heading.after(nav);else host.prepend(nav);
      // Refresh the unfiltered total independently of the currently selected filters.
      if(!Object.values(f).some(Boolean)) {
        sharedTotal=matchingTotal;
        S.sharedBankTotal=matchingTotal;
        if(tab)tab.textContent=String(sharedTotal);
      }
    }catch(error){
      if(token!==sharedRequest)return;
      console.error('[Mathroom shared bank paginated load]',error);
      host.innerHTML='<div class="card"><h3>Не удалось загрузить общую библиотеку</h3><p class="muted"></p><button class="btn primary" type="button">Повторить</button></div>';
      host.querySelector('p').textContent=String(error?.message||error);
      host.querySelector('button').onclick=()=>loadSharedBankPage();
    }
  };
  const refreshSharedBankTotal=async()=>{
    try{
      const {count,error}=await sb.from('shared_materials').select('id',{count:'exact',head:true});
      if(error)throw error;
      if(!Number.isFinite(count))return;
      sharedTotal=count;S.sharedBankTotal=count;
      const tab=document.querySelector('[data-library-mode="shared"] b');
      if(tab&&S.view==='bank')tab.textContent=String(count);
    }catch(error){console.warn('[Mathroom shared bank count]',error)}
  };
  const loadRemoteBankPage=async()=>{
    if(!remoteBankEnabled||S.bankLibraryMode==='shared')return draw();
    const token=++remoteBankRequest;
    const f=readFilters();
    const host=document.getElementById('bankList');
    if(!host)return;
    host.innerHTML='<div class="card muted" role="status">Загружаем страницу задач из банка…</div>';
    try{
      let q=sb.from('exercises').select('*',{count:'exact'}).eq('teacher_id',S.user.id);
      if(f.draftOnly)q=q.eq('is_draft',true);
      if(f.kind)q=q.eq('kind',f.kind);
      if(f.diff)q=q.eq('difficulty',f.diff);
      if(f.cat)q=q.eq('category',f.cat);
      if(f.tag)q=q.contains('tags',[f.tag]);
      if(f.grade){
        const ids=(S.topics||[]).filter(t=>String(t.grade)===f.grade).map(t=>t.id);
        if(!ids.length){own=[];remoteBankTotal=0;draw();return}
        q=q.in('topic_id',ids);
      }
      if(f.q){
        // Escape PostgREST control punctuation; keep ordinary Russian text.
        const term=f.q.replace(/[(),.%*\\]/g,' ').trim().slice(0,100);
        if(term)q=q.or('title.ilike.%'+term+'%,content.ilike.%'+term+'%,category.ilike.%'+term+'%');
      }
      const start=remoteBankPage*remoteBankPageSize;
      const {data,count,error}=await q.order('created_at',{ascending:false})
        .range(start,start+remoteBankPageSize-1);
      if(token!==remoteBankRequest||S.view!=='bank')return;
      if(error)throw error;
      remoteBankTotal=Number(count)||0;
      own=data||[];
      if(remoteBankPage>0&&!own.length&&remoteBankTotal){
        remoteBankPage=Math.max(0,Math.ceil(remoteBankTotal/remoteBankPageSize)-1);
        return loadRemoteBankPage();
      }
      // Retain a small cache for preview/edit actions without filling memory
      // with the entire task bank.
      const byId=new Map((S.exercises||[]).map(x=>[String(x.id),x]));
      for(const row of own)byId.set(String(row.id),row);
      S.exercises=[...byId.values()].slice(-1500);
      draw();
      const resultHead=host.querySelector('.mr-bank-results-head b');
      if(resultHead)resultHead.textContent=String(remoteBankTotal);
      const selectVisible=host.querySelector('#mrDraftSelectVisible');
      if(selectVisible)selectVisible.textContent='Выбрать на странице ('+own.filter(x=>x.is_draft).length+')';
      const draftButton=document.getElementById('bankOnlyDrafts');
      if(draftButton&&f.draftOnly){
        draftButton.textContent='✓ Черновики · '+remoteBankTotal+' (фильтр)';
      }
      const nav=document.createElement('div');
      nav.className='mr-bank-remote-pagination actions';
      nav.style.cssText='display:flex;align-items:center;gap:12px;justify-content:space-between;flex-wrap:wrap;margin:12px 0';
      const back=document.createElement('button');
      back.className='btn sm';back.textContent='← Предыдущая';
      back.disabled=remoteBankPage===0;
      back.onclick=()=>{remoteBankPage--;loadRemoteBankPage()};
      const label=document.createElement('span');label.className='muted';
      label.textContent='Показано '+(remoteBankTotal?start+1:0)+'–'+Math.min(start+own.length,remoteBankTotal)+
        ' из '+remoteBankTotal+' · страница '+(remoteBankPage+1);
      const next=document.createElement('button');next.className='btn sm';
      next.textContent='Следующая →';
      next.disabled=(remoteBankPage+1)*remoteBankPageSize>=remoteBankTotal;
      next.onclick=()=>{remoteBankPage++;loadRemoteBankPage()};
      nav.append(back,label,next);
      const head=host.querySelector('.mr-bank-results-head');
      if(head)head.after(nav);else host.prepend(nav);
    }catch(error){
      if(token!==remoteBankRequest)return;
      console.error('[Mathroom bank paginated load]',error);
      host.innerHTML='<div class="card"><h3>Не удалось загрузить страницу банка</h3><p class="muted"></p><button class="btn primary" type="button">Повторить</button></div>';
      const box=host.querySelector('p');if(box)box.textContent=String(error?.message||error);
      host.querySelector('button')?.addEventListener('click',()=>loadRemoteBankPage());
    }
  };
  const match=(row,f,isShared=false)=>{
    const topic=isShared?null:(S.topics||[]).find(z=>String(z.id)===String(row.topic_id));
    const grade=isShared?row.grade:topic?.grade;
    const section=isShared?row.section:topic?.section;
    const topicTitle=isShared?row.topic_title:topic?.title;
    return (!f.draftOnly||!isShared&&row.is_draft===true)&&(!f.kind||row.kind===f.kind)&&(!f.grade||String(grade)===f.grade)&&(!f.diff||row.difficulty===f.diff)&&(!f.cat||row.category===f.cat)&&(!f.tag||(row.tags||[]).includes(f.tag))&&(!f.q||[row.title,row.content,row.category,section,topicTitle,...(row.tags||[])].join(' ').toLocaleLowerCase('ru').includes(f.q));
  };

  const draw=()=>{
    const f=readFilters(),host=document.getElementById('bankList');
    refreshDraftUI();
    if(S.bankLibraryMode==='shared'){
      const arr=shared;
      host.innerHTML=`<div class="mr-bank-results-head"><span>Найдено материалов: <b>${arr.length}</b></span></div><div class="mr-shared-library-grid">${arr.length?arr.map(x=>{
        const mine=String(x.published_by)===String(S.user?.id);
        const visibleTags=sharedMaterialUserTags(x.tags),view=previewTemplateExercise(x),templated=isTemplateExercise(x);
        return `<article class="mr-shared-material-card">
          <div class="mr-shared-material-top"><span class="mr-shared-kind ${x.kind}">${x.kind==='example'?'Пример':'Задача'}</span><span class="pill">${x.grade||'?'} класс</span>${templated?'<span class="pill mr-template-pill">↻ генератор</span>':''}${mine?'<span class="pill good">Опубликовано вами</span>':''}</div>
          <h3>${esc(x.title|| (x.kind==='example'?'Пример':'Задача'))}</h3>
          ${taskConditionHtml(view.content,view.builder_meta,{compact:true})}
          <div class="mr-shared-material-meta"><span>${esc(x.section||'Математика')}</span><b>→</b><span>${esc(x.topic_title||'Без темы')}</span></div>
          ${visibleTags.length?`<div class="mr-library-tags">${visibleTags.slice(0,8).map(z=>`<span>#${esc(z)}</span>`).join('')}</div>`:''}
          <div class="mr-shared-material-actions"><button class="btn sm" data-shared-answer="${x.id}">Ответ</button>${templated?`<button class="btn sm mr-template-variant" data-shared-variants="${x.id}">↻ Варианты</button>`:''}<button class="btn sm primary" data-shared-import="${x.id}">${mine?'Добавить ещё одну личную копию':'Добавить себе'}</button></div>
        </article>`;
      }).join(''):'<div class="empty">По этим фильтрам в общей библиотеке пока ничего нет.</div>'}</div>`;
      host.querySelectorAll('[data-shared-answer]').forEach(b=>b.onclick=()=>{const x=shared.find(v=>String(v.id)===String(b.dataset.sharedAnswer));if(x)openExerciseAnswerPreview(x)});
      host.querySelectorAll('[data-shared-variants]').forEach(b=>b.onclick=()=>{const x=shared.find(v=>String(v.id)===String(b.dataset.sharedVariants));if(x)openExerciseVariants(x)});
      host.querySelectorAll('[data-shared-import]').forEach(b=>b.onclick=()=>{const x=shared.find(v=>String(v.id)===String(b.dataset.sharedImport));if(x)importSharedMaterial(x,{onDone:renderBank})});
      hydrateTaskMedia(host);
      return;
    }

    const arr=own.filter(x=>match(x,f,false));
    const drafts=arr.filter(x=>x.is_draft===true);
    const selectionBar=S.bankDraftOnly?
      `<div class="mr-bank-draft-bulk" role="group" aria-label="Массовые действия с черновиками">
        <span>Выбрано черновиков: <b id="mrDraftSelectedCount">${selectedDraftIds.size}</b></span>
        <button class="btn sm" type="button" id="mrDraftSelectAll" ${draftDeleteBusy?'disabled':''}>✓ Выбрать все черновики</button>
        <button class="btn sm" type="button" id="mrDraftSelectVisible" ${drafts.length?'':'disabled'}>Выбрать найденные (${drafts.length})</button>
        <button class="btn sm" type="button" id="mrDraftClear" ${selectedDraftIds.size?'':'disabled'}>Снять выделение</button>
        <button class="btn sm library" type="button" id="mrDraftPublishSelected" ${selectedDraftIds.size&&!draftDeleteBusy?'':'disabled'}>В общую библиотеку (${selectedDraftIds.size})</button>
        <button class="btn sm danger" type="button" id="mrDraftDeleteSelected" ${selectedDraftIds.size&&!draftDeleteBusy?'':'disabled'}>Удалить выбранные (${selectedDraftIds.size})</button>
      </div>`:'';
    host.innerHTML=`<div class="mr-bank-results-head"><span>Найдено задач: <b>${arr.length}</b></span></div>${selectionBar}<div class="list mr-personal-library-list">${arr.length?arr.map(x=>{
      const t=(S.topics||[]).find(z=>String(z.id)===String(x.topic_id));
      const visibleTags=exerciseEditableTags(x.tags),published=sharedMaterialForExercise(x.id),view=previewTemplateExercise(x),templated=isTemplateExercise(x);
      return `<div class="row mr-library-own-row">${S.bankDraftOnly&&x.is_draft===true?`<label class="mr-draft-choice" title="Выбрать черновик"><input type="checkbox" data-draft-select="${esc(String(x.id))}" aria-label="Выбрать черновик ${esc(x.title||'задача')}" ${selectedDraftIds.has(String(x.id))?'checked':''}><span></span></label>`:''}<div><div class="actions"><span class="pill">${x.kind==='example'?'Пример':'Задача'}</span><span class="pill">${t?.grade||((x.tags||[]).find(tag=>/^класс-\d+$/.test(String(tag)))||'').split('-')[1]||'?'} кл.</span><span class="pill">${diffLabel(x.difficulty)}</span>${templated?'<span class="pill mr-template-pill">↻ генератор</span>':''}${x.category?`<span class="pill">${esc(x.category)}</span>`:''}${x.is_draft?'<span class="pill warn">черновик</span>':''}${published?'<span class="pill good">в общей библиотеке</span>':''}</div><h3>${esc(x.title||(x.kind==='example'?'Пример':'Задача'))}</h3>${taskConditionHtml(view.content,view.builder_meta,{compact:true})}<p>${esc(t?.section||'')} · ${esc(t?.title||'')} ${visibleTags.map(z=>'#'+esc(z)).join(' ')} · использован ${x.use_count||0} раз</p></div><div class="actions mr-library-own-actions"><button class="btn sm" data-answer="${x.id}">Ответ</button>${templated?`<button class="btn sm mr-template-variant" data-bank-variants="${x.id}">↻ Варианты</button>`:''}${published?`<button class="btn sm library" data-bank-share="${x.id}">Обновить общую</button><button class="btn sm danger" data-bank-unshare="${x.id}">Убрать из общей</button>`:`<button class="btn sm library" data-bank-share="${x.id}">＋ В общую</button>`}<button class="btn sm" data-bank-edit="${x.id}">Редактировать</button><button class="btn sm danger" data-bank-delete="${x.id}">${x.is_draft?'Удалить черновик':'Удалить'}</button></div></div>`;
    }).join(''):'<div class="empty">Ничего не найдено.</div>'}</div>`;
    // Select all from the database, not just the first rendered page.
    host.querySelectorAll('[data-draft-select]').forEach(c=>c.onchange=()=>{
      if(c.checked)selectedDraftIds.add(c.dataset.draftSelect);
      else selectedDraftIds.delete(c.dataset.draftSelect);
      draw();
    });
    host.querySelector('#mrDraftSelectVisible')?.addEventListener('click',()=>{
      drafts.forEach(x=>selectedDraftIds.add(String(x.id)));
      draw();
    });
    host.querySelector('#mrDraftClear')?.addEventListener('click',()=>{selectedDraftIds.clear();draw()});
    host.querySelector('#mrDraftSelectAll')?.addEventListener('click',async()=>{
      if(draftDeleteBusy)return;
      draftDeleteBusy=true;
      const button=host.querySelector('#mrDraftSelectAll');
      if(button){button.disabled=true;button.textContent='Выбираем черновики…'}
      try{
        const ids=[];
        for(let offset=0;offset<100000;offset+=500){
          const {data,error}=await sb.from('exercises').select('id')
            .eq('teacher_id',S.user.id).eq('is_draft',true)
            .order('id').range(offset,offset+499);
          if(error)throw error;
          ids.push(...(data||[]).map(x=>String(x.id)));
          if(!data||data.length<500)break;
          if(offset>=99500)throw new Error('Слишком много черновиков — массовая операция остановлена');
        }
        selectedDraftIds.clear();
        ids.forEach(id=>selectedDraftIds.add(id));
        toast('Выбрано черновиков: '+ids.length);
      }catch(error){fail(error)}
      finally{draftDeleteBusy=false;draw()}
    });
    host.querySelector('#mrDraftPublishSelected')?.addEventListener('click',async()=>{
      if(draftDeleteBusy||!selectedDraftIds.size||!S.user?.id)return;
      const ids=[...selectedDraftIds];
      if(!confirm('Перенести '+ids.length+' выбранных черновиков в ОБЩУЮ библиотеку? Они станут доступны другим преподавателям. Подтверди, что проверил условия, ответы, решения и права на использование материалов. Неполные задачи будут пропущены.'))return;
      draftDeleteBusy=true;
      let published=0,skipped=0,errors=0;
      const problems=[];
      const button=host.querySelector('#mrDraftPublishSelected');
      if(button){button.disabled=true;button.textContent='Публикуем 0 / '+ids.length+'…'}
      try{
        // Read by selected IDs, not the first page of the bank (which may be truncated).
        for(let offset=0;offset<ids.length;offset+=25){
          const chunk=ids.slice(offset,offset+25);
          const {data:rows,error:readError}=await sb.from('exercises').select('*')
            .eq('teacher_id',S.user.id).eq('is_draft',true).in('id',chunk);
          if(readError){errors+=chunk.length;problems.push(readError.message);continue}
          const sourceRows=rows||[];
          skipped+=chunk.length-sourceRows.length;
          if(!sourceRows.length)continue;
          const {data:sharedRows,error:sharedError}=await sb.from('shared_materials')
            .select('id,source_exercise_id').eq('published_by',S.user.id)
            .in('source_exercise_id',sourceRows.map(x=>x.id));
          if(sharedError){errors+=sourceRows.length;problems.push(sharedError.message);continue}
          const existing=new Map((sharedRows||[]).map(x=>[String(x.source_exercise_id),x.id]));
          const ready=[];
          for(const x of sourceRows){
            const topic=(S.topics||[]).find(t=>String(t.id)===String(x.topic_id));
            if(!topic||!String(x.content||'').trim()||
                (x.kind==='task'&&!String(x.answer||'').trim())){
              skipped++;continue;
            }
            const importedPdf=(x.tags||[]).includes('mathroom-pdf-import-v91');
            const meta=x.builder_meta&&typeof x.builder_meta==='object'?x.builder_meta:{};
            ready.push({
              original:x,
              sharedId:existing.get(String(x.id)),
              body:{
                published_by:S.user.id,source_exercise_id:x.id,
                kind:x.kind==='example'?'example':'task',
                title:x.title||'',content:x.content||'',answer:x.answer||'',
                difficulty:x.difficulty||'basic',category:x.category||'',
                tags:sharedMaterialUserTags(x.tags),grade:Number(topic.grade)||null,
                section:topic.section||'',topic_title:topic.title||'',
                builder_meta:importedPdf
                  ? {...meta,pdf_import:{...(meta.pdf_import||{}),verified:true,verified_at:new Date().toISOString()}}
                  : meta
              }
            });
          }
          // Commit each publication independently so one invalid row cannot abort the entire batch.
          // Mark a draft as published only after its shared-library write is confirmed.
          for(const entry of ready){
            const q=entry.sharedId
              ? sb.from('shared_materials').update({...entry.body,updated_at:new Date().toISOString()})
                  .eq('id',entry.sharedId).eq('published_by',S.user.id)
              : sb.from('shared_materials').insert(entry.body);
            const {error:publishError}=await q;
            if(publishError){errors++;problems.push(publishError.message);continue}
            const {data:changed,error:updateError}=await sb.from('exercises')
              .update({is_draft:false}).eq('id',entry.original.id)
              .eq('teacher_id',S.user.id).eq('is_draft',true).select('id');
            if(updateError||!changed?.length){
              errors++;
              problems.push(updateError?.message||'Не удалось снять статус черновика');
              continue;
            }
            published++;
            selectedDraftIds.delete(String(entry.original.id));
            const local=own.find(x=>String(x.id)===String(entry.original.id));
            if(local)local.is_draft=false;
          }
          if(button)button.textContent='Публикуем '+(offset+chunk.length)+' / '+ids.length+'…';
        }
        S.exercises=own;
        // Refresh shared data after completing the batch, without doing so per item.
        try{await loadTeacher()}catch(refreshError){problems.push('Не удалось обновить список: '+refreshError.message)}
      }catch(error){errors++;problems.push(String(error?.message||error))}
      finally{draftDeleteBusy=false;draw()}
      toast('В общую библиотеку: '+published+' · пропущено: '+skipped+
        (errors?' · ошибок: '+errors:'')+
        (problems.length?' · '+problems[0]:''));
    });
    host.querySelector('#mrDraftDeleteSelected')?.addEventListener('click',async()=>{
      if(draftDeleteBusy||!selectedDraftIds.size)return;
      const ids=[...selectedDraftIds],count=ids.length;
      if(!confirm('Удалить '+count+' выбранных черновиков? Это действие нельзя отменить. Опубликованные материалы не будут затронуты.'))return;
      const phrase=prompt('Для окончательного подтверждения напиши: УДАЛИТЬ '+count);
      if(phrase!=='УДАЛИТЬ '+count){toast('Удаление отменено');return}
      draftDeleteBusy=true;
      let removed=0,problem=null;
      try{
        for(let offset=0;offset<ids.length;offset+=50){
          const chunk=ids.slice(offset,offset+50);
          const {data,error}=await sb.from('exercises').delete()
            .eq('teacher_id',S.user.id).eq('is_draft',true)
            .in('id',chunk).select('id');
          if(error){problem=error;break}
          const deleted=new Set((data||[]).map(x=>String(x.id)));
          // Never remove a card from the UI unless its deletion was confirmed.
          removed+=deleted.size;
          for(const id of deleted)selectedDraftIds.delete(id);
          own=own.filter(x=>!deleted.has(String(x.id)));
          S.exercises=own;
        }
      }catch(error){problem=error}
      finally{draftDeleteBusy=false;draw()}
      if(problem)fail(problem);
      toast('Удалено черновиков: '+removed+(problem?' · часть не удалена':''));
    });
    host.querySelectorAll('[data-answer]').forEach(b=>b.onclick=()=>{const e=own.find(x=>String(x.id)===String(b.dataset.answer));if(e)openExerciseAnswerPreview(e)});
    host.querySelectorAll('[data-bank-variants]').forEach(b=>b.onclick=()=>{const e=own.find(x=>String(x.id)===String(b.dataset.bankVariants));if(e)openExerciseVariants(e)});
    host.querySelectorAll('[data-bank-share]').forEach(b=>b.onclick=()=>{const e=own.find(x=>String(x.id)===String(b.dataset.bankShare));if(e)publishExerciseToSharedLibrary(e,{onDone:renderBank})});
    host.querySelectorAll('[data-bank-unshare]').forEach(b=>b.onclick=()=>{const e=own.find(x=>String(x.id)===String(b.dataset.bankUnshare));if(e)unpublishExerciseFromSharedLibrary(e,{onDone:renderBank})});
    host.querySelectorAll('[data-bank-edit]').forEach(b=>b.onclick=()=>{const e=own.find(x=>String(x.id)===String(b.dataset.bankEdit));if(e)editExerciseModal(e,{onDone:renderBank})});
    host.querySelectorAll('[data-bank-delete]').forEach(b=>b.onclick=()=>{
      const e=own.find(x=>String(x.id)===String(b.dataset.bankDelete));
      if(!e)return;
      const keepDraftFilter=!!S.bankDraftOnly;
      const beforeDeletion=own.slice();
      deleteExerciseRow(e,{onDone:()=>{
        // loadTeacher() can return at most the first 1000 records; don't
        // replace the full visible list with a truncated response.
        own=reconcileDeletedBankRow(e.id,beforeDeletion,S.exercises||[]);
        S.exercises=own;
        S.bankDraftOnly=keepDraftFilter;
        if(S.view==='bank' && document.getElementById('bankList'))draw();
      }});
    });
    hydrateTaskMedia(host);
  };
  let remoteBankDebounce=null;
  ['bankSearch','bankKind','bankGrade','bankDiff','bankCat','bankTag'].forEach(id=>{
    document.getElementById(id).oninput=()=>{
      clearTimeout(remoteBankDebounce);
      if(S.bankLibraryMode==='shared'){
        sharedPage=0;
        remoteBankDebounce=setTimeout(()=>loadSharedBankPage(),250);
      }else if(remoteBankEnabled){
        remoteBankPage=0;
        remoteBankDebounce=setTimeout(()=>loadRemoteBankPage(),200);
      }else draw();
    };
  });
  document.getElementById('bankOnlyDrafts').onclick=()=>{
    S.bankDraftOnly=!S.bankDraftOnly;
    if(S.bankLibraryMode==='shared'){
      S.bankLibraryMode='mine';
      renderBank();
    }else if(remoteBankEnabled){
      remoteBankPage=0;loadRemoteBankPage();
    }else draw();
  };
  if(S.bankLibraryMode==='shared')loadSharedBankPage();
  else if(remoteBankEnabled)loadRemoteBankPage();
  else draw();
  // Metadata is lightweight and loaded independently of the task cards.
  loadSharedBankFacets();
  refreshSharedBankTotal();
}

function renderSchedule(){
  const pre=S.schedulePrefill||{};
  app.innerHTML=shell(`<section id="mrScheduleEnhanced" class="mr-schedule-enhanced" data-schedule-prefill-student="${esc(pre.studentId||'')}" data-schedule-prefill-topic="${esc(pre.topicId||'')}"><div class="card mr-schedule-loading"><h2>Расписание</h2><p class="muted">Загружаем недельный календарь…</p></div></section>`,'Расписание','Темы отсортированы по школьной последовательности');
  bindShell();
  if(typeof window.MathroomEnhanceScheduleWorkspace==='function'){
    Promise.resolve(window.MathroomEnhanceScheduleWorkspace()).catch(e=>console.warn('[Mathroom schedule render]',e));
  }
}

async function openTeacherAssignment(kind,id){
  const table=kind==='homework'?'homeworks':'tests',itemsTable=kind==='homework'?'homework_items':'test_items',fk=kind==='homework'?'homework_id':'test_id';
  const parent=(kind==='homework'?S.homeworks:S.tests).find(x=>x.id===id);if(!parent)return toast('Задание не найдено');
  const {data:items,error}=await sb.from(itemsTable).select('*').eq(fk,id).order('position');if(error)return fail(error);
  if(kind!=='homework'){
    const html=`<h2>${esc(parent.title)}</h2><p class="muted">${esc(parent.students?.name||'')} · ${esc(parent.topics?.title||'')} · ${statusLabel(parent.status)}${parent.score!=null?` · ${parent.score}%`:''}</p><div class="answers">${(items||[]).map((x,i)=>`<div class="answer-item ${x.is_correct===true?'correct':x.is_correct===false?'wrong':''}"><b>${i+1}. ${esc(x.prompt)}</b><div class="small">Ответ ученика: <b>${esc(x.student_answer||'—')}</b></div><div class="small muted">Правильный: ${esc(x.correct_answer||'—')}</div></div>`).join('')}</div>`;
    modal(html);return;
  }
  const {data:attempts,error:attemptErr}=await sb.from('homework_attempts').select('id,attempt_no,auto_score,final_score,submitted_at,reviewed_at').eq('homework_id',id).order('attempt_no',{ascending:false});if(attemptErr)return fail(attemptErr);
  const due=parent.due_at?new Date(parent.due_at):null,last=parent.last_attempt_at||parent.submitted_at;const late=!!(due&&last&&new Date(last)>due);const revision=parent.status==='assigned'&&!!parent.revision_requested_at;
  const itemHtml=(items||[]).map((x,i)=>`<div class="answer-item mr-review-answer ${x.is_correct===true?'correct':x.is_correct===false?'wrong':''}" data-review-item="${x.id}"><div class="mr-review-answer-head"><b>${i+1}. ${esc(x.prompt)}</b><select data-review-correct="${x.id}"><option value="true" ${x.is_correct===true?'selected':''}>✓ Верно</option><option value="false" ${x.is_correct===false?'selected':''}>✕ Ошибка</option></select></div><div class="grid cols2"><div class="small">Ответ ученика: <b>${esc(x.student_answer||'—')}</b></div><div class="small muted">Правильный: <b>${esc(x.correct_answer||'—')}</b></div></div><div class="field"><label>Подсказка / комментарий к задаче</label><input data-review-feedback="${x.id}" value="${esc(x.teacher_feedback||'')}" placeholder="Например: проверь знак перед b"></div></div>`).join('');
  const attemptsHtml=(attempts||[]).length?`<div class="mr-attempt-list">${attempts.map(x=>`<div><b>Попытка ${x.attempt_no}</b><span>${new Date(x.submitted_at).toLocaleString('ru-RU')}</span><span>${x.final_score??x.auto_score}%${x.reviewed_at?' · проверено':''}</span></div>`).join('')}</div>`:'<div class="small muted">Попыток пока нет.</div>';
  const html=`<div class="mr-card-head"><div><h2>${esc(parent.title)}</h2><p class="muted">${esc(parent.students?.name||'')} · ${esc(parent.topics?.title||'')} · ${statusLabel(parent.status)}</p></div><div class="actions"><span class="pill">${parent.attempt_count||0} попыт.</span>${late?'<span class="pill warn">сдано после срока</span>':''}${revision?'<span class="pill warn">доработка</span>':''}</div></div>${revision&&parent.revision_message?`<div class="notice warn"><b>Возвращено на доработку</b><br>${nl(parent.revision_message)}</div>`:''}<div class="answers">${itemHtml}</div><div class="grid cols2"><div class="field"><label>Общий комментарий ученику</label><textarea id="reviewComment">${esc(parent.comment||'')}</textarea></div><div class="field"><label>Что исправить, если вернуть на доработку</label><textarea id="revisionMessage" placeholder="Коротко перечисли, что нужно исправить">${esc(parent.revision_message||'')}</textarea></div></div><div class="actions mr-review-actions">${parent.status==='submitted'?'<button class="btn primary" id="acceptHomework">✓ Принять работу</button><button class="btn" id="returnHomework">↩ Вернуть на доработку</button>':'<button class="btn primary" id="saveHomeworkReview">Сохранить комментарии</button>'}${(parent.status==='assigned'&&parent.due_at)||(revision)?'<button class="btn" id="copyHomeworkReminder">Скопировать напоминание</button>':''}</div><div class="hr"></div><h3>История попыток</h3>${attemptsHtml}`;
  const m=modal(html,'wide-modal');
  const readItems=()=> (items||[]).map(x=>({id:x.id,is_correct:m.querySelector(`[data-review-correct="${x.id}"]`)?.value==='true',teacher_feedback:m.querySelector(`[data-review-feedback="${x.id}"]`)?.value.trim()||''}));
  const saveItems=async()=>{for(const x of readItems()){const {error:e}=await sb.from('homework_items').update({is_correct:x.is_correct,teacher_feedback:x.teacher_feedback}).eq('id',x.id);if(e)throw e}};
  const calcScore=()=>{const rr=readItems();return rr.length?Math.round(rr.filter(x=>x.is_correct).length*1000/rr.length)/10:0};
  const refresh=async(msg)=>{m.remove();await loadTeacher();renderAssignments();toast(msg)};
  m.querySelector('#acceptHomework')?.addEventListener('click',async()=>{try{await saveItems();const score=calcScore(),now=new Date().toISOString();const {error:e}=await sb.from('homeworks').update({comment:m.querySelector('#reviewComment').value.trim(),status:'reviewed',score,reviewed_at:now,revision_requested_at:null,revision_message:''}).eq('id',id);if(e)throw e;const latest=(attempts||[])[0];if(latest)await sb.from('homework_attempts').update({final_score:score,reviewed_at:now}).eq('id',latest.id);await refresh('Домашняя принята') }catch(e){fail(e)}});
  m.querySelector('#returnHomework')?.addEventListener('click',async()=>{try{await saveItems();const message=m.querySelector('#revisionMessage').value.trim()||'Исправь отмеченные задания и отправь работу ещё раз.';const {error:e}=await sb.from('homeworks').update({comment:m.querySelector('#reviewComment').value.trim(),status:'assigned',score:null,reviewed_at:null,revision_requested_at:new Date().toISOString(),revision_message:message}).eq('id',id);if(e)throw e;await refresh('Работа возвращена на доработку')}catch(e){fail(e)}});
  m.querySelector('#saveHomeworkReview')?.addEventListener('click',async()=>{try{await saveItems();const score=parent.status==='reviewed'?calcScore():parent.score;const {error:e}=await sb.from('homeworks').update({comment:m.querySelector('#reviewComment').value.trim(),revision_message:m.querySelector('#revisionMessage').value.trim(),score}).eq('id',id);if(e)throw e;await refresh('Комментарии сохранены')}catch(e){fail(e)}});
  m.querySelector('#copyHomeworkReminder')?.addEventListener('click',async()=>{const name=parent.students?.name||'ученик';const when=parent.due_at?new Date(parent.due_at).toLocaleString('ru-RU'):'без указанного срока';const extra=revision?(m.querySelector('#revisionMessage').value.trim()||parent.revision_message||'Нужно исправить отмеченные задания.'):'';await copyText(`Привет, ${name}! Напоминаю про «${parent.title}». ${revision?`Нужна доработка: ${extra}`:`Срок: ${when}.`} Если что-то не получается — напиши.`);toast('Напоминание скопировано')});
}
function renderAssignments(){
    const homeworks=(S.homeworks||[]).map(x=>Object.assign({},x,{kind:'homework'}));
    const tests=(S.tests||[]).map(x=>Object.assign({},x,{kind:'test'}));
    const all=[].concat(homeworks,tests).sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||'')));
    const now=Date.now();

    const submitted=homeworks.filter(x=>x.status==='submitted');
    const revision=homeworks.filter(x=>x.status==='assigned'&&x.revision_requested_at);
    const overdue=homeworks.filter(x=>x.status==='assigned'&&!x.revision_requested_at&&x.due_at&&new Date(x.due_at).getTime()<now);
    const reviewed=homeworks.filter(x=>x.status==='reviewed');

    function assignmentIcon(kind){
      const common='class="mr-assignment-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false"';
      if(kind==='refresh')return '<svg '+common+'><path d="M19 8a7 7 0 0 0-12-2L4 9"/><path class="accent" d="M4 4v5h5"/><path d="M5 16a7 7 0 0 0 12 2l3-3"/><path class="accent" d="M20 20v-5h-5"/></svg>';
      if(kind==='clock')return '<svg '+common+'><circle cx="12" cy="12" r="8"/><path class="accent" d="M12 7v5l3 2"/></svg>';
      if(kind==='check')return '<svg '+common+'><path class="accent" d="m5 12 4 4L19 6"/></svg>';
      if(kind==='stack')return '<svg '+common+'><path d="m12 4 7 4-7 4-7-4 7-4Z"/><path d="m5 12 7 4 7-4"/><path class="accent" d="m5 16 7 4 7-4"/></svg>';
      if(kind==='pencil')return '<svg '+common+'><path d="M5 19l3.8-.9L18 8.9 15.1 6 5.9 15.2 5 19Z"/><path class="accent" d="m13.7 7.4 2.9 2.9"/></svg>';
      if(kind==='open')return '<svg '+common+'><path d="M9 5H5v14h14v-4"/><path class="accent" d="M12 12 20 4M14 4h6v6"/></svg>';
      return '<svg '+common+'><path d="M6 3.8h9l3 3V20H6z"/><path class="accent" d="M15 3.8V7h3M9 11h6M9 15h5"/></svg>';
    }

    const routeIcon='<svg class="mr-assignment-route-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3.8h9l3 3V20H6z"/><path class="accent" d="M15 3.8V7h3M9 11h6M9 15h5"/></svg>';

    function metric(kind,label,value,klass){
      return '<div class="mr-assignment-metric '+(klass||'')+'"><span class="mr-assignment-metric-icon">'+assignmentIcon(kind)+'</span><div><small>'+label+'</small><b>'+value+'</b></div></div>';
    }

    const metricsHtml=[
      metric('sheet','На проверке',submitted.length,'review'),
      metric('refresh','На доработке',revision.length,'revision'),
      metric('clock','Просрочено',overdue.length,'overdue'),
      metric('check','Проверено',reviewed.length,'reviewed')
    ].join('');

    function cardState(x){
      const isRevision=x.kind==='homework'&&x.status==='assigned'&&x.revision_requested_at;
      const isOverdue=x.kind==='homework'&&x.status==='assigned'&&!isRevision&&x.due_at&&new Date(x.due_at).getTime()<now;
      if(x.status==='submitted')return {key:'submitted',label:'На проверке',className:'review'};
      if(isRevision)return {key:'revision',label:'На доработке',className:'revision'};
      if(isOverdue)return {key:'overdue',label:'Просрочено',className:'overdue'};
      if(x.status==='reviewed')return {key:'reviewed',label:'Проверено',className:'reviewed'};
      return {key:x.status||'assigned',label:statusLabel(x.status),className:'assigned'};
    }

    function dueMeta(x){
      if(x.kind!=='homework'||!x.due_at)return '';
      const due=new Date(x.due_at);
      const state=cardState(x);
      if(state.key==='overdue'){
        const days=Math.max(1,Math.ceil((now-due.getTime())/86400000));
        return 'просрочено на '+days+' '+(days===1?'день':'дн.');
      }
      return 'до '+due.toLocaleDateString('ru-RU',{day:'2-digit',month:'short'}).replace('.','');
    }

    function studentGrade(x){
      const direct=x.students&&x.students.grade;
      if(direct)return direct+' класс';
      const st=(S.students||[]).find(s=>String(s.id)===String(x.student_id));
      return st&&st.grade?st.grade+' класс':'';
    }

    function workTitle(x){
      const title=String(x.title||'').trim();
      if(title)return title.replace(/^(Домашняя работа|Мини-тест)\s*·\s*/i,'');
      return x.kind==='homework'?'Домашняя работа':'Тест';
    }

    const hero='<section class="mr-assignment-route-card">'+
      '<div class="mr-assignment-route-main">'+
        '<span class="mr-assignment-route-icon">'+routeIcon+'</span>'+
        '<div><h2>Поток проверки</h2><p>Здесь собраны домашние задания учеников: новые ответы, доработка, просроченные и уже проверенные работы.</p></div>'+
      '</div>'+
      '<div class="mr-assignment-route-metrics">'+metricsHtml+'</div>'+
    '</section>';

    const allWord=all.length===1?'работа':(all.length>=2&&all.length<=4?'работы':'работ');
    const trackHead='<div class="mr-assignment-track-head">'+
      '<div><span class="mr-assignment-track-kicker">ЗАДАНИЯ</span><h2>Все работы</h2></div>'+
      '<span class="mr-assignment-count">'+assignmentIcon('stack')+'<b>'+all.length+' '+allWord+'</b></span>'+
    '</div>';

    const dashboardMetrics='<section class="mr-assignment-metrics">'+metricsHtml+'</section>';

    const filters='<div class="mr-assignment-filterbar">'+
      '<button class="mr-assignment-filter active" data-af="all">Все</button>'+
      '<button class="mr-assignment-filter" data-af="submitted">На проверке</button>'+
      '<button class="mr-assignment-filter" data-af="revision">Доработка</button>'+
      '<button class="mr-assignment-filter" data-af="overdue">Просрочено</button>'+
      '<button class="mr-assignment-filter" data-af="reviewed">Проверено</button>'+
    '</div>';

    app.innerHTML=shell('<div class="mr-assignments-page">'+hero+'<section class="mr-assignment-track">'+trackHead+dashboardMetrics+filters+'<div id="assignmentList"></div></section></div>','Задания','Ответы учеников, попытки и цикл доработки');
    bindShell();

    function draw(filter){
      filter=filter||'all';
      let arr=all;
      if(filter==='submitted')arr=submitted;
      if(filter==='revision')arr=revision;
      if(filter==='overdue')arr=overdue;
      if(filter==='reviewed')arr=reviewed;
      const list=document.getElementById('assignmentList');
      if(!list)return;

      if(!arr.length){
        list.innerHTML='<div class="mr-assignment-empty"><span>'+assignmentIcon('sheet')+'</span><div><h3>В этом разделе заданий нет</h3><p>Как только появятся работы учеников, они будут собраны здесь.</p></div></div>';
        return;
      }

      const rows=arr.map((x,i)=>{
        const state=cardState(x);
        const grade=studentGrade(x);
        const due=dueMeta(x);
        const topic=(x.topics&&x.topics.title)||'';
        const type=x.kind==='homework'?'Домашняя':'Тест';
        const title=workTitle(x);
        const name=(x.students&&x.students.name)||'Ученик';
        const index=String(i+1).padStart(2,'0');
        const meta=[grade,topic,due].filter(Boolean);
        const score=x.score!=null?'<span class="mr-assignment-score">'+esc(x.score)+'%</span>':'';
        const attempts=x.kind==='homework'&&x.attempt_count?'<span class="mr-assignment-attempts">'+esc(x.attempt_count)+' попыт.</span>':'';
        const metaHtml=meta.map((m,idx)=>'<span class="'+(idx===meta.length-1&&state.key==='overdue'?'danger':'')+'">'+esc(m)+'</span>').join('');
        const key=x.kind+':'+x.id;
        return '<article class="mr-assignment-card '+state.className+'">'+
          '<div class="mr-assignment-card-seq">'+index+'</div>'+
          '<div class="mr-assignment-card-icon">'+assignmentIcon('sheet')+'</div>'+
          '<div class="mr-assignment-card-main">'+
            '<span class="mr-assignment-student">'+esc(name)+'</span>'+
            '<div class="mr-assignment-titleline"><h3>'+esc(title)+'</h3><span class="mr-assignment-status '+state.className+'"><i></i>'+esc(state.label)+'</span>'+score+attempts+'</div>'+
            '<div class="mr-assignment-card-meta">'+metaHtml+'</div>'+
            '<span class="mr-assignment-type">'+esc(type)+'</span>'+
          '</div>'+
          '<div class="mr-assignment-card-actions">'+
            '<button class="mr-assignment-check" data-assignment="'+key+'">'+assignmentIcon('pencil')+'<span>'+(x.status==='submitted'?'Проверить':'Открыть')+'</span></button>'+
            '<button class="mr-assignment-open" data-assignment="'+key+'">'+assignmentIcon('open')+'<span>Открыть</span></button>'+
            '<button class="mr-assignment-arrow" data-assignment="'+key+'" aria-label="Открыть работу">→</button>'+
          '</div>'+
        '</article>';
      }).join('');

      list.innerHTML='<div class="mr-assignment-list">'+rows+'</div>';
      list.querySelectorAll('[data-assignment]').forEach(b=>b.onclick=()=>{
        const parts=b.dataset.assignment.split(':');
        openTeacherAssignment(parts[0],parts[1]);
      });
    }

    document.querySelectorAll('[data-af]').forEach(b=>b.onclick=()=>{
      document.querySelectorAll('[data-af]').forEach(x=>x.classList.remove('active'));
      b.classList.add('active');
      draw(b.dataset.af);
    });

    draw('all');
  }

async function saveSnapshot(lesson,title='Итог урока',note=''){
  if(S.boardController?.save) await S.boardController.save();
  toast('Доска уже сохраняется автоматически во время урока');
}
async function deleteCompletedLessonHistory(id,{ask=true}={}){
  const lesson=S.lessons.find(x=>x.id===id&&x.status==='completed');if(!lesson)return;
  if(ask&&!confirm(`Удалить занятие «${lesson.topics?.title||'Без темы'}» из истории?\n\nБудут удалены запись завершённого урока и сохранённые версии его доски. Это действие нельзя отменить.`))return;
  const lr=await sb.from('lessons').delete().eq('id',id);if(lr.error)throw lr.error;
}
async function clearCompletedLessonHistory(){
  const ids=S.lessons.filter(x=>x.status==='completed').map(x=>x.id);if(!ids.length)return toast('История уже пустая');
  if(!confirm(`Очистить всю историю занятий (${ids.length})?\n\nЗавершённые уроки и их сохранённые версии доски будут удалены без возможности восстановления.`))return;
  try{const lr=await sb.from('lessons').delete().in('id',ids);if(lr.error)throw lr.error;await loadTeacher();renderHistory();toast('История занятий очищена')}catch(e){fail(e)}
}
function renderHistory(){
  if(window.MathroomHistoryV3?.render)return window.MathroomHistoryV3.render({shell,bindShell,deleteCompletedLessonHistory,clearCompletedLessonHistory,loadTeacher});
  const all=S.lessons.filter(x=>x.status==='completed').sort((a,b)=>String(b.completed_at||b.created_at).localeCompare(String(a.completed_at||a.created_at)));
  const top=all.length?`<div class="history-tools card"><div><span class="koto-eyebrow">АРХИВ</span><h2>История занятий</h2><p class="muted">${all.length} завершён${all.length===1?'ное занятие':all.length<5?'ных занятия':'ных занятий'} · поиск по ученику, теме и заметкам.</p></div><button class="btn danger" id="clearLessonHistory">Очистить историю</button></div><div class="history-search-wrap"><input class="search" id="lessonHistorySearch" placeholder="Поиск: ученик, тема, итог, домашняя работа…"></div>`:'';
  const rows=all.length?all.map(l=>{const q=[l.students?.name,l.topics?.title,l.public_summary,l.homework_plan,l.private_notes,dateLong(l.completed_at||l.started_at)].filter(Boolean).join(' ').toLowerCase();return `<div class="row history-row" data-history-search="${esc(q)}"><div><div class="actions"><span class="pill koto-pill">Завершено</span><span class="small muted">${dateLong(l.completed_at||l.started_at)}</span></div><h3>${esc(l.students?.name||'')} · ${esc(l.topics?.title||'')}</h3>${l.public_summary?`<p>${esc(l.public_summary.slice(0,150))}</p>`:''}</div><div class="actions"><button class="btn sm" data-history="${l.id}">Открыть</button><button class="btn sm danger" data-history-delete="${l.id}" title="Удалить занятие из истории">Удалить</button></div></div>`}).join(''):'<div class="empty">История чистая. Завершённые занятия появятся здесь.</div>';
  app.innerHTML=shell(`${top}<div class="list history-list" id="lessonHistoryList">${rows}</div><div class="empty hidden" id="historySearchEmpty">Ничего не найдено.</div>`,'История уроков','Итоги, заметки и сохранённые версии доски');bindShell();
  document.querySelectorAll('[data-history]').forEach(b=>b.onclick=()=>openHistoryLesson(b.dataset.history));document.querySelectorAll('[data-history-delete]').forEach(b=>b.onclick=async()=>{try{await deleteCompletedLessonHistory(b.dataset.historyDelete);await loadTeacher();renderHistory();toast('Занятие удалено из истории')}catch(e){fail(e)}});document.getElementById('clearLessonHistory')?.addEventListener('click',clearCompletedLessonHistory);
  const search=document.getElementById('lessonHistorySearch');if(search)search.oninput=()=>{const q=search.value.trim().toLowerCase();let visible=0;document.querySelectorAll('[data-history-search]').forEach(r=>{const ok=!q||r.dataset.historySearch.includes(q);r.classList.toggle('hidden',!ok);if(ok)visible++});document.getElementById('historySearchEmpty')?.classList.toggle('hidden',visible>0)};
}
async function openHistoryLesson(id){
  if(window.MathroomHistoryV3?.open)return window.MathroomHistoryV3.open(id,{deleteCompletedLessonHistory,renderHistory,loadTeacher,mountSnapshot});
  const l=S.lessons.find(x=>x.id===id),versions=S.versions.filter(x=>x.lesson_id===id);if(!l)return toast('Урок уже удалён');const m=modal(`<div class="mr-card-head"><div><span class="koto-eyebrow">ЗАВЕРШЁННЫЙ УРОК</span><h2>${esc(l.students?.name||'')} · ${esc(l.topics?.title||'')}</h2></div><button class="btn sm danger" id="deleteHistoryLesson">Удалить из истории</button></div><div class="grid cols2"><div class="notice"><b>Итоги ученику</b><div class="prewrap">${nl(l.public_summary||'—')}</div></div><div class="notice"><b>К следующему уроку</b><div class="prewrap">${nl(l.homework_plan||'—')}</div></div></div><div class="notice"><b>Приватные заметки</b><div class="prewrap">${nl(l.private_notes||'—')}</div></div><h3>Версии доски</h3><div class="list">${versions.length?versions.map(v=>`<div class="row"><div><b>${esc(v.title)}</b><div class="small muted">${dateLong(v.created_at)}${v.note?' · '+esc(v.note):''}</div></div><button class="btn sm" data-version="${v.id}">Открыть</button></div>`).join(''):'<div class="empty">Версий доски нет.</div>'}</div>`,'wide-modal');
  m.querySelectorAll('[data-version]').forEach(b=>b.onclick=()=>{const v=versions.find(x=>x.id===b.dataset.version);m.remove();const x=modal(`<h2>${esc(v.title)}</h2><p class="muted">${esc(v.note||'Сохранённая версия')}</p><div id="snapshotRoot"></div>`,'snapshot-modal');mountSnapshot(x.querySelector('#snapshotRoot'),v.pages||[])});
  m.querySelector('#deleteHistoryLesson')?.addEventListener('click',async()=>{try{await deleteCompletedLessonHistory(id);m.remove();await loadTeacher();renderHistory();toast('Занятие удалено из истории')}catch(e){fail(e)}});
}
window.MathroomOpenHistoryLesson=openHistoryLesson;

async function startLesson(existing=null,topicId=null,studentId=null){
  let l=existing;
  if(!l){const sid=studentId||S.selectedStudent||S.students[0]?.id,tid=topicId||S.topic?.id||S.topics[0]?.id;if(!sid||!tid)return toast('Нужны ученик и тема');const {data,error}=await sb.from('lessons').insert({teacher_id:S.user.id,student_id:sid,topic_id:tid,status:'in_progress',started_at:new Date().toISOString()}).select('*,students(name,grade),topics(title)').single();if(error)return fail(error);l=data;await loadTeacher();}
  else if(l.status!=='in_progress'){const {data,error}=await sb.from('lessons').update({status:'in_progress',started_at:l.started_at||new Date().toISOString()}).eq('id',l.id).select('*,students(name,grade),topics(title)').single();if(error)return fail(error);l=data;await loadTeacher()}
  S.activeLesson=l;S.selectedStudent=l.student_id;S.topic=S.topics.find(x=>x.id===l.topic_id)||S.topic;S.view='lesson';rememberActiveLesson(l.id);renderTeacher();
}
window.MathroomStartLesson=startLesson;

async function ensureLiveState(lesson){
  const {data,error}=await sb.from('lesson_live_state').upsert({lesson_id:lesson.id,teacher_id:S.user.id,student_id:lesson.student_id},{onConflict:'lesson_id'}).select().single();if(error)throw error;return data;
}
function elapsedSeconds(live){let n=live?.timer_elapsed_seconds||0;if(live?.timer_running&&live.timer_started_at)n+=Math.max(0,Math.floor((Date.now()-new Date(live.timer_started_at).getTime())/1000));return n}
function fmtTime(s){s=Math.max(0,Math.floor(s));return `${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`}

async function openGroupParticipants(lesson){
  const students=(S.students||[]).filter(x=>x.active!==false&&x.id!==lesson.student_id).sort((a,b)=>String(a.name||'').localeCompare(String(b.name||''),'ru'));
  const {data:members,error}=await sb.from('lesson_participants').select('student_id').eq('lesson_id',lesson.id);
  if(error){fail(error);toast('Сначала примените миграцию групповых уроков v108');return}
  const selected=new Set((members||[]).map(x=>String(x.student_id)));
  const GROUP_MAX_STUDENTS=7;
  const GROUP_MAX_INVITEES=GROUP_MAX_STUDENTS-1; // primary student is already in lessons.student_id
  const choices=students.map(st=>`<label class="mr-qr-student" style="display:flex;align-items:center;gap:12px">
    <input type="checkbox" data-group-student="${esc(st.id)}" ${selected.has(String(st.id))?'checked':''}>
    <span style="flex:1"><b>${esc(st.name)}</b><small>${esc(String(st.grade))} класс</small></span>
    <button class="btn sm" type="button" data-group-copy="${esc(st.id)}">Ссылка</button>
    </label>`).join('');
  const m=modal(`<div class="mr-qr"><span class="koto-eyebrow">УЧАСТНИКИ УРОКА</span>
    <h2>Групповой урок</h2>
    <p class="small" id="mrGroupCount" role="status" aria-live="polite">Учеников: ${selected.size+1} из ${GROUP_MAX_STUDENTS}</p>
    <p class="muted">Выберите учеников. Каждый подключится по своей личной ссылке, но увидит общую доску этого урока. Индивидуальные домашние задания и личные доски останутся приватными.</p>
    <div class="mr-qr-list" style="max-height:350px;overflow:auto">${choices||'<p class="muted">Добавьте учеников в разделе «Ученики».</p>'}</div>
    <p class="small muted">Групповая видеосвязь работает после настройки LiveKit. Без неё остаётся доступной общая интерактивная доска.</p>
    <div class="actions"><button type="button" class="btn primary" id="mrGroupSave">Сохранить участников</button><button type="button" class="btn" id="mrGroupCancel">Отмена</button></div></div>`,'mr-qr-modal');
  const checkboxes=[...m.querySelectorAll('[data-group-student]')];
  const syncGroupCapacity=()=>{
    const checked=checkboxes.filter(el=>el.checked).length;
    const count=m.querySelector('#mrGroupCount');
    if(count)count.textContent=`Учеников: ${checked+1} из ${GROUP_MAX_STUDENTS} (преподаватель + ученики)`;
    for(const input of checkboxes){
      const full=checked>=GROUP_MAX_INVITEES;
      input.disabled=full&&!input.checked;
      input.title=input.disabled?'В группе может быть не более 7 учеников':'';
    }
  };
  checkboxes.forEach(input=>input.addEventListener('change',syncGroupCapacity));
  syncGroupCapacity();
  m.querySelector('#mrGroupCancel').onclick=()=>m.remove();
  m.querySelectorAll('[data-group-copy]').forEach(b=>b.onclick=async e=>{
    e.preventDefault();e.stopPropagation();
    const st=students.find(x=>x.id===b.dataset.groupCopy);
    if(st){await copyText(studentLink(st));toast('Личная ссылка скопирована')}
  });
  m.querySelector('#mrGroupSave').onclick=async()=>{
    const btn=m.querySelector('#mrGroupSave');btn.disabled=true;
    try{
      const wanted=new Set([...m.querySelectorAll('[data-group-student]:checked')].map(x=>String(x.dataset.groupStudent)));
      if(wanted.size>GROUP_MAX_INVITEES)throw new Error('group_lesson_capacity_exceeded');
      const adding=[...wanted].filter(id=>!selected.has(id));
      const removing=[...selected].filter(id=>!wanted.has(id));
      if(adding.length){const {error}=await sb.from('lesson_participants').insert(adding.map(student_id=>({lesson_id:lesson.id,student_id})));if(error)throw error}
      if(removing.length){
        const {error}=await sb.from('lesson_participants').delete().eq('lesson_id',lesson.id).in('student_id',removing);
        if(error)throw error;
        // The connected media track must be disconnected after revoking the
        // lesson's DB access. Never let a removed pupil stay in the call.
        for(const studentId of removing){
          const result=await sb.functions.invoke('group-video-token',{
            body:{action:'kick',lessonId:lesson.id,studentId}
          });
          if(result.error||result.data?.ok===false){
            console.warn('[Mathroom group media revoke]',result.error||result.data);
            toast('Ученик удалён из урока, но отключение из видеозвонка не подтверждено');
          }
        }
      }
      // A permanent group lesson remains a group even when only one pupil remains.
      const isGroup=!!lesson.group_id||wanted.size>0;
      if(!!lesson.is_group!==isGroup){
        const {data,error}=await sb.from('lessons').update({is_group:isGroup}).eq('id',lesson.id).select('*,students(name,grade),topics(title)').single();
        if(error)throw error;
        S.activeLesson=data;
        const i=(S.lessons||[]).findIndex(x=>x.id===lesson.id);if(i>=0)S.lessons[i]=data;
      }
      m.remove();toast(isGroup?'Участники сохранены · отправьте им личные ссылки':'Групповой режим выключен');
      await renderLesson();
    }catch(e){
      if(String(e?.message||'').includes('group_lesson_capacity_exceeded'))toast('На уроке может быть не более 7 учеников');
      else fail(e);
      btn.disabled=false;
    }
  };
}
async function renderLesson(){
  const lesson=S.activeLesson||S.lessons.find(x=>x.status==='in_progress'&&x.student_id===S.selectedStudent&&(S.topic?.id?x.topic_id===S.topic.id:true));if(!lesson){forgetActiveLesson();S.view='dashboard';return renderTeacher()}
  S.activeLesson=lesson;
  rememberActiveLesson(lesson.id);
  const st=S.students.find(x=>x.id===lesson.student_id);
  if(!st){S.view='dashboard';return renderTeacher()}
  const lessonAudience=lesson.is_group?(S.groups||[]).find(g=>g.id===lesson.group_id)?.name||`Группа · ${st.name}`:st.name;
  const realTopic=S.topics.find(x=>x.id===lesson.topic_id)||null;
  const t=realTopic||{id:null,grade:st.grade||'',section:'',title:'Без темы',theory:''};
  const [{data:queue,error:qErr},live]=await Promise.all([sb.from('lesson_queue_items').select('*').eq('lesson_id',lesson.id).order('position'),ensureLiveState(lesson)]);if(qErr)return fail(qErr);
  const items=realTopic?S.exercises.filter(x=>x.topic_id===realTopic.id):[],tasks=items.filter(x=>x.kind==='task'),examples=items.filter(x=>x.kind==='example'),lessonSources=realTopic?textbookLinksForTopic(realTopic.id):[];let liveState=live,current=(queue||[]).find(x=>x.id===liveState.current_queue_item_id)||null;
  const lessonSourcesHtml=lessonSources.length?`<h3>Учебник</h3>${lessonSources.map(x=>`<div class="item-box mr-lesson-textbook"><div><b>${esc(x.textbook.title)}</b><div class="small muted">${x.page_from?`стр. ${x.page_from}${x.page_to&&x.page_to!==x.page_from?`–${x.page_to}`:''}`:'страницы не указаны'}${x.note?` · ${esc(x.note)}`:''}</div></div><div class="actions"><button class="btn sm" data-lesson-source-open="${x.id}">Открыть PDF</button><button class="btn sm primary" data-lesson-source-board="${x.id}">На доску</button></div></div>`).join('')}`:'';
  const queueHtml=(queue||[]).length?(queue||[]).map((x,i)=>`<div class="lesson-queue-row ${current?.id===x.id?'current':''} status-${x.status}"><button class="queue-select" data-current="${x.id}"><span class="queue-status">${x.status==='solved'?'✓':x.status==='hard'?'!':x.status==='later'?'↩':'○'}</span><span><b>${i+1}. ${esc(x.title||'Задача')}</b><small>${esc(x.prompt)}</small></span></button><button class="icon-btn" data-remove-queue="${x.id}">×</button></div>`).join(''):'<div class="small muted">Очередь пока пустая.</div>';
  app.innerHTML=shell(`<div class="actions" style="margin-bottom:12px"><button class="btn" id="leaveLesson">← Кабинет</button><button class="btn" id="copyLessonLink">Ссылка ученика</button><button class="btn" id="mrGroupParticipants">Участники ${lesson.is_group?"· группа":""}</button><button class="btn primary" id="completeLesson">Завершить урок</button></div><div class="lesson-live-card" id="lessonControl"><div class="lesson-live-top"><div class="lesson-timer-block"><span class="muted">Время урока</span><span class="lesson-timer" id="lessonTimer">${fmtTime(elapsedSeconds(liveState))}</span></div><div class="actions"><button class="btn sm" id="timerToggle">${liveState.timer_running?'Пауза':'Начать урок'}</button><button class="btn sm" id="timerReset">Сброс</button><button class="btn sm ${liveState.focus_enabled?'active':''}" id="focusToggle">Фокус ученика: ${liveState.focus_enabled?'вкл':'выкл'}</button></div></div><div class="lesson-current-task"><div class="lesson-task-kicker">Текущая задача</div>${current?`<h3>${esc(current.title)}</h3>${taskConditionHtml(current.prompt,current.builder_meta,{textClass:"lesson-task-prompt"})}<div class="small muted lesson-answer">Ответ: ${esc(current.correct_answer||'—')}</div>`:'<div class="muted">Выбери задачу из очереди.</div>'}</div>${current?`<div class="lesson-task-status-actions"><button class="btn sm ${current.status==='solved'?'active':''}" data-status="solved">✓ Решено</button><button class="btn sm ${current.status==='hard'?'warn':''}" data-status="hard">⚠ Сложно</button><button class="btn sm ${current.status==='later'?'active':''}" data-status="later">↩ Вернуться позже</button><button class="btn sm" id="currentToBoard">На доску</button><button class="btn sm" id="currentToHomework">→ В домашнюю</button>${current.homework_added?'<span class="small homework-added">✓ Уже в домашней</span>':''}</div>`:''}<details class="lesson-queue" open><summary><b>Очередь на сегодня</b><span class="pill">${(queue||[]).length}</span></summary><div class="lesson-queue-list">${queueHtml}</div></details></div><div class="lesson-cloud-layout" style="margin-top:12px"><div class="lesson-cloud-material">${realTopic?`<div class="card"><span class="pill">${t.grade} класс · ${esc(t.section)}</span><h2>${esc(t.title)}</h2>${theoryHtml(t.theory)}<button class="btn sm" id="theoryBoard">Теорию на доску</button></div>`:`<div class="card"><span class="pill">${st.grade||'—'} класс</span><h2>Без темы</h2><div class="notice"><b>Тема для этого занятия не назначена.</b><br>Урок всё равно доступен: видео, доска, таймер и очередь задач работают. Тему можно назначить позже в расписании.</div></div>`}${lessonSourcesHtml}<h3>Примеры</h3>${examples.map(x=>{const view=previewTemplateExercise(x),templated=isTemplateExercise(x);return `<div class="item-box"><div class="actions" style="justify-content:space-between"><b>${esc(x.title||'Пример')}</b>${templated?'<span class="pill mr-template-pill">↻ генератор</span>':''}</div><div class="prewrap">${nl(view.content)}</div><button class="btn sm" data-to-board="${x.id}">На доску</button></div>`}).join('')||'<div class="muted">Нет примеров</div>'}<h3>Задачи</h3>${tasks.map(x=>{const view=previewTemplateExercise(x),templated=isTemplateExercise(x);return `<div class="item-box"><div class="actions" style="justify-content:space-between"><b>${esc(x.title||'Задача')}</b><div class="actions"><span class="pill">${diffLabel(x.difficulty)}</span>${templated?'<span class="pill mr-template-pill">↻ генератор</span>':''}</div></div><div class="prewrap">${nl(view.content)}</div><div class="actions"><button class="btn sm" data-queue-task="${x.id}">+ В очередь</button>${templated?`<button class="btn sm mr-template-variant" data-queue-variant="${x.id}">↻ Ещё вариант</button>`:''}<button class="btn sm" data-focus-task="${x.id}">В фокус</button><button class="btn sm" data-to-board="${x.id}">На доску</button></div></div>`}).join('')||'<div class="muted">Нет задач</div>'}</div><div><div id="lessonBoard"></div></div></div>`,'Урок',`${lessonAudience} · ${t.title}`);bindShell();hydrateTaskMedia(app);
  if(lesson.is_group){const notice=document.createElement('p');notice.className='notice';notice.textContent='Групповой урок: общая доска и до 7 учеников. Видеосвязь через LiveKit доступна после подключения сервера.';document.getElementById('lessonControl')?.prepend(notice)}
  let ctrl=await mountBoard(document.getElementById('lessonBoard'),st.id,true,{lessonId:lesson.id,studentName:st.name});S.boardController=ctrl;
  const updateLive=async patch=>{const {data,error}=await sb.from('lesson_live_state').update({...patch,updated_at:new Date().toISOString()}).eq('lesson_id',lesson.id).select().single();if(error)return fail(error);liveState=data;};
  const setCurrent=async q=>{await updateLive({current_queue_item_id:q?.id||null,current_title:q?.title||'',current_prompt:q?.prompt||'',current_position:q?.position||0,current_builder_meta:q?.builder_meta&&typeof q.builder_meta==='object'?q.builder_meta:{}});renderLesson()};
  const addQueue=async(exercise,makeCurrent=false,forceVariant=false)=>{
    if(!exercise)return;
    const templated=isTemplateExercise(exercise);
    const existing=forceVariant&&templated?null:(queue||[]).find(x=>x.exercise_id===exercise.id);
    let q=existing;
    if(!q){
      const inst=templated&&!forceVariant?previewTemplateExercise(exercise):instantiateExercise(exercise);
      const sameCount=(queue||[]).filter(x=>x.exercise_id===exercise.id).length;
      const title=(exercise.title||'Задача')+(templated&&sameCount>0?' · вариант '+(sameCount+1):'');
      const {data,error}=await sb.from('lesson_queue_items').insert({
        teacher_id:S.user.id,lesson_id:lesson.id,exercise_id:exercise.id,title,
        prompt:inst.content,correct_answer:inst.answer,difficulty:exercise.difficulty,
        category:exercise.category||'',tags:exercise.tags||[],builder_meta:inst.builder_meta,
        position:(queue||[]).length
      }).select().single();
      if(error)return fail(error);
      q=data;
    }else if(forceVariant&&!templated){
      return toast('У этой задачи нет генератора вариантов');
    }
    if(makeCurrent)await setCurrent(q);
    else{toast(forceVariant&&templated?'Новый вариант добавлен в очередь':'Добавлено в очередь');renderLesson()}
  };
  document.getElementById('leaveLesson').onclick=()=>{forgetActiveLesson();S.activeLesson=null;S.view='dashboard';renderTeacher()};document.getElementById('copyLessonLink').onclick=()=>quickRoomInviteModal(st);document.getElementById('mrGroupParticipants').onclick=()=>openGroupParticipants(lesson);const theoryBoardBtn=document.getElementById('theoryBoard');if(theoryBoardBtn&&realTopic)theoryBoardBtn.onclick=()=>sendTheoryToBoard(ctrl,realTopic);
  document.querySelectorAll('[data-lesson-source-open]').forEach(b=>b.onclick=()=>{const link=lessonSources.find(x=>String(x.id)===String(b.dataset.lessonSourceOpen));if(link?.textbook)openTextbook(link.textbook,Number(link.page_from)||0)});
  document.querySelectorAll('[data-lesson-source-board]').forEach(b=>b.onclick=()=>{const link=lessonSources.find(x=>String(x.id)===String(b.dataset.lessonSourceBoard));if(link)textbookPagesToBoardModal(link,{controller:ctrl})});
  document.querySelectorAll('[data-to-board]').forEach(b=>b.onclick=()=>{const x=S.exercises.find(z=>z.id===b.dataset.toBoard);if(!x)return;const inst=isTemplateExercise(x)?previewTemplateExercise(x):instantiateExercise(x);ctrl.addText(`${x.title||'Задача'}\n${inst.content}`,{fontSize:25});sb.from('exercises').update({use_count:(x.use_count||0)+1,last_used_at:new Date().toISOString()}).eq('id',x.id).then(()=>{})});
  document.querySelectorAll('[data-queue-task]').forEach(b=>b.onclick=()=>addQueue(S.exercises.find(x=>x.id===b.dataset.queueTask),false));
  document.querySelectorAll('[data-queue-variant]').forEach(b=>b.onclick=()=>addQueue(S.exercises.find(x=>x.id===b.dataset.queueVariant),false,true));
  document.querySelectorAll('[data-focus-task]').forEach(b=>b.onclick=()=>addQueue(S.exercises.find(x=>x.id===b.dataset.focusTask),true));
  document.querySelectorAll('[data-current]').forEach(b=>b.onclick=()=>setCurrent((queue||[]).find(x=>x.id===b.dataset.current)));document.querySelectorAll('[data-remove-queue]').forEach(b=>b.onclick=async()=>{await sb.from('lesson_queue_items').delete().eq('id',b.dataset.removeQueue);if(liveState.current_queue_item_id===b.dataset.removeQueue)await updateLive({current_queue_item_id:null,current_title:'',current_prompt:'',current_builder_meta:{}});renderLesson()});
  document.querySelectorAll('[data-status]').forEach(b=>b.onclick=async()=>{if(!current)return;await sb.from('lesson_queue_items').update({status:b.dataset.status}).eq('id',current.id);renderLesson()});
  if(current){document.getElementById('currentToBoard').onclick=()=>ctrl.addText(`${current.title}\n${current.prompt}`,{fontSize:25});document.getElementById('currentToHomework').onclick=async()=>{if(!realTopic)return toast('Сначала назначь тему урока, чтобы добавить задачу в домашнюю');let hw=S.homeworks.find(x=>x.lesson_id===lesson.id&&x.status==='assigned');if(!hw){const {data,error}=await sb.from('homeworks').insert({teacher_id:S.user.id,student_id:st.id,topic_id:realTopic.id,lesson_id:lesson.id,title:`Домашняя после урока · ${realTopic.title}`}).select().single();if(error)return fail(error);hw=data}const {data:dup}=await sb.from('homework_items').select('id').eq('homework_id',hw.id).eq('source_queue_item_id',current.id).maybeSingle();if(!dup){const {error}=await sb.from('homework_items').insert({homework_id:hw.id,prompt:current.prompt,correct_answer:current.correct_answer,position:999,source_exercise_id:current.exercise_id,source_queue_item_id:current.id,difficulty:current.difficulty,category:current.category,tags:current.tags||[],builder_meta:current.builder_meta&&typeof current.builder_meta==='object'?current.builder_meta:{}});if(error)return fail(error)}await sb.from('lesson_queue_items').update({homework_added:true}).eq('id',current.id);await loadTeacher();renderLesson();toast('Добавлено в домашнюю')}}
  document.getElementById('focusToggle').onclick=async()=>{const next=!liveState.focus_enabled;await updateLive({focus_enabled:next});const b=document.getElementById('focusToggle');if(b){b.textContent=`Фокус ученика: ${next?'вкл':'выкл'}`;b.classList.toggle('active',next)}toast(next?'Фокус включён только у ученика':'Фокус ученика выключен')};document.getElementById('timerToggle').onclick=async()=>{const b=document.getElementById('timerToggle');if(liveState.timer_running){const e=elapsedSeconds(liveState);await updateLive({timer_running:false,timer_started_at:null,timer_elapsed_seconds:e});if(b)b.textContent='Начать урок'}else{await updateLive({timer_running:true,timer_started_at:new Date().toISOString()});if(b)b.textContent='Пауза'}};document.getElementById('timerReset').onclick=async()=>{await updateLive({timer_running:false,timer_started_at:null,timer_elapsed_seconds:0});const b=document.getElementById('timerToggle');if(b)b.textContent='Начать урок';const el=document.getElementById('lessonTimer');if(el)el.textContent='00:00'};
  const autoCloseAt=lesson.started_at?new Date(lesson.started_at).getTime()+3*60*60*1000:0;
  let autoCloseBusy=false,lastAutoCloseCheck=0;
  const interval=setInterval(async()=>{
    const el=document.getElementById('lessonTimer');
    if(el)el.textContent=fmtTime(elapsedSeconds(liveState));
    if(!autoCloseAt||Date.now()<autoCloseAt||autoCloseBusy||Date.now()-lastAutoCloseCheck<5000)return;
    autoCloseBusy=true;lastAutoCloseCheck=Date.now();
    try{
      const {data,error}=await sb.from('lessons').select('status,completed_at').eq('id',lesson.id).maybeSingle();
      if(error)throw error;
      if(data?.status==='completed'){
        try{window.MathroomLessonSuite?.stopPhaseTimer?.()}catch{}
        try{await window.MathroomLiveCall?.stopRecording?.(true)}catch{}
        try{await window.MathroomLiveCall?.end?.()}catch{}
        cleanupAll();
        forgetActiveLesson();
        await loadTeacher();
        S.activeLesson=null;
        S.view='history';
        renderTeacher();
        toast('Урок автоматически завершён через 3 часа после начала');
      }
    }catch(e){
      console.warn('[Mathroom auto finish check]',e);
    }finally{
      autoCloseBusy=false;
    }
  },1000);
  S.liveCleanup=()=>clearInterval(interval);
  document.getElementById('completeLesson').onclick=()=>completeLesson(lesson,queue||[],liveState);
}
function queueStats(queue){
  const counts={solved:0,hard:0,later:0,pending:0,total:queue.length,hw:0},categories={},tags={};
  const add=(map,key,status)=>{if(!key)return;const a=map[key]??={total:0,solved:0,hard:0,later:0,pending:0};a.total++;a[status]=(a[status]||0)+1};
  for(const q of queue){const st=['solved','hard','later'].includes(q.status)?q.status:'pending';counts[st]++;if(q.homework_added)counts.hw++;add(categories,q.category||'Без категории',st);for(const t of q.tags||[])add(tags,t,st)}
  return {counts,categories,tags};
}
function insightText(stats,type='focus'){
  const rows=Object.entries(stats||{}).map(([name,v])=>{const reviewed=(v.solved||0)+(v.hard||0)+(v.later||0);return{name,v,reviewed,confidence:reviewed?Math.round((v.solved||0)*100/reviewed):0,attention:(v.hard||0)+(v.later||0)}}).filter(x=>x.reviewed>0);
  if(type==='strength')return rows.filter(x=>x.v.solved>0).sort((a,b)=>b.confidence-a.confidence||b.v.solved-a.v.solved).slice(0,3).map(x=>x.name).join(', ');
  return rows.filter(x=>x.attention>0).sort((a,b)=>b.attention-a.attention||a.confidence-b.confidence).slice(0,3).map(x=>x.name).join(', ');
}
async function completeLesson(lesson,queue,live){
  const currentTopic=S.topics.find(x=>x.id===lesson.topic_id)||null,nextTopic=currentTopic?nextCurriculumTopic(currentTopic):null;
  const {counts,categories,tags}=queueStats(queue);const seconds=elapsedSeconds(live),mins=Math.round(seconds/60),completion=counts.total?Math.round((counts.solved+counts.hard+counts.later)*100/counts.total):0,solvedPct=counts.total?Math.round(counts.solved*100/counts.total):0;
  const strengths=insightText(categories,'strength'),focus=insightText(categories,'focus')||insightText(tags,'focus');
  const summary=`На уроке разобрали ${counts.total} задач. Уверенно решено: ${counts.solved}. Сложными отмечено: ${counts.hard}. Вернуться позже: ${counts.later}.${strengths?` Лучше всего сегодня получалось: ${strengths}.`:''}`;
  const plan=`${counts.hw?`В домашнюю добавлено ${counts.hw} задач. `:''}${focus?`Повторить: ${focus}. `:''}${counts.later?`Вернуться к ${counts.later} отложенным задачам. `:'Закрепить материал по необходимости. '}${nextTopic?`Следующая тема по программе: ${nextTopic.title}.`:''}`.trim();
  const isCrmTrial=lesson.lesson_type==='trial'||String(lesson.crm_event_key||'').startsWith('crm-trial:');
  const currentAttendance=['present','late','absent'].includes(lesson.attendance_status)?lesson.attendance_status:'';
  let selectedAttendance=currentAttendance;
  const student=S.students.find(x=>String(x.id)===String(lesson.student_id))||{};
  const highlightsText=strengths?`Хорошо получалось: ${strengths}.`:`Уверенно решено ${counts.solved} из ${counts.total} задач.`;
  const focusText=focus?`Повторить: ${focus}.`:counts.later?`Вернуться к ${counts.later} отложенным задачам.`:'Закрепить материал по необходимости.';
  const privateNote=lesson.private_notes||`Очередь: ${counts.total}; решено: ${counts.solved}; сложно: ${counts.hard}; позже: ${counts.later}; таймер: ${mins} мин.`;
  const finishUi=window.MathroomFinishV58;
  if(!finishUi?.render)throw new Error('Интерфейс завершения урока не загрузился');
  const m=modal(finishUi.render({
    lesson,
    student,
    topic:currentTopic,
    counts,
    minutes:mins,
    completion,
    highlights:highlightsText,
    focusText,
    summary,
    plan,
    privateNote,
    isCrmTrial,
    currentAttendance
  }),'mr-finish-v58');
  finishUi.bind?.(m);
  const finishConfirm=m.querySelector('#finishConfirm');
  m.querySelectorAll('[data-finish-attendance]').forEach(choice=>choice.onclick=()=>{
    selectedAttendance=choice.dataset.finishAttendance||'';
    m.querySelectorAll('[data-finish-attendance]').forEach(x=>x.classList.toggle('active',x===choice));
    if(finishConfirm)finishConfirm.disabled=!['present','late','absent'].includes(selectedAttendance);
  });
  m.querySelector('#finishConfirm').onclick=async()=>{
    const btn=m.querySelector('#finishConfirm');
    if(!btn||btn.dataset.busy==='1')return;

    /* Read form values before any async work can rerender/remove the modal. */
    const publicSummary=m.querySelector('#finishSummary')?.value||'';
    const homeworkPlan=m.querySelector('#finishPlan')?.value||'';
    const privateNotes=m.querySelector('#finishPrivate')?.value||'';
    const publicHighlights=m.querySelector('#finishHighlights')?.value||'';
    const publicFocus=m.querySelector('#finishFocus')?.value||'';
    const attendance=selectedAttendance;
    if(!['present','late','absent'].includes(attendance)){
      fail(new Error('Перед завершением урока обязательно отметьте посещаемость ученика'));
      return;
    }

    const originalText=btn.textContent;
    btn.dataset.busy='1';
    btn.disabled=true;
    btn.textContent='Сохраняем доску…';

    const withTimeout=(promise,ms,label)=>Promise.race([
      Promise.resolve(promise),
      new Promise((_,reject)=>setTimeout(()=>reject(new Error(label+' · превышено время ожидания')),ms))
    ]);

    try{
      /* First flush the board, but don't let a stalled realtime save freeze the
         entire Finish button forever. The in-memory pages below are the source
         of truth for the final lesson snapshot. */
      if(S.boardController?.save){
        try{await withTimeout(S.boardController.save(),7000,'Сохранение доски')}catch(e){
          console.warn('[Mathroom finish board flush]',e);
        }
      }

      try{
        await withTimeout(S.boardController?.checkpoint?.('Финал урока'),5000,'Контрольная точка');
      }catch(e){
        console.warn('[Mathroom finish checkpoint]',e);
      }

      btn.textContent='Сохраняем итог…';

      /* Save exactly what is currently visible on the board, even if the
         background board_pages sync is still finishing. */
      let pages=S.boardController?.getPages?.()||null;
      if(!Array.isArray(pages)||!pages.length){
        const {data,error}=await sb.from('board_pages')
          .select('id,title,sort_order,elements')
          .eq('student_id',lesson.student_id)
          .eq('lesson_id',lesson.id)
          .order('sort_order');
        if(error)throw error;
        pages=data||[];
      }

      /* v56 load cleanup: board_pages remain the short-lived working copy.
         We no longer duplicate the entire board into lesson_board_versions. */

      const completedAt=new Date().toISOString();
      const lessonCompletionPatch={
        status:'completed',
        completed_at:completedAt,
        public_summary:publicSummary,
        homework_plan:homeworkPlan,
        private_notes:privateNotes,
        attendance_status:attendance,
        attendance_marked_at:completedAt,
        actual_duration_minutes:attendance==='absent'?0:Math.max(0,mins)
      };
      const {error}=await sb.from('lessons').update(lessonCompletionPatch).eq('id',lesson.id);
      if(error)throw error;

      const report={
        teacher_id:S.user.id,
        lesson_id:lesson.id,
        student_id:lesson.student_id,
        topic_id:lesson.topic_id||null,
        duration_seconds:seconds,
        queue_total:counts.total,
        solved_count:counts.solved,
        hard_count:counts.hard,
        later_count:counts.later,
        pending_count:counts.pending,
        homework_count:counts.hw,
        completion_percent:completion,
        solved_percent:solvedPct,
        category_stats:categories,
        tag_stats:tags,
        public_highlights:publicHighlights,
        public_focus:publicFocus,
        private_summary:privateNotes,
        updated_at:completedAt
      };

      /* Report/live-state are secondary metadata. A failure here must not make
         a successfully saved lesson look like the Finish button did nothing. */
      const {error:reportError}=await sb.from('lesson_reports').upsert(report,{onConflict:'lesson_id'});
      if(reportError)console.warn('[Mathroom finish report]',reportError);

      const {error:liveError}=await sb.from('lesson_live_state').update({
        focus_enabled:false,
        timer_running:false,
        timer_started_at:null,
        timer_elapsed_seconds:seconds
      }).eq('lesson_id',lesson.id);
      if(liveError)console.warn('[Mathroom finish live state]',liveError);

      btn.textContent='Завершаем урок…';

      try{window.MathroomLessonSuite?.stopPhaseTimer?.()}catch{}
      try{await window.MathroomLiveCall?.stopRecording?.(true)}catch{}
      try{
        await window.MathroomLiveCall?.send?.(
          'lesson-ended',
          {lessonId:lesson.id,endedAt:completedAt},
          'student'
        );
      }catch{}
      try{await window.MathroomLiveCall?.end?.()}catch{}

      m.remove();
      forgetActiveLesson();
      await loadTeacher();
      S.activeLesson=null;
      S.view='history';
      renderTeacher();
      toast('Урок завершён · доска и отчёт сохранены');

      window.dispatchEvent(new CustomEvent('mathroom:teacher-lesson-completed',{
        detail:{lessonId:lesson.id,studentId:lesson.student_id,completedAt,attendanceStatus:attendance}
      }));

      if(nextTopic){
        const freshNext=S.topics.find(x=>String(x.id)===String(nextTopic.id))||nextTopic;
        const n=modal(`<span class="pill">Следующая тема по программе</span><h2>${esc(freshNext.title)}</h2><p class="muted">${freshNext.grade} класс · ${esc(topicTrack(freshNext))}</p><p>Можно сразу открыть тему или подставить её в форму следующего урока.</p><div class="actions"><button class="btn" id="finishOpenNext">Открыть тему</button><button class="btn primary" id="finishScheduleNext">Запланировать следующий урок</button></div>`);
        n.querySelector('#finishOpenNext').onclick=()=>{n.remove();S.topic=freshNext;S.topicGradeFilter=Number(freshNext.grade);S.view='topics';renderTeacher()};
        n.querySelector('#finishScheduleNext').onclick=()=>{n.remove();S.schedulePrefill={studentId:lesson.student_id,topicId:freshNext.id};S.view='schedule';renderTeacher()};
      }
    }catch(e){
      console.error('[Mathroom finish lesson]',e);
      btn.dataset.busy='';
      btn.disabled=false;
      btn.textContent='Повторить завершение';
      fail(e);
      setTimeout(()=>{
        if(btn?.isConnected && btn.dataset.busy!=='1')btn.textContent=originalText;
      },2500);
    }
  };
}

async function renderBoardPage(){
  S.view='scratch';
  S.selectedStudent='__scratch__';
  const teacherKey=S.user?.id||S.teacher?.id||'teacher';
  app.innerHTML=shell(`<div id="boardRoot"><div class="card board-loading-card"><div class="muted">Загружаем черновик…</div></div></div>`,'Черновик','Личная рабочая доска преподавателя');
  bindShell();
  const root=document.getElementById('boardRoot');
  try{
    const scratchKey=`mathroom.teacher.scratch.${teacherKey}`;
    const controller=await mountBoard(root,'teacher-scratch',true,{localOnly:true,localKey:scratchKey});
    S.boardController=controller||null;
    if(!controller){
      root.innerHTML=`<div class="card"><h2>Не удалось открыть черновик</h2><p class="muted">Попробуй обновить страницу. Если проблема повторится, перезапусти черновик кнопкой ниже.</p><div class="actions"><button class="btn primary" id="retryBoardMount">Обновить черновик</button></div></div>`;
      root.querySelector('#retryBoardMount')?.addEventListener('click',()=>renderBoardPage());
    }
  }catch(e){
    console.error('[Mathroom scratch board page]',e);
    root.innerHTML=`<div class="card"><h2>Ошибка загрузки черновика</h2><p class="muted">Личный черновик преподавателя не смог загрузиться. Навигация сохранена — можно быстро перезапустить доску.</p><div class="actions"><button class="btn primary" id="retryBoardMount">Перезапустить черновик</button></div></div>`;
    root.querySelector('#retryBoardMount')?.addEventListener('click',()=>renderBoardPage());
  }
}

async function bootStudent(){
  if(!configured)return configScreen();let {data:{session}}=await sb.auth.getSession();if(session&&!session.user.is_anonymous){app.innerHTML=`<div class="center-page"><div class="auth-card"><div class="brand">Mathroom</div><h1>Открой ссылку ученика отдельно</h1><p>В этом браузере уже выполнен вход преподавателя. Открой ссылку ученика в режиме инкогнито или на другом устройстве.</p></div></div>`;return}if(!session){const {data,error}=await sb.auth.signInAnonymously();if(error){app.innerHTML=`<div class="center-page"><div class="auth-card"><h1>Нужно включить Anonymous Sign-Ins</h1><p>${esc(error.message)}</p></div></div>`;return}session=data.session}
  const {data:claimed,error:claimErr}=await sb.rpc('claim_student_access',{p_token:S.access});if(claimErr){app.innerHTML=`<div class="center-page"><div class="auth-card"><div class="brand">Mathroom</div><h1>Ссылка недействительна</h1><p>Попроси преподавателя прислать новую ссылку.</p></div></div>`;return}const {data:student,error}=await sb.from('students').select('id,name,grade').eq('id',claimed.id).single();if(error)return fail(error);S.student=student;renderStudent();
}
async function getStudentData(){
  const [{data:lessons},{data:groupLessons,error:groupLessonsError},{data:homeworks},{data:tests},{data:reports}]=await Promise.all([sb.rpc('get_my_lessons'),sb.rpc('mathroom_my_group_lessons'),sb.from('homeworks').select('id,title,status,score,comment,created_at,submitted_at,due_at,source,attempt_count,last_attempt_at,reviewed_at,revision_requested_at,revision_message,topics(title)').eq('student_id',S.student.id).order('created_at',{ascending:false}),sb.from('tests').select('id,title,status,score,source,created_at,submitted_at,topics(title)').eq('student_id',S.student.id).order('created_at',{ascending:false}),sb.rpc('get_my_lesson_reports')]);
  if(groupLessonsError)console.warn('[Mathroom group lessons] migration unavailable',groupLessonsError.message);
  const lessonRows=Array.isArray(lessons)?lessons:[];
  const merged=new Map(lessonRows.map(x=>[String(x.id),x]));
  for(const g of (Array.isArray(groupLessons)?groupLessons:[])){const id=String(g.id);merged.set(id,{...(merged.get(id)||{}),...g,is_group:true})}
  return {lessons:[...merged.values()],homeworks:homeworks||[],tests:tests||[],reports:Array.isArray(reports)?reports:[],versions:[]};
}
function studentPreLessonGate(lessons){
  const now=Date.now();
  return (lessons||[])
    .filter(x=>x.status==='assigned'&&x.scheduled_at)
    .map(x=>({lesson:x,at:new Date(x.scheduled_at).getTime()}))
    .filter(x=>Number.isFinite(x.at)&&now>=x.at-5*60000&&now<=x.at+Math.max(90,Number(x.lesson.duration_minutes||60)+30)*60000)
    .sort((a,b)=>a.at-b.at)[0]?.lesson||null;
}
async function currentStudentLive(lessons){
  const active=lessons.find(x=>x.status==='in_progress');if(!active)return {active:null,live:null};const {data}=await sb.from('lesson_live_state').select('*').eq('lesson_id',active.id).maybeSingle();return {active,live:data};
}
function taskTimerRemaining(live){
  if(!live?.task_timer_running||!live?.task_timer_end_at)return 0;
  return Math.max(0,Math.ceil((new Date(live.task_timer_end_at).getTime()-Date.now())/1000));
}
function studentLiveCard(active,live){
  if(!active||!live)return '';
  const taskLeft=taskTimerRemaining(live);
  return `<div class="student-live-mount"><div class="lesson-live-card mr-student-lesson-strip"><div class="lesson-live-top"><div><div class="lesson-task-kicker">Идёт урок</div><b>${esc(active.topics?.title||'Урок')}</b></div><div class="mr-student-live-times"><div><span class="small muted">Урок</span><div class="lesson-timer" id="studentTimer">${fmtTime(elapsedSeconds(live))}</div></div><div class="mr-student-task-timer ${live.task_timer_running?'active':''}" id="studentTaskTimerWrap"><span class="small muted">На задачу</span><div class="lesson-timer" id="studentTaskTimer">${live.task_timer_running?fmtTime(taskLeft):'—'}</div></div></div></div></div></div>`;
}
function studentLessonTaskCard(live){
  const title=String(live?.current_title||'').trim();
  const prompt=String(live?.current_prompt||'').trim();
  if(!title&&!prompt)return '<section class="mr-student-current-task empty-task"><span class="lesson-task-kicker">Текущая задача</span><b>Преподаватель скоро выберет задачу</b></section>';
  return `<section class="mr-student-current-task"><div class="mr-student-current-task-head"><div><span class="lesson-task-kicker">Текущая задача</span><h2>${esc(title||'Задача')}</h2></div></div>${taskConditionHtml(prompt,live?.current_builder_meta,{textClass:"mr-student-current-prompt"})}</section>`;
}
function mountStudentLessonTimer(live,active){
  const board=document.querySelector('#studentLessonBoard .board-card');
  const actions=board?.querySelector('.board-head-actions');
  if(!actions||actions.querySelector('#studentTimerDock'))return;
  const taskLeft=taskTimerRemaining(live);
  const dock=document.createElement('div');
  dock.id='studentTimerDock';
  dock.className='mr-student-board-timer';
  dock.title=active?.topics?.title||'Урок';
  dock.innerHTML=`<span class="mr-student-board-timer-label">Урок</span><b id="studentTimer">${fmtTime(elapsedSeconds(live))}</b><span class="mr-student-board-task-timer ${live?.task_timer_running?'active':''}" id="studentTaskTimerWrap"><small>Задача</small><b id="studentTaskTimer">${live?.task_timer_running?fmtTime(taskLeft):'—'}</b></span>`;
  actions.prepend(dock);
}
function studentProgressHtml(d){
  const reports=d.reports||[],recent=reports.slice(0,8),vals=recent.map(r=>Number(r.solved_percent||0));
  const mean=a=>a.length?Math.round(a.reduce((x,y)=>x+y,0)/a.length):null,last3=mean(vals.slice(0,3)),prev3=mean(vals.slice(3,6)),delta=last3!=null&&prev3!=null?last3-prev3:null;
  const focus={},strength={};
  for(const r of reports.slice(0,12))for(const [name,v] of Object.entries(r.category_stats||{})){const hard=Number(v.hard||0)+Number(v.later||0),solved=Number(v.solved||0);focus[name]=(focus[name]||0)+hard;strength[name]=(strength[name]||0)+solved}
  const topFocus=Object.entries(focus).filter(([,v])=>v>0).sort((a,b)=>b[1]-a[1]).slice(0,4),topStrength=Object.entries(strength).filter(([,v])=>v>0).sort((a,b)=>b[1]-a[1]).slice(0,4);
  const lessonName=id=>d.lessons.find(l=>l.id===id)?.topics?.title||'Урок';
  return `<div class="grid cols4 profile-metrics"><div class="card"><div class="muted">Уроков с отчётом</div><div class="metric">${reports.length}</div></div><div class="card"><div class="muted">Последние 3 урока</div><div class="metric">${last3==null?'—':last3+'%'}</div><div class="small ${delta>0?'good':delta<0?'warn':''}">${delta==null?'Нужно больше уроков':`${delta>0?'↑':delta<0?'↓':'→'} ${delta>0?'+':''}${delta} п.п.`}</div></div><div class="card"><div class="muted">Домашние</div><div class="metric">${avg(d.homeworks.map(x=>x.score))??'—'}${avg(d.homeworks.map(x=>x.score))!=null?'%':''}</div></div><div class="card"><div class="muted">Тесты</div><div class="metric">${avg(d.tests.map(x=>x.score))??'—'}${avg(d.tests.map(x=>x.score))!=null?'%':''}</div></div></div><div class="grid cols2" style="margin-top:16px"><div class="card"><h2>Что получается лучше</h2>${topStrength.length?`<div class="mr-tag-cloud">${topStrength.map(([n,v])=>`<span class="pill good">${esc(n)} · ${v}</span>`).join('')}</div>`:'<div class="empty">Пока недостаточно данных.</div>'}<div class="mr-student-insights">${reports.filter(r=>r.public_highlights).slice(0,3).map(r=>`<div class="notice"><b>${esc(lessonName(r.lesson_id))}</b><br>${nl(r.public_highlights)}</div>`).join('')}</div></div><div class="card"><h2>Что повторить</h2>${topFocus.length?`<div class="mr-tag-cloud">${topFocus.map(([n,v])=>`<span class="pill warn">${esc(n)} · ${v}</span>`).join('')}</div>`:'<div class="empty">Сложные места пока не отмечены.</div>'}<div class="mr-student-insights">${reports.filter(r=>r.public_focus).slice(0,3).map(r=>`<div class="notice"><b>${esc(lessonName(r.lesson_id))}</b><br>${nl(r.public_focus)}</div>`).join('')}</div></div></div><div class="card" style="margin-top:16px"><div class="mr-card-head"><h2>Динамика</h2><span class="pill">последние ${recent.length}</span></div>${recent.length?`<div class="mr-trend-chart student">${[...recent].reverse().map(r=>{const p=Math.max(0,Math.min(100,Number(r.solved_percent||0)));return `<div class="mr-trend-col" title="${esc(lessonName(r.lesson_id))} · ${p}%"><span>${p}%</span><div class="mr-trend-track"><i style="height:${Math.max(4,p)}%"></i></div><small>${new Date(r.created_at).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit'})}</small></div>`}).join('')}</div>`:'<div class="empty">После следующих уроков здесь появится график прогресса.</div>'}</div>`;
}
function studentMobileNavIcon(name){
  const icons={
    home:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11.2 12 4l8 7.2"/><path d="M6.5 10.3V20h11v-9.7"/><path d="M9.5 20v-5.5h5V20"/></svg>',
    tasks:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="4" width="14" height="16" rx="2"/><path d="m8 10 1.6 1.6L12.5 8.7M8 15h8"/></svg>',
    board:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="13" rx="2"/><path d="M8 21h8M12 17.5V21"/><path d="m8 13 2.1-2.1 1.8 1.8L16 8.6"/></svg>',
    more:'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/></svg>',
    progress:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19V9M12 19V5M19 19v-7"/></svg>',
    lessons:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/></svg>'
  };
  return icons[name]||icons.more;
}
function studentMobileAssignmentsHtml(d){
  const all=[...d.homeworks.map(x=>({...x,kind:'homework'})),...d.tests.map(x=>({...x,kind:'test'}))].sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)));
  const open=all.filter(x=>x.status==='assigned'),done=all.filter(x=>x.status!=='assigned');
  const card=x=>{
    const revision=x.kind==='homework'&&x.status==='assigned'&&x.revision_requested_at;
    const overdue=x.kind==='homework'&&x.due_at&&x.status==='assigned'&&!revision&&new Date(x.due_at).getTime()<Date.now();
    const meta=[x.topics?.title||'',x.kind==='homework'&&x.due_at?`до ${new Date(x.due_at).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit'})}`:'',x.score!=null?`${x.score}%`:''].filter(Boolean).join(' · ');
    return `<article class="mr-mobile-assignment ${revision?'revision':''} ${overdue?'overdue':''}">
      <div class="mr-mobile-assignment-main"><span class="mr-mobile-kicker">${x.kind==='homework'?'Домашняя работа':'Тест'}${revision?' · доработка':overdue?' · просрочено':''}</span><h3>${esc(x.title)}</h3><p>${esc(meta||statusLabel(x.status))}</p></div>
      <button class="btn ${x.status==='assigned'?'primary':''}" data-student-assignment="${x.kind}:${x.id}">${x.status==='assigned'?(revision?'Исправить':'Открыть'):'Посмотреть'}</button>
    </article>`;
  };
  return `<section class="mr-mobile-page-head"><div><span class="mr-mobile-kicker">Мои задания</span><h1>Задания</h1></div><span class="mr-mobile-count">${open.length}</span></section>
    <section class="mr-mobile-section"><div class="mr-mobile-section-title"><h2>Нужно сделать</h2><span>${open.length}</span></div><div class="mr-mobile-list">${open.length?open.map(card).join(''):'<div class="mr-mobile-empty">Сейчас активных заданий нет.</div>'}</div></section>
    ${done.length?`<section class="mr-mobile-section"><div class="mr-mobile-section-title"><h2>Готово</h2><span>${done.length}</span></div><div class="mr-mobile-list compact">${done.slice(0,8).map(card).join('')}</div></section>`:''}`;
}
function studentLessonRecordingUrl(l){
  const raw=String(l?.recording_url||l?.video_url||l?.recordingUrl||'').trim();
  return /^https?:\/\//i.test(raw)?raw:'';
}
function openStudentLessonBoardArchive(version){
  if(!version)return;
  const m=modal(`<div class="mr-card-head"><div><span class="koto-eyebrow">ДОСКА УРОКА</span><h2>${esc(version.title||'Доска урока')}</h2><p class="muted">${esc(version.note||'Сохранено преподавателем после занятия')}</p></div></div><div id="studentLessonSnapshot"></div>`,'snapshot-modal');
  mountSnapshot(m.querySelector('#studentLessonSnapshot'),version.pages||[]);
}
function studentMobileLessonsHtml(d){
  const lessons=[...d.lessons].filter(x=>x.status==='completed').sort((a,b)=>String(b.completed_at||b.scheduled_at||'').localeCompare(String(a.completed_at||a.scheduled_at||'')));
  const versions=d.versions||[];
  return `<section class="mr-mobile-page-head"><div><span class="mr-mobile-kicker">Архив занятий</span><h1>Уроки</h1></div><span class="mr-mobile-count">${lessons.length}</span></section>
    <p class="mr-mobile-page-intro">Здесь остаются материалы после занятия: запись урока, сохранённая доска и короткий итог преподавателя.</p>
    <div class="mr-mobile-list">${lessons.length?lessons.map(l=>{
      const r=(d.reports||[]).find(x=>x.lesson_id===l.id);
      const boardVersions=versions.filter(v=>v.lesson_id===l.id);
      const board=boardVersions[0]||null;
      const recording=studentLessonRecordingUrl(l);
      return `<article class="mr-mobile-lesson-card archive">
        <div class="mr-mobile-lesson-main"><span class="mr-mobile-kicker">${esc(dateLong(l.completed_at||l.scheduled_at))}</span><h3>${esc(l.topics?.title||'Урок')}</h3><p>${l.duration_minutes||60} мин · занятие завершено</p></div>
        ${r?`<div class="mr-mobile-lesson-score"><b>${Math.round(Number(r.solved_percent||0))}%</b><span>уверенно</span></div>`:''}
        <div class="mr-mobile-lesson-assets">
          ${recording?`<button class="mr-mobile-lesson-asset video ready" data-lesson-recording="${esc(recording)}"><span>▶</span><div><b>Видеозапись</b><small>Посмотреть урок</small></div><i>›</i></button>`:`<div class="mr-mobile-lesson-asset video disabled"><span>▶</span><div><b>Видеозапись</b><small>Ещё не загружена</small></div></div>`}
          ${board?`<button class="mr-mobile-lesson-asset board ready" data-lesson-board-version="${board.id}"><span>⌁</span><div><b>Доска урока</b><small>${boardVersions.length>1?`${boardVersions.length} версии`:'Открыть сохранённую доску'}</small></div><i>›</i></button>`:`<div class="mr-mobile-lesson-asset board disabled"><span>⌁</span><div><b>Доска урока</b><small>Версия не сохранена</small></div></div>`}
        </div>
        ${r?.public_highlights?`<div class="mr-mobile-lesson-note"><b>Получилось</b><p>${nl(r.public_highlights)}</p></div>`:''}
        ${r?.public_focus?`<div class="mr-mobile-lesson-note warn"><b>Повторить</b><p>${nl(r.public_focus)}</p></div>`:''}
      </article>`;
    }).join(''):'<div class="mr-mobile-empty">После первого завершённого урока здесь появятся его материалы.</div>'}</div>`;
}
function studentMobileMoreHtml(){
  return `<section class="mr-mobile-page-head"><div><span class="mr-mobile-kicker">Кабинет</span><h1>Ещё</h1></div></section>
    <section class="mr-mobile-profile-card"><div class="mr-mobile-avatar">${esc(String(S.student.name||'?').trim().charAt(0).toUpperCase())}</div><div><b>${esc(S.student.name)}</b><span>${esc(String(S.student.grade))} класс</span></div></section>
    <div class="mr-mobile-menu-list">
      <button data-mobile-tab="progress"><span class="mr-mobile-menu-icon">${studentMobileNavIcon('progress')}</span><span><b>Прогресс</b><small>результаты, сильные темы и что повторить</small></span><i>›</i></button>
    </div>`;
}
function studentMobileBottomNav(activeTab){
  const moreActive=['more','progress'].includes(activeTab);
  return `<nav class="mr-mobile-student-nav" aria-label="Навигация кабинета">
    <button data-mobile-tab="today" class="${activeTab==='today'?'active':''}">${studentMobileNavIcon('home')}<span>Главная</span></button>
    <button data-mobile-tab="tasks" class="${activeTab==='tasks'?'active':''}">${studentMobileNavIcon('tasks')}<span>Задания</span></button>
    <button data-mobile-tab="lessons" class="${activeTab==='lessons'?'active':''}">${studentMobileNavIcon('lessons')}<span>Уроки</span></button>
    <button data-mobile-tab="more" class="${moreActive?'active':''}">${studentMobileNavIcon('more')}<span>Ещё</span></button>
  </nav>`;
}

function studentDeskIcon(name){
  const icons={
    spark:'<path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><path d="M7.1 7.1l2.1 2.1M14.8 14.8l2.1 2.1M16.9 7.1l-2.1 2.1M9.2 14.8l-2.1 2.1"/><circle cx="12" cy="12" r="3"/>',
    ruler:'<path d="M4 18.5 16.5 6 20 9.5 7.5 22H4z"/><path d="m12 10 2 2M9 13l2 2M6 16l2 2"/>',
    clipboard:'<path d="M9 5h6"/><rect x="5" y="4" width="14" height="17" rx="3"/><path d="M9 3h6v4H9zM8.5 12h7M8.5 16h5"/>',
    calendar:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4M17 3v4M3 10h18M8 14h2M14 14h2M8 18h2"/>',
    book:'<path d="M4 5.5A3.5 3.5 0 0 1 7.5 2H11v18H7.5A3.5 3.5 0 0 0 4 23zM20 5.5A3.5 3.5 0 0 0 16.5 2H13v18h3.5A3.5 3.5 0 0 1 20 23z"/>',
    trophy:'<path d="M8 4h8v5a4 4 0 0 1-8 0zM10 15h4M12 13v5M8 21h8"/><path d="M8 6H4v2a4 4 0 0 0 4 4M16 6h4v2a4 4 0 0 1-4 4"/>',
    check:'<path d="m5 12 4 4L19 6"/>',
    arrow:'<path d="M5 12h14M14 7l5 5-5 5"/>'
  };
  return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+(icons[name]||icons.spark)+'</svg>';
}
function studentDeskEmpty(icon,title,text,tab,label){
  return '<div class="mr-desk-empty-state"><div class="mr-desk-empty-icon">'+studentDeskIcon(icon)+'</div><div><b>'+esc(title)+'</b><p>'+esc(text)+'</p></div>'+(tab?'<button class="btn sm" data-desktop-tab="'+tab+'">'+esc(label||'Открыть')+' '+studentDeskIcon('arrow')+'</button>':'')+'</div>';
}
function studentDesktopSidebar(activeTab,d){
  const openAssignments=[...(d?.homeworks||[]),...(d?.tests||[])].filter(x=>x.status==='assigned').length;
  const item=(tab,icon,label,badge='')=>'<button data-desktop-tab="'+tab+'" class="'+(activeTab===tab?'active':'')+'">'+studentMobileNavIcon(icon)+'<span class="mr-desk-nav-label">'+label+'</span>'+(badge?'<span class="mr-desk-nav-badge">'+badge+'</span>':'')+'</button>';
  return '<aside class="mr-student-desktop-sidebar">'+
    '<div class="mr-student-desktop-brand"><span class="brand">Mathroom <i></i><i></i></span><small>Личный кабинет</small></div>'+
    '<nav>'+
      item('today','home','Главная')+
      item('tasks','tasks','Задания',openAssignments?String(Math.min(openAssignments,99)):'')+
      item('lessons','lessons','Уроки')+
      item('progress','progress','Прогресс')+
      item('more','more','Ещё')+
    '</nav>'+
    '<div class="mr-desk-sidebar-tip"><span>'+studentDeskIcon('spark')+'</span><div><b>Маленькими шагами</b><small>Регулярность важнее скорости.</small></div></div>'+
    '<div class="mr-student-desktop-profile">'+
      '<div class="mr-student-desktop-avatar">'+esc(String(S.student.name||'?').trim().charAt(0).toUpperCase())+'</div>'+
      '<div><b>'+esc(S.student.name)+'</b><span>'+esc(String(S.student.grade))+' класс</span></div>'+
    '</div>'+
  '</aside>';
}
function studentDesktopProgressSummary(d){
  const reports=(d.reports||[]).slice(0,6);
  const avgRecent=reports.length?Math.round(reports.reduce((s,r)=>s+Number(r.solved_percent||0),0)/reports.length):null;
  const hws=d.homeworks.filter(x=>x.score!=null),tests=d.tests.filter(x=>x.score!=null);
  return {overall:avgRecent,homework:avg(hws.map(x=>x.score)),tests:avg(tests.map(x=>x.score)),lessons:reports.length};
}
function studentDesktopHomeHtml(d){
  const now=Date.now();
  const next=d.lessons.filter(x=>x.status==='assigned'&&x.scheduled_at&&new Date(x.scheduled_at).getTime()>=now-5*60000).sort((a,b)=>new Date(a.scheduled_at)-new Date(b.scheduled_at))[0]||null;
  const open=[...d.homeworks.map(x=>({...x,kind:'homework'})),...d.tests.map(x=>({...x,kind:'test'}))].filter(x=>x.status==='assigned').sort((a,b)=>String(a.due_at||'2999').localeCompare(String(b.due_at||'2999')));
  const current=open[0]||null;
  const completed=d.lessons.filter(x=>x.status==='completed').sort((a,b)=>String(b.completed_at||b.scheduled_at||'').localeCompare(String(a.completed_at||a.scheduled_at||''))).slice(0,4);
  const upcoming=d.lessons.filter(x=>x.status==='assigned'&&x.scheduled_at).sort((a,b)=>new Date(a.scheduled_at)-new Date(b.scheduled_at)).slice(0,4);
  const latest=(d.reports||[]).slice().sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||'')))[0]||null;
  const ps=studentDesktopProgressSummary(d);
  const firstName=esc(String(S.student.name||'').split(/\s+/)[0]||'');
  const nextDate=next?new Date(next.scheduled_at):null;
  return '<div class="mr-student-desktop-home-grid">'+
    '<section class="mr-student-desktop-main">'+
      '<section class="mr-desk-hero-welcome">'+
        '<div class="mr-desk-hero-copy"><span class="mr-desk-soft-badge">Mathroom · твой учебный кабинет</span><p>Привет, '+firstName+'!</p><h1>Продолжаем учиться<br>и открывать новое</h1><small>Уроки, задания и твой прогресс — всё собрано в одном месте.</small>'+
        '<div class="mr-desk-hero-actions">'+(next?'<button class="btn primary" data-desktop-tab="lessons">К следующему уроку '+studentDeskIcon('arrow')+'</button>':open.length?'<button class="btn primary" data-desktop-tab="tasks">Продолжить задание '+studentDeskIcon('arrow')+'</button>':'<button class="btn primary" data-desktop-tab="progress">Посмотреть прогресс '+studentDeskIcon('arrow')+'</button>')+'<button class="btn ghost" data-desktop-tab="lessons">Все уроки</button></div></div>'+
        '<div class="mr-desk-hero-art" aria-hidden="true"><span class="mr-desk-art-orb">'+studentDeskIcon('spark')+'</span><b>x² + y²</b><i>π</i><em>✓</em><span class="mr-desk-art-card">'+studentDeskIcon('book')+'</span></div>'+
      '</section>'+
      '<div class="mr-student-desktop-hero-grid">'+
        '<article class="mr-desk-card mr-desk-next">'+
          '<div class="mr-desk-card-head"><div><span class="mr-mobile-kicker">Следующий урок</span><h2>'+(next?esc(next.topics?.title||'Урок'):'Пока урок не назначен')+'</h2></div>'+(next?'<span class="mr-desk-date-chip"><b>'+nextDate.toLocaleDateString('ru-RU',{day:'2-digit'})+'</b><small>'+nextDate.toLocaleDateString('ru-RU',{month:'short'}).replace('.','')+'</small></span>':'')+'</div>'+
          '<div class="mr-desk-feature-row"><span class="mr-desk-feature-icon">'+studentDeskIcon('ruler')+'</span><div><p>'+(next?esc(dateLong(next.scheduled_at))+' · '+Number(next.duration_minutes||60)+' мин':'Как только преподаватель назначит занятие, оно появится здесь.')+'</p>'+(next?'<small>Подготовь тетрадь и подключись за пару минут до начала.</small>':'<small>А пока можно выполнить задания или посмотреть прогресс.</small>')+'</div></div>'+
          '<div class="mr-desk-hero-actions">'+(next?'<button class="btn primary" id="mrDeskPrepareLesson">Подготовиться '+studentDeskIcon('arrow')+'</button>':'<button class="btn primary" data-desktop-tab="lessons">Открыть уроки '+studentDeskIcon('arrow')+'</button>')+'<button class="btn" data-desktop-tab="lessons">Материалы</button></div>'+
        '</article>'+
        '<article class="mr-desk-card mr-desk-current-task">'+
          '<div class="mr-desk-card-head"><div><span class="mr-mobile-kicker">Текущее задание</span><h2>'+(current?esc(current.title):'Заданий нет')+'</h2></div>'+(current?'<span class="mr-desk-status-chip">В работе</span>':'')+'</div>'+
          '<div class="mr-desk-feature-row"><span class="mr-desk-feature-icon task">'+studentDeskIcon('clipboard')+'</span><div><p>'+(current?esc(current.topics?.title||'Домашняя работа')+(current.due_at?' · до '+new Date(current.due_at).toLocaleDateString('ru-RU',{day:'2-digit',month:'short'}):''):'Все обязательные задания уже выполнены.')+'</p><small>'+(current?'Лучше сделать понемногу сейчас, чем всё перед уроком.':'Можно спокойно повторить тему или посмотреть материалы уроков.')+'</small></div></div>'+
          (current?'<button class="btn primary" data-student-assignment="'+current.kind+':'+current.id+'">Продолжить '+studentDeskIcon('arrow')+'</button>':'<button class="btn" data-desktop-tab="progress">Посмотреть прогресс '+studentDeskIcon('arrow')+'</button>')+
        '</article>'+
      '</div>'+
      (latest?.public_highlights||latest?.public_focus?'<article class="mr-desk-card mr-desk-feedback"><div class="mr-desk-card-head"><div><span class="mr-mobile-kicker">Обратная связь</span><h2>После последнего урока</h2></div><span class="mr-desk-feedback-mark">'+studentDeskIcon('check')+'</span></div>'+(latest.public_highlights?'<div><b>Получилось</b><p>'+nl(latest.public_highlights)+'</p></div>':'')+(latest.public_focus?'<div class="warn"><b>Повторить</b><p>'+nl(latest.public_focus)+'</p></div>':'')+'</article>':'')+
      '<section class="mr-desk-card mr-desk-tasks-section"><div class="mr-desk-section-head"><div><span class="mr-mobile-kicker">Задания</span><h2>Что нужно сделать</h2></div><button data-desktop-tab="tasks">Все задания '+studentDeskIcon('arrow')+'</button></div>'+
        (open.length?'<div class="mr-desk-task-strip">'+open.slice(0,4).map((x,i)=>'<button data-student-assignment="'+x.kind+':'+x.id+'"><span class="mr-desk-task-number">'+String(i+1).padStart(2,'0')+'</span><div><b>'+esc(x.title)+'</b><small>'+esc(x.topics?.title||'')+(x.due_at?' · до '+new Date(x.due_at).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit'}):'')+'</small></div><i>'+studentDeskIcon('arrow')+'</i></button>').join('')+'</div>':studentDeskEmpty('check','Всё готово','Новых заданий сейчас нет. Отличный момент немного отдохнуть.','lessons','К урокам'))+
      '</section>'+
      '<section class="mr-desk-card mr-desk-recent-section"><div class="mr-desk-section-head"><div><span class="mr-mobile-kicker">Недавние уроки</span><h2>Записи и материалы</h2></div><button data-desktop-tab="lessons">Все уроки '+studentDeskIcon('arrow')+'</button></div>'+
        (completed.length?'<div class="mr-desk-recent-lessons">'+completed.map(l=>{const r=(d.reports||[]).find(x=>x.lesson_id===l.id);return '<button data-desktop-tab="lessons"><span class="mr-desk-mini-icon">'+studentDeskIcon('book')+'</span><div><span>'+new Date(l.completed_at||l.scheduled_at).toLocaleDateString('ru-RU',{day:'2-digit',month:'short'})+'</span><b>'+esc(l.topics?.title||'Урок')+'</b><small>'+(r?Math.round(Number(r.solved_percent||0))+'% уверенно · ':'')+'запись и доска</small></div><i>'+studentDeskIcon('arrow')+'</i></button>'}).join('')+'</div>':studentDeskEmpty('book','Архив пока пуст','После первого завершённого урока здесь появятся запись и доска.'))+
      '</section>'+
    '</section>'+
    '<aside class="mr-student-desktop-rail">'+
      '<article class="mr-desk-card mr-desk-progress-summary"><div class="mr-desk-section-head"><div><span class="mr-mobile-kicker">Мой прогресс</span><h2>'+(ps.overall==null?'Начинаем':ps.overall+'%')+'</h2></div><button data-desktop-tab="progress">Подробнее '+studentDeskIcon('arrow')+'</button></div><div class="mr-desk-progress-ring" style="--p:'+(ps.overall||0)+'"><span><b>'+(ps.overall==null?'—':ps.overall+'%')+'</b><small>пройдено</small></span></div><div class="mr-desk-progress-stats"><div><b>'+ps.lessons+'</b><span>уроков</span></div><div><b>'+(ps.homework==null?'—':ps.homework+'%')+'</b><span>домашние</span></div><div><b>'+(ps.tests==null?'—':ps.tests+'%')+'</b><span>тесты</span></div></div></article>'+
      '<article class="mr-desk-card mr-desk-upcoming-card"><div class="mr-desk-section-head"><div><span class="mr-mobile-kicker">Ближайшие занятия</span><h2>Расписание</h2></div><button data-desktop-tab="lessons">Все '+studentDeskIcon('arrow')+'</button></div><div class="mr-desk-upcoming">'+(upcoming.length?upcoming.map(l=>{const dt=new Date(l.scheduled_at);return '<div><span class="mr-desk-date-box"><b>'+dt.toLocaleDateString('ru-RU',{day:'2-digit'})+'</b><small>'+dt.toLocaleDateString('ru-RU',{month:'short'}).replace('.','')+'</small></span><div><b>'+esc(l.topics?.title||'Урок')+'</b><small>'+dt.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})+' · '+Number(l.duration_minutes||60)+' мин</small></div><i>'+studentDeskIcon('calendar')+'</i></div>'}).join(''):'<div class="mr-desk-empty-mini"><span>'+studentDeskIcon('calendar')+'</span><p>На этой неделе занятий пока нет.</p></div>')+'</div></article>'+
      '<article class="mr-desk-card mr-desk-micro-tip"><span class="mr-desk-feature-icon">'+studentDeskIcon('spark')+'</span><div><span class="mr-mobile-kicker">Полезная подсказка</span><b>'+(open.length?'Начни с самого короткого задания':'Повтори тему 10 минут')+'</b><p>'+(open.length?'Так проще войти в ритм и не откладывать всё на потом.':'Небольшое повторение помогает лучше закрепить материал.')+'</p></div></article>'+
    '</aside>'+
  '</div>';
}
function studentDesktopTasksHtml(d){
  const all=[...d.homeworks.map(x=>({...x,kind:'homework'})),...d.tests.map(x=>({...x,kind:'test'}))].sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||'')));
  return '<div class="mr-desk-page-head"><div><span class="mr-desk-soft-badge">Учебный план</span><h1>Задания</h1><p>Домашние работы, тесты и задания на доработку.</p></div></div>'+
    (all.length?'<div class="mr-desk-assignment-list">'+all.map(x=>{const revision=x.kind==='homework'&&x.status==='assigned'&&x.revision_requested_at;const overdue=x.kind==='homework'&&x.due_at&&x.status==='assigned'&&!revision&&new Date(x.due_at)<new Date();const done=x.status!=='assigned';return '<article class="'+(revision?'revision ':'')+(overdue?'overdue ':'')+(done?'done':'')+'"><span class="mr-desk-feature-icon task">'+studentDeskIcon(x.kind==='test'?'check':'clipboard')+'</span><div class="mr-desk-assignment-copy"><div class="mr-desk-assignment-tags"><span>'+(x.kind==='homework'?'Домашняя работа':'Тест')+'</span>'+(revision?'<i>Нужна доработка</i>':overdue?'<i>Просрочено</i>':done?'<i class="good">Выполнено</i>':'<i>В работе</i>')+'</div><h3>'+esc(x.title)+'</h3><p>'+esc(x.topics?.title||'')+(x.due_at?' · срок '+new Date(x.due_at).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit'}):'')+(x.score!=null?' · результат '+x.score+'%':'')+'</p></div><button class="btn '+(x.status==='assigned'?'primary':'')+'" data-student-assignment="'+x.kind+':'+x.id+'">'+(x.status==='assigned'?(revision?'Исправить':'Открыть'):'Посмотреть')+' '+studentDeskIcon('arrow')+'</button></article>'}).join('')+'</div>':studentDeskEmpty('clipboard','Заданий пока нет','Когда преподаватель выдаст домашнюю работу или тест, они появятся здесь.','lessons','Перейти к урокам'));
}
function studentDesktopLessonsHtml(d){
  return `<div class="mr-desk-page-head"><div><span class="mr-mobile-kicker">Архив занятий</span><h1>Уроки</h1><p>Видеозаписи, сохранённые доски и итоги проведённых занятий.</p></div></div><div class="mr-desk-lessons-grid">${studentMobileLessonsHtml(d).replace(/^<section[\s\S]*?<\/section>\s*<p[\s\S]*?<\/p>/,'').replace('<div class="mr-mobile-list">','').replace(/<\/div>\s*$/,'')}</div>`;
}
function studentDesktopMoreHtml(){
  return '<div class="mr-desk-page-head"><div><span class="mr-desk-soft-badge">Кабинет</span><h1>Ещё</h1><p>Профиль и дополнительные разделы.</p></div></div>'+
    '<div class="mr-desk-more-grid"><article class="mr-desk-card mr-desk-profile-card"><div class="mr-student-desktop-avatar large">'+esc(String(S.student.name||'?').trim().charAt(0).toUpperCase())+'</div><div><span class="mr-mobile-kicker">Профиль ученика</span><h2>'+esc(S.student.name)+'</h2><p>'+esc(String(S.student.grade))+' класс</p></div></article>'+
    '<article class="mr-desk-card mr-desk-materials-shortcuts"><button data-desktop-tab="progress"><span class="mr-desk-mini-icon">'+studentDeskIcon('trophy')+'</span><div><b>Прогресс</b><small>Результаты и динамика</small></div><i>'+studentDeskIcon('arrow')+'</i></button><button data-desktop-tab="lessons"><span class="mr-desk-mini-icon">'+studentDeskIcon('book')+'</span><div><b>Архив уроков</b><small>Записи и сохранённые доски</small></div><i>'+studentDeskIcon('arrow')+'</i></button></article></div>';
}
async function renderStudent(){
  cleanupAll();const d=await getStudentData(),{active,live}=await currentStudentLive(d.lessons);S.studentLive=live;
  S.studentGroupLesson=!!(active?.is_group||(!active&&studentPreLessonGate(d.lessons)?.is_group));
  const preLesson=active?null:studentPreLessonGate(d.lessons);
  S.studentPreLesson=preLesson||null;

  if(preLesson){
    const startsAt=new Date(preLesson.scheduled_at);
    const seconds=Math.max(0,Math.ceil((startsAt.getTime()-Date.now())/1000));
    const countdown=seconds>0?('До начала '+String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0')):'Можно подключаться';
    app.innerHTML=`<div class="student-home student-prelesson-mode">
      <div id="mrStudentVideoMount" class="mr-student-video-top" hidden></div>
      <header class="mr-prelesson-header">
        <div><span class="brand">Mathroom</span><small>Урок скоро начнётся</small></div>
        <span class="mr-prelesson-countdown" id="mrPreLessonCountdown">${esc(countdown)}</span>
      </header>
      <section class="mr-prelesson-connect">
        <div>
          <span class="mr-mobile-kicker">Через несколько минут</span>
          <h1>${esc(preLesson.topics?.title||'Урок')}</h1>
          <p>${esc(dateLong(preLesson.scheduled_at))} · ${Number(preLesson.duration_minutes||60)} мин</p>
        </div>
        <button class="btn primary" id="mrStudentPreLessonJoin">Подключиться к уроку</button>
      </section>
      <section class="mr-prelesson-board">
        <div class="mr-prelesson-board-head"><div><span class="mr-mobile-kicker">Онлайн-доска</span><h2>Можно подготовиться к занятию</h2></div><span>Изменения сохраняются автоматически</span></div>
        <div id="studentPreLessonBoard"></div>
      </section>
    </div>`;
    await mountBoard(document.getElementById('studentPreLessonBoard'),preLesson.is_group?preLesson.student_id:S.student.id,false,{actorStudentId:S.student.id,lessonId:preLesson.id,studentName:S.student.name,followTeacher:true,teacherId:preLesson.teacher_id||''});
    const updateCountdown=()=>{
      const el=document.getElementById('mrPreLessonCountdown');if(!el)return;
      const left=Math.max(0,Math.ceil((startsAt.getTime()-Date.now())/1000));
      el.textContent=left>0?('До начала '+String(Math.floor(left/60)).padStart(2,'0')+':'+String(left%60).padStart(2,'0')):'Можно подключаться';
    };
    const countdownTimer=setInterval(updateCountdown,1000);
    S.liveCleanup=()=>clearInterval(countdownTimer);
    const join=document.getElementById('mrStudentPreLessonJoin');
    if(join)join.onclick=()=>{
      let tries=0;
      const open=()=>{
        const liveCall=window.MathroomLiveCall;
        if(liveCall?.openPrejoin)return liveCall.openPrejoin();
        if(tries++<12)return setTimeout(open,120);
        toast('Подключение ещё готовится. Попробуй ещё раз через секунду.');
      };
      open();
    };
    return;
  }

  const ua=String(navigator.userAgent||'');
  const touch=Number(navigator.maxTouchPoints||0)>0;
  const mobileUA=/iPhone|iPad|iPod|Android|Mobile|Tablet/i.test(ua);
  const iPadOS=/Macintosh/i.test(ua)&&touch;
  const viewportW=Math.max(Number(window.innerWidth||0),Number(document.documentElement?.clientWidth||0));
  // Desktop/laptop mode is selected by the actual viewport, not by touch capability.
  // This prevents touchscreen Windows laptops from being incorrectly forced into the mobile student UI.
  /* Keep the existing compact cabinet breakpoint, but let active lessons
     use the responsive desktop workspace on small desktop/laptop windows. */
  const compactLessonUI=(mobileUA||iPadOS||viewportW<=1100);
  const compactActiveLessonUI=(mobileUA||iPadOS||viewportW<=760);

  if(active&&live&&compactActiveLessonUI){
    S.studentTab='board';
    app.innerHTML=`<div class="student-home student-lesson-mode ${live.focus_enabled?'student-focus-enabled':''}"><div id="studentLessonTaskMount">${studentLessonTaskCard(live)}</div><div id="studentLessonBoard"></div></div>`;
    hydrateTaskMedia(app);
    await mountBoard(document.getElementById('studentLessonBoard'),active.is_group?active.student_id:S.student.id,false,{actorStudentId:S.student.id,lessonId:active.id,studentName:S.student.name,followTeacher:true});
    mountStudentLessonTimer(live,active);
    subscribeStudentLive(active.id);
    return;
  }

  if(compactLessonUI){
    if(!S.mobileStudentShellInitialized){
      S.studentTab='today';
      S.mobileStudentShellInitialized=true;
    }
    if(!['today','tasks','more','progress','lessons'].includes(S.studentTab))S.studentTab='today';
    const tab=S.studentTab;
    app.innerHTML=`<div class="student-home student-mobile-shell tab-${tab}">
      ${tab==='progress'
        ? `<header class="mr-mobile-web-head mr-progress-sticky-head"><button type="button" id="mrProgressBackToMore" class="mr-progress-head-back" aria-label="Назад в раздел Ещё"><span aria-hidden="true">←</span><b>Ещё</b></button><div class="mr-progress-head-title"><b>Прогресс</b><small>Результаты и динамика</small></div></header>`
        : `<header class="mr-mobile-web-head"><div><span class="brand">Mathroom</span><small>Кабинет ученика</small></div><div class="mr-mobile-student-mini"><b>${esc(S.student.name)}</b><span>${esc(String(S.student.grade))} класс</span></div></header>`}
      <main id="studentContent" class="mr-mobile-student-content"></main>
      ${studentMobileBottomNav(tab)}
    </div>`;
    const content=document.getElementById('studentContent');
    if(tab==='today'){
      content.innerHTML=`<section class="mr-mobile-welcome"><span>Привет, ${esc(String(S.student.name||'').split(/\s+/)[0]||'')}</span><h1>Что сегодня?</h1><p>Урок, задания и следующий шаг — в одном месте.</p></section><div id="mrStudentToday" class="mr-student-today"><div class="mr-mobile-skeleton-card"></div><div class="mr-mobile-skeleton-card small"></div></div>`;
    }else if(tab==='tasks'){
      content.innerHTML=studentMobileAssignmentsHtml(d);
      content.querySelectorAll('[data-student-assignment]').forEach(b=>b.onclick=()=>openStudentAssignment(...b.dataset.studentAssignment.split(':')));
    }else if(tab==='progress'){
      content.innerHTML=`<div class="mr-mobile-progress-wrap">${studentProgressHtml(d)}</div>`;
    }else if(tab==='lessons'){
      content.innerHTML=studentMobileLessonsHtml(d);
    }else{
      content.innerHTML=studentMobileMoreHtml();
    }
    app.querySelectorAll('[data-mobile-tab]').forEach(b=>b.onclick=()=>{S.studentTab=b.dataset.mobileTab;renderStudent()});
    const progressBack=app.querySelector('#mrProgressBackToMore');
    if(progressBack)progressBack.onclick=()=>{S.studentTab='more';renderStudent()};
    app.querySelectorAll('[data-lesson-board-version]').forEach(b=>b.onclick=()=>openStudentLessonBoardArchive((d.versions||[]).find(v=>v.id===b.dataset.lessonBoardVersion)));
    app.querySelectorAll('[data-lesson-recording]').forEach(b=>b.onclick=()=>{const url=b.dataset.lessonRecording;if(/^https?:\/\//i.test(url||''))window.open(url,'_blank','noopener')});
    return;
  }

  if(active&&live&&!compactActiveLessonUI){
    S.studentTab='lessons';
    const taskLeft=taskTimerRemaining(live);
    app.innerHTML=`<div class="student-home student-lesson-mode student-desktop-lesson-mode mr-student-teacher-design mr-desktop-lesson-unified mr-lesson-role-student ${live.focus_enabled?'student-focus-enabled':''}">
      <div id="mrStudentLessonAddon" class="mr-lesson-addon mr-lesson-video-top mr-desktop-video-shell"><div id="mrStudentVideoMount"></div></div>
      <div class="mr-student-desktop-lesson-meta mr-desktop-lesson-meta topbar"><div><span class="mr-mobile-kicker">Урок идёт</span><h1>${esc(active.topics?.title||'Урок')}</h1></div><div class="mr-student-desktop-live-dot"><span></span>Онлайн</div></div>
      <div class="mr-student-desktop-workspace mr-teacher-workspace mr-desktop-workspace-unified">
        <aside class="mr-student-desktop-lesson-rail mr-teacher-rail">
          <section id="studentLessonTaskMount" class="mr-student-rail-section">${studentLessonTaskCard(live)}</section>
          <section class="mr-student-desktop-timer-card mr-student-rail-section"><div class="mr-desk-section-head"><div><span class="mr-mobile-kicker">Таймер</span><h2>Время урока</h2></div></div><div class="mr-student-desktop-timers"><div><span>Урок</span><b id="studentTimer">${fmtTime(elapsedSeconds(live))}</b></div><div id="studentTaskTimerWrap" class="${live.task_timer_running?'active':''}"><span>На задачу</span><b id="studentTaskTimer">${live.task_timer_running?fmtTime(taskLeft):'—'}</b></div></div></section>
        </aside>
        <div class="mr-student-desktop-board mr-lesson-board-main"><div id="studentLessonBoard"></div></div>
      </div>
    </div>`;
    hydrateTaskMedia(app);
    await mountBoard(document.getElementById('studentLessonBoard'),active.is_group?active.student_id:S.student.id,false,{actorStudentId:S.student.id,lessonId:active.id,studentName:S.student.name,followTeacher:true,teacherReplica:true,teacherId:active.teacher_id||live.teacher_id||''});
    subscribeStudentLive(active.id);
    return;
  }

  // Original desktop focus mode and cabinet remain unchanged.
  if(active&&live?.focus_enabled){
    app.innerHTML=`<div class="student-home student-focus">${studentLiveCard(active,live)}<div id="focusBoard"></div></div>`;
    await mountBoard(document.getElementById('focusBoard'),active.is_group?active.student_id:S.student.id,false,{actorStudentId:S.student.id,lessonId:active.id,studentName:S.student.name,followTeacher:true,teacherId:active.teacher_id||live.teacher_id||''});
    subscribeStudentLive(active.id);
    return;
  }

  if(!['today','tasks','lessons','progress','more'].includes(S.studentTab))S.studentTab='today';
  const desktopTab=S.studentTab;
  const pageTitle={today:'Главная',tasks:'Задания',lessons:'Уроки',progress:'Прогресс',more:'Ещё'}[desktopTab]||'Главная';
  app.innerHTML=`<div class="student-home mr-student-desktop-shell tab-${desktopTab}">
    ${studentDesktopSidebar(desktopTab,d)}
    <section class="mr-student-desktop-body">
      <header class="mr-student-desktop-topbar"><div class="mr-desk-topbar-title"><span class="mr-mobile-kicker">Mathroom · кабинет ученика</span><h1>${esc(pageTitle)}</h1></div><div class="mr-desk-topbar-actions"><span class="mr-desk-online-pill"><i></i>Всё сохранено</span><div class="mr-student-desktop-top-profile"><div class="mr-student-desktop-avatar small">${esc(String(S.student.name||'?').trim().charAt(0).toUpperCase())}</div><div><b>${esc(S.student.name)}</b><span>${esc(String(S.student.grade))} класс</span></div></div></div></header>
      <main id="studentContent" class="mr-student-desktop-content"></main>
    </section>
  </div>`;
  const cc=document.getElementById('studentContent');
  if(desktopTab==='today')cc.innerHTML=studentDesktopHomeHtml(d);
  else if(desktopTab==='tasks')cc.innerHTML=studentDesktopTasksHtml(d);
  else if(desktopTab==='lessons')cc.innerHTML=studentDesktopLessonsHtml(d);
  else if(desktopTab==='progress')cc.innerHTML=`<div class="mr-desk-page-head"><div><span class="mr-mobile-kicker">Результаты</span><h1>Прогресс</h1><p>Динамика, сильные стороны и темы для повторения.</p></div></div><div class="mr-student-desktop-progress">${studentProgressHtml(d)}</div>`;
  else cc.innerHTML=studentDesktopMoreHtml();

  app.querySelectorAll('[data-desktop-tab]').forEach(b=>b.onclick=()=>{S.studentTab=b.dataset.desktopTab;renderStudent()});
  app.querySelectorAll('[data-student-assignment]').forEach(b=>b.onclick=()=>openStudentAssignment(...b.dataset.studentAssignment.split(':')));
  app.querySelectorAll('[data-lesson-board-version]').forEach(b=>b.onclick=()=>openStudentLessonBoardArchive((d.versions||[]).find(v=>v.id===b.dataset.lessonBoardVersion)));
  app.querySelectorAll('[data-lesson-recording]').forEach(b=>b.onclick=()=>{const url=b.dataset.lessonRecording;if(/^https?:\/\//i.test(url||''))window.open(url,'_blank','noopener')});
  const prep=app.querySelector('#mrDeskPrepareLesson');if(prep)prep.onclick=()=>{toast('Перед уроком проверь камеру и микрофон. Когда преподаватель начнёт занятие, откроется рабочая комната.')};
}
window.renderStudent=renderStudent;
function subscribeStudentLive(lessonId){
  cleanupLive();
  const patchLiveUi=live=>{
    const el=document.getElementById('studentTimer');if(el)el.textContent=fmtTime(elapsedSeconds(live));
    const tt=document.getElementById('studentTaskTimer');if(tt)tt.textContent=live?.task_timer_running?fmtTime(taskTimerRemaining(live)):'—';
    const tw=document.getElementById('studentTaskTimerWrap');if(tw)tw.classList.toggle('active',!!live?.task_timer_running);
  };
  let timerInt=setInterval(()=>patchLiveUi(S.studentLive),1000);
  const ch=sb.channel(`student-live:${lessonId}`).on('postgres_changes',{event:'UPDATE',schema:'public',table:'lesson_live_state',filter:`lesson_id=eq.${lessonId}`},payload=>{
    const prev=S.studentLive||{},next=payload.new||{};
    S.studentLive=next;

    /* 46.3 audit: changing the current task used to rerender the entire student
       lesson, destroying/recreating the board and rebinding the video. That is
       unnecessary and can interrupt a stroke on phones. Patch the task card in
       place; only Focus mode changes the page geometry. */
    const focusChanged=prev.focus_enabled!==next.focus_enabled;
    if(focusChanged){
      renderStudent();
      return;
    }

    const taskChanged=
      prev.current_queue_item_id!==next.current_queue_item_id||
      prev.current_title!==next.current_title||
      prev.current_prompt!==next.current_prompt||
      JSON.stringify(prev.current_builder_meta||{})!==JSON.stringify(next.current_builder_meta||{});
    if(taskChanged){
      const mount=document.getElementById('studentLessonTaskMount');
      if(mount){mount.innerHTML=studentLessonTaskCard(next);hydrateTaskMedia(mount)}
    }
    patchLiveUi(next);
  }).subscribe();
  S.liveCleanup=()=>{clearInterval(timerInt);sb.removeChannel(ch)};
}
function assignmentMeta(item){
  return item?.builder_meta&&typeof item.builder_meta==='object'?item.builder_meta:{};
}
function assignmentAnswerControl(item,assigned){
  const meta=assignmentMeta(item),type=meta.task_type||'standard',disabled=assigned?'':' disabled';
  const saved=String(item.student_answer||'');
  if(type==='single'||type==='multiple'){
    const options=Array.isArray(meta.options)?meta.options:[];
    const selected=new Set(saved.split(';').map(x=>x.trim()).filter(Boolean));
    const inputType=type==='single'?'radio':'checkbox';
    return '<fieldset class="mr-assignment-choice"'+(assigned?'':' disabled')+'><legend>'+(type==='single'?'Выберите один ответ':'Выберите все правильные ответы')+'</legend>'+
      options.map((o,i)=>'<label><input type="'+inputType+'" name="ans_'+item.id+'" value="'+esc(String(o.id||('o'+i)))+'" '+(selected.has(String(o.text||''))?'checked':'')+disabled+'><span><b>'+String.fromCharCode(65+i)+'.</b> '+esc(String(o.text||'Вариант ответа'))+'</span></label>').join('')+
    '</fieldset>';
  }
  if(type==='open'){
    return '<div class="field mr-assignment-open"><label>Развёрнутый ответ</label><textarea name="ans_'+item.id+'" rows="5" '+disabled+' placeholder="Введите решение или пояснение…">'+esc(saved)+'</textarea></div>';
  }
  const answers=Array.isArray(meta.answers)&&meta.answers.length?meta.answers:[{label:'Ответ'}];
  const savedParts=answers.length>1?saved.split(';').map(x=>x.trim()):[saved];
  return '<div class="mr-assignment-answer-fields">'+answers.map((a,i)=>'<div class="field"><label>'+esc(String(a.label||('Ответ '+(i+1))))+'</label><input name="ans_'+item.id+'_'+i+'" '+(type==='numeric'?'inputmode="decimal"':'')+' value="'+esc(savedParts[i]||'')+'" '+disabled+' placeholder="Введите ответ…"></div>').join('')+'</div>';
}
function assignmentHelpHtml(item,assigned){
  const help=item?.help&&typeof item.help==='object'?item.help:{};
  const revealed=Array.isArray(help.revealed_hints)?help.revealed_hints:[];
  const hints=revealed.map((h,i)=>'<div class="mr-student-hint-card"><div class="mr-student-hint-number">'+(i+1)+'</div><div><b>Подсказка '+(i+1)+'</b><div class="mr-student-hint-text">'+nl(String(h?.text||''))+'</div></div></div>').join('');
  const next=assigned&&help.hints_enabled&&help.has_more_hints
    ?'<button type="button" class="mr-student-hint-next" data-assignment-hint="'+esc(String(item.id))+'">💡 '+(revealed.length?'Следующая подсказка':'Открыть подсказку')+'</button>'
    :'';
  const solution=help.solution_available&&help.solution
    ?'<details class="mr-student-solution"><summary>Посмотреть полное решение</summary><div class="mr-student-solution-body">'+nl(String(help.solution))+'</div></details>'
    :'';
  const solutionNote=assigned&&help.has_solution&&help.solution_mode==='after_attempt'
    ?'<div class="mr-student-solution-note">Полное решение откроется после первой сданной попытки.</div>'
    :'';
  if(!hints&&!next&&!solution&&!solutionNote)return '';
  return '<div class="mr-student-help" data-assignment-help="'+esc(String(item.id))+'">'+hints+next+solutionNote+solution+'</div>';
}
function readAssignmentPayload(form,item){
  const meta=assignmentMeta(item),type=meta.task_type||'standard';
  if(type==='single'){
    const el=form.querySelector('[name="ans_'+item.id+'"]:checked');
    return el?[el.value]:[];
  }
  if(type==='multiple')return [...form.querySelectorAll('[name="ans_'+item.id+'"]:checked')].map(x=>x.value);
  if(type==='open')return form.querySelector('[name="ans_'+item.id+'"]')?.value||'';
  const answers=Array.isArray(meta.answers)&&meta.answers.length?meta.answers:[{label:'Ответ'}];
  const values=answers.map((_,i)=>form.querySelector('[name="ans_'+item.id+'_'+i+'"]')?.value||'');
  return values.length===1?values[0]:values;
}

async function openStudentAssignment(kind,id){
  const rpc=kind==='homework'?'get_student_homework':'get_student_test',arg=kind==='homework'?{p_homework_id:id}:{p_test_id:id};const {data,error}=await sb.rpc(rpc,arg);if(error)return fail(error);const assigned=data.status==='assigned',revision=kind==='homework'&&assigned&&data.revision_requested_at;
  const revisionNotice=revision?`<div class="notice warn"><b>Работа возвращена на доработку</b><br>${nl(data.revision_message||'Исправь отмеченные задания и отправь работу ещё раз.')}</div>`:'';
  const meta=kind==='homework'?`<div class="actions assignment-student-meta">${data.due_at?`<span class="pill">срок ${new Date(data.due_at).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit'})}</span>`:''}${data.attempt_count?`<span class="pill">попытка ${data.attempt_count+(assigned?1:0)}</span>`:''}${data.reviewed_at?'<span class="pill good">проверено преподавателем</span>':''}</div>`:'';
  const m=modal(`<h2>${esc(data.title)}</h2>${meta}${revisionNotice}${data.score!=null?`<div class="score">${data.score}%</div>`:''}<form id="studentAnswerForm" class="answers">${(data.items||[]).map((x,i)=>`<div class="answer-item ${x.is_correct===true?'correct':x.is_correct===false?'wrong':''}">${taskConditionHtml(x.prompt,x.builder_meta,{textClass:"mr-assignment-task-text",prefix:String(i+1)+"."})}${assignmentAnswerControl(x,assigned)}${assignmentHelpHtml(x,assigned)}${x.is_correct!==null&&x.is_correct!==undefined?`<div class="small">${x.is_correct?'✓ Верно':'✕ Нужно исправить'}</div>`:(assigned?'':'<div class="small muted">Ответ проверит преподаватель</div>')}${x.teacher_feedback?`<div class="notice"><b>Комментарий к задаче</b><br>${nl(x.teacher_feedback)}</div>`:''}</div>`).join('')}${assigned?`<button class="btn primary">${revision?'Отправить исправления':'Отправить'}</button>`:''}</form>${data.comment?`<div class="notice"><b>Комментарий преподавателя</b><br>${nl(data.comment)}</div>`:''}`,'wide-modal');
  hydrateTaskMedia(m);
  m.querySelectorAll('[data-assignment-hint]').forEach(btn=>btn.onclick=async()=>{
    if(btn.disabled)return;
    btn.disabled=true;
    const item=(data.items||[]).find(x=>String(x.id)===String(btn.dataset.assignmentHint));
    if(!item){btn.disabled=false;return}
    const {data:res,error:er}=await sb.rpc('reveal_student_task_hint',{p_kind:kind,p_assignment_id:id,p_item_id:item.id});
    if(er){btn.disabled=false;return fail(er)}
    if(res?.done){btn.remove();return}
    const host=m.querySelector('[data-assignment-help="'+CSS.escape(String(item.id))+'"]');
    if(!host){btn.disabled=false;return}
    const cards=host.querySelectorAll('.mr-student-hint-card').length;
    const card=document.createElement('div');
    card.className='mr-student-hint-card';
    card.innerHTML='<div class="mr-student-hint-number">'+(cards+1)+'</div><div><b>Подсказка '+(cards+1)+'</b><div class="mr-student-hint-text">'+nl(String(res.hint||''))+'</div></div>';
    host.insertBefore(card,btn);
    typesetTaskMath(card);
    if(res.has_more){btn.disabled=false;btn.textContent='💡 Следующая подсказка'}else btn.remove();
  });
  if(assigned)m.querySelector('#studentAnswerForm').onsubmit=async e=>{
    e.preventDefault();
    const answers={};
    for(const x of data.items||[])answers[x.id]=readAssignmentPayload(m.querySelector('#studentAnswerForm'),x);
    const submitRpc=kind==='homework'?'submit_homework':'submit_test',args=kind==='homework'?{p_homework_id:id,p_answers:answers}:{p_test_id:id,p_answers:answers};
    const {data:res,error:er}=await sb.rpc(submitRpc,args);if(er)return fail(er);
    if(res.needs_review){
      toast(res.score==null?'Работа отправлена на проверку преподавателю':`Автопроверка: ${res.score}% · часть ответов проверит преподаватель`);
    }else{
      toast(kind==='homework'?`Работа отправлена · ${res.score}%`:`Результат: ${res.score}%`);
    }
    m.remove();
    await renderStudent();
    setTimeout(()=>openStudentAssignment(kind,id),0);
  };
}

window.addEventListener('mathroom:lesson-ended',async()=>{
  if(!S.access||!S.student)return;
  S.studentLive=null;
  S.studentTab='today';
  try{await renderStudent()}catch(err){console.warn('[Mathroom lesson end render]',err)}
});
window.addEventListener('mathroom:refresh-lesson',()=>{if(S.view==='lesson'&&S.activeLesson)renderLesson()});

boot().catch(e=>{console.error(e);app.innerHTML=`<div class="center-page"><div class="auth-card"><h1>Ошибка запуска</h1><p>${esc(e.message)}</p></div></div>`});
})();
