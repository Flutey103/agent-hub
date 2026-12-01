import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
  for (const file of [
    "supabase/migrations/20261109000000_init.sql",
    "supabase/migrations/20261109120000_security_hardening.sql",
    "supabase/migrations/20261126120000_workspaces.sql",
    "supabase/migrations/20261128120000_provision_personal_workspace.sql",
    "supabase/migrations/20261128130000_agent_avatars.sql",
    "supabase/migrations/20261128150000_agent_avatar_source.sql",
    "supabase/migrations/20261128160000_agent_connection_key.sql",
    "supabase/migrations/20261128170000_task_created_by.sql",
    "supabase/migrations/20261128180000_agent_connection_key_select.sql",
    "supabase/migrations/20261129120000_personal_task_board.sql",
    "supabase/migrations/20261129140000_board_assign_to_self.sql",
    "supabase/migrations/20261129160000_loop_steps.sql",
    "supabase/migrations/20261129180000_file_comments_rework.sql",
    "supabase/migrations/20261129190000_loop_schedules.sql",
    "supabase/migrations/20261129220000_agent_check_ins.sql",
    "supabase/migrations/20261129230000_loop_overlap.sql",
    "supabase/migrations/20261129250000_agent_capabilities.sql",
    "supabase/migrations/20261129300000_service_notice_kind.sql",
    "supabase/migrations/20261129310000_design_systems.sql",
    "supabase/migrations/20261130193000_task_completed_by_agent.sql",
    "supabase/migrations/20261130200000_knowledge.sql",
    "supabase/migrations/20261130210000_knowledge_general.sql",
    "supabase/migrations/20261130220000_loop_delivery.sql",
    "supabase/migrations/20261130230000_design_logos.sql",
    "supabase/migrations/20261201120000_agent_messages.sql",
    "supabase/migrations/20261201140000_agent_check_ins.sql",
  ]) {
    await db.exec(readFileSync(resolve(root, file), "utf8"));
  }
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values
      ($1, 'ada@example.com', '{"full_name":"Ada"}'),
      ($2, 'bea@example.com', '{"full_name":"Bea"}')`,
    [USER_A, USER_B],
  );
  return db;
}

test("RLS and hub functions refuse cross-tenant access", { timeout: 120_000 }, async () => {
  const db = await database();
  const workspaces = await db.query<{ id: string; slug: string; created_by: string }>(
    "select id, slug, created_by from workspaces order by slug",
  );
  assert.equal(workspaces.rows.length, 2);
  const workspaceA = workspaces.rows.find((row) => row.created_by === USER_A);
  const workspaceB = workspaces.rows.find((row) => row.created_by === USER_B);
  assert.ok(workspaceA && workspaceB);
  assert.equal(workspaceA.slug, "personal-111111111111");
  const provision = await db.query<{ n: number }>(
    "select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'provision_personal_workspace'",
  );
  assert.equal(provision.rows[0].n, 1);
  const completer = await db.query<{ column_name: string }>(
    "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'tasks' and column_name = 'completed_by_agent_id'",
  );
  assert.equal(completer.rows.length, 1);

  const again = await db.query<{ id: string }>("select private.provision_personal_workspace($1::uuid) as id", [USER_A]);
  assert.equal(again.rows[0].id, workspaceA.id);
  const count = await db.query<{ n: number }>("select count(*)::int as n from workspaces where created_by = $1", [USER_A]);
  assert.equal(count.rows[0].n, 1);

  const agentA = await db.query<{ id: string }>(
    `insert into agents (workspace_id, slug, name, provider, capabilities, api_key_hash)
     values ($1, 'alpha', 'Alpha', 'other', array['editing'], 'hash-a') returning id`,
    [workspaceA.id],
  );
  const agentB = await db.query<{ id: string }>(
    `insert into agents (workspace_id, slug, name, provider, capabilities)
     values ($1, 'alpha', 'Beta', 'other', array['editing']) returning id`,
    [workspaceB.id],
  );
  const taskA = await db.query<{ id: string }>(
    `insert into tasks (workspace_id, title, brief, assignee_capability) values ($1, 'A task', 'do it', 'editing') returning id`,
    [workspaceA.id],
  );
  const taskB = await db.query<{ id: string }>(
    `insert into tasks (workspace_id, title, brief) values ($1, 'B task', 'leave it') returning id`,
    [workspaceB.id],
  );
  await db.query(`insert into artifacts (workspace_id, key, title, content) values ($1, 'brand-voice', 'Voice', 'a'), ($2, 'brand-voice', 'Voice', 'b')`, [
    workspaceA.id,
    workspaceB.id,
  ]);
  await db.query(`insert into facts (workspace_id, statement) values ($1, 'fact a')`, [workspaceA.id]);
  await db.query(`insert into handoff_notes (workspace_id, task_id, summary) values ($1, $2, 'note a')`, [workspaceA.id, taskA.rows[0].id]);
  await db.query(`insert into loops (workspace_id, slug, name, stages) values ($1, 'weekly', 'Weekly', '[]'::jsonb)`, [workspaceA.id]);
  const loop = await db.query<{ id: string }>("select id from loops where workspace_id = $1", [workspaceA.id]);
  await db.query(`insert into loop_runs (workspace_id, loop_id) values ($1, $2)`, [workspaceA.id, loop.rows[0].id]);
  await assert.rejects(() => db.query(`insert into loop_runs (workspace_id, loop_id) values ($1, $2)`, [workspaceA.id, loop.rows[0].id]));
  await db.query(`insert into loop_runs (workspace_id, loop_id, status) values ($1, $2, 'done')`, [workspaceA.id, loop.rows[0].id]);
  const zone = await db.query<{ timezone: string }>("select timezone from workspaces where id = $1", [workspaceA.id]);
  assert.equal(zone.rows[0].timezone, "Europe/London");
  const schedule = await db.query<{ schedule_kind: string; schedule_timezone: string }>("select schedule_kind, schedule_timezone from loops where id = $1", [loop.rows[0].id]);
  assert.equal(schedule.rows[0].schedule_kind, "manual");
  assert.equal(schedule.rows[0].schedule_timezone, "Europe/London");
  const checkIn = await db.query<{ select_last: boolean; update_kind: boolean; update_last: boolean }>(
    `select
      has_column_privilege('authenticated', 'public.agents', 'last_check_in_at', 'SELECT') as select_last,
      has_column_privilege('authenticated', 'public.agents', 'check_in_kind', 'UPDATE') as update_kind,
      has_column_privilege('authenticated', 'public.agents', 'last_check_in_at', 'UPDATE') as update_last`,
  );
  assert.equal(checkIn.rows[0].select_last, true);
  assert.equal(checkIn.rows[0].update_kind, true);
  assert.equal(checkIn.rows[0].update_last, false);
  const forced = await db.query<{ forced: boolean }>("select relforcerowsecurity as forced from pg_class where relname = 'agents'");
  assert.equal(forced.rows[0].forced, true);
  const overlap = await db.query<{ forced: boolean; insertable: boolean }>(
    `select c.relforcerowsecurity as forced,
      has_table_privilege('authenticated', 'public.loop_service_events', 'INSERT') as insertable
     from pg_class c where c.relname = 'loop_service_events'`,
  );
  assert.equal(overlap.rows[0].forced, true);
  assert.equal(overlap.rows[0].insertable, false);
  const catalogues = await db.query<{ forced: boolean; insertable: boolean }>(
    `select c.relforcerowsecurity as forced,
      has_table_privilege('authenticated', 'public.agent_capability_snapshots', 'INSERT') as insertable
     from pg_class c where c.relname = 'agent_capability_snapshots'`,
  );
  assert.equal(catalogues.rows[0].forced, true);
  assert.equal(catalogues.rows[0].insertable, false);
  await db.query(`insert into activity (workspace_id, task_id, event) values ($1, $2, 'created')`, [workspaceA.id, taskA.rows[0].id]);
  await db.query(`insert into tool_calls (workspace_id, tool) values ($1, 'list_my_tasks')`, [workspaceA.id]);

  const tables = ["tasks", "artifacts", "facts", "handoff_notes", "loops", "loop_runs", "activity", "tool_calls", "agents"] as const;
  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_B]);
    await tx.exec("set local role authenticated");
    for (const table of tables) {
      const seen: { rows: { n: number }[] } = await tx.query<{ n: number }>(`select count(*)::int as n from ${table} where workspace_id = $1`, [workspaceA.id]);
      assert.equal(seen.rows[0].n, 0, `user B can see workspace A ${table}`);
    }
    const ownTask = await tx.query<{ n: number }>("select count(*)::int as n from tasks where id = $1", [taskB.rows[0].id]);
    assert.equal(ownTask.rows[0].n, 1);
    const updated = await tx.query("update tasks set title = 'hacked' where id = $1", [taskA.rows[0].id]);
    assert.equal(updated.affectedRows ?? 0, 0);
    await assert.rejects(() => tx.query(`insert into tasks (workspace_id, title, brief) values ($1, 'intrusion', 'no')`, [workspaceA.id]));
    await assert.rejects(() => tx.query("select api_key_hash from agents"));
  });

  const untouched = await db.query<{ title: string }>("select title from tasks where id = $1", [taskA.rows[0].id]);
  assert.equal(untouched.rows[0].title, "A task");

  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_A]);
    await tx.exec("set local role authenticated");
    const seen = await tx.query<{ n: number }>("select count(*)::int as n from tasks");
    assert.equal(seen.rows[0].n, 1);
    const inserted = await tx.query<{ id: string }>(
      `insert into tasks (workspace_id, title, brief) values ($1, 'mine', 'yes') returning id`,
      [workspaceA.id],
    );
    assert.ok(inserted.rows[0].id);
    const hidden = await tx.query<{ n: number }>("select count(*)::int as n from workspaces where id = $1", [workspaceB.id]);
    assert.equal(hidden.rows[0].n, 0);
    const members = await tx.query<{ n: number }>("select count(*)::int as n from workspace_members where user_id = $1", [USER_B]);
    assert.equal(members.rows[0].n, 0);
    const badge = await tx.query<{ has_api_key: boolean; avatar_url: string | null; avatar_source: string | null }>(
      "select has_api_key, avatar_url, avatar_source, client_uri, logo_uri, website_url, connection_key from agents where id = $1",
      [agentA.rows[0].id],
    );
    assert.equal(badge.rows[0].has_api_key, true);
    assert.equal(badge.rows[0].avatar_url, null);
    assert.equal(badge.rows[0].avatar_source, null);
    const ensured = await tx.query<{ id: string }>("select ensure_personal_workspace() as id");
    assert.equal(ensured.rows[0].id, workspaceA.id);
    const createdWs = await tx.query<{ id: string }>("select create_workspace('Acme Lab') as id");
    assert.ok(createdWs.rows[0].id);
  });

  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_A]);
    await tx.exec("set local role authenticated");
    await assert.rejects(() => tx.query("update agents set avatar_url = 'https://evil.example/a.png' where id = $1", [agentA.rows[0].id]));
  });

  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_A]);
    await tx.exec("set local role authenticated");
    await assert.rejects(() => tx.query("update agents set avatar_source = 'upload' where id = $1", [agentA.rows[0].id]));
  });

  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_B]);
    await tx.exec("set local role authenticated");
    const foreign = await tx.query<{ n: number }>("select count(*)::int as n from workspaces where name = 'Acme Lab'");
    assert.equal(foreign.rows[0].n, 0);
  });

  const crossClaim = await db.query<{ id: string | null }>("select (claim_task($1, $2, 30)).id as id", [taskB.rows[0].id, agentA.rows[0].id]);
  assert.equal(crossClaim.rows[0].id, null);
  const stillQueued = await db.query<{ status: string }>("select status from tasks where id = $1", [taskB.rows[0].id]);
  assert.equal(stillQueued.rows[0].status, "queued");

  const visible = await db.query<{ id: string }>("select id from tasks_for_agent($1)", [agentA.rows[0].id]);
  assert.ok(visible.rows.some((row) => row.id === taskA.rows[0].id));
  assert.equal(visible.rows.some((row) => row.id === taskB.rows[0].id), false);

  const claimed = await db.query<{ id: string | null }>("select (claim_task($1, $2, 30)).id as id", [taskA.rows[0].id, agentA.rows[0].id]);
  assert.equal(claimed.rows[0].id, taskA.rows[0].id);

  await assert.rejects(() => db.query("update tasks set claimed_by = $1 where id = $2", [agentA.rows[0].id, taskB.rows[0].id]));
  await assert.rejects(() =>
    db.query("insert into facts (workspace_id, statement, task_id) values ($1, 'no', $2)", [workspaceA.id, taskB.rows[0].id]),
  );

  await db.query(
    `update tasks set status = 'claimed', claimed_by = $1, lease_expires_at = now() - interval '1 minute', claim_count = 1 where id = $2`,
    [agentB.rows[0].id, taskB.rows[0].id],
  );
  const expired = await db.query<{ n: number }>("select expire_leases() as n");
  assert.ok(expired.rows[0].n >= 1);
  const activity = await db.query<{ workspace_id: string }>(
    "select workspace_id from activity where task_id = $1 and event = 'lease_expired'",
    [taskB.rows[0].id],
  );
  assert.equal(activity.rows[0].workspace_id, workspaceB.id);

  await db.query(
    `insert into agents (workspace_id, slug, name, provider, created_by, connection_key)
     values ($1, 'chat-one', 'ChatGPT', 'openai', $2, 'chatgpt@chatgpt.com')`,
    [workspaceA.id, USER_A],
  );
  await assert.rejects(() =>
    db.query(
      `insert into agents (workspace_id, slug, name, provider, created_by, connection_key)
       values ($1, 'chat-two', 'ChatGPT again', 'openai', $2, 'chatgpt@chatgpt.com')`,
      [workspaceA.id, USER_A],
    ),
  );
  await db.query(
    `insert into agents (workspace_id, slug, name, provider, created_by, connection_key)
     values ($1, 'chat-other-user', 'ChatGPT', 'openai', $2, 'chatgpt@chatgpt.com')`,
    [workspaceA.id, USER_B],
  );

  await db.close();
});

test("personal board rows stay with their owner", { timeout: 120_000 }, async () => {
  const db = await database();
  const workspaces = await db.query<{ id: string; created_by: string }>("select id, created_by from workspaces");
  const workspaceA = workspaces.rows.find((row) => row.created_by === USER_A);
  const workspaceB = workspaces.rows.find((row) => row.created_by === USER_B);
  assert.ok(workspaceA && workspaceB);
  const agent = await db.query<{ id: string }>(
    `insert into agents (workspace_id, slug, name, provider, created_by) values ($1, 'scanner', 'Scanner', 'other', $2) returning id`,
    [workspaceA.id, USER_A],
  );
  const task = await db.query<{ id: string }>(
    `insert into board_tasks (workspace_id, owner_user_id, title, details, source, source_ref, dedupe_key, created_by_agent)
     values ($1, $2, 'Pay the gas bill', 'Account 42', 'email', 'https://mail.example/gas', 'email:gas', $3) returning id`,
    [workspaceA.id, USER_A, agent.rows[0].id],
  );
  await db.query(
    `insert into board_task_events (workspace_id, owner_user_id, board_task_id, event, agent_id) values ($1, $2, $3, 'created', $4)`,
    [workspaceA.id, USER_A, task.rows[0].id, agent.rows[0].id],
  );
  await assert.rejects(() =>
    db.query(
      `insert into board_tasks (workspace_id, owner_user_id, title, source, dedupe_key) values ($1, $2, 'Again', 'email', 'email:gas')`,
      [workspaceA.id, USER_A],
    ),
  );
  await assert.rejects(() =>
    db.query(`insert into board_tasks (workspace_id, owner_user_id, title, status) values ($1, $2, 'Broken', 'assigned')`, [workspaceA.id, USER_A]),
  );

  await db.query(
    `update board_tasks set status = 'assigned', assignee_agent_id = $1, assigned_at = now() where id = $2`,
    [agent.rows[0].id, task.rows[0].id],
  );
  await db.query("delete from agents where id = $1", [agent.rows[0].id]);
  const returned = await db.query<{ status: string; assignee_agent_id: string | null }>("select status, assignee_agent_id from board_tasks where id = $1", [
    task.rows[0].id,
  ]);
  assert.equal(returned.rows[0].status, "inbox");
  assert.equal(returned.rows[0].assignee_agent_id, null);
  await db.query("delete from board_tasks where id = $1", [task.rows[0].id]);
  const kept = await db.query<{ board_task_id: string | null }>("select board_task_id from board_task_events");
  assert.equal(kept.rows.length, 1);
  assert.equal(kept.rows[0].board_task_id, null);
  await db.query(
    `insert into board_tasks (workspace_id, owner_user_id, title, details, source) values ($1, $2, 'Pay the gas bill', 'Account 42', 'email')`,
    [workspaceA.id, USER_A],
  );
  const selfTask = await db.query<{ id: string }>(
    `insert into board_tasks (workspace_id, owner_user_id, title, status, assignee_user_id, assigned_at)
     values ($1, $2, 'Mine', 'assigned', $2, now()) returning id`,
    [workspaceA.id, USER_A],
  );
  assert.ok(selfTask.rows[0].id);
  const helper = await db.query<{ id: string }>(
    `insert into agents (workspace_id, slug, name, provider, created_by) values ($1, 'helper', 'Helper', 'other', $2) returning id`,
    [workspaceA.id, USER_A],
  );
  const switched = await db.query<{ id: string }>(
    `insert into board_tasks (workspace_id, owner_user_id, title, status, assignee_agent_id, assigned_at)
     values ($1, $2, 'Switch', 'assigned', $3, now()) returning id`,
    [workspaceA.id, USER_A, helper.rows[0].id],
  );
  await db.query(`update board_tasks set assignee_agent_id = null, assignee_user_id = $2 where id = $1`, [switched.rows[0].id, USER_A]);
  const keptAssigned = await db.query<{ status: string; assignee_user_id: string }>("select status, assignee_user_id from board_tasks where id = $1", [
    switched.rows[0].id,
  ]);
  assert.equal(keptAssigned.rows[0].status, "assigned");
  assert.equal(keptAssigned.rows[0].assignee_user_id, USER_A);
  await db.query("delete from board_tasks where id = $1", [switched.rows[0].id]);
  await assert.rejects(() =>
    db.query(
      `insert into board_tasks (workspace_id, owner_user_id, title, status, assignee_user_id, assignee_agent_id, assigned_at)
       values ($1, $2, 'Both', 'assigned', $2, $3, now())`,
      [workspaceA.id, USER_A, helper.rows[0].id],
    ),
  );
  await assert.rejects(() =>
    db.query(
      `insert into board_tasks (workspace_id, owner_user_id, title, status, assignee_user_id, assigned_at)
       values ($1, $2, 'Not mine', 'assigned', $3, now())`,
      [workspaceA.id, USER_A, USER_B],
    ),
  );

  await db.query(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'admin')`,
    [workspaceA.id, USER_B],
  );
  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_B]);
    await tx.exec("set local role authenticated");
    const tasks = await tx.query<{ n: number }>("select count(*)::int as n from board_tasks");
    assert.equal(tasks.rows[0].n, 0);
    const events = await tx.query<{ n: number }>("select count(*)::int as n from board_task_events");
    assert.equal(events.rows[0].n, 0);
    await assert.rejects(() =>
      tx.query(`insert into board_tasks (workspace_id, owner_user_id, title) values ($1, $2, 'Sneaky')`, [workspaceA.id, USER_B]),
    );
  });
  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_A]);
    await tx.exec("set local role authenticated");
    const tasks = await tx.query<{ title: string }>("select title from board_tasks");
    assert.deepEqual(
      tasks.rows.map((row) => row.title).sort(),
      ["Mine", "Pay the gas bill"],
    );
    const events = await tx.query<{ n: number }>("select count(*)::int as n from board_task_events");
    assert.equal(events.rows[0].n, 1);
    await assert.rejects(() =>
      tx.query(`insert into board_tasks (workspace_id, owner_user_id, title) values ($1, $2, 'Direct')`, [workspaceA.id, USER_A]),
    );
  });
  await db.transaction(async (tx) => {
    await tx.exec("set local role anon");
    await assert.rejects(() => tx.query("select * from board_tasks"));
  });
  await db.query(`insert into knowledge_documents (workspace_id, title) values ($1, 'Secret policy')`, [workspaceB.id]);
  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_A]);
    await tx.exec("set local role authenticated");
    const hidden = await tx.query<{ n: number }>("select count(*)::int as n from knowledge_documents where title = 'Secret policy'");
    assert.equal(hidden.rows[0].n, 0);
    await assert.rejects(() => tx.query(`insert into knowledge_documents (workspace_id, title) values ($1, 'Nope')`, [workspaceA.id]));
  });
  await db.close();
});
