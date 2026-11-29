-- A loop can wait for its current run, or let each due slot start another run.
-- Service events record skips and late pickups. Only the worker inserts them.

alter table public.loops
  add column overlap_policy text not null default 'wait'
    check (overlap_policy in ('wait', 'stack')),
  add column max_queued int not null default 5
    check (max_queued between 1 and 20);

comment on column public.loops.overlap_policy is
  'wait skips a due slot while a run is still open. stack starts a run per slot, up to max_queued.';

alter table public.loop_runs
  add column exclusive boolean not null default true,
  add column slot_at timestamptz,
  add column available_at timestamptz,
  add column picked_up_at timestamptz;

comment on column public.loop_runs.exclusive is
  'True for wait-policy and manual runs. The unique index allows only one of those to be running.';

comment on column public.loop_runs.available_at is
  'When this run was offered to an assistant.';

comment on column public.loop_runs.picked_up_at is
  'When an assistant first claimed a step of this run.';

-- The old index blocked every second running run, including stacked ones.
drop index if exists public.loop_runs_one_active_idx;

create unique index loop_runs_one_exclusive_idx
  on public.loop_runs (loop_id)
  where status = 'running' and exclusive;

create table public.loop_service_events (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  loop_id       uuid not null references public.loops (id) on delete cascade,
  loop_run_id   uuid references public.loop_runs (id) on delete set null,
  task_id       uuid references public.tasks (id) on delete set null,
  agent_id      uuid references public.agents (id) on delete set null,
  kind          text not null check (kind in ('offered', 'picked_up', 'skipped', 'late')),
  slot_at       timestamptz,
  created_at    timestamptz not null default now()
);

comment on table public.loop_service_events is
  'A slot that was offered, picked up, skipped while waiting, or picked up late. Written by the worker.';

create index loop_service_events_agent_idx on public.loop_service_events (agent_id, created_at desc);
create index loop_service_events_loop_idx on public.loop_service_events (loop_id, created_at desc);
create index loop_service_events_workspace_idx on public.loop_service_events (workspace_id);

create table public.agent_service_notices (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  agent_id      uuid not null references public.agents (id) on delete cascade,
  headline      text not null,
  body          text not null,
  created_at    timestamptz not null default now(),
  unique (agent_id)
);

comment on table public.agent_service_notices is
  'One inbox note the first time an assistant is flagged for missing loop runs.';

create index agent_service_notices_workspace_idx on public.agent_service_notices (workspace_id);

alter table public.loop_service_events enable row level security;
alter table public.loop_service_events force row level security;
alter table public.agent_service_notices enable row level security;
alter table public.agent_service_notices force row level security;

create policy loop_service_events_member_select on public.loop_service_events
  for select to authenticated
  using ((select private.is_member(workspace_id)));

create policy agent_service_notices_member_select on public.agent_service_notices
  for select to authenticated
  using ((select private.is_member(workspace_id)));

revoke all on public.loop_service_events, public.agent_service_notices from public, anon, authenticated;

grant select on public.loop_service_events, public.agent_service_notices to authenticated;
grant select, insert, update, delete on public.loop_service_events, public.agent_service_notices to service_role;
