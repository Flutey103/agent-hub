-- Catalogues an assistant reports about itself, and the marker for those tasks.
-- Members can read the snapshots. Only the worker inserts them.

alter table public.tasks
  add column system_kind text
    check (system_kind is null or system_kind in ('system_capability_sync', 'system_health_check'));

comment on column public.tasks.system_kind is
  'Set for a task the person issued from the agent profile. Null for ordinary hub work.';

create unique index tasks_one_open_system_task
  on public.tasks (workspace_id, assignee_agent_id, system_kind)
  where system_kind is not null and status in ('queued', 'claimed');

create table public.agent_capability_snapshots (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces (id) on delete cascade,
  agent_id        uuid not null references public.agents (id) on delete cascade,
  task_id         uuid references public.tasks (id) on delete set null,
  schema_version  int not null check (schema_version >= 1),
  payload         jsonb not null,
  created_at      timestamptz not null default now()
);

comment on table public.agent_capability_snapshots is
  'One catalogue an assistant reported. Older rows stay so a later sync can be compared.';

create index agent_capability_snapshots_agent_idx
  on public.agent_capability_snapshots (agent_id, created_at desc);
create index agent_capability_snapshots_workspace_idx
  on public.agent_capability_snapshots (workspace_id);
create index agent_capability_snapshots_task_idx
  on public.agent_capability_snapshots (task_id);

alter table public.agent_capability_snapshots enable row level security;
alter table public.agent_capability_snapshots force row level security;

create policy agent_capability_snapshots_member_select on public.agent_capability_snapshots
  for select to authenticated
  using ((select private.is_member(workspace_id)));

revoke all on public.agent_capability_snapshots from public, anon, authenticated;
grant select on public.agent_capability_snapshots to authenticated;
grant select, insert, update, delete on public.agent_capability_snapshots to service_role;
