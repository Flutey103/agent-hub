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
const MIGRATION = "supabase/migrations/20261227120000_critical_rls_isolation.sql";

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

test("C-1 migration SQL drops member writes and scopes private reads", () => {
  const sql = readFileSync(resolve(root, MIGRATION), "utf8");
  assert.match(sql, /drop policy if exists tasks_member_all/);
  assert.match(sql, /drop policy if exists board_files_member_all/);
  assert.match(sql, /drop policy if exists loop_files_member_all/);
  assert.match(sql, /drop policy if exists artifacts_member_all/);
  assert.match(sql, /create policy tasks_member_select/);
  assert.match(sql, /create policy board_files_owner_select/);
  assert.match(sql, /revoke insert, update, delete on table/);
  assert.doesNotMatch(sql, /for all to authenticated/);
});

test("C-1 RLS hides another member's private rows and blocks direct writes", { timeout: 120_000 }, async () => {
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

  const agentA = await db.query<{ id: string }>(
    `insert into agents (workspace_id, slug, name, provider, created_by, owner_user_id) values ($1, 'ada-bot', 'Ada bot', 'other', $2, $2) returning id`,
    [workspaceId, USER_A],
  );
  const agentB = await db.query<{ id: string }>(
    `insert into agents (workspace_id, slug, name, provider, created_by, owner_user_id) values ($1, 'bea-bot', 'Bea bot', 'other', $2, $2) returning id`,
    [workspaceId, USER_B],
  );
  const taskA = await db.query<{ id: string }>(
    `insert into tasks (workspace_id, title, brief, created_by, assignee_agent_id, status) values ($1, 'Ada task', 'Private brief', $2, $3, 'queued') returning id`,
    [workspaceId, USER_A, agentA.rows[0].id],
  );
  const taskB = await db.query<{ id: string }>(
    `insert into tasks (workspace_id, title, brief, created_by, assignee_agent_id, status) values ($1, 'Bea task', 'Bea brief', $2, $3, 'queued') returning id`,
    [workspaceId, USER_B, agentB.rows[0].id],
  );
  const boardA = await db.query<{ id: string }>(
    `insert into board_tasks (workspace_id, owner_user_id, title, source) values ($1, $2, 'Ada board', 'email') returning id`,
    [workspaceId, USER_A],
  );
  await db.query(
    `insert into board_files (workspace_id, board_task_id, name, content_type, size_bytes, storage_path)
     values ($1, $2, 'secret.txt', 'text/plain', 12, 'ws/secret.txt')`,
    [workspaceId, boardA.rows[0].id],
  );
  await db.query(
    `insert into artifacts (workspace_id, key, title, content, task_id, created_by_agent) values ($1, 'ada-private', 'Private', 'secret artifact', $2, $3)`,
    [workspaceId, taskA.rows[0].id, agentA.rows[0].id],
  );
  await db.query(`insert into artifacts (workspace_id, key, title, content) values ($1, 'brand-voice', 'Voice', 'shared')`, [workspaceId]);
  const loop = await db.query<{ id: string }>(
    `insert into loops (workspace_id, slug, name, stages) values ($1, 'weekly', 'Weekly', '[]'::jsonb) returning id`,
    [workspaceId],
  );
  const run = await db.query<{ id: string }>(
    `insert into loop_runs (workspace_id, loop_id, status) values ($1, $2, 'running') returning id`,
    [workspaceId, loop.rows[0].id],
  );
  await db.query(
    `insert into loop_steps (workspace_id, loop_id, position, kind, title, instructions, agent_id) values ($1, $2, 0, 'agent', 'Write', 'Do it', $3)`,
    [workspaceId, loop.rows[0].id, agentA.rows[0].id],
  );
  await db.query(
    `insert into loop_files (workspace_id, loop_id, loop_run_id, task_id, name, content_type, size_bytes, storage_path, created_by_agent)
     values ($1, $2, $3, $4, 'run.md', 'text/markdown', 8, 'ws/run.md', $5)`,
    [workspaceId, loop.rows[0].id, run.rows[0].id, taskA.rows[0].id, agentA.rows[0].id],
  );

  const writes = await db.query<{ tasks_insert: boolean; artifacts_update: boolean; board_files_delete: boolean; loop_files_insert: boolean; tasks_select: boolean }>(
    `select
      has_table_privilege('authenticated', 'public.tasks', 'INSERT') as tasks_insert,
      has_table_privilege('authenticated', 'public.artifacts', 'UPDATE') as artifacts_update,
      has_table_privilege('authenticated', 'public.board_files', 'DELETE') as board_files_delete,
      has_table_privilege('authenticated', 'public.loop_files', 'INSERT') as loop_files_insert,
      has_table_privilege('authenticated', 'public.tasks', 'SELECT') as tasks_select`,
  );
  assert.equal(writes.rows[0].tasks_insert, false);
  assert.equal(writes.rows[0].artifacts_update, false);
  assert.equal(writes.rows[0].board_files_delete, false);
  assert.equal(writes.rows[0].loop_files_insert, false);
  assert.equal(writes.rows[0].tasks_select, true);

  const policies = await db.query<{ polname: string; cmd: string }>(
    `select pol.polname, pol.polcmd as cmd
     from pg_policy pol
     join pg_class cls on cls.oid = pol.polrelid
     where cls.relname in ('tasks','board_files','loop_files','artifacts')
     order by pol.polname`,
  );
  assert.equal(policies.rows.some((row) => row.polname.endsWith("_member_all")), false);
  assert.equal(policies.rows.some((row) => row.cmd === "*"), false);

  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_B]);
    await tx.exec("set local role authenticated");
    const tasks = await tx.query<{ title: string }>("select title from tasks where workspace_id = $1 order by title", [workspaceId]);
    assert.deepEqual(tasks.rows.map((row) => row.title), ["Bea task"]);
    const files = await tx.query<{ n: number }>("select count(*)::int as n from board_files where workspace_id = $1", [workspaceId]);
    assert.equal(files.rows[0].n, 0);
    const artifacts = await tx.query<{ key: string }>("select key from artifacts where workspace_id = $1 order by key", [workspaceId]);
    assert.deepEqual(artifacts.rows.map((row) => row.key), ["brand-voice"]);
    const loopFiles = await tx.query<{ n: number }>("select count(*)::int as n from loop_files where workspace_id = $1", [workspaceId]);
    assert.equal(loopFiles.rows[0].n, 0);
    await assert.rejects(() => tx.query(`insert into tasks (workspace_id, title, brief) values ($1, 'Nope', 'No')`, [workspaceId]));
    await assert.rejects(() => tx.query(`update tasks set brief = 'hacked' where id = $1`, [taskA.rows[0].id]));
    await assert.rejects(() => tx.query(`delete from board_files where workspace_id = $1`, [workspaceId]));
  });

  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_A]);
    await tx.exec("set local role authenticated");
    const tasks = await tx.query<{ n: number }>("select count(*)::int as n from tasks where workspace_id = $1", [workspaceId]);
    assert.equal(tasks.rows[0].n, 2);
    const files = await tx.query<{ n: number }>("select count(*)::int as n from board_files where workspace_id = $1", [workspaceId]);
    assert.equal(files.rows[0].n, 1);
    const artifacts = await tx.query<{ n: number }>("select count(*)::int as n from artifacts where workspace_id = $1", [workspaceId]);
    assert.equal(artifacts.rows[0].n, 2);
    const loopFiles = await tx.query<{ n: number }>("select count(*)::int as n from loop_files where workspace_id = $1", [workspaceId]);
    assert.equal(loopFiles.rows[0].n, 1);
    const own = await tx.query<{ title: string }>("select title from tasks where id = $1", [taskB.rows[0].id]);
    assert.equal(own.rows[0]?.title, "Bea task");
  });

  await db.close();
});
