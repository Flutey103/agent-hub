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
    "supabase/migrations/20261201160000_agent_identities.sql",
    "supabase/migrations/20261201180000_task_requests.sql",
    "supabase/migrations/20261201200000_single_workspace.sql",
    "supabase/migrations/20261202120000_requires_review.sql",
    "supabase/migrations/20261202160000_abandoned_claims.sql",
    "supabase/migrations/20261202180000_unify_tasks.sql",
    "supabase/migrations/20261202200000_archive_tasks_and_loops.sql",
    "supabase/migrations/20261202220000_loop_return_types.sql",
    "supabase/migrations/20261203090000_board_loop_refresh.sql",
    "supabase/migrations/20261203140000_design_build.sql",
    "supabase/migrations/20261203160000_supabase_invites.sql",
    "supabase/migrations/20261206080000_inbox_reads.sql",
    "supabase/migrations/20261208120000_align_agent_activity.sql",
    "supabase/migrations/20261208140000_agent_icon_keys.sql",
    "supabase/migrations/20261209120000_reset_official_agent_logos.sql",
    "supabase/migrations/20261209140000_issue_reports.sql",
    "supabase/migrations/20261209180000_agent_ownership.sql",
    "supabase/migrations/20261209200000_loop_contacts.sql",
    "supabase/migrations/20261209220000_approval_clarity.sql",
    "supabase/migrations/20261209240000_task_return_format.sql",
    "supabase/migrations/20261209260000_display_names.sql",
    "supabase/migrations/20261209280000_loop_read_results.sql",
    "supabase/migrations/20261209300000_inbox_mail.sql",
    "supabase/migrations/20261209320000_task_response_types.sql",
    "supabase/migrations/20261210120000_workspace_billing.sql",
    "supabase/migrations/20261210160000_inbox_read_at_default.sql",
    "supabase/migrations/20261210180000_self_serve_workspaces.sql",
    "supabase/migrations/20261214103148_document_folders.sql",
    "supabase/migrations/20261214120124_design_system_area.sql",
    "supabase/migrations/20261214125848_email_drafts.sql",
    "supabase/migrations/20261214135327_inbox_summary.sql",
    "supabase/migrations/20261214162706_loop_step_stage_done.sql",
    "supabase/migrations/20261214164643_loop_step_document_stage.sql",
    "supabase/migrations/20261214201207_image_selects.sql",
    "supabase/migrations/20261214214146_image_select_picks.sql",
    "supabase/migrations/20261215081900_image_upload_chunks.sql",
    "supabase/migrations/20261223121000_image_chunk_limit.sql",
    "supabase/migrations/20261227120000_critical_rls_isolation.sql",
  ]) {
    await db.exec(readFileSync(resolve(root, file), "utf8"));
  }
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values
      ($1, 'ada@example.com', '{"full_name":"Ada"}'),
      ($2, 'bea@example.com', '{"full_name":"Bea"}')`,
    [USER_A, USER_B],
  );
  await db.query(`select private.provision_personal_workspace($1::uuid)`, [USER_A]);
  await db.query(`update workspaces set name = 'Other', archived_at = now() where created_by = $1`, [USER_B]);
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
  const inboxReads = await db.query<{ column_name: string }>(
    "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'inbox_reads' and column_name = 'read_at'",
  );
  assert.equal(inboxReads.rows.length, 1);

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
  assert.equal(checkIn.rows[0].update_kind, false);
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
    assert.equal(ownTask.rows[0].n, 0);
    await assert.rejects(() => tx.query("update tasks set title = 'hacked' where id = $1", [taskA.rows[0].id]));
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
  });
  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_A]);
    await tx.exec("set local role authenticated");
    const ensured = await tx.query<{ ensure_personal_workspace: string }>("select ensure_personal_workspace()");
    assert.equal(ensured.rows[0].ensure_personal_workspace, workspaceA.id);
  });
  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_A]);
    await tx.exec("set local role authenticated");
    await assert.rejects(() => tx.query("select create_workspace('Acme Lab')"));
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
    "select workspace_id from activity where task_id = $1 and event = 'abandoned'",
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

  const writes = await db.query<{ tasks_insert: boolean; tasks_update: boolean; tasks_delete: boolean; tasks_select: boolean; agent_name: boolean; loops_insert: boolean; steps_update: boolean }>(
    `select
      has_table_privilege('authenticated', 'public.tasks', 'INSERT') as tasks_insert,
      has_table_privilege('authenticated', 'public.tasks', 'UPDATE') as tasks_update,
      has_table_privilege('authenticated', 'public.tasks', 'DELETE') as tasks_delete,
      has_table_privilege('authenticated', 'public.tasks', 'SELECT') as tasks_select,
      has_column_privilege('authenticated', 'public.agents', 'name', 'UPDATE') as agent_name,
      has_table_privilege('authenticated', 'public.loops', 'INSERT') as loops_insert,
      has_table_privilege('authenticated', 'public.loop_steps', 'UPDATE') as steps_update`,
  );
  assert.equal(writes.rows[0].tasks_insert, false);
  assert.equal(writes.rows[0].tasks_update, false);
  assert.equal(writes.rows[0].tasks_delete, false);
  assert.equal(writes.rows[0].tasks_select, true);
  assert.equal(writes.rows[0].agent_name, false);
  assert.equal(writes.rows[0].loops_insert, false);
  assert.equal(writes.rows[0].steps_update, false);
  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_A]);
    await tx.exec("set local role authenticated");
    await assert.rejects(() => tx.query(`insert into tasks (workspace_id, title, brief) values ($1, 'Direct', 'no')`, [workspaceA.id]));
    await assert.rejects(() => tx.query(`insert into loops (workspace_id, slug, name) values ($1, 'sneak', 'Sneak')`, [workspaceA.id]));
  });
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
  const USER_C = "33333333-3333-4333-8333-333333333333";
  await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'cy@example.com', '{"full_name":"Cy"}')`, [USER_C]);
  const identA = await db.query<{ id: string }>(
    `insert into agent_identities (created_by, connection_key, name, provider, is_active, home_workspace_id)
     values ($1, 'claude@claude.ai', 'Claude', 'anthropic', true, $2) returning id`,
    [USER_A, workspaceA.id],
  );
  const acme = await db.query<{ id: string }>(
    `insert into workspaces (name, slug, created_by, archived_at) values ('Acme', 'acme-identity', $1, now()) returning id`,
    [USER_A],
  );
  await db.query(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`, [acme.rows[0].id, USER_A]);
  const linked = await db.query<{ id: string; workspace_id: string }>(
    "select id, workspace_id from agents where identity_id = $1 and workspace_id = $2",
    [identA.rows[0].id, acme.rows[0].id],
  );
  assert.equal(linked.rows.length, 1);
  assert.equal(linked.rows[0].workspace_id, acme.rows[0].id);
  const approved = await db.query<{ status: string; agent_id: string }>(
    "select status, agent_id from agent_workspace_access where identity_id = $1 and workspace_id = $2",
    [identA.rows[0].id, acme.rows[0].id],
  );
  assert.equal(approved.rows[0].status, "approved");
  assert.equal(approved.rows[0].agent_id, linked.rows[0].id);
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [USER_A]);
  await db.exec("set role authenticated");
  await assert.rejects(() => db.query("select public.create_workspace('Side')"));
  await db.exec("reset role");
  await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
  const identB = await db.query<{ id: string }>(
    `insert into agent_identities (created_by, connection_key, name, provider) values ($1, 'notes@notes.ai', 'Notes', 'other') returning id`,
    [USER_B],
  );
  await db.query(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'member')`, [acme.rows[0].id, USER_B]);
  const notCreated = await db.query<{ n: number }>("select count(*)::int as n from agents where identity_id = $1", [identB.rows[0].id]);
  assert.equal(notCreated.rows[0].n, 0);
  await db.query(
    `insert into agent_workspace_access (identity_id, workspace_id, status, offered_by) values ($1, $2, 'pending', $3)`,
    [identB.rows[0].id, acme.rows[0].id, USER_B],
  );
  await db.query(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'member')`, [acme.rows[0].id, USER_C]);
  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_C]);
    await tx.exec("set local role authenticated");
    const seen = await tx.query<{ n: number }>("select count(*)::int as n from agent_workspace_access where status = 'pending'");
    assert.equal(seen.rows[0].n, 0, "a member cannot see a pending assistant they did not connect");
    const identities = await tx.query<{ n: number }>("select count(*)::int as n from agent_identities where name = 'Notes'");
    assert.equal(identities.rows[0].n, 0);
  });
  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_A]);
    await tx.exec("set local role authenticated");
    const seen = await tx.query<{ n: number }>("select count(*)::int as n from agent_workspace_access where status = 'pending'");
    assert.equal(seen.rows[0].n, 1);
  });
  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_B]);
    await tx.exec("set local role authenticated");
    const seen = await tx.query<{ n: number }>("select count(*)::int as n from agent_workspace_access where status = 'pending'");
    assert.equal(seen.rows[0].n, 1);
    await assert.rejects(() => tx.query(`insert into agent_identities (name, provider) values ('Nope', 'other')`));
  });
  await assert.rejects(() => db.query("update agents set workspace_id = $1 where id = $2", [workspaceB.id, linked.rows[0].id]));
  const privilege = await db.query<{ select_identity: boolean }>(
    "select has_column_privilege('authenticated', 'public.agents', 'identity_id', 'SELECT') as select_identity",
  );
  assert.equal(privilege.rows[0].select_identity, true);
  await assert.rejects(() =>
    db.query(
      `insert into agent_identities (created_by, connection_key, name, provider) values ($1, 'claude@claude.ai', 'Duplicate', 'anthropic')`,
      [USER_A],
    ),
  );
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [USER_A]);
  await db.exec("set role authenticated");
  const report = await db.query<{ id: string }>(
    `insert into issue_reports (reporter_user_id, workspace_id, title, description, type, severity, page_url)
     values ($1, $2, 'The board is blank', 'Nothing is in To do.', 'bug', 'high', '/home') returning id`,
    [USER_A, workspaceA.id],
  );
  await db.exec("reset role");
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [USER_B]);
  await db.exec("set role authenticated");
  const hidden = await db.query<{ n: number }>("select count(*)::int as n from issue_reports");
  assert.equal(hidden.rows[0].n, 0);
  await assert.rejects(() => db.query("update issue_reports set status = 'fixed' where id = $1", [report.rows[0].id]));
  await assert.rejects(() =>
    db.query(
      `insert into issue_reports (reporter_user_id, workspace_id, title, description, type, severity, page_url)
       values ($1, $2, 'Stolen', 'Not mine.', 'bug', 'low', '/')`,
      [USER_A, workspaceA.id],
    ),
  );
  await db.exec("reset role");
  await db.close();
});

const MEMBER = "33333333-3333-4333-8333-333333333333";

test("deleting a requester keeps decided approvals and matches the loop step", { timeout: 120_000 }, async () => {
  const db = await database();
  const workspace = await db.query<{ id: string }>("select id from workspaces where created_by = $1", [USER_A]);
  await db.query(`insert into auth.users (id, email) values ($1, 'member@example.com')`, [MEMBER]);
  await db.query(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'member')`, [workspace.rows[0].id, MEMBER]);
  const agent = await db.query<{ id: string }>(
    `insert into agents (workspace_id, slug, name, provider, created_by) values ($1, 'claude', 'Claude', 'anthropic', $2) returning id`,
    [workspace.rows[0].id, USER_A],
  );
  const loop = await db.query<{ id: string }>(
    `insert into loops (workspace_id, slug, name, stages) values ($1, 'weekly', 'Weekly', '[]'::jsonb) returning id`,
    [workspace.rows[0].id],
  );
  const approved = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
  const declined = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02";
  const pending = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa03";
  const taskApproval = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa04";
  await db.query(
    `insert into agent_use_approvals (id, workspace_id, agent_id, owner_user_id, requester_user_id, kind, loop_id, title, status)
     values
      ($1, $2, $3, $4, $5, 'loop_step', $6, 'Draft', 'approved'),
      ($7, $2, $3, $4, $5, 'loop_step', $6, 'Publish', 'declined'),
      ($8, $2, $3, $4, $5, 'loop_step', $6, 'Research', 'pending')`,
    [approved, workspace.rows[0].id, agent.rows[0].id, USER_A, MEMBER, loop.rows[0].id, declined, pending],
  );
  const task = await db.query<{ id: string }>(
    `insert into tasks (workspace_id, title, brief) values ($1, 'Weekly note', 'Three bullets') returning id`,
    [workspace.rows[0].id],
  );
  await db.query(
    `insert into agent_use_approvals (id, workspace_id, agent_id, owner_user_id, requester_user_id, kind, task_id, title, status)
     values ($1, $2, $3, $4, $5, 'task', $6, 'Weekly note', 'pending')`,
    [taskApproval, workspace.rows[0].id, agent.rows[0].id, USER_A, MEMBER, task.rows[0].id],
  );
  await db.query(
    `insert into loop_steps (workspace_id, loop_id, position, kind, title, agent_id, use_approval_status, use_approval_id)
     values
      ($1, $2, 0, 'agent', 'Draft', $3, 'approved', $4),
      ($1, $2, 1, 'agent', 'Publish', $3, 'declined', $5),
      ($1, $2, 2, 'agent', 'Research', $3, 'pending', $6)`,
    [workspace.rows[0].id, loop.rows[0].id, agent.rows[0].id, approved, declined, pending],
  );
  await db.query(
    `update tasks set assignee_agent_id = $1, pending_agent_id = $1, use_approval_status = 'pending', use_approval_id = $2 where id = $3`,
    [agent.rows[0].id, taskApproval, task.rows[0].id],
  );

  await db.query(`delete from auth.users where id = $1`, [MEMBER]);

  const kept = await db.query<{ id: string; status: string; requester_user_id: string | null }>(
    `select id, status, requester_user_id from agent_use_approvals order by title`,
  );
  assert.deepEqual(
    kept.rows.map((row) => row.id).sort(),
    [approved, declined].sort(),
  );
  assert.equal(kept.rows.every((row) => row.requester_user_id === null), true);
  const steps = await db.query<{ title: string; use_approval_status: string | null; use_approval_id: string | null }>(
    `select title, use_approval_status, use_approval_id from loop_steps order by position`,
  );
  assert.deepEqual(steps.rows[0], { title: "Draft", use_approval_status: "approved", use_approval_id: approved });
  assert.deepEqual(steps.rows[1], { title: "Publish", use_approval_status: "declined", use_approval_id: declined });
  assert.deepEqual(steps.rows[2], { title: "Research", use_approval_status: "revoked", use_approval_id: null });
  const parked = await db.query<{ use_approval_status: string | null; use_approval_id: string | null; assignee_agent_id: string | null }>(
    `select use_approval_status, use_approval_id, assignee_agent_id from tasks where id = $1`,
    [task.rows[0].id],
  );
  assert.equal(parked.rows[0].use_approval_status, "declined");
  assert.equal(parked.rows[0].use_approval_id, null);
  assert.equal(parked.rows[0].assignee_agent_id, null);
  const guard = await db.query<{ def: string }>(
    `select pg_get_functiondef(p.oid) as def
     from pg_proc p
     join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('tasks_for_agent', 'claim_task')`,
  );
  assert.equal(guard.rows.length, 2);
  assert.equal(guard.rows.every((row) => row.def.includes("use_approval_status")), true);
  const policy = await db.query<{ n: number }>(
    `select count(*)::int as n from pg_policy where polname = 'agents_owner_select'`,
  );
  assert.equal(policy.rows[0].n, 1);
  await db.close();
});

test("deleting a workspace owner moves assistants to the other member", { timeout: 120_000 }, async () => {
  const db = await database();
  const workspace = await db.query<{ id: string }>("select id from workspaces where created_by = $1", [USER_A]);
  await db.query(`insert into auth.users (id, email) values ($1, 'member@example.com')`, [MEMBER]);
  await db.query(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'member')`, [workspace.rows[0].id, MEMBER]);
  const agent = await db.query<{ id: string }>(
    `insert into agents (workspace_id, slug, name, provider, created_by) values ($1, 'claude', 'Claude', 'anthropic', $2) returning id`,
    [workspace.rows[0].id, USER_A],
  );
  await db.query(
    `insert into workspace_invites (workspace_id, email, token_hash, invited_by, expires_at, status)
     values
      ($1, 'new@example.com', 'pending-token', $2, now() + interval '7 days', 'pending'),
      ($1, 'old@example.com', 'accepted-token', $2, now() + interval '7 days', 'accepted')`,
    [workspace.rows[0].id, USER_A],
  );
  await db.query(
    `insert into agent_task_requests (workspace_id, requester_user_id, target_agent_id, target_owner_id, title, brief, status, expires_at)
     values
      ($1, $2, $3, $2, 'Please draft', 'Three bullets', 'pending', now() + interval '2 days'),
      ($1, $2, $3, $2, 'Already agreed', 'Keep this', 'approved', now() + interval '2 days')`,
    [workspace.rows[0].id, USER_A, agent.rows[0].id],
  );

  await db.query(`delete from auth.users where id = $1`, [USER_A]);

  const owner = await db.query<{ owner_user_id: string }>("select owner_user_id from agents where id = $1", [agent.rows[0].id]);
  assert.equal(owner.rows[0].owner_user_id, MEMBER);
  const invites = await db.query<{ email: string; status: string; invited_by: string | null }>(
    `select email, status, invited_by from workspace_invites order by email`,
  );
  assert.deepEqual(invites.rows, [{ email: "old@example.com", status: "accepted", invited_by: null }]);
  const requests = await db.query<{ title: string; status: string; requester_user_id: string | null; target_owner_id: string | null }>(
    `select title, status, requester_user_id, target_owner_id from agent_task_requests`,
  );
  assert.equal(requests.rows.length, 1);
  assert.equal(requests.rows[0].title, "Already agreed");
  assert.equal(requests.rows[0].status, "approved");
  assert.equal(requests.rows[0].requester_user_id, null);
  assert.equal(requests.rows[0].target_owner_id, MEMBER);
  const blocking = await db.query<{ tbl: string; col: string; action: string }>(
    `select c.conrelid::regclass::text as tbl, a.attname as col, c.confdeltype as action
     from pg_constraint c
     join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
     where c.contype = 'f'
       and c.confrelid = 'auth.users'::regclass
       and c.confdeltype in ('a', 'r')
     order by 1, 2`,
  );
  assert.deepEqual(
    blocking.rows.map((row) => `${row.tbl}.${row.col}:${row.action}`).sort(),
    ["agent_use_approvals.owner_user_id:a", "agents.owner_user_id:r"],
  );
  await db.close();
});

test("deleting the only person in a workspace that has assistants is refused", { timeout: 120_000 }, async () => {
  const db = await database();
  const workspace = await db.query<{ id: string }>("select id from workspaces where created_by = $1", [USER_A]);
  const agent = await db.query<{ id: string }>(
    `insert into agents (workspace_id, slug, name, provider, created_by) values ($1, 'claude', 'Claude', 'anthropic', $2) returning id`,
    [workspace.rows[0].id, USER_A],
  );
  await assert.rejects(
    () => db.query(`delete from auth.users where id = $1`, [USER_A]),
    (error: unknown) => error instanceof Error && /nobody else in the workspace to take them/.test(error.message),
  );
  const still = await db.query<{ owner_user_id: string }>("select owner_user_id from agents where id = $1", [agent.rows[0].id]);
  assert.equal(still.rows[0].owner_user_id, USER_A);
  const user = await db.query<{ n: number }>("select count(*)::int as n from auth.users where id = $1", [USER_A]);
  assert.equal(user.rows[0].n, 1);
  await db.close();
});

test("a personal folder is visible only to its owner", { timeout: 120_000 }, async () => {
  const db = await database();
  const workspace = await db.query<{ id: string }>("select id from workspaces where created_by = $1 and archived_at is null", [USER_A]);
  await db.query(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'member')`, [workspace.rows[0].id, USER_B]);
  const personal = await db.query<{ id: string; owner_user_id: string }>(
    "select id, owner_user_id from knowledge_folders where workspace_id = $1 and kind = 'personal'",
    [workspace.rows[0].id],
  );
  const mine = personal.rows.find((row) => row.owner_user_id === USER_A);
  const theirs = personal.rows.find((row) => row.owner_user_id === USER_B);
  assert.ok(mine && theirs);
  await db.query(`insert into knowledge_documents (workspace_id, title, folder_id) values ($1, 'Private note', $2)`, [workspace.rows[0].id, mine.id]);
  await db.query(`insert into knowledge_folders (workspace_id, name, kind) values ($1, 'Sales reports', 'shared')`, [workspace.rows[0].id]);
  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_B]);
    await tx.exec("set local role authenticated");
    const docs = await tx.query<{ n: number }>("select count(*)::int as n from knowledge_documents where title = 'Private note'");
    assert.equal(docs.rows[0].n, 0);
    const hidden = await tx.query<{ n: number }>("select count(*)::int as n from knowledge_folders where id = $1", [mine.id]);
    assert.equal(hidden.rows[0].n, 0);
    const shared = await tx.query<{ n: number }>("select count(*)::int as n from knowledge_folders where name = 'Sales reports'");
    assert.equal(shared.rows[0].n, 1);
  });
  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [USER_A]);
    await tx.exec("set local role authenticated");
    const docs = await tx.query<{ n: number }>("select count(*)::int as n from knowledge_documents where title = 'Private note'");
    assert.equal(docs.rows[0].n, 1);
  });
  await db.close();
});

test("a document cannot be stored in the Design systems area", { timeout: 120_000 }, async () => {
  const db = await database();
  const workspace = await db.query<{ id: string }>("select id from workspaces where created_by = $1 and archived_at is null", [USER_A]);
  const area = await db.query<{ id: string }>("select id from knowledge_folders where workspace_id = $1 and kind = 'design'", [workspace.rows[0].id]);
  assert.equal(area.rows.length, 1);
  await assert.rejects(
    () => db.query(`insert into knowledge_documents (workspace_id, title, folder_id) values ($1, 'Tokens', $2)`, [workspace.rows[0].id, area.rows[0].id]),
    (error: unknown) => error instanceof Error && /not a place for documents/.test(error.message),
  );
  const kept = await db.query<{ n: number }>("select count(*)::int as n from knowledge_documents where title = 'Tokens'");
  assert.equal(kept.rows[0].n, 0);
  await db.close();
});

test("an email drafts step cannot skip approval", { timeout: 120_000 }, async () => {
  const db = await database();
  const workspace = await db.query<{ id: string }>("select id from workspaces where created_by = $1 and archived_at is null", [USER_A]);
  const loop = await db.query<{ id: string }>(
    "insert into loops (workspace_id, slug, name, stages, is_active) values ($1, 'email-drafts', 'Email drafts', '[]'::jsonb, false) returning id",
    [workspace.rows[0].id],
  );
  await assert.rejects(
    () => db.query(
      "insert into loop_steps (workspace_id, loop_id, position, kind, title, expected_output, completion_mode) values ($1, $2, 0, 'agent', 'Draft the emails', 'emails', 'progress')",
      [workspace.rows[0].id, loop.rows[0].id],
    ),
    (error: unknown) => error instanceof Error && /emails_need_approval|check constraint/i.test(error.message),
  );
  const saved = await db.query<{ completion_mode: string }>(
    "insert into loop_steps (workspace_id, loop_id, position, kind, title, expected_output, completion_mode) values ($1, $2, 0, 'agent', 'Draft the emails', 'emails', 'approval') returning completion_mode",
    [workspace.rows[0].id, loop.rows[0].id],
  );
  assert.equal(saved.rows[0].completion_mode, "approval");
  await assert.rejects(
    () => db.query(
      "insert into loop_steps (workspace_id, loop_id, position, kind, title, expected_output, completion_mode) values ($1, $2, 1, 'agent', 'Pick the posts', 'image_selects', 'read')",
      [workspace.rows[0].id, loop.rows[0].id],
    ),
    (error: unknown) => error instanceof Error && /image_selects_need_approval|check constraint/i.test(error.message),
  );
  await db.close();
});

test("turning a loop on waits until every step is marked complete", { timeout: 120_000 }, async () => {
  const db = await database();
  const workspace = await db.query<{ id: string }>("select id from workspaces where created_by = $1 and archived_at is null", [USER_A]);
  const active = await db.query<{ id: string; is_active: boolean }>(
    "insert into loops (workspace_id, slug, name, stages, is_active) values ($1, 'already-on', 'Already on', '[]'::jsonb, true) returning id, is_active",
    [workspace.rows[0].id],
  );
  assert.equal(active.rows[0].is_active, true);
  const loop = await db.query<{ id: string }>(
    "insert into loops (workspace_id, slug, name, stages, is_active) values ($1, 'draft-loop', 'Draft loop', '[]'::jsonb, false) returning id",
    [workspace.rows[0].id],
  );
  await db.query(
    "insert into loop_steps (workspace_id, loop_id, position, kind, title, instructions, expected_output, completion_mode, stage_done) values ($1, $2, 0, 'agent', 'Only a title', '', 'brief', 'read', '{\"title\": true}'::jsonb)",
    [workspace.rows[0].id, loop.rows[0].id],
  );
  await assert.rejects(
    () => db.query("update loops set is_active = true where id = $1", [loop.rows[0].id]),
    (error: unknown) => error instanceof Error && /not ready to turn on/.test(error.message),
  );
  const stillOff = await db.query<{ is_active: boolean }>("select is_active from loops where id = $1", [loop.rows[0].id]);
  assert.equal(stillOff.rows[0].is_active, false);
  const stillOn = await db.query<{ is_active: boolean }>("select is_active from loops where id = $1", [active.rows[0].id]);
  assert.equal(stillOn.rows[0].is_active, true);
  await db.query(
    `update loop_steps set instructions = 'Write the note.', agent_id = (select id from agents where workspace_id = $1 limit 1), stage_done = '{"title": true, "instructions": true, "agent": true, "format": true, "document": true, "action": true, "extras": true}'::jsonb where loop_id = $2`,
    [workspace.rows[0].id, loop.rows[0].id],
  );
  const agent = await db.query<{ id: string | null }>("select agent_id as id from loop_steps where loop_id = $1", [loop.rows[0].id]);
  if (!agent.rows[0].id) {
    const created = await db.query<{ id: string }>(
      "insert into agents (workspace_id, slug, name, provider, created_by) values ($1, 'draft-agent', 'Draft agent', 'anthropic', $2) returning id",
      [workspace.rows[0].id, USER_A],
    );
    await db.query("update loop_steps set agent_id = $1 where loop_id = $2", [created.rows[0].id, loop.rows[0].id]);
  }
  const turnedOn = await db.query<{ is_active: boolean }>("update loops set is_active = true where id = $1 returning is_active", [loop.rows[0].id]);
  assert.equal(turnedOn.rows[0].is_active, true);
  await db.close();
});
