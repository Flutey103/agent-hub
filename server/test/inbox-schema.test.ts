import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { setDbForTests } from "../src/db.js";
import { syncInbox } from "../src/inbox-mail.js";

const USER = "11111111-1111-4111-8111-111111111111";
const READ_AT = "2026-06-01T09:00:00.000Z";
const root = resolve(import.meta.dirname, "../..");

type Row = Record<string, unknown>;

function ident(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error(`Unexpected column ${name}`);
  return `"${name}"`;
}

function present(row: Row): Row {
  const copy: Row = {};
  for (const [key, value] of Object.entries(row)) copy[key] = value instanceof Date ? value.toISOString() : value;
  return copy;
}

/** Enough of the Supabase query builder to run inbox sync on PGlite. */
class PgQuery implements PromiseLike<{ data: unknown; error: { message: string } | null }> {
  private op: "select" | "insert" | "update" | "delete" | "upsert" = "select";
  private columns = "*";
  private payload: Row | null = null;
  private filters: { column: string; value: unknown; op?: "eq" | "in" }[] = [];
  private rows: Row[] = [];
  private conflict = "";
  private mode: "many" | "maybe" = "many";

  constructor(
    private readonly db: PGlite,
    private readonly table: string,
  ) {}

  select(columns?: string): this {
    if (this.op === "select") this.columns = columns?.trim() || "*";
    return this;
  }
  insert(row: Row): this {
    this.op = "insert";
    this.payload = row;
    return this;
  }
  update(row: Row): this {
    this.op = "update";
    this.payload = row;
    return this;
  }
  delete(): this {
    this.op = "delete";
    return this;
  }
  upsert(rows: Row[], options?: { onConflict?: string }): this {
    this.op = "upsert";
    this.rows = rows;
    this.conflict = options?.onConflict ?? "";
    return this;
  }
  eq(column: string, value: unknown): this {
    this.filters.push({ column, value, op: "eq" });
    return this;
  }
  in(column: string, values: unknown[]): this {
    this.filters.push({ column, value: values, op: "in" });
    return this;
  }
  maybeSingle(): this {
    this.mode = "maybe";
    return this;
  }
  then<TResult1 = { data: unknown; error: { message: string } | null }, TResult2 = never>(
    onfulfilled?: ((value: { data: unknown; error: { message: string } | null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }

  private where(): { sql: string; params: unknown[] } {
    if (!this.filters.length) return { sql: "", params: [] };
    const params: unknown[] = [];
    const parts = this.filters.map((filter) => {
      params.push(filter.value);
      if (filter.op === "in") return `${ident(filter.column)} = any($${params.length})`;
      return `${ident(filter.column)} = $${params.length}`;
    });
    return { sql: ` where ${parts.join(" and ")}`, params };
  }

  private async execute(): Promise<{ data: unknown; error: { message: string } | null }> {
    try {
      if (this.op === "upsert") {
        const rows = this.rows;
        if (!rows.length) return { data: null, error: null };
        const keys = Object.keys(rows[0] ?? {});
        const params: unknown[] = [];
        const values = rows.map((row) => {
          const slots = keys.map((key) => {
            params.push(row[key]);
            return `$${params.length}`;
          });
          return `(${slots.join(", ")})`;
        });
        const conflict = this.conflict.split(",").map((column) => ident(column.trim())).join(", ");
        const assignments = keys.filter((key) => !this.conflict.split(",").map((column) => column.trim()).includes(key)).map((key) => `${ident(key)} = excluded.${ident(key)}`).join(", ");
        const sql = `insert into public.${ident(this.table)} (${keys.map(ident).join(", ")}) values ${values.join(", ")} on conflict (${conflict}) do update set ${assignments}`;
        await this.db.query(sql, params);
        return { data: null, error: null };
      }
      if (this.op === "insert") {
        const row = this.payload ?? {};
        const keys = Object.keys(row);
        const params = keys.map((key) => row[key]);
        const sql = `insert into public.${ident(this.table)} (${keys.map(ident).join(", ")}) values (${keys.map((_, index) => `$${index + 1}`).join(", ")})`;
        await this.db.query(sql, params);
        return { data: null, error: null };
      }
      if (this.op === "update") {
        const row = this.payload ?? {};
        const keys = Object.keys(row);
        const params = keys.map((key) => row[key]);
        const assignments = keys.map((key, index) => `${ident(key)} = $${index + 1}`).join(", ");
        const where = this.where();
        const shifted = where.sql.replace(/\$(\d+)/g, (_, index: string) => `$${Number(index) + params.length}`);
        await this.db.query(`update public.${ident(this.table)} set ${assignments}${shifted}`, [...params, ...where.params]);
        return { data: null, error: null };
      }
      if (this.op === "delete") {
        const where = this.where();
        await this.db.query(`delete from public.${ident(this.table)}${where.sql}`, where.params);
        return { data: null, error: null };
      }
      const where = this.where();
      const list = this.columns === "*" ? "*" : this.columns.split(",").map((column) => ident(column.trim())).join(", ");
      const selected = await this.db.query<Row>(`select ${list} from public.${ident(this.table)}${where.sql}`, where.params);
      const rows = selected.rows.map(present);
      if (this.mode === "maybe") return { data: rows[0] ?? null, error: rows.length > 1 ? { message: "multiple rows" } : null };
      return { data: rows, error: null };
    } catch (error) {
      return { data: null, error: { message: error instanceof Error ? error.message : String(error) } };
    }
  }
}

function clientFor(db: PGlite) {
  return { from(table: string) { return new PgQuery(db, table); } };
}

async function liveSchema(): Promise<PGlite> {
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
  const mail = "20261209300000_inbox_mail.sql";
  for (const file of files) {
    if (file >= mail) break;
    await db.exec(readFileSync(resolve(dir, file), "utf8"));
  }
  return db;
}

test("inbox sync can store an unread row on the live NOT NULL read_at column", { timeout: 120_000 }, async () => {
  const db = await liveSchema();
  const before = await db.query<{ is_nullable: string }>(
    "select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'inbox_reads' and column_name = 'read_at'",
  );
  assert.equal(before.rows[0]?.is_nullable, "NO");

  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values ($1, 'ada@example.com', '{"full_name":"Ada"}')`,
    [USER],
  );
  const workspace = await db.query<{ id: string }>("select private.provision_personal_workspace($1::uuid) as id", [USER]);
  const workspaceId = workspace.rows[0].id;
  for (let index = 1; index <= 10; index += 1) {
    await db.query(
      `insert into inbox_reads (user_id, workspace_id, item_key, read_at) values ($1, $2, $3, $4)`,
      [USER, workspaceId, `opened:${index}`, READ_AT],
    );
  }
  const task = await db.query<{ id: string }>(
    `insert into tasks (workspace_id, title, brief, status, system_kind, review_mode) values ($1, 'Weekly note', 'Three bullets.', 'done', 'loop_delivery', 'read') returning id`,
    [workspaceId],
  );
  const weeklyId = task.rows[0].id;

  await db.exec(readFileSync(resolve(root, "supabase/migrations/20261209300000_inbox_mail.sql"), "utf8"));
  const after = await db.query<{ is_nullable: string }>(
    "select is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'inbox_reads' and column_name = 'read_at'",
  );
  assert.equal(after.rows[0]?.is_nullable, "YES");
  const kept = await db.query<{ n: number }>(
    "select count(*)::int as n from inbox_reads where item_key like 'opened:%' and read_at = $1::timestamptz",
    [READ_AT],
  );
  assert.equal(kept.rows[0].n, 10);

  await db.exec(readFileSync(resolve(root, "supabase/migrations/20261210160000_inbox_read_at_default.sql"), "utf8"));
  const dropped = await db.query<{ column_default: string | null }>(
    "select column_default from information_schema.columns where table_schema = 'public' and table_name = 'inbox_reads' and column_name = 'read_at'",
  );
  assert.equal(dropped.rows[0]?.column_default, null);
  await db.query(
    `insert into inbox_reads (user_id, workspace_id, item_key, read_at, subject, item_type) values ($1, $2, $3, $4, '', 'message')`,
    [USER, workspaceId, `delivery:${weeklyId}`, READ_AT],
  );
  await db.query(
    `insert into tasks (workspace_id, title, brief, status, system_kind, review_mode) values ($1, 'Fresh note', 'Unread.', 'done', 'loop_delivery', 'read')`,
    [workspaceId],
  );

  setDbForTests(clientFor(db) as never);
  try {
    await syncInbox(USER, workspaceId);
  } finally {
    setDbForTests(null);
  }

  const still = await db.query<{ n: number }>(
    "select count(*)::int as n from inbox_reads where item_key like 'opened:%'",
  );
  assert.equal(still.rows[0].n, 0);
  const keptRead = await db.query<{ subject: string; read_at: string }>(
    "select subject, read_at from inbox_reads where item_key = $1",
    [`delivery:${weeklyId}`],
  );
  assert.equal(keptRead.rows[0]?.subject, "Weekly note");
  assert.equal(new Date(keptRead.rows[0]?.read_at ?? 0).toISOString(), READ_AT);
  const unread = await db.query<{ n: number }>(
    "select count(*)::int as n from inbox_reads where subject = 'Fresh note' and read_at is null",
  );
  assert.equal(unread.rows[0].n, 1);
});
