const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const base=process.argv[2]||path.join(__dirname,'..');
const app=fs.readFileSync(path.join(base,'app-v341.js'),'utf8');
const modern=fs.readFileSync(path.join(base,'js/multi-topic-sets-v85.js'),'utf8');
const parallel=fs.readFileSync(path.join(base,'js/parallel-variants-v87.js'),'utf8');
const topics=[{id:'a',grade:6,title:'Ready A'},{id:'b',grade:6,title:'Ready B'},{id:'only-draft',grade:6,title:'Drafts'},{id:'empty',grade:6,title:'Empty'}];
const make=(id,topic_id,extra={})=>({id,teacher_id:'teacher',topic_id,kind:'task',is_draft:false,answer:'0',title:id,content:'problem '+id,difficulty:'basic',...extra});
const rows=[
  ...Array.from({length:80},(_,i)=>make('d'+String(i).padStart(3,'0'),'only-draft',{is_draft:true})),
  ...Array.from({length:8},(_,i)=>make('ra'+i,'a')),
  ...Array.from({length:6},(_,i)=>make('rb'+i,'b')),
  make('legacy','a',{is_draft:null}),make('blank','empty',{answer:'  '}),
  make('null','empty',{answer:null}),make('example','empty',{kind:'example'}),
  make('foreign','a',{teacher_id:'different'}),make('draft-a','a',{is_draft:true})
].sort((a,b)=>a.id.localeCompare(b.id));
const S={user:{id:'teacher'},topics,exercises:rows.filter(x=>x.is_draft).slice(0,80),students:[]};
const calls=[];let simulateError=false,flipAccount=false;
const sb={from(table){
  assert.equal(table,'exercises');let filtered=rows,spec={filters:[]},columns='*',limit=500;
  const filter=(k,p)=>{filtered=filtered.filter(p);spec.filters.push(k);return query};
  const query={
    select(cols){columns=cols;spec.columns=cols;return this},
    eq(k,v){return filter(k+'='+v,x=>x[k]===v)},
    or(v){assert.equal(v,'is_draft.eq.false,is_draft.is.null');return filter(v,x=>!x.is_draft)},
    not(k,op,v){assert.equal(op,'is');return filter(k+' not null',x=>x[k]!==v)},
    neq(k,v){return filter(k+'!='+v,x=>x[k]!==v)},
    gt(k,v){return filter(k+'>'+v,x=>x[k]>v)},
    order(k,opts){assert.equal(k,'id');assert.equal(opts.ascending,true);return this},
    limit(n){limit=n;return this},
    then(resolve,reject){
      calls.push(spec);
      if(flipAccount){S.user={id:'different'};flipAccount=false}
      if(simulateError)return Promise.resolve({error:new Error('network down')}).then(resolve,reject);
      // Emulate an API cap smaller than the requested page size.
      const data=filtered.slice(0,Math.min(limit,3)).map(x=>columns==='*'?x:Object.fromEntries(columns.split(',').map(k=>[k,x[k]])));
      return Promise.resolve({data,error:null}).then(resolve,reject);
    }
  };return query
}};
const first=app.indexOf('function smartSetDifficultySlots('),last=app.indexOf('async function assignSmartTaskSetHomework(',first);
assert(first>=0&&last>first);
const ctx={S,sb,console,setTimeout,window:{},shuffle:a=>a,instantiateExercise:x=>({...x,builder_meta:{}}),isTemplateExercise:()=>false,taskVariantHasUnresolved:()=>false,taskVariantFingerprint:x=>x.content};
vm.createContext(ctx);
vm.runInContext(app.slice(first,last)+'\nthis.build=buildSmartTaskSet;this.loadTopics=typeof loadSmartSetTopics==="function"?loadSmartSetTopics:null;this.loadPool=typeof loadSmartSetPool==="function"?loadSmartSetPool:null;this.remember=typeof rememberSmartSetSources==="function"?rememberSmartSetSources:null;',ctx);
vm.runInContext(modern,ctx);vm.runInContext(parallel,ctx);
// Minimal UI test double: actual picker and generate handlers run,
// including select changes, load and result state. No database writes.
function node(value=''){
  let html='',_value=value;
  return {value:_value,hidden:false,disabled:false,checked:true,textContent:'',classList:{toggle(){}},
    get innerHTML(){return html},set innerHTML(x){html=x;const opt=/<option value="([^"]*)"[^>]*>/.exec(x);if(opt)this.value=opt[1]},
    querySelectorAll(){return []},querySelector(){return null}};
}
let modalRoot,modalCalls=[],toasts=[],errors=[],recipeUpdates=[];
function modal(html){
  modalCalls.push(html);
  if(modalRoot)modalRoot.isConnected=false;
  const nodes=new Map();
  const root={isConnected:true,remove(){this.isConnected=false},querySelector(selector){
    if(!nodes.has(selector)){
      let value='';
      if(selector==='#smartSetGrade'||selector==='#smartSetMultiGrade')value='6';
      if(selector==='#smartSetCount')value='5';
      if(selector==='#smartSetTopic')value='a';
      const n=node(value);
      if(selector==='#smartMultiRows'){
        n.querySelectorAll=(sel)=>{
          const matches=[...n.innerHTML.matchAll(/<select data-multi-topic>([\s\S]*?)<\/select><label><span>Задач<\/span><input data-multi-count type="number" min="1" max="20" step="1" value="(\d+)"/g)];
          const rs=matches.map(m=>({topic:node((/<option value="([^"]+)" selected/.exec(m[1])||/<option value="([^"]+)"/.exec(m[1]))[1]),count:node(m[2])}));
          if(sel==='[data-multi-count]')return rs.map(x=>x.count);
          if(sel==='[data-multi-topic]')return rs.map(x=>x.topic);
          if(sel==='.mr-smart-multi-row')return rs.map(x=>({querySelector:k=>k==='[data-multi-topic]'?x.topic:x.count}));
          return [];
        };
      }
      nodes.set(selector,n);
    }
    return nodes.get(selector);
  },querySelectorAll(sel){
    return sel==='[data-smart-mode]'?[{dataset:{smartMode:'single'},classList:{toggle(){}}},{dataset:{smartMode:'multi'},classList:{toggle(){}}}]:[];
  }};
  if(html.includes('mr-smart-set-head')){
    const modes=[{dataset:{smartMode:'single'},classList:{toggle(){}}},{dataset:{smartMode:'multi'},classList:{toggle(){}}}];
    root.querySelectorAll=sel=>sel==='[data-smart-mode]'?modes:[];
  }
  modalRoot=root;return root;
}
const ui={S,sb,modal,toast:x=>toasts.push(x),fail:e=>errors.push(e.message),esc:String,nl:String,copyText:async()=>{},diffLabel:String,taskConditionHtml:String,hydrateTaskMedia(){},typesetTaskMath(){},taskVariantFingerprint:ctx.taskVariantFingerprint,templateVariantValues(){return ''},buildSmartTaskSet:ctx.build,loadSmartSetTopics:ctx.loadTopics,loadSmartSetPool:ctx.loadPool,rememberSmartSetSources:ctx.remember};
(async()=>{
 assert.equal(ctx.build({topicId:'a',count:5,difficulty:'basic'}).items.length,0,'cold bank cache has no tasks');
 await ctx.window.MathroomMultiTopicSetsV85.openBuilder(ui,{grade:6,difficulty:'basic'});
 assert(modalCalls.some(x=>x.includes('mr-smart-set-head')),'cold-cache picker opens despite all cached rows being drafts');
 const root=modalRoot;
 assert.match(root.querySelector('#smartSetTopic').innerHTML,/Ready A/);
 assert.match(root.querySelector('#smartSetTopic').innerHTML,/Ready B/);
 assert.doesNotMatch(root.querySelector('#smartSetTopic').innerHTML,/Drafts|Empty/);
 assert(calls.every(x=>x.columns==='id,topic_id,answer'),'opening loads only a small index');
 assert(calls.every(x=>x.filters.includes('teacher_id=teacher')));
 assert(calls.length>1,'index spans pages including smaller server cap');
 assert.equal(S.exercises.length,80,'opening did not fill global cache');
 await root.querySelector('#smartSetGenerate').onclick();
 assert.match(root.querySelector('#smartSetStatus').innerHTML,/Готово: 5\/5/);
 assert.equal(root.querySelector('#smartSetActions').hidden,false);
 assert.equal(S.exercises.filter(x=>!x.is_draft).length,5,'cache holds selected source tasks only');
 assert(calls.filter(x=>x.columns==='*').every(x=>x.filters.includes('topic_id=a')));
 // Fresh multi-topic run loads each selected topic and yields exact quotas.
 root.querySelectorAll('[data-smart-mode]')[1].onclick();
 await root.querySelector('#smartSetGenerate').onclick();
 assert.match(root.querySelector('#smartSetStatus').innerHTML,/Готово: 10\/10/);
 assert.match(root.querySelector('#smartSetStatus').innerHTML,/Ready A: 5\/5/);
 assert.match(root.querySelector('#smartSetStatus').innerHTML,/Ready B: 5\/5/);
 const pool=await ctx.loadPool(['a','a','b']);
 assert.equal(pool.length,15);
 assert(pool.every(x=>!x.is_draft&&x.teacher_id==='teacher'&&x.answer.trim()));
 assert(pool.some(x=>x.id==='legacy'));
 assert.equal(ctx.build({topicId:'a',count:30,difficulty:'basic',exercisePool:pool}).items.length,9);
 assert.equal(ctx.build({topicId:'a',count:5,difficulty:'advanced',exercisePool:pool}).items.length,0);
 // A failed full-row request must not present a stale set or a stock shortage.
 simulateError=true;
 await root.querySelector('#smartSetGenerate').onclick();
 assert.equal(root.querySelector('#smartSetActions').hidden,true);
 assert.equal(root.querySelector('#smartSetStatus').hidden,true);
 assert.equal(errors.pop(),'network down');
 simulateError=false;
 await assert.rejects(()=>ctx.loadPool(['foreign-topic']),/Тема больше недоступна/);
 flipAccount=true;await assert.rejects(()=>ctx.loadPool(['a']),/Сеанс преподавателя изменился/);
 S.user={id:'teacher'};
 assert(!toasts.includes('В личном банке пока нет задач с ответами'));
 // The actual parallel recipe handler uses one fresh pool for all variants.
 // Any metadata update is captured in-memory, never sent to Supabase.
 const recipeSb={from(table){
   assert.equal(table,'task_set_recipes');
   return {update(body){recipeUpdates.push(body);return this},eq(k,v){assert.equal(k,'id');assert.equal(v,'recipe-synthetic');return this},select(){return this},single(){return Promise.resolve({data:null,error:null})}};
 }};
 const fromBefore=calls.length;
 ctx.window.MathroomParallelVariantsV87.open({...ui,sb:recipeSb},{id:'recipe-synthetic',title:'Test',mode:'single',difficulty_mode:'basic',config:{topic_id:'a',count:5}});
 const parallelRoot=modalRoot;
 await parallelRoot.querySelector('#parallelGenerate').onclick();
 assert.match(parallelRoot.querySelector('#parallelStatus').innerHTML,/Собрано 4\/4 вариантов/);
 assert.match(parallelRoot.querySelector('#parallelStatus').innerHTML,/20 задач суммарно/);
 assert.equal(recipeUpdates.length,1);
 assert(calls.slice(fromBefore).every(x=>x.filters.includes('topic_id=a')));
 assert.equal(calls.slice(fromBefore).length,4,'pool fetched once, including final empty page');
 // A generation failure must not increment usage nor reuse old variants.
 simulateError=true;
 await parallelRoot.querySelector('#parallelGenerate').onclick();
 assert.equal(recipeUpdates.length,1);
 assert.equal(parallelRoot.querySelector('#parallelActions').hidden,true);
 simulateError=false;
 // Picker query errors are distinct from empty stock.
 simulateError=true;
 await ctx.window.MathroomMultiTopicSetsV85.openBuilder(ui,{grade:6});
 assert.equal(errors.pop(),'network down');
 simulateError=false;
 assert(!toasts.includes('В личном банке пока нет задач с ответами'));
 assert.equal((app.match(/loadSmartSetTopics,loadSmartSetPool,rememberSmartSetSources/g)||[]).length,3);
 console.log('smart-set picker, remote pages, single/multi quotas, legacy rows, isolation and failure regressions passed');
})().catch(err=>{console.error(err);process.exitCode=1});
