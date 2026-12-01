-- A member can ask another person's assistant to do work. The assistant's
-- owner approves it in the Inbox before a shared task exists. Same-owner
-- assignment is unchanged. This also takes insert, update, and delete on
-- tasks, agents, loops, and loop_steps away from the authenticated role so a
-- member cannot skip that approval through the Data API.
-- agents.workspace_id and the existing tenant trigger function are unchanged.
-- The new table gets its own workspace check.

create table public.agent_task_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  requester_user_id uuid not null references auth.users (id),
  requester_agent_id uuid references public.agents (id) on delete set null,
  target_agent_id uuid not null references public.agents (id),
  target_owner_id uuid not null references auth.users (id),
  title text not null,
  brief text not null,
  acceptance_criteria text,
  due_at timestamptz,
  status text not null check (status in ('pending', 'approved', 'declined', 'expired', 'withdrawn')),
  note text,
  task_id uuid,
  review_round int not null default 0,
  expires_at timestamptz not null,
  requester_seen_at timestamptz,
  owner_seen_at timestamptz,
  result_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index agent_task_requests_owner_idx
  on public.agent_task_requests (workspace_id, target_owner_id, status);

create index agent_task_requests_requester_idx
  on public.agent_task_requests (workspace_id, requester_user_id, status);

create index agent_task_requests_agent_idx
  on public.agent_task_requests (requester_agent_id, status);

comment on table public.agent_task_requests is
  'A request that another member''s assistant do a task. It is not on the board until that assistant''s owner approves.';

alter table public.tasks
  add column request_id uuid references public.agent_task_requests (id) on delete set null,
  add column requested_by_user_id uuid,
  add column requested_by_agent_id uuid,
  add column owner_scope_user_id uuid,
  add column review_round int not null default 0;

comment on column public.tasks.owner_scope_user_id is
  'When set, only assistants connected by this user may claim the task by capability. A named assistant still uses assignee_agent_id.';

comment on column public.tasks.request_id is
  'Set when the task came from a cross-owner request. Other members cannot read it.';

alter table public.agent_task_requests
  add constraint agent_task_requests_task_id_fkey
  foreign key (task_id) references public.tasks (id) on delete set null;

-- Capability matches stay inside the requester's own assistants.
drop function if exists public.tasks_for_agent(uuid);

create function public.tasks_for_agent(p_agent_id uuid)
returns setof public.tasks
language sql
stable
set search_path = public
as $$
  select t.*
  from tasks t
  join agents a on a.id = p_agent_id and t.workspace_id = a.workspace_id
  where t.is_human = false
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
                 and (t.assignee_capability is null or t.assignee_capability = any(a.capabilities)))))
      or (t.status in ('claimed', 'in_review') and t.claimed_by = p_agent_id)
    )
  order by t.priority asc, t.created_at asc
$$;

revoke all on function public.tasks_for_agent(uuid) from public, anon;
grant execute on function public.tasks_for_agent(uuid) to authenticated, service_role;

create or replace function private.enforce_task_request_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'workspace_id cannot be changed' using errcode = '42501';
  end if;
  if private.workspace_of('agent', new.target_agent_id) is distinct from new.workspace_id then
    raise exception 'cross-workspace reference refused' using errcode = '42501';
  end if;
  if new.requester_agent_id is not null
    and private.workspace_of('agent', new.requester_agent_id) is distinct from new.workspace_id then
    raise exception 'cross-workspace reference refused' using errcode = '42501';
  end if;
  if new.task_id is not null
    and private.workspace_of('task', new.task_id) is distinct from new.workspace_id then
    raise exception 'cross-workspace reference refused' using errcode = '42501';
  end if;
  return new;
end $$;

revoke all on function private.enforce_task_request_workspace() from public, anon, authenticated;

create trigger agent_task_requests_tenant_boundary
  before insert or update on public.agent_task_requests
  for each row execute function private.enforce_task_request_workspace();

alter table public.agent_task_requests enable row level security;
alter table public.agent_task_requests force row level security;

revoke all on public.agent_task_requests from public, anon, authenticated;
grant select on public.agent_task_requests to authenticated;
grant select, insert, update, delete on public.agent_task_requests to service_role;

-- The requester, the assistant's owner, and a workspace owner or admin can read
-- the request. Only the assistant's owner can approve, and that happens in the
-- server, not through a write policy.
create policy agent_task_requests_select on public.agent_task_requests
  for select to authenticated
  using (
    requester_user_id = (select auth.uid())
    or target_owner_id = (select auth.uid())
    or (select private.member_role(workspace_id)) in ('owner', 'admin')
  );

-- Request tasks are hidden from other members. Ordinary tasks stay visible to
-- every member, which is the existing permissive policy.
create policy tasks_request_audience on public.tasks
  as restrictive
  for select to authenticated
  using (
    request_id is null
    or requested_by_user_id = (select auth.uid())
    or exists (
      select 1 from public.agents as agent
      where agent.id = tasks.assignee_agent_id and agent.created_by = (select auth.uid())
    )
    or exists (
      select 1 from public.agents as agent
      where agent.id = tasks.created_by_agent and agent.created_by = (select auth.uid())
    )
    or (select private.member_role(workspace_id)) in ('owner', 'admin')
  );

-- Column grants on agents are separate from the table grant, so revoke both.
revoke insert, update, delete on table public.tasks from public, anon, authenticated;
revoke insert, update, delete on table public.loops from public, anon, authenticated;
revoke insert, update, delete on table public.loop_steps from public, anon, authenticated;
revoke insert, update, delete on table public.agents from public, anon, authenticated;

revoke insert (
  slug, name, provider, model, mode, capabilities, system_prompt, is_active, workspace_id, created_by
) on table public.agents from authenticated;

revoke update (
  slug, name, provider, model, mode, capabilities, system_prompt, is_active, last_seen_at,
  check_in_kind, check_in_time, check_in_timezone, check_in_cron, check_in_set_at
) on table public.agents from authenticated;
