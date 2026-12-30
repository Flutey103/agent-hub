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

test("wake tables keep secrets off authenticated and isolate owners", { timeout: 120_000 }, async () => {
  const sql = readFileSync(resolve(root, "supabase/migrations/20261230120000_agent_wake.sql"), "utf8");
  assert.match(sql, /webhook_secret_encrypted/);
  const grant = sql.slice(sql.indexOf("grant select ("), sql.indexOf(") on table public.agent_wake_settings"));
  assert.match(grant, /webhook_url/);
  assert.equal(grant.includes("webhook_secret_encrypted"), false);

  const db = await database();
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values
      ($1, 'ada@example.com', '{"full_name":"Ada"}'),
      ($2, 'bea@example.com', '{"full_name":"Bea"}')`,
    [USER_A, USER_B],
  );
  const workspace = await db.query<{ id: string }>("select private.provision_personal_workspace($1::uuid) as id", [USER_A]);
  const workspaceId = workspace.rows[0].id;
  const agent = await db.query<{ id: string }>(
    `insert into agents (workspace_id, slug, name, provider, created_by, owner_user_id, is_active)
     values ($1, 'chatgpt', 'ChatGPT', 'openai', $2, $2, true) returning id`,
    [workspaceId, USER_A],
  );
  const agentId = agent.rows[0].id;
  await db.query(
    `insert into agent_wake_settings (agent_id, workspace_id, owner_user_id, mode, webhook_url, webhook_secret_encrypted)
     values ($1, $2, $3, 'webhook', 'https://hooks.example.com/routine', 'v1.secret')`,
    [agentId, workspaceId, USER_A],
  );

  const secretGrant = await db.query<{ allowed: boolean }>(
    `select has_column_privilege('authenticated', 'public.agent_wake_settings', 'webhook_secret_encrypted', 'SELECT') as allowed`,
  );
  assert.equal(secretGrant.rows[0].allowed, false);
  const urlGrant = await db.query<{ allowed: boolean }>(
    `select has_column_privilege('authenticated', 'public.agent_wake_settings', 'webhook_url', 'SELECT') as allowed`,
  );
  assert.equal(urlGrant.rows[0].allowed, true);

  await db.exec(`set role authenticated`);
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [USER_B]);
  const hidden = await db.query(`select agent_id from agent_wake_settings`);
  assert.equal(hidden.rows.length, 0);
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [USER_A]);
  const visible = await db.query(`select agent_id, webhook_url from agent_wake_settings`);
  assert.equal(visible.rows.length, 1);
  await assert.rejects(() => db.query(`select webhook_secret_encrypted from agent_wake_settings`));
  await db.exec(`reset role`);
});
