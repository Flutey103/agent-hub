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
const MIGRATION = "supabase/migrations/20261227140000_high_isolation.sql";
const TABLES = [
  "tasks",
  "loops",
  "loop_steps",
  "loop_runs",
  "loop_approvals",
  "loop_reworks",
  "loop_files",
  "board_files",
  "artifacts",
  "facts",
  "file_comments",
  "handoff_notes",
  "activity",
  "tool_calls",
];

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

test("high isolation migration revokes leftover table privileges and guards claim_task", () => {
  const sql = readFileSync(resolve(root, MIGRATION), "utf8");
  assert.match(sql, /revoke truncate, trigger, references on table/);
  assert.match(sql, /owner_scope_user_id is not null/);
  assert.match(sql, /coalesce\(owner_user_id, created_by\)/);
  for (const table of TABLES) assert.match(sql, new RegExp(`public\\.${table}`));
});

test("authenticated keeps SELECT only, and claim_task honours owner_scope_user_id", { timeout: 120_000 }, async () => {
  const db = await database();
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values
      ($1, 'ada@example.com', '{"full_name":"Ada"}'),
      ($2, 'bea@example.com', '{"full_name":"Bea"}')`,
    [USER_A, USER_B],
  );
  const workspace = await db.query<{ id: string }>("select private.provision_personal_workspace($1::uuid) as id", [USER_A]);
  const workspaceId = workspace.rows[0].id;
  await db.query(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'member')`, [workspaceId, USER_B]);

  const privileges = await db.query<Record<string, boolean>>(
    `select
      has_table_privilege('authenticated', 'public.tasks', 'SELECT') as tasks_select,
      has_table_privilege('authenticated', 'public.tasks', 'TRUNCATE') as tasks_truncate,
      has_table_privilege('authenticated', 'public.tasks', 'TRIGGER') as tasks_trigger,
      has_table_privilege('authenticated', 'public.tasks', 'REFERENCES') as tasks_references,
      has_table_privilege('authenticated', 'public.artifacts', 'TRUNCATE') as artifacts_truncate,
      has_table_privilege('anon', 'public.tasks', 'TRUNCATE') as anon_truncate,
      has_table_privilege('anon', 'public.tasks', 'SELECT') as anon_select`,
  );
  assert.equal(privileges.rows[0].tasks_select, true);
  assert.equal(privileges.rows[0].tasks_truncate, false);
  assert.equal(privileges.rows[0].tasks_trigger, false);
  assert.equal(privileges.rows[0].tasks_references, false);
  assert.equal(privileges.rows[0].artifacts_truncate, false);
  assert.equal(privileges.rows[0].anon_truncate, false);
  assert.equal(privileges.rows[0].anon_select, false);

  for (const table of TABLES) {
    const row = await db.query<{ sel: boolean; trunc: boolean; trig: boolean; refs: boolean; ins: boolean }>(
      `select
        has_table_privilege('authenticated', $1, 'SELECT') as sel,
        has_table_privilege('authenticated', $1, 'TRUNCATE') as trunc,
        has_table_privilege('authenticated', $1, 'TRIGGER') as trig,
        has_table_privilege('authenticated', $1, 'REFERENCES') as refs,
        has_table_privilege('authenticated', $1, 'INSERT') as ins`,
      [`public.${table}`],
    );
    assert.equal(row.rows[0].sel, true, `${table} SELECT`);
    assert.equal(row.rows[0].trunc, false, `${table} TRUNCATE`);
    assert.equal(row.rows[0].trig, false, `${table} TRIGGER`);
    assert.equal(row.rows[0].refs, false, `${table} REFERENCES`);
    assert.equal(row.rows[0].ins, false, `${table} INSERT`);
  }

  const agentA = await db.query<{ id: string }>(
    `insert into agents (workspace_id, slug, name, provider, created_by, owner_user_id) values ($1, 'ada-bot', 'Ada bot', 'other', $2, $2) returning id`,
    [workspaceId, USER_A],
  );
  const agentB = await db.query<{ id: string }>(
    `insert into agents (workspace_id, slug, name, provider, created_by, owner_user_id) values ($1, 'bea-bot', 'Bea bot', 'other', $2, $2) returning id`,
    [workspaceId, USER_B],
  );
  const scoped = await db.query<{ id: string }>(
    `insert into tasks (workspace_id, title, brief, created_by, owner_scope_user_id, status, is_human)
     values ($1, 'Ada scoped', 'Private queue', $2, $2, 'queued', false) returning id`,
    [workspaceId, USER_A],
  );
  const visible = await db.query<{ id: string }>("select id from tasks_for_agent($1)", [agentB.rows[0].id]);
  assert.equal(visible.rows.some((row) => row.id === scoped.rows[0].id), false);

  const stolen = await db.query<{ id: string | null }>("select (claim_task($1, $2, 30)).id as id", [scoped.rows[0].id, agentB.rows[0].id]);
  assert.equal(stolen.rows[0].id, null);
  const stillQueued = await db.query<{ status: string; claimed_by: string | null }>("select status, claimed_by from tasks where id = $1", [scoped.rows[0].id]);
  assert.equal(stillQueued.rows[0].status, "queued");
  assert.equal(stillQueued.rows[0].claimed_by, null);

  const claimed = await db.query<{ id: string | null }>("select (claim_task($1, $2, 30)).id as id", [scoped.rows[0].id, agentA.rows[0].id]);
  assert.equal(claimed.rows[0].id, scoped.rows[0].id);

  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_B]);
    await tx.exec("set local role authenticated");
    await assert.rejects(() => tx.query("truncate table tasks"));
  });

  await db.close();
});
