-- Each assistant belongs to the person who connected it. Existing rows are
-- given to the workspace owner (the person who already had the seat). A member
-- can still see a short directory of other assistants for assignment, but not
-- their credentials, and cannot change them. Using another person's assistant
-- on a task or a loop step waits for that owner's approval.

alter table public.agents
  add column if not exists owner_user_id uuid references auth.users (id) on delete set null;

update public.agents as agent
set owner_user_id = coalesce(
  (
    select member.user_id
    from public.workspace_members as member
    where member.workspace_id = agent.workspace_id
      and member.role = 'owner'
    order by member.created_at
    limit 1
  ),
  agent.created_by
)
where agent.owner_user_id is null;

create or replace function private.set_agent_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.owner_user_id is null then
    new.owner_user_id := coalesce(
      new.created_by,
      (
        select member.user_id
        from public.workspace_members as member
        where member.workspace_id = new.workspace_id
          and member.role = 'owner'
        order by member.created_at
        limit 1
      )
    );
  end if;
  return new;
end $$;

revoke all on function private.set_agent_owner() from public, anon, authenticated;

drop trigger if exists agents_set_owner on public.agents;
create trigger agents_set_owner
  before insert on public.agents
  for each row execute function private.set_agent_owner();

alter table public.agents
  alter column owner_user_id set not null;

create index if not exists agents_owner_idx on public.agents (workspace_id, owner_user_id);

comment on column public.agents.owner_user_id is
  'The person who connected this assistant. Only they can manage it.';

grant select (owner_user_id) on table public.agents to authenticated;

drop policy if exists agents_member_all on public.agents;

create policy agents_owner_select on public.agents
  for select to authenticated
  using (owner_user_id = (select auth.uid()));

-- Safe fields for pickers. Credentials stay on the agents row, which a member
-- can select only when they own it.
create or replace function public.agent_directory(p_workspace uuid)
returns table (
  id uuid,
  workspace_id uuid,
  name text,
  slug text,
  provider text,
  is_active boolean,
  owner_user_id uuid,
  avatar_url text,
  icon_key text,
  capabilities text[]
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    agent.id,
    agent.workspace_id,
    agent.name,
    agent.slug,
    agent.provider,
    agent.is_active,
    agent.owner_user_id,
    agent.avatar_url,
    agent.icon_key,
    agent.capabilities
  from public.agents as agent
  where agent.workspace_id = p_workspace
    and private.is_member(p_workspace)
  order by agent.name
$$;

revoke all on function public.agent_directory(uuid) from public, anon;
grant execute on function public.agent_directory(uuid) to authenticated, service_role;

create table public.agent_use_approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  agent_id uuid not null references public.agents (id) on delete cascade,
  owner_user_id uuid not null references auth.users (id),
  requester_user_id uuid not null references auth.users (id),
  kind text not null check (kind in ('task', 'loop_step')),
  task_id uuid references public.tasks (id) on delete cascade,
  board_task_id uuid references public.board_tasks (id) on delete cascade,
  loop_id uuid references public.loops (id) on delete cascade,
  loop_step_id uuid references public.loop_steps (id) on delete set null,
  step_fingerprint text,
  title text not null,
  instructions text not null default '',
  status text not null check (status in ('pending', 'approved', 'declined', 'revoked')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  decided_at timestamptz
);

create index agent_use_approvals_owner_idx
  on public.agent_use_approvals (workspace_id, owner_user_id, status);

create index agent_use_approvals_requester_idx
  on public.agent_use_approvals (workspace_id, requester_user_id, status);

create index agent_use_approvals_step_idx
  on public.agent_use_approvals (loop_id, step_fingerprint);

comment on table public.agent_use_approvals is
  'Owner approval before another member uses their assistant on a task or a loop step.';

alter table public.agent_use_approvals enable row level security;
alter table public.agent_use_approvals force row level security;

revoke all on public.agent_use_approvals from public, anon, authenticated;
grant select on public.agent_use_approvals to authenticated;
grant select, insert, update, delete on public.agent_use_approvals to service_role;

create policy agent_use_approvals_select on public.agent_use_approvals
  for select to authenticated
  using (
    requester_user_id = (select auth.uid())
    or owner_user_id = (select auth.uid())
  );

alter table public.tasks
  add column if not exists use_approval_status text,
  add column if not exists pending_agent_id uuid references public.agents (id) on delete set null,
  add column if not exists use_approval_id uuid references public.agent_use_approvals (id) on delete set null;

alter table public.tasks
  drop constraint if exists tasks_use_approval_status_check;

alter table public.tasks
  add constraint tasks_use_approval_status_check
  check (use_approval_status is null or use_approval_status in ('pending', 'approved', 'declined'));

comment on column public.tasks.use_approval_status is
  'Pending or declined means the named assistant has not been handed the task.';

alter table public.loop_steps
  add column if not exists use_approval_status text,
  add column if not exists use_approval_id uuid references public.agent_use_approvals (id) on delete set null,
  add column if not exists approval_fingerprint text;

alter table public.loop_steps
  drop constraint if exists loop_steps_use_approval_status_check;

alter table public.loop_steps
  add constraint loop_steps_use_approval_status_check
  check (use_approval_status is null or use_approval_status in ('pending', 'approved', 'declined', 'revoked'));

alter table public.loop_runs
  add column if not exists waiting_on text,
  add column if not exists waiting_approval_id uuid references public.agent_use_approvals (id) on delete set null;

alter table public.board_tasks
  add column if not exists pending_agent_id uuid references public.agents (id) on delete set null,
  add column if not exists use_approval_status text,
  add column if not exists use_approval_id uuid references public.agent_use_approvals (id) on delete set null;

comment on column public.loop_runs.waiting_on is
  'Set to approval while a step is blocked on the assistant owner. The run stays open.';

-- tasks_for_agent and claim_task must ignore a task that is still waiting
-- on, or was refused by, the assistant's owner.
create or replace function public.tasks_for_agent(p_agent_id uuid)
returns setof public.tasks
language sql
stable
set search_path = public
as $$
  select t.*
  from tasks t
  join agents a on a.id = p_agent_id and t.workspace_id = a.workspace_id
  where t.is_human = false
    and (t.use_approval_status is null or t.use_approval_status = 'approved')
    and (
      t.owner_scope_user_id is null
      or t.assignee_agent_id = p_agent_id
      or t.owner_scope_user_id = a.created_by
    )
    and (
      (t.status = 'queued'
        and (t.scheduled_for is null or t.scheduled_for <= now())
        and (t.assignee_agent_id = p_agent_id
             or (t.assignee_agent_id is null
                 and t.pending_agent_id is null
                 and (t.assignee_capability is null or t.assignee_capability = any(a.capabilities)))))
      or (t.status in ('claimed', 'in_review') and t.claimed_by = p_agent_id)
    )
  order by t.priority asc, t.created_at asc
$$;

create or replace function public.claim_task(p_task_id uuid, p_agent_id uuid, p_lease_minutes int default 30)
returns public.tasks
language plpgsql
set search_path = public
as $$
declare
  t public.tasks;
  agent_ws uuid;
begin
  select workspace_id into agent_ws from agents where id = p_agent_id;
  if agent_ws is null then
    return null;
  end if;

  select * into t from tasks where id = p_task_id and workspace_id = agent_ws for update skip locked;
  if not found then return null; end if;
  if t.status <> 'queued' then return null; end if;
  if t.scheduled_for is not null and t.scheduled_for > now() then return null; end if;
  if t.is_human then return null; end if;
  if t.use_approval_status in ('pending', 'declined') then return null; end if;
  if t.pending_agent_id is not null and t.use_approval_status is distinct from 'approved' then return null; end if;
  if t.assignee_agent_id is not null and t.assignee_agent_id <> p_agent_id then return null; end if;
  if t.assignee_capability is not null and not exists (
    select 1 from agents a
    where a.id = p_agent_id
      and a.workspace_id = agent_ws
      and t.assignee_capability = any(a.capabilities)
  ) then return null; end if;

  update tasks set
    status = 'claimed',
    claimed_by = p_agent_id,
    lease_expires_at = now() + make_interval(mins => p_lease_minutes),
    claim_count = claim_count + 1
  where id = p_task_id and workspace_id = agent_ws
  returning * into t;

  insert into activity (workspace_id, agent_id, task_id, event, detail)
    values (agent_ws, p_agent_id, p_task_id, 'claimed', jsonb_build_object('lease_minutes', p_lease_minutes));
  return t;
end $$;

notify pgrst, 'reload schema';
