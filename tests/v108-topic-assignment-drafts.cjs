/* Regression: both "Назначить по теме" modes exclude private drafts.
 * Executes the actual createAssignment and button handlers against local mocks only.
 * No browser, network, real students, or database writes. */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const app=fs.readFileSync(path.join(__dirname,'..','app-v341.js'),'utf8');
const start=app.indexOf('async function createAssignment(');
const end=app.indexOf('\nfunction sharedMaterialForExercise(',start);
assert.ok(start>=0&&end>start,'createAssignment source');
const source=app.slice(start,end);
const base={topic_id:'synthetic-topic',kind:'task',answer:'7',content:'synthetic',difficulty:'medium',category:'test',tags:[],is_draft:false,builder_meta:{task_type:'standard',settings:{shared:false}}};
const task=(id,changes={})=>({...base,id,...changes});
const draft=task('curated-draft',{is_draft:true,builder_meta:{task_type:'standard',settings:{shared:false,allow_tests:false}}});
const unflaggedDraft=task('legacy-draft',{is_draft:true,builder_meta:{}});
const ready=task('ready-private');
const testOff=task('ready-test-disabled',{builder_meta:{task_type:'standard',settings:{allow_tests:false}}});
const open=task('ready-open',{builder_meta:{task_type:'open'}});
const legacy=task('legacy-ready',{is_draft:undefined,builder_meta:null});
const wrongTopic=task('other-topic',{topic_id:'other'});
const example=task('example',{kind:'example'});
const blank=task('blank',{answer:'  '});
const missing=task('missing',{answer:null});
const zero=task('zero',{answer:'0'});

async function invoke(mode,exercises,count=99) {
  const calls=[],toasts=[];
  const S={exercises,topics:[{id:'synthetic-topic',title:'Тема'}],user:{id:'synthetic-teacher'}};
  const sb={from(table){return {insert(body){
    calls.push({table,body});
    if(table==='homeworks'||table==='tests')return {select(){return {single:async()=>({data:{id:'synthetic-parent'},error:null})}}};
    if(table==='homework_items'||table==='test_items')return Promise.resolve({error:null});
    throw Error('unexpected mock table '+table);
  }}}};
  const create=new Function('S','shuffle','sb','instantiateExercise','loadTeacher','toast','fail',source+'\nreturn createAssignment;')(
    S,a=>a.slice(),sb,x=>({content:x.content,answer:x.answer,builder_meta:x.builder_meta}),async()=>{},msg=>toasts.push(msg),e=>{throw e});
  // Execute the actual topic-page callback binding, with synthetic inputs.
  const buttons={makeHw:{},makeTest:{},assignStudent:{value:'synthetic-pupil'},assignCount:{value:String(count)}};
  const lines=app.split('\n').filter(l=>l.includes("document.getElementById('makeHw').onclick=")||l.includes("document.getElementById('makeTest').onclick="));
  assert.equal(lines.length,2,'both assignment modes use this function');
  new Function('document','createAssignment','t',lines.join('\n'))({getElementById:k=>buttons[k]},create,{id:'synthetic-topic'});
  await buttons[mode==='homework'?'makeHw':'makeTest'].onclick();
  return {calls,toasts};
}

function assertAssigned(result,mode,ids){
  const p=mode==='homework'?'homeworks':'tests',fk=mode==='homework'?'homework_id':'test_id';
  assert.equal(result.calls.length,2);
  assert.equal(result.calls[0].table,p);
  assert.equal(result.calls[1].table,mode==='homework'?'homework_items':'test_items');
  assert.equal(result.calls[0].body.student_id,'synthetic-pupil');
  const rows=result.calls[1].body;
  assert.deepEqual(rows.map(x=>x.source_exercise_id),ids);
  assert.deepEqual(rows.map(x=>x.position),ids.map((_,i)=>i));
  assert.ok(rows.every(x=>x[fk]==='synthetic-parent'));
}
(async()=>{
  const mixed=[draft,unflaggedDraft,ready,testOff,open,legacy,wrongTopic,example,blank,zero];
  assertAssigned(await invoke('homework',mixed),'homework',['ready-private','ready-test-disabled','ready-open','legacy-ready','zero']);
  assertAssigned(await invoke('test',mixed),'test',['ready-private','legacy-ready','zero']);
  assertAssigned(await invoke('homework',[missing,...mixed],1),'homework',['ready-private']);
  assertAssigned(await invoke('test',[missing,...mixed],1),'test',['ready-private']);
  for(const mode of ['homework','test']){
    const empty=await invoke(mode,[draft,unflaggedDraft,blank,missing,wrongTopic,example]);
    assert.deepEqual(empty.calls,[],'no empty parent assignment');
    assert.equal(empty.toasts.length,1);
    assert.match(empty.toasts[0],/готовых задач/);
  }
  console.log('PASS: topic homework and tests exclude drafts and blank answers, preserve test restrictions, and write no empty parents (mock only)');
})().catch(err=>{console.error(err);process.exitCode=1;});
