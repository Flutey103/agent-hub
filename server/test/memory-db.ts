type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

function ilike(value: unknown, pattern: string): boolean {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "\\" && index + 1 < pattern.length) {
      source += pattern[index + 1].replace(/[.+^${}()|[\]\\]/g, "\\$&");
      index += 1;
      continue;
    }
    if (char === "%") source += ".*";
    else if (char === "_") source += ".";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`, "i").test(String(value ?? ""));
}

function orFilter(expression: string): Filter {
  const terms = expression.split(",").map((term) => {
    const match = /^([a-z_]+)\.(ilike|eq)\.(.*)$/.exec(term);
    if (!match) return () => false;
    const [, column, op, value] = match;
    if (op === "ilike") return (row: Row) => ilike(row[column], value);
    return (row: Row) => row[column] === value;
  });
  return (row) => terms.some((term) => term(row));
}

class Query implements PromiseLike<{ data: unknown; error: { message: string } | null }> {
  private filters: Filter[] = [];
  private op: "select" | "insert" | "update" | "delete" | "upsert" = "select";
  private payload: Row | Row[] | null = null;
  private conflict: string[] = [];
  private orders: { column: string; ascending: boolean }[] = [];
  private max: number | null = null;
  private skip = 0;
  private mode: "many" | "single" | "maybe" = "many";
  private returning = false;

  constructor(
    private readonly memory: MemoryDb,
    private readonly table: string,
  ) {}

  select(): this {
    this.returning = true;
    return this;
  }
  insert(row: Row | Row[]): this {
    this.op = "insert";
    this.payload = row;
    return this;
  }
  update(patch: Row): this {
    this.op = "update";
    this.payload = patch;
    return this;
  }
  delete(): this {
    this.op = "delete";
    return this;
  }
  upsert(row: Row | Row[], options?: { onConflict?: string }): this {
    this.op = "upsert";
    this.payload = row;
    this.conflict = (options?.onConflict ?? "").split(",").map((column) => column.trim()).filter(Boolean);
    this.returning = true;
    return this;
  }
  is(column: string, value: unknown): this {
    this.filters.push((row) => (value === null ? row[column] == null : row[column] === value));
    return this;
  }
  eq(column: string, value: unknown): this {
    this.filters.push((row) => row[column] === value);
    return this;
  }
  in(column: string, values: unknown[]): this {
    const allowed = new Set(values);
    this.filters.push((row) => allowed.has(row[column]));
    return this;
  }
  lte(column: string, value: unknown): this {
    this.filters.push((row) => row[column] != null && String(row[column]) <= String(value));
    return this;
  }
  gte(column: string, value: unknown): this {
    this.filters.push((row) => row[column] != null && String(row[column]) >= String(value));
    return this;
  }
  ilike(column: string, pattern: string): this {
    this.filters.push((row) => ilike(row[column], pattern));
    return this;
  }
  or(expression: string): this {
    this.filters.push(orFilter(expression));
    return this;
  }
  order(column: string, options?: { ascending?: boolean }): this {
    this.orders.push({ column, ascending: options?.ascending !== false });
    return this;
  }
  limit(count: number): this {
    this.max = count;
    return this;
  }
  range(from: number, to: number): this {
    this.skip = Math.max(0, from);
    this.max = Math.max(0, to - from + 1);
    return this;
  }
  maybeSingle(): this {
    this.mode = "maybe";
    return this;
  }
  single(): this {
    this.mode = "single";
    return this;
  }
  then<TResult1 = { data: unknown; error: { message: string } | null }, TResult2 = never>(
    onfulfilled?: ((value: { data: unknown; error: { message: string } | null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
  }

  private matched(): Row[] {
    let rows = this.memory.rows(this.table).filter((row) => this.filters.every((filter) => filter(row)));
    if (this.orders.length) {
      rows = [...rows].sort((left, right) => {
        for (const order of this.orders) {
          const a = left[order.column] as number | string;
          const b = right[order.column] as number | string;
          if (a === b) continue;
          const compared = a > b ? 1 : -1;
          return order.ascending ? compared : -compared;
        }
        return 0;
      });
    }
    if (this.skip) rows = rows.slice(this.skip);
    if (this.max != null) rows = rows.slice(0, this.max);
    return rows;
  }

  private finish(rows: Row[]) {
    if (!this.returning && this.op !== "select") return { data: null, error: null };
    if (this.mode === "maybe") {
      if (rows.length > 1) return { data: null, error: { message: "multiple rows" } };
      return { data: rows[0] ?? null, error: null };
    }
    if (this.mode === "single") {
      if (rows.length !== 1) return { data: null, error: { message: "JSON object requested, multiple (or no) rows returned" } };
      return { data: rows[0], error: null };
    }
    return { data: rows, error: null };
  }

  private execute() {
    this.memory.countQuery(`${this.op}:${this.table}`);
    if (this.memory.missingTables.has(this.table)) {
      return { data: null, error: { message: `Could not find the table 'public.${this.table}' in the schema cache` } };
    }
    if (this.op === "insert" || this.op === "upsert") {
      const incoming = Array.isArray(this.payload) ? this.payload : [this.payload ?? {}];
      const table = this.memory.rows(this.table);
      const stored = incoming.map((row) => {
        const match = this.conflict.length ? table.find((existing) => this.conflict.every((column) => existing[column] === row[column])) : undefined;
        if (match) {
          Object.assign(match, row);
          return match;
        }
        const copy = { ...row };
        if (copy.id == null && this.op === "insert") copy.id = crypto.randomUUID();
        table.push(copy);
        return copy;
      });
      return this.finish(stored);
    }
    if (this.op === "update") {
      const rows = this.matched();
      for (const row of rows) Object.assign(row, this.payload);
      return this.finish(rows);
    }
    if (this.op === "delete") {
      const remove = new Set(this.matched());
      this.memory.resetTable(
        this.table,
        this.memory.rows(this.table).filter((row) => !remove.has(row)),
      );
      return { data: null, error: null };
    }
    return this.finish(this.matched());
  }
}

export class MemoryDb {
  private readonly tables = new Map<string, Row[]>();
  private sessionUser: { id: string; email: string | null; email_confirmed_at?: string | null } | null = null;
  private directory: { id: string; email?: string | null; user_metadata?: Record<string, unknown> }[] = [];
  queryCount = 0;
  queryLog: string[] = [];
  missingTables = new Set<string>();

  resetQueries(): void {
    this.queryCount = 0;
    this.queryLog = [];
  }

  countQuery(label = "query"): void {
    this.queryCount += 1;
    this.queryLog.push(label);
  }

  setUser(user: { id: string; email?: string | null; email_confirmed_at?: string | null } | null): void {
    this.sessionUser = user ? { id: user.id, email: user.email ?? null, email_confirmed_at: user.email_confirmed_at ?? null } : null;
  }

  setDirectoryUser(user: { id: string; email?: string | null; user_metadata?: Record<string, unknown> }): void {
    this.directory = this.directory.filter((row) => row.id !== user.id).concat(user);
  }

  rows(table: string): Row[] {
    let found = this.tables.get(table);
    if (!found) {
      found = [];
      this.tables.set(table, found);
    }
    return found;
  }

  resetTable(table: string, rows: Row[]): void {
    this.tables.set(table, rows);
  }

  from(table: string): Query {
    return new Query(this, table);
  }

  rpc(name: string, args: Record<string, unknown>) {
    this.countQuery(`rpc:${name}`);
    if (name === "tasks_for_agent") return this.tasksForAgent(String(args.p_agent_id));
    if (name === "claim_task") return this.claimTask(String(args.p_task_id), String(args.p_agent_id));
    if (name === "provision_personal_workspace") return this.provisionPersonalWorkspace(String(args.p_user_id ?? ""));
    return { data: null, error: { message: `unknown rpc ${name}` } };
  }

  private provisionPersonalWorkspace(userId: string) {
    if (!userId) return { data: null, error: { message: "user id required" } };
    const memberships = this.rows("workspace_members").filter((row) => row.user_id === userId);
    for (const member of memberships) {
      const workspace = this.rows("workspaces").find((row) => row.id === member.workspace_id);
      if (workspace && !workspace.archived_at) return { data: workspace.id, error: null };
    }
    const base = `personal-${userId.replace(/-/g, "").slice(0, 12)}`;
    const taken = this.rows("workspaces").some((row) => row.slug === base);
    const id = crypto.randomUUID();
    this.rows("workspaces").push({
      id,
      name: "Personal's workspace",
      slug: taken ? `${base}-${id.replace(/-/g, "").slice(0, 8)}` : base,
      created_by: userId,
      archived_at: null,
    });
    this.rows("workspace_members").push({ workspace_id: id, user_id: userId, role: "owner" });
    return { data: id, error: null };
  }

  private tasksForAgent(agentId: string) {
    const agent = this.rows("agents").find((row) => row.id === agentId);
    if (!agent) return { data: [], error: null };
    const data = this.rows("tasks").filter((task) => {
      if (task.workspace_id !== agent.workspace_id || task.is_human === true) return false;
      if (task.use_approval_status === "pending" || task.use_approval_status === "declined") return false;
      if (task.pending_agent_id && task.use_approval_status !== "approved") return false;
      if (typeof task.scheduled_for === "string" && task.scheduled_for > new Date().toISOString()) return false;
      return true;
    });
    return { data, error: null };
  }

  private claimTask(taskId: string, agentId: string) {
    const agent = this.rows("agents").find((row) => row.id === agentId);
    const task = this.rows("tasks").find((row) => row.id === taskId);
    if (!agent || !task || task.workspace_id !== agent.workspace_id || task.status !== "queued" || task.is_human === true) {
      return { data: null, error: null };
    }
    if (task.use_approval_status === "pending" || task.use_approval_status === "declined") return { data: null, error: null };
    if (task.pending_agent_id && task.use_approval_status !== "approved") return { data: null, error: null };
    if (typeof task.scheduled_for === "string" && task.scheduled_for > new Date().toISOString()) return { data: null, error: null };
    if (task.assignee_agent_id && task.assignee_agent_id !== agent.id) return { data: null, error: null };
    const owner = (typeof agent.owner_user_id === "string" && agent.owner_user_id) || (typeof agent.created_by === "string" && agent.created_by) || null;
    if (task.owner_scope_user_id && task.assignee_agent_id !== agent.id && task.owner_scope_user_id !== owner) {
      return { data: null, error: null };
    }
    const capabilities = Array.isArray(agent.capabilities) ? agent.capabilities : [];
    if (typeof task.assignee_capability === "string" && !capabilities.includes(task.assignee_capability)) return { data: null, error: null };
    task.status = "claimed";
    task.claimed_by = agent.id;
    return { data: { ...task }, error: null };
  }

  client() {
    return {
      from: (table: string) => this.from(table),
      rpc: (name: string, args: Record<string, unknown>) => Promise.resolve(this.rpc(name, args)),
      auth: {
        getUser: async () =>
          this.sessionUser
            ? { data: { user: this.sessionUser }, error: null }
            : { data: { user: null }, error: { message: "no session" } },
        admin: {
          listUsers: async () => ({ data: { users: this.directory }, error: null }),
        },
      },
    };
  }
}
