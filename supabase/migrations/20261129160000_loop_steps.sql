-- Ordered loop steps, the files a run produces, and human approval requests.
-- Existing loops keep their stages JSON. New loops store steps here. The worker
-- uses the service role; these policies are for the browser.

create table public.loop_steps (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  loop_id       uuid not null references public.loops (id) on delete cascade,
  position      int not null check (position >= 0),
  kind          text not null check (kind in ('agent', 'approval')),
  title         text not null check (char_length(btrim(title)) between 1 and 200),
  instructions  text not null default '' check (char_length(instructions) <= 8000),
  agent_id      uuid references public.agents (id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (loop_id, position),
  constraint loop_steps_approval_shape check (kind <> 'approval' or agent_id is null)
);

comment on table public.loop_steps is
  'Ordered steps of a loop. kind approval waits for a person. kind agent is picked up as a task.';

create index loop_steps_loop_idx on public.loop_steps (loop_id, position);
create index loop_steps_workspace_idx on public.loop_steps (workspace_id);
create index loop_steps_agent_idx on public.loop_steps (agent_id);

create trigger loop_steps_updated_at
  before update on public.loop_steps
  for each row execute function public.set_updated_at();

create table public.loop_files (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  loop_id           uuid not null references public.loops (id) on delete cascade,
  loop_run_id       uuid not null references public.loop_runs (id) on delete cascade,
  task_id           uuid references public.tasks (id) on delete set null,
  step_position     int,
  name              text not null check (char_length(btrim(name)) between 1 and 120),
  content_type      text not null check (char_length(content_type) between 1 and 120),
  size_bytes        int not null check (size_bytes > 0 and size_bytes <= 8388608),
  storage_path      text not null,
  created_by_agent  uuid references public.agents (id) on delete set null,
  created_at        timestamptz not null default now()
);

comment on table public.loop_files is
  'Files produced during a loop run. Bytes live in the private loop-files bucket. 8 MB each.';

create index loop_files_run_idx on public.loop_files (loop_run_id, created_at);
create index loop_files_workspace_idx on public.loop_files (workspace_id);
create index loop_files_loop_idx on public.loop_files (loop_id);
create index loop_files_task_idx on public.loop_files (task_id);
create index loop_files_agent_idx on public.loop_files (created_by_agent);

create table public.loop_approvals (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  loop_id           uuid not null references public.loops (id) on delete cascade,
  loop_run_id       uuid not null references public.loop_runs (id) on delete cascade,
  step_position     int not null check (step_position >= 0),
  previous_task_id  uuid references public.tasks (id) on delete set null,
  agent_id          uuid references public.agents (id) on delete set null,
  summary           text not null check (char_length(btrim(summary)) between 1 and 8000),
  status            text not null default 'open' check (status in ('open', 'changes_requested', 'approved')),
  response          text check (response is null or char_length(response) <= 8000),
  created_at        timestamptz not null default now(),
  resolved_at       timestamptz
);

comment on table public.loop_approvals is
  'Inbox item for an approval step. Respond sends the previous assistant step back. Approve opens the next step.';

create index loop_approvals_open_idx on public.loop_approvals (workspace_id, status, created_at desc);
create index loop_approvals_run_idx on public.loop_approvals (loop_run_id, step_position);
create index loop_approvals_loop_idx on public.loop_approvals (loop_id);
create index loop_approvals_task_idx on public.loop_approvals (previous_task_id);
create index loop_approvals_agent_idx on public.loop_approvals (agent_id);

alter table public.loop_steps enable row level security;
alter table public.loop_steps force row level security;
alter table public.loop_files enable row level security;
alter table public.loop_files force row level security;
alter table public.loop_approvals enable row level security;
alter table public.loop_approvals force row level security;

create policy loop_steps_member_all on public.loop_steps
  for all to authenticated
  using ((select private.is_member(workspace_id)))
  with check ((select private.is_member(workspace_id)));

create policy loop_files_member_all on public.loop_files
  for all to authenticated
  using ((select private.is_member(workspace_id)))
  with check ((select private.is_member(workspace_id)));

create policy loop_approvals_member_all on public.loop_approvals
  for all to authenticated
  using ((select private.is_member(workspace_id)))
  with check ((select private.is_member(workspace_id)));

revoke all on public.loop_steps, public.loop_files, public.loop_approvals from public, anon;

grant select, insert, update, delete on
  public.loop_steps,
  public.loop_files,
  public.loop_approvals
to authenticated, service_role;

-- Private bucket for run files. Local tests have no storage schema; production does.
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public)
    values ('loop-files', 'loop-files', false)
    on conflict (id) do nothing;
  end if;
end $$;
