-- Personal life-admin boards.
-- These are not hub queue tasks. A queue task is shared with the workspace,
-- routed by capability, and escalated into the shared inbox. A board task
-- belongs to one member. Other members, including owners and admins, cannot
-- read it. The worker uses the service role and must only touch a row for the
-- user who connected the acting agent.

create table public.board_tasks (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  owner_user_id     uuid not null references auth.users (id) on delete cascade,
  title             text not null check (char_length(btrim(title)) between 1 and 200),
  details           text not null default '' check (char_length(details) <= 8000),
  due_at            timestamptz,
  source            text not null default 'manual' check (source in ('manual', 'email', 'slack', 'teams', 'other')),
  source_ref        text check (source_ref is null or char_length(source_ref) between 1 and 2000),
  dedupe_key        text check (dedupe_key is null or char_length(btrim(dedupe_key)) between 1 and 500),
  status            text not null default 'inbox' check (status in ('inbox', 'assigned', 'in_progress', 'done', 'dismissed')),
  assignee_agent_id uuid references public.agents (id) on delete set null,
  claimed_by        uuid references public.agents (id) on delete set null,
  lease_expires_at  timestamptz,
  claim_count       int not null default 0 check (claim_count >= 0),
  result_note       text check (result_note is null or char_length(result_note) <= 8000),
  completed_by      text check (completed_by is null or completed_by in ('human', 'agent')),
  created_by_agent  uuid references public.agents (id) on delete set null,
  assigned_at       timestamptz,
  completed_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint board_tasks_status_shape check (
    (status = 'inbox' and assignee_agent_id is null and claimed_by is null and lease_expires_at is null)
    or (status = 'assigned' and assignee_agent_id is not null and claimed_by is null and lease_expires_at is null)
    or (status = 'in_progress' and assignee_agent_id is not null and claimed_by is not null and lease_expires_at is not null)
    or (status = 'done' and completed_by is not null and completed_at is not null and claimed_by is null and lease_expires_at is null)
    or (status = 'dismissed' and assignee_agent_id is null and claimed_by is null and lease_expires_at is null)
  )
);

comment on table public.board_tasks is
  'Personal life-admin tasks for one workspace member. Hidden from other members. Scanning agents insert unassigned rows; assigning one lets that agent claim it.';
comment on column public.board_tasks.dedupe_key is
  'Optional idempotency key. Repeated scans with the same key for the same person do not create another row.';
comment on column public.board_tasks.source_ref is
  'Link or external id of the email, Slack, or Teams message that produced the task.';

-- One open scan result per person. Null keys are manual tasks and may repeat.
create unique index board_tasks_dedupe_idx
  on public.board_tasks (workspace_id, owner_user_id, dedupe_key)
  where dedupe_key is not null;

create index board_tasks_owner_status_idx
  on public.board_tasks (workspace_id, owner_user_id, status, created_at desc);
create index board_tasks_owner_user_idx on public.board_tasks (owner_user_id);
create index board_tasks_assignee_agent_idx on public.board_tasks (assignee_agent_id);
create index board_tasks_claimed_by_idx on public.board_tasks (claimed_by);
create index board_tasks_created_by_agent_idx on public.board_tasks (created_by_agent);
create index board_tasks_lease_idx
  on public.board_tasks (lease_expires_at)
  where status = 'in_progress';

-- Deleting an assistant drops the FK. Send the card back to the inbox instead
-- of leaving it assigned to nobody. A normal unassign already sets status.
create or replace function private.board_task_unassign_deleted_agent()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.assignee_agent_id is null
     and old.assignee_agent_id is not null
     and new.status in ('assigned', 'in_progress') then
    new.status := 'inbox';
    new.claimed_by := null;
    new.lease_expires_at := null;
  end if;
  return new;
end;
$$;

revoke all on function private.board_task_unassign_deleted_agent() from public;

create trigger board_tasks_unassign_deleted_agent
  before update on public.board_tasks
  for each row execute function private.board_task_unassign_deleted_agent();

create trigger board_tasks_updated_at
  before update on public.board_tasks
  for each row execute function public.set_updated_at();

-- Weekly counts. Kept apart from activity so a personal errand does not show
-- up on the workspace activity feed. board_task_id is retained as null when
-- the task is deleted so the week still counts it.
create table public.board_task_events (
  id             bigint generated always as identity primary key,
  workspace_id   uuid not null references public.workspaces (id) on delete cascade,
  owner_user_id  uuid not null references auth.users (id) on delete cascade,
  board_task_id  uuid references public.board_tasks (id) on delete set null,
  event          text not null check (event in ('created', 'assigned', 'agent_completed', 'human_completed')),
  agent_id       uuid references public.agents (id) on delete set null,
  created_at     timestamptz not null default now()
);

comment on table public.board_task_events is
  'Personal board metrics: created, handed to an assistant, finished by an assistant, finished by the person.';

create index board_task_events_owner_time_idx
  on public.board_task_events (workspace_id, owner_user_id, created_at desc);
create index board_task_events_owner_user_idx on public.board_task_events (owner_user_id);
create index board_task_events_task_idx on public.board_task_events (board_task_id);
create index board_task_events_agent_idx on public.board_task_events (agent_id);

alter table public.board_tasks enable row level security;
alter table public.board_tasks force row level security;
alter table public.board_task_events enable row level security;
alter table public.board_task_events force row level security;

create policy board_tasks_owner_select on public.board_tasks
  for select to authenticated
  using (
    owner_user_id = (select auth.uid())
    and (select private.is_member(workspace_id))
  );

create policy board_task_events_owner_select on public.board_task_events
  for select to authenticated
  using (
    owner_user_id = (select auth.uid())
    and (select private.is_member(workspace_id))
  );

revoke all on public.board_tasks from public, anon;
revoke all on public.board_task_events from public, anon;

-- Reads from the browser. Writes go through the worker so the metric events
-- cannot be skipped or forged.
grant select on public.board_tasks to authenticated;
grant select on public.board_task_events to authenticated;

grant select, insert, update, delete on
  public.board_tasks,
  public.board_task_events
to service_role;

grant usage, select on sequence public.board_task_events_id_seq to service_role;

alter publication supabase_realtime add table public.board_tasks, public.board_task_events;
