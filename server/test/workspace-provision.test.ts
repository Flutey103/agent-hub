import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const root = resolve(import.meta.dirname, "../..");

async function database(): Promise<PGlite> {
  const db = new PGlite({ extensions: { pg_trgm, pgcrypto } });
  await db.exec(`
    create schema if not exists auth;
    create table auth.users (
      id uuid primary key,
      email text,
      raw_user_meta_data jsonb not null default '{}'::jsonb
    );
    create or replace function auth.uid() returns uuid
    language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
      if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
    end $$;
    create publication supabase_realtime;
  `);
  const dir = resolve(root, "supabase/migrations");
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(resolve(dir, file), "utf8"));
  }
  return db;
}

test("a new user with no invite gets one owned workspace", { timeout: 120_000 }, async () => {
  const db = await database();
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values ($1, 'ada@example.com', '{"full_name":"Ada"}')`,
    [USER_A],
  );
  const owned = await db.query<{ id: string; slug: string; role: string; n: number }>(
    `select w.id, w.slug, m.role, count(*) over ()::int as n
     from workspaces w
     join workspace_members m on m.workspace_id = w.id
     where m.user_id = $1 and w.archived_at is null`,
    [USER_A],
  );
  assert.equal(owned.rows.length, 1);
  assert.equal(owned.rows[0].role, "owner");
  assert.equal(owned.rows[0].slug, "personal-111111111111");
  assert.equal(owned.rows[0].n, 1);
  const profile = await db.query<{ display_name: string }>("select display_name from profiles where user_id = $1", [USER_A]);
  assert.equal(profile.rows[0].display_name, "Ada");
  await db.close();
});

test("a user with invite_id gets no workspace until the invite is accepted", { timeout: 120_000 }, async () => {
  const db = await database();
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values ($1, 'ada@example.com', '{"full_name":"Ada"}')`,
    [USER_A],
  );
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values ($1, 'bea@example.com', '{"full_name":"Bea","invite_id":"invite-1"}')`,
    [USER_B],
  );
  const before = await db.query<{ n: number }>("select count(*)::int as n from workspace_members where user_id = $1", [USER_B]);
  assert.equal(before.rows[0].n, 0);
  const profile = await db.query<{ n: number }>("select count(*)::int as n from profiles where user_id = $1", [USER_B]);
  assert.equal(profile.rows[0].n, 1);
  const workspace = await db.query<{ id: string }>("select id from workspaces where created_by = $1", [USER_A]);
  await db.query(
    `insert into workspace_invites (workspace_id, email, role, token_hash, invited_by, expires_at, status)
     values ($1, 'bea@example.com', 'member', 'hash-bea', $2, now() + interval '7 days', 'pending')`,
    [workspace.rows[0].id, USER_A],
  );
  const invite = await db.query<{ id: string }>("select id from workspace_invites where email = 'bea@example.com'");
  await db.query("select public.accept_workspace_invite($1, $2, 'bea@example.com')", [invite.rows[0].id, USER_B]);
  const after = await db.query<{ workspace_id: string; role: string }>(
    "select workspace_id, role from workspace_members where user_id = $1",
    [USER_B],
  );
  assert.equal(after.rows.length, 1);
  assert.equal(after.rows[0].workspace_id, workspace.rows[0].id);
  assert.equal(after.rows[0].role, "member");
  const personal = await db.query<{ n: number }>("select count(*)::int as n from workspaces where created_by = $1", [USER_B]);
  assert.equal(personal.rows[0].n, 0);
  await db.close();
});

test("several active workspaces coexist and the single-active index is gone", { timeout: 120_000 }, async () => {
  const db = await database();
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values
      ($1, 'ada@example.com', '{"full_name":"Ada"}'),
      ($2, 'bea@example.com', '{"full_name":"Bea"}')`,
    [USER_A, USER_B],
  );
  const active = await db.query<{ n: number }>("select count(*)::int as n from workspaces where archived_at is null");
  assert.equal(active.rows[0].n, 2);
  const index = await db.query<{ indexdef: string }>(
    "select indexdef from pg_indexes where schemaname = 'public' and tablename = 'workspaces'",
  );
  assert.equal(index.rows.some((row) => row.indexdef.includes("((true))") || row.indexdef.includes("workspaces_one_active_idx")), false);
  const privileges = await db.query<{
    anon_truncate: boolean;
    auth_truncate: boolean;
    anon_trigger: boolean;
    auth_references: boolean;
    members_trigger: boolean;
  }>(
    `select
      has_table_privilege('anon', 'public.workspaces', 'TRUNCATE') as anon_truncate,
      has_table_privilege('authenticated', 'public.workspaces', 'TRUNCATE') as auth_truncate,
      has_table_privilege('anon', 'public.workspaces', 'TRIGGER') as anon_trigger,
      has_table_privilege('authenticated', 'public.workspaces', 'REFERENCES') as auth_references,
      has_table_privilege('authenticated', 'public.workspace_members', 'TRIGGER') as members_trigger`,
  );
  assert.equal(privileges.rows[0].anon_truncate, false);
  assert.equal(privileges.rows[0].auth_truncate, false);
  assert.equal(privileges.rows[0].anon_trigger, false);
  assert.equal(privileges.rows[0].auth_references, false);
  assert.equal(privileges.rows[0].members_trigger, false);
  const guard = await db.query<{ def: string }>(
    `select pg_get_functiondef(p.oid) as def
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'private' and p.proname = 'provision_personal_workspace'`,
  );
  assert.match(guard.rows[0].def, /existing is null/);
  assert.match(guard.rows[0].def, /raise;/);
  await db.close();
});

test("an archived personal workspace stays archived and a new one is created", { timeout: 120_000 }, async () => {
  const db = await database();
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values ($1, 'ada@example.com', '{"full_name":"Ada"}')`,
    [USER_A],
  );
  const first = await db.query<{ id: string }>("select id from workspaces where created_by = $1", [USER_A]);
  await db.query("update workspaces set archived_at = now() where id = $1", [first.rows[0].id]);
  const created = await db.query<{ id: string }>("select private.provision_personal_workspace($1) as id", [USER_A]);
  assert.notEqual(created.rows[0].id, first.rows[0].id);
  const rows = await db.query<{ id: string; archived_at: string | null }>(
    "select id, archived_at from workspaces where created_by = $1 order by archived_at nulls last",
    [USER_A],
  );
  assert.equal(rows.rows.length, 2);
  assert.ok(rows.rows.some((row) => row.id === first.rows[0].id && row.archived_at));
  assert.ok(rows.rows.some((row) => row.id === created.rows[0].id && row.archived_at == null));
  const members = await db.query<{ n: number; blanks: number }>(
    "select count(*)::int as n, count(*) filter (where workspace_id is null)::int as blanks from workspace_members where user_id = $1",
    [USER_A],
  );
  assert.equal(members.rows[0].n, 2);
  assert.equal(members.rows[0].blanks, 0);
  await db.close();
});
