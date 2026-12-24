-- DO NOT DISPLAY THIS QUERY'S RESULT: contains sensitive auth.users encrypted_password hashes.
-- Use only as nested SELECT in the server-secret protected net.http_post call
-- to auth-core-backup-v1. Its result must be encrypted immediately on Drive.
-- No active sessions, refresh tokens, email confirmation, recovery or one-time tokens.
select jsonb_build_object(
 'format','mathroom-auth-core-v1',
 'captured_at',now(),
 'users',(select coalesce(jsonb_agg(
    to_jsonb(u)
      - 'confirmation_token'
      - 'recovery_token'
      - 'email_change_token_new'
      - 'email_change_token_current'
      - 'phone_change_token'
      - 'reauthentication_token'
    order by u.id),'[]'::jsonb) from auth.users u),
 'identities',(select coalesce(jsonb_agg(to_jsonb(i) order by i.user_id,i.id),
    '[]'::jsonb) from auth.identities i),
 'mfa_factors',(select coalesce(jsonb_agg(to_jsonb(f) order by f.id),
    '[]'::jsonb) from auth.mfa_factors f),
 'sso_providers',(select coalesce(jsonb_agg(to_jsonb(p) order by p.id),
    '[]'::jsonb) from auth.sso_providers p),
 'sso_domains',(select coalesce(jsonb_agg(to_jsonb(d) order by d.id),
    '[]'::jsonb) from auth.sso_domains d)
) as snapshot