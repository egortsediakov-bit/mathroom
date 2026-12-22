/* Persistent Mathroom groups v109. No direct writes to the CRM. */
(() => {
  'use strict';
  const MR=window.MR||{};
  if(!MR.sb)return;
  const {sb,S,esc,toast,fail,modal,copyText,studentLink}=MR;
  const MAX_STUDENTS=7;
  let context=null;

  function groupMembers(id){
    return (S.groupMembers||[])
      .filter(x=>String(x.group_id)===String(id))
      .map(x=>S.students?.find(s=>String(s.id)===String(x.student_id)))
      .filter(Boolean);
  }
  function groupById(id){return (S.groups||[]).find(x=>String(x.id)===String(id))||null}
  const gradeOptions=(selected)=>Array.from({length:11},(_,i)=>
    `<option value="${i+1}" ${Number(selected)===i+1?'selected':''}>${i+1} класс</option>`).join('');

  async function reload(){
    await context?.loadTeacher?.();
    context?.renderTeacher?.();
  }
  function humanError(e){
    const value=String(e?.message||e||'');
    if(value.includes('mathroom_group_capacity_exceeded'))return 'В группе допускается не более 7 учеников.';
    if(value.includes('group_students_must_be_active_same_grade_teacher')||value.includes('mathroom_group_student_grade_or_teacher_mismatch'))return 'В группу можно добавить только активных учеников этого класса и преподавателя.';
    if(value.includes('idx_mr_group_teacher_name'))return 'Группа с таким названием уже существует.';
    return '';
  }

  function openEditor(group=null){
    if(!context){toast('Откройте раздел «Группы»');return}
    const initialGrade=Number(group?.grade)||Number((S.students||[]).find(s=>s.active!==false)?.grade)||7;
    const selected=new Set(group?groupMembers(group.id).map(s=>String(s.id)):[]);
    const rows=[...(S.students||[])].sort((a,b)=>Number(a.grade)-Number(b.grade)||String(a.name).localeCompare(String(b.name),'ru'));
    const m=modal(`<div class="mr-group-editor">
      <span class="pill">Постоянные учебные группы</span>
      <h2>${group?'Редактировать группу':'Создать группу'}</h2>
      <p class="muted">У группы своё название и состав. При создании группового урока Mathroom сохранит текущий состав как список участников этого занятия.</p>
      <form id="mrGroupEditorForm">
        <div class="field"><label>Название группы</label><input id="mrGroupName" maxlength="120" required placeholder="ОГЭ · 9 класс · вторник" value="${esc(group?.name||'')}"></div>
        <div class="grid cols2">
          <div class="field"><label>Класс</label><select id="mrGroupGrade">${gradeOptions(initialGrade)}</select></div>
          <div class="field"><label>Программа / направление</label><input id="mrGroupProgram" maxlength="200" placeholder="Например, ОГЭ" value="${esc(group?.program||'')}"></div>
        </div>
        <div class="field"><label>Заметка (необязательно)</label><textarea id="mrGroupNotes" rows="2" placeholder="Расписание, особенности группы">${esc(group?.notes||'')}</textarea></div>
        <div class="mr-group-student-head"><b>Ученики</b><span id="mrGroupMemberCount" role="status" aria-live="polite"></span></div>
        <p class="small muted">Выбирайте учеников того же класса. Максимум — 7.</p>
        <div class="mr-group-student-list">${rows.map(st=>`
          <label class="mr-group-student-choice" data-grade="${Number(st.grade)}" data-active="${st.active!==false?'1':'0'}">
            <input type="checkbox" data-student-id="${esc(st.id)}" ${selected.has(String(st.id))?'checked':''}>
            <span class="mr-group-student-avatar">${esc(String(st.name||'У').trim().charAt(0).toUpperCase())}</span>
            <span><b>${esc(st.name)}</b><small>${Number(st.grade)} класс${st.active===false?' · неактивен':''}</small></span>
          </label>`).join('')||'<p class="muted">Сначала добавьте учеников в разделе «Ученики».</p>'}
        </div>
        <div class="actions"><button type="submit" class="btn primary" id="mrGroupSave">${group?'Сохранить группу':'Создать группу'}</button><button type="button" class="btn" id="mrGroupCancel">Отмена</button></div>
      </form>
    </div>`,'wide-modal');
    const inputs=[...m.querySelectorAll('[data-student-id]')];
    const grade=m.querySelector('#mrGroupGrade');
    const sync=()=>{
      const allowedGrade=Number(grade.value);
      const n=inputs.filter(x=>x.checked).length;
      m.querySelector('#mrGroupMemberCount').textContent=`${n} из ${MAX_STUDENTS}`;
      for(const x of inputs){
        const row=x.closest('.mr-group-student-choice');
        const eligible=Number(row.dataset.grade)===allowedGrade&&row.dataset.active==='1';
        // Never allow saving a member whose grade is incompatible with the group.
        if(!eligible&&x.checked)x.checked=false;
        x.disabled=!eligible||(inputs.filter(i=>i.checked).length>=MAX_STUDENTS&&!x.checked);
        row.classList.toggle('is-disabled',x.disabled);
      }
      m.querySelector('#mrGroupMemberCount').textContent=`${inputs.filter(x=>x.checked).length} из ${MAX_STUDENTS}`;
    };
    grade.addEventListener('change',sync);
    inputs.forEach(x=>x.addEventListener('change',sync));
    sync();
    m.querySelector('#mrGroupCancel').onclick=()=>m.remove();
    m.querySelector('#mrGroupEditorForm').onsubmit=async e=>{
      e.preventDefault();
      const btn=m.querySelector('#mrGroupSave');
      const ids=inputs.filter(x=>x.checked).map(x=>x.dataset.studentId);
      if(ids.length>MAX_STUDENTS)return toast('Максимум 7 учеников в группе.');
      const name=m.querySelector('#mrGroupName').value.trim();
      if(!name)return toast('Введите название группы');
      btn.disabled=true;
      try{
        const {error}=await sb.rpc('mathroom_save_group',{
          p_group_id:group?.id||null,
          p_name:name,p_grade:Number(grade.value),
          p_program:m.querySelector('#mrGroupProgram').value.trim(),
          p_notes:m.querySelector('#mrGroupNotes').value.trim(),p_member_ids:ids
        });
        if(error)throw error;
        m.remove();
        await reload();
        toast(group?'Группа и состав обновлены':'Группа создана');
      }catch(err){const message=humanError(err);if(message)toast(message);else fail(err);btn.disabled=false}
    };
    setTimeout(()=>m.querySelector('#mrGroupName')?.focus(),0);
  }

  function inviteModal(group){
    const members=groupMembers(group.id);
    const m=modal(`<div class="mr-group-editor">
      <span class="pill">Комната создана</span><h2>${esc(group.name)}</h2>
      <p class="muted">Отправьте каждому ученику его личную ссылку. Все участники попадут на одну доску группового урока.</p>
      <div class="mr-group-invites">${members.map(st=>`<div class="mr-group-invite">
        <span>${esc(st.name)}</span><button type="button" class="btn sm" data-copy-group-link="${esc(st.id)}">Копировать ссылку</button>
      </div>`).join('')}</div>
      <p class="small muted">Групповой видеозвонок пока не реализован; сейчас доступна общая доска.</p>
      <div class="actions"><button class="btn primary" id="mrGroupInviteDone">Перейти к уроку</button></div>
    </div>`,'wide-modal');
    m.querySelectorAll('[data-copy-group-link]').forEach(btn=>btn.onclick=async()=>{
      const st=members.find(x=>String(x.id)===String(btn.dataset.copyGroupLink));
      if(st){await copyText(studentLink(st));toast('Личная ссылка скопирована')}
    });
    m.querySelector('#mrGroupInviteDone').onclick=()=>m.remove();
  }
  async function startQuickGroup(groupId){
    const group=groupById(groupId);
    if(!group||group.active===false)return toast('Группа не найдена или архивирована');
    if(!groupMembers(group.id).length)return toast('Добавьте в группу хотя бы одного ученика');
    const {data,error}=await sb.rpc('mathroom_create_group_lessons',{
      p_group_id:group.id,p_topic_id:null,p_scheduled_at:null,
      p_duration_minutes:60,p_repeat_count:1,p_interval_weeks:1,p_start_now:true
    });
    if(error){const message=humanError(error);if(message)toast(message);else fail(error);return}
    const lessonId=data?.lesson_ids?.[0];
    if(!lessonId)return toast('Сервер не вернул созданный урок');
    const {data:lesson,error:lessonError}=await sb.from('lessons')
      .select('*,students(name,grade),topics(title)').eq('id',lessonId).single();
    if(lessonError)return fail(lessonError);
    await window.MathroomStartLesson?.(lesson);
    inviteModal(group);
  }

  function render({shell,bindShell,loadTeacher,renderTeacher}){
    context={shell,bindShell,loadTeacher,renderTeacher};
    const groups=[...(S.groups||[])].sort((a,b)=>Number(b.active!==false)-Number(a.active!==false)||String(a.name).localeCompare(String(b.name),'ru'));
    const cards=groups.map(g=>{
      const members=groupMembers(g.id);
      const fromCrm=!!g.crm_external_id;
      const slots=(S.groupSlots||[]).filter(s=>s.group_id===g.id&&s.active!==false).sort((a,b)=>a.weekday-b.weekday||String(a.start_time).localeCompare(String(b.start_time)));
      const dayNames=['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
      const schedule=slots.map(s=>`${dayNames[Number(s.weekday)-1]||'—'} ${String(s.start_time||'').slice(0,5)}`).join(' · ');
      return `<article class="card mr-group-card ${g.active===false?'archived':''}">
        <div class="mr-group-card-title"><div><span class="pill">${esc(g.grade)} класс</span><h3>${esc(g.name)}</h3></div><span class="mr-group-capacity">${members.length}/7</span></div>
        <p class="muted">${esc(g.program||'Программа не указана')}${g.active===false?' · В архиве':''}${fromCrm?' · Из CRM':''}</p>
        ${schedule?`<p class="small muted">Расписание CRM: ${esc(schedule)}</p>`:''}
        <p class="mr-group-card-members">${members.length?members.map(x=>esc(x.name)).join(' · '):'Пока нет учеников'}</p>
        <div class="actions">
        ${fromCrm?'<a class="btn sm" href="https://admin.kotomatika.ru/#groups" target="_blank" rel="noopener noreferrer">Изменить в CRM</a>':`<button class="btn sm" data-group-edit="${esc(g.id)}">Управлять составом</button>`}
        ${g.active!==false?`<button class="btn sm primary" data-group-start="${esc(g.id)}" ${!members.length?'disabled':''}>Начать урок</button>
        ${fromCrm?'':`<button class="btn sm" data-group-archive="${esc(g.id)}">В архив</button>`}`:
        fromCrm?'':`<button class="btn sm" data-group-restore="${esc(g.id)}">Восстановить</button>`}</div>
      </article>`;
    }).join('');
    document.getElementById('app').innerHTML=shell(`<div class="mr-groups-page">
      <div class="mr-groups-heading"><div><h2>Учебные группы</h2><p class="muted">Постоянный состав, до 7 учеников, отдельные групповые занятия.</p></div>
      <button type="button" class="btn primary" id="mrCreateGroup">+ Создать группу</button></div>
      <div class="mr-group-cards">${cards||'<div class="card"><h3>Групп пока нет</h3><p class="muted">Создайте первую группу и добавьте в неё учеников.</p></div>'}</div>
      <p class="small muted">Группы с отметкой «Из CRM» редактируются в CRM и могут обновляться при синхронизации. Локальные группы Mathroom редактируются здесь. Состав уже созданного урока сохраняется отдельно.</p>
    </div>`,'Группы','Создание и управление учебными группами');
    bindShell();
    document.getElementById('mrCreateGroup').onclick=()=>openEditor();
    document.querySelectorAll('[data-group-edit]').forEach(b=>b.onclick=()=>openEditor(groupById(b.dataset.groupEdit)));
    document.querySelectorAll('[data-group-start]').forEach(b=>b.onclick=async()=>{
      b.disabled=true;
      try{await startQuickGroup(b.dataset.groupStart)}finally{b.disabled=false}
    });
    const setActive=async(id,active)=>{
      const {error}=await sb.from('mathroom_groups').update({active,updated_at:new Date().toISOString()}).eq('id',id);
      if(error)return fail(error);
      await reload();
      toast(active?'Группа восстановлена':'Группа перенесена в архив');
    };
    document.querySelectorAll('[data-group-archive]').forEach(b=>b.onclick=()=>{if(confirm('Перенести группу в архив? Ранее созданные уроки сохранятся.'))setActive(b.dataset.groupArchive,false)});
    document.querySelectorAll('[data-group-restore]').forEach(b=>b.onclick=()=>setActive(b.dataset.groupRestore,true));
  }

  window.MathroomGroups={render,openEditor,startQuickGroup,groupMembers};
})();
