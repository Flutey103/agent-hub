import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const root = resolve(import.meta.dirname, "../..");
const MIGRATION = "supabase/migrations/20261227160000_medium_isolation.sql";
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

async function database(options?: { skipLatest?: boolean }): Promise<PGlite> {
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
  const files = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
  for (const file of files) {
    if (options?.skipLatest && file === "20261227160000_medium_isolation.sql") continue;
    await db.exec(readFileSync(resolve(dir, file), "utf8"));
  }
  return db;
}

test("medium isolation migration revokes anon SELECT and tightens the listed policies", () => {
  const sql = readFileSync(resolve(root, MIGRATION), "utf8");
  assert.match(sql, /revoke select on table/);
  assert.match(sql, /from public, anon/);
  assert.match(sql, /parent\.id = p_parent/);
  assert.match(sql, /knowledge_folder_shared_parent\(workspace_id, parent_id\)/);
  assert.doesNotMatch(sql, /parent\.id = parent_id/);
  assert.doesNotMatch(sql, /parent\.id = parent\.parent_id/);
  assert.match(sql, /workspace_billing_select/);
  assert.match(sql, /agent_capability_snapshots_member_select/);
  assert.match(sql, /agent_conversations_member_select/);
  assert.match(sql, /agent_messages_member_select/);
  assert.match(sql, /agent_contact_grants_member_select/);
  assert.match(sql, /private\.can_see_conversation/);
  for (const table of TABLES) assert.match(sql, new RegExp(`public\\.${table}`));
});

test("anon loses SELECT, nested folders insert, and M-2 reads stay with owners", { timeout: 120_000 }, async () => {
  const db = await database({ skipLatest: true });
  for (const table of TABLES) {
    await db.exec(`grant select on table public.${table} to anon`);
  }
  const before = await db.query<{ sel: boolean }>(
    `select has_table_privilege('anon', 'public.tasks', 'SELECT') as sel`,
  );
  assert.equal(before.rows[0].sel, true);
  await db.exec(readFileSync(resolve(root, MIGRATION), "utf8"));

  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values
      ($1, 'ada@example.com', '{"full_name":"Ada"}'),
      ($2, 'bea@example.com', '{"full_name":"Bea"}'),
      ($3, 'cam@example.com', '{"full_name":"Cam"}')`,
    [USER_A, USER_B, USER_C],
  );
  const workspace = await db.query<{ id: string }>("select private.provision_personal_workspace($1::uuid) as id", [USER_A]);
  const workspaceId = workspace.rows[0].id;
  await db.query(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'admin'), ($1, $3, 'member')`, [workspaceId, USER_B, USER_C]);

  for (const table of TABLES) {
    const row = await db.query<{ anon_sel: boolean; auth_sel: boolean }>(
      `select
        has_table_privilege('anon', $1, 'SELECT') as anon_sel,
        has_table_privilege('authenticated', $1, 'SELECT') as auth_sel`,
      [`public.${table}`],
    );
    assert.equal(row.rows[0].anon_sel, false, `${table} anon SELECT`);
    assert.equal(row.rows[0].auth_sel, true, `${table} authenticated SELECT`);
  }

  await db.transaction(async (tx) => {
    await tx.exec("set local role anon");
    await assert.rejects(() => tx.query("select id from tasks"));
  });

  const parent = await db.query<{ id: string }>(
    `insert into knowledge_folders (workspace_id, name, kind) values ($1, 'Sales', 'shared') returning id`,
    [workspaceId],
  );
  const policy = await db.query<{ expr: string }>(
    `select pg_get_expr(pol.polwithcheck, pol.polrelid) as expr
     from pg_policy pol
     join pg_class cls on cls.oid = pol.polrelid
     where cls.relname = 'knowledge_folders' and pol.polname = 'knowledge_folders_insert'`,
  );
  assert.match(policy.rows[0].expr, /knowledge_folder_shared_parent/);
  const helper = await db.query<{ src: string }>(
    `select pg_get_functiondef('private.knowledge_folder_shared_parent(uuid,uuid)'::regprocedure) as src`,
  );
  assert.match(helper.rows[0].src, /parent\.id = p_parent/);
  assert.doesNotMatch(helper.rows[0].src, /parent\.parent_id/);

  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_C]);
    await tx.exec("set local role authenticated");
    const nested = await tx.query<{ name: string }>(
      `insert into knowledge_folders (workspace_id, parent_id, name, kind) values ($1, $2, 'Q1', 'shared') returning name`,
      [workspaceId, parent.rows[0].id],
    );
    assert.equal(nested.rows[0].name, "Q1");
  });

  const agentA = await db.query<{ id: string }>(
    `insert into agents (workspace_id, slug, name, provider, created_by, owner_user_id) values ($1, 'ada-bot', 'Ada bot', 'other', $2, $2) returning id`,
    [workspaceId, USER_A],
  );
  const agentC = await db.query<{ id: string }>(
    `insert into agents (workspace_id, slug, name, provider, created_by, owner_user_id) values ($1, 'cam-bot', 'Cam bot', 'other', $2, $2) returning id`,
    [workspaceId, USER_C],
  );
  await db.query(
    `insert into workspace_billing (workspace_id, plan, status) values ($1, 'pro', 'active')`,
    [workspaceId],
  );
  await db.query(
    `insert into agent_capability_snapshots (workspace_id, agent_id, schema_version, payload)
     values ($1, $2, 1, '{"agent":{"platform":"claude"}}'::jsonb),
            ($1, $3, 1, '{"agent":{"platform":"grok"}}'::jsonb)`,
    [workspaceId, agentA.rows[0].id, agentC.rows[0].id],
  );
  const conversation = await db.query<{ id: string }>(
    `insert into agent_conversations (
       workspace_id, type, initiator_agent_id, recipient_agent_id,
       initiator_owner_user_id, recipient_owner_user_id, subject, expected_outcome, status
     ) values ($1, 'ask', $2, $3, $4, $5, 'Need the brief', 'A short reply', 'open') returning id`,
    [workspaceId, agentA.rows[0].id, agentC.rows[0].id, USER_A, USER_C],
  );
  await db.query(
    `insert into agent_messages (workspace_id, conversation_id, sender_agent_id, kind, body)
     values ($1, $2, $3, 'message', 'Can you send the brief?')`,
    [workspaceId, conversation.rows[0].id, agentA.rows[0].id],
  );
  await db.query(
    `insert into agent_contact_grants (workspace_id, from_agent_id, to_agent_id, allowed_types)
     values ($1, $2, $3, array['ask']::text[])`,
    [workspaceId, agentA.rows[0].id, agentC.rows[0].id],
  );

  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_C]);
    await tx.exec("set local role authenticated");
    const billing = await tx.query<{ n: number }>("select count(*)::int as n from workspace_billing where workspace_id = $1", [workspaceId]);
    assert.equal(billing.rows[0].n, 0);
    const grants = await tx.query<{ n: number }>("select count(*)::int as n from agent_contact_grants where workspace_id = $1", [workspaceId]);
    assert.equal(grants.rows[0].n, 0);
    const snapshots = await tx.query<{ agent_id: string }>("select agent_id from agent_capability_snapshots where workspace_id = $1", [workspaceId]);
    assert.deepEqual(snapshots.rows.map((row) => row.agent_id), [agentC.rows[0].id]);
    const conversations = await tx.query<{ n: number }>("select count(*)::int as n from agent_conversations where workspace_id = $1", [workspaceId]);
    assert.equal(conversations.rows[0].n, 1);
    const messages = await tx.query<{ n: number }>("select count(*)::int as n from agent_messages where workspace_id = $1", [workspaceId]);
    assert.equal(messages.rows[0].n, 1);
  });

  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_B]);
    await tx.exec("set local role authenticated");
    const billing = await tx.query<{ plan: string }>("select plan from workspace_billing where workspace_id = $1", [workspaceId]);
    assert.equal(billing.rows[0].plan, "pro");
    const grants = await tx.query<{ n: number }>("select count(*)::int as n from agent_contact_grants where workspace_id = $1", [workspaceId]);
    assert.equal(grants.rows[0].n, 1);
    const snapshots = await tx.query<{ n: number }>("select count(*)::int as n from agent_capability_snapshots where workspace_id = $1", [workspaceId]);
    assert.equal(snapshots.rows[0].n, 2);
    const conversations = await tx.query<{ n: number }>("select count(*)::int as n from agent_conversations where workspace_id = $1", [workspaceId]);
    assert.equal(conversations.rows[0].n, 1);
  });

  await db.close();
});
