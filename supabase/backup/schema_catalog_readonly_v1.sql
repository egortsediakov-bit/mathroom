-- Read-only pg_catalog inventory for encrypted private Drive export.
-- No app rows, no credentials or backup Cron commands.
-- This is NOT a pg_dump or ready-to-execute DDL.
select jsonb_build_object(
'format','mathroom-schema-catalog-v1',
'captured_at',now(),
'postgres_version',current_setting('server_version'),
'tables',(select coalesce(jsonb_agg(jsonb_build_object(
  'name',c.relname,'owner',pg_get_userbyid(c.relowner),
  'rls_enabled',c.relrowsecurity,'force_rls',c.relforcerowsecurity,
  'columns',(select jsonb_agg(jsonb_build_object(
     'column',a.attname,'type',format_type(a.atttypid,a.atttypmod),
     'not_null',a.attnotnull,'identity',a.attidentity,'generated',a.attgenerated,
     'default',pg_get_expr(d.adbin,d.adrelid)
   ) order by a.attnum) from pg_attribute a
     left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
    where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped)
) order by c.relname),'[]'::jsonb)
 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind in ('r','p')),
'views',(select coalesce(jsonb_agg(jsonb_build_object(
 'name',c.relname,'kind',c.relkind,'definition',pg_get_viewdef(c.oid,true)
 ) order by c.relname),'[]'::jsonb)
 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind in ('v','m')),
'functions',(select coalesce(jsonb_agg(jsonb_build_object(
 'name',p.proname,'identity_args',pg_get_function_identity_arguments(p.oid),
 'owner',pg_get_userbyid(p.proowner),
 'definition',pg_get_functiondef(p.oid),
 'permissions',p.proacl::text
 ) order by p.proname),'[]'::jsonb)
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.prokind in ('f','p')),
'constraints',(select coalesce(jsonb_agg(jsonb_build_object(
 'table',c.relname,'name',con.conname,'type',con.contype,
 'definition',pg_get_constraintdef(con.oid,true)
 ) order by c.relname,con.conname),'[]'::jsonb)
 from pg_constraint con join pg_class c on c.oid=con.conrelid
 join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public'),
'indexes',(select coalesce(jsonb_agg(jsonb_build_object(
 'table',c.relname,'name',idx.relname,'definition',pg_get_indexdef(i.indexrelid)
 ) order by c.relname,idx.relname),'[]'::jsonb)
 from pg_index i join pg_class c on c.oid=i.indrelid
 join pg_class idx on idx.oid=i.indexrelid
 join pg_namespace n on n.oid=c.relnamespace where n.nspname='public'),
'triggers',(select coalesce(jsonb_agg(jsonb_build_object(
 'schema',n.nspname,'table',c.relname,'name',t.tgname,
 'definition',pg_get_triggerdef(t.oid,true)
 ) order by n.nspname,c.relname,t.tgname),'[]'::jsonb)
 from pg_trigger t join pg_class c on c.oid=t.tgrelid
 join pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('public','auth','storage') and not t.tgisinternal),
'policies',(select coalesce(jsonb_agg(to_jsonb(p) order by p.schemaname,p.tablename,p.policyname),'[]'::jsonb)
 from pg_policies p where p.schemaname in ('public','storage','auth','realtime')),
'grants',(select coalesce(jsonb_agg(jsonb_build_object(
 'table',table_name,'privilege',privilege_type,'grantee',grantee,'grantor',grantor
 ) order by table_name,grantee,privilege_type),'[]'::jsonb)
 from information_schema.role_table_grants
 where table_schema='public'),
'enums',(select coalesce(jsonb_agg(jsonb_build_object(
 'name',typ.typname,'label',e.enumlabel,'position',e.enumsortorder
 ) order by typ.typname,e.enumsortorder),'[]'::jsonb)
 from pg_enum e join pg_type typ on typ.oid=e.enumtypid
 join pg_namespace n on n.oid=typ.typnamespace where n.nspname='public'),
'extensions',(select coalesce(jsonb_agg(jsonb_build_object(
  'name',extname,'version',extversion,'schema',n.nspname
 ) order by extname),'[]'::jsonb)
 from pg_extension x join pg_namespace n on n.oid=x.extnamespace),
'storage_buckets',(select coalesce(jsonb_agg(jsonb_build_object(
 'id',id,'name',name,'public',public,'file_size_limit',file_size_limit,
 'allowed_mime_types',allowed_mime_types
 ) order by id),'[]'::jsonb) from storage.buckets)
) as snapshot