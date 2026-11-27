-- P22-07 · P22-01-T4 · G-SB-05 · 09 §0.1, §0.9(d) · CLAUDE.md rule 4
-- Supabase's anon and authenticated roles (and PUBLIC) have no access to app schemas, and the app
-- roles cannot bypass RLS.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

create temporary view app_schema as
  select n.oid, n.nspname
  from pg_catalog.pg_namespace n
  where pg_catalog.pg_get_userbyid(n.nspowner) = 'postgres'
    and n.nspname not in ('_realtime', 'extensions', 'pgmq', 'supabase_migrations')
    and n.nspname not like 'pg\_%';

select plan(9);

select is_empty(
  $$ select s.nspname || ' -> ' || r.role
     from app_schema s cross join (values ('anon'), ('authenticated')) r(role)
     where has_schema_privilege(r.role, s.oid, 'USAGE') or has_schema_privilege(r.role, s.oid, 'CREATE') $$,
  'anon and authenticated have no USAGE or CREATE on any app schema'
);

select is_empty(
  $$ select format('%I.%I', s.nspname, c.relname) || ' -> ' || r.role
     from pg_catalog.pg_class c join app_schema s on s.oid = c.relnamespace
     cross join (values ('anon'), ('authenticated')) r(role)
     where c.relkind in ('r', 'p', 'v', 'm', 'f')
       and has_table_privilege(r.role, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') $$,
  'anon and authenticated have no privilege on any app table or view'
);

select is_empty(
  $$ select format('%I.%I', s.nspname, c.relname) || ' -> ' || r.role
     from pg_catalog.pg_class c join app_schema s on s.oid = c.relnamespace
     cross join (values ('anon'), ('authenticated')) r(role)
     where c.relkind = 'S' and has_sequence_privilege(r.role, c.oid, 'USAGE,SELECT,UPDATE') $$,
  'anon and authenticated have no privilege on any app sequence'
);

select is_empty(
  $$ select p.oid::regprocedure::text
     from pg_catalog.pg_proc p join app_schema s on s.oid = p.pronamespace
     where p.proacl is null  -- NULL = the built-in default, which grants EXECUTE to PUBLIC
        or exists (select from pg_catalog.aclexplode(p.proacl) a where a.grantee = 0)
        or has_function_privilege('anon', p.oid, 'EXECUTE')
        or has_function_privilege('authenticated', p.oid, 'EXECUTE') $$,
  'no app function is executable by PUBLIC, anon or authenticated'
);

select is_empty(
  $$ select coalesce(n.nspname::text, '(all schemas)') || ' ' || d.defaclobjtype::text
     from pg_catalog.pg_default_acl d
     left join pg_catalog.pg_namespace n on n.oid = d.defaclnamespace
     cross join lateral pg_catalog.aclexplode(d.defaclacl) a
     where (d.defaclnamespace = 0 or d.defaclnamespace in (select oid from app_schema))
       and a.grantee in (select oid from pg_catalog.pg_roles where rolname in ('anon', 'authenticated')) $$,
  'no default privileges hand app objects to anon or authenticated'
);

select is(
  (select count(*)::int from pg_catalog.pg_roles
   where rolname in ('app_user', 'app_platform', 'app_migrator', 'app_readonly')),
  4, 'the four app roles exist'
);

select is_empty(
  $$ select rolname from pg_catalog.pg_roles
     where rolname in ('app_user', 'app_platform', 'app_migrator', 'app_readonly')
       and (rolbypassrls or rolsuper) $$,
  'no app role is superuser or BYPASSRLS'
);

select is(
  (select rolcanlogin from pg_catalog.pg_roles where rolname = 'app_migrator'), false,
  'app_migrator cannot log in (CI only)'
);

select is_empty(
  $$ select s.nspname from app_schema s
     where not has_schema_privilege('app_user', s.oid, 'USAGE') $$,
  'app_user has USAGE on every app schema'
);

select * from finish();
rollback;
