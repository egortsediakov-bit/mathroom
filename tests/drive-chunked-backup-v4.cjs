'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../supabase/functions/drive-backup-chunks-v4/index.ts'),'utf8');
assert(src.includes('const PAGE=150;'),'pagination cap changed unexpectedly');
assert(src.includes('const SMOKE=TABLES.filter'),'isolated pilot mode missing');
assert(src.includes('const MAGIC=ENC.encode("MATHCHNK4")'),'archive format changed unexpectedly');
const list=src.match(/const rawTableSpec=\[([\s\S]*?)\];/);
assert(list,'table inventory missing');
const tables=[...list[1].matchAll(/"([^":]+):([^"]+)"/g)].map(x=>x[1]);
assert.equal(tables.length,56,'review table list against current prod schema');
assert.equal(new Set(tables).size,tables.length,'duplicate table in archive');
assert(!tables.includes('backup_runs')&&!tables.includes('backup_storage_items'),'exclude bookkeeping tables');
assert(src.includes('if(!secret||req.headers.get("x-backup-secret")!==secret)'),
  'deny requests without the server-side secret');
assert(src.includes('await verifiedFile(file,token,key,enc.sha,table.name,offset,rows.length)'),
  'every page must be read back and verified before checkpoint');
assert(src.includes('const recovered=await decodePayload(await readFile(file.id,token),key)'),
  'manifest must be verified');
assert(src.includes('.eq("phase",expectedPhase)'),'checkpoint must compare current phase');
assert(src.includes('complete:false'),'never promise asynchronous completion');
assert(src.includes('status:"success"'),'success status must only be set after verification');
assert(src.includes('No DDL, roles, auth schema or Storage') ||
       src.includes('no DDL, roles, auth schema or Storage'),
       'limitations must remain in manifest');
assert(!src.includes('auth.admin.deleteUser')&&!src.includes('.storage.remove('),
  'must not delete app content');
const storage=fs.readFileSync(path.join(__dirname,
  '../supabase/functions/storage-archive-verify-v1/index.ts'),'utf8');
assert(storage.includes('req.headers.get("x-backup-secret")'),'storage probe must require a secret');
assert(storage.includes('admin.storage.from(bucket).download(name)'),'verify source object');
assert(storage.includes('backup_storage_items'),'read only indexed backup object');
assert(storage.includes('record.drive_file_id'),'verify expected Drive file reference');
assert(storage.includes('crypto.subtle.decrypt'),'decrypt AES-GCM archive');
assert(storage.includes('await sha256(plain)!==liveHash'),'compare archive bytes with live SHA');
assert(!storage.includes('.remove(')&&!storage.includes('.delete('),
  'must not remove Storage or Drive objects');
const manifest=fs.readFileSync(path.join(__dirname,
  '../supabase/functions/storage-archive-index-v1/index.ts'),'utf8');
assert(manifest.includes('req.headers.get("x-backup-secret")'),
  'current Storage archive index must require server secret');
assert(manifest.includes('client.storage.from(bucket).list(prefix'),
  'index must enumerate active current storage objects');
assert(manifest.includes('current_file_differs_from_archive_index'),
  'index must reject stale archive metadata');
assert(manifest.includes('verifyDriveObjects'),
  'Drive object metadata must be checked');
assert(manifest.includes('await unpack(await download(file,bearer),crypt)'),
  'encrypted manifest must be downloaded and decrypted before success');
assert(!manifest.includes('storage.from(bucket).remove('),
  'must not delete current Storage objects');
const schema=fs.readFileSync(path.join(__dirname,
  '../supabase/functions/schema-catalog-backup-v1/index.ts'),'utf8');
assert(schema.includes('req.headers.get("x-backup-secret")'),'schema snapshot requires secret');
assert(schema.includes('encrypted_schema_catalog_verified:true'),'schema archive verification missing');
assert(schema.includes('await decode(await readFile(fileId,token),key)'),
  'must actually decrypt downloaded schema archive');
assert(schema.includes('executable_pg_dump:false'),
  'do not mistake catalog inventory for pg_dump');
const catalog=fs.readFileSync(path.join(__dirname,
  '../supabase/backup/schema_catalog_readonly_v1.sql'),'utf8');
for(const part of ['pg_get_functiondef','pg_get_constraintdef','pg_get_indexdef',
  'pg_get_triggerdef','pg_policies','role_table_grants','storage.buckets']){
  assert(catalog.includes(part),'catalog metadata missing: '+part);
}
const auth=fs.readFileSync(path.join(__dirname,
  '../supabase/functions/auth-user-index-v1/index.ts'),'utf8');
assert(auth.includes('req.headers.get("x-backup-secret")'),'Auth index requires secret');
assert(auth.includes('client.auth.admin.listUsers'),'only admin list user metadata');
assert(auth.includes('await decrypt(await download(file,token),secretKey)'),
  'Auth inventory must be decrypted for verification');
assert(auth.includes('includes_password_hashes:false')&&
       auth.includes('full_auth_restore_possible:false'),
  'Auth inventory must never be confused with real auth DB backup');
console.log('PASS drive-backup-v4 source safety tests:',tables.length,'application tables');
