-- Named human reviewers for a loop step that needs approval.
-- Every assignee must approve. One rejection sends the step back.
-- Additive. Does not drop existing columns. Not applied from here.
-- A step with no row falls back to the loop owner at runtime.
-- Existing approval and contacts steps are backfilled to that owner.
-- Deleting a member moves their assignments to the same person who
-- receives their assistants, then the existing reassign trigger still runs.

create table if not exists public.loop_step_reviewers (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  loop_id       uuid not null references public.loops (id) on delete cascade,
  loop_step_id  uuid not null references public.loop_steps (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  created_at    timestamptz not null default now(),
  unique (loop_step_id, user_id)
);

create index if not exists loop_step_reviewers_workspace_idx
  on public.loop_step_reviewers (workspace_id, loop_id);

create table if not exists public.loop_approval_signoffs (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  approval_id  uuid not null references public.loop_approvals (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  decision     text not null check (decision in ('approved', 'rejected', 'changes_requested')),
  note         text,
  created_at   timestamptz not null default now(),
  unique (approval_id, user_id)
);

create index if not exists loop_approval_signoffs_approval_idx
  on public.loop_approval_signoffs (approval_id);

comment on table public.loop_step_reviewers is
  'Humans who must sign off a loop step. Empty means the loop owner, resolved when the step opens.';

comment on table public.loop_approval_signoffs is
  'One decision per assignee on one approval. The step moves on only after every assignee has approved. One rejection or change request sends it back.';

insert into public.loop_step_reviewers (workspace_id, loop_id, loop_step_id, user_id)
select
  step.workspace_id,
  step.loop_id,
  step.id,
  coalesce(agent.owner_user_id, agent.created_by, owner.user_id)
from public.loop_steps as step
left join public.loop_steps as prev
  on prev.loop_id = step.loop_id
 and prev.workspace_id = step.workspace_id
 and prev.position = step.position - 1
left join public.agents as agent
  on agent.id = coalesce(step.agent_id, prev.agent_id)
left join lateral (
  select member.user_id
  from public.workspace_members as member
  where member.workspace_id = step.workspace_id
    and member.role = 'owner'
  order by member.created_at
  limit 1
) as owner on true
where coalesce(agent.owner_user_id, agent.created_by, owner.user_id) is not null
  and (step.expected_output = 'contacts' or step.completion_mode = 'approval')
on conflict (loop_step_id, user_id) do nothing;

alter table public.loop_step_reviewers enable row level security;
alter table public.loop_step_reviewers force row level security;
alter table public.loop_approval_signoffs enable row level security;
alter table public.loop_approval_signoffs force row level security;

drop policy if exists loop_step_reviewers_select on public.loop_step_reviewers;
create policy loop_step_reviewers_select on public.loop_step_reviewers
  for select to authenticated
  using ((select private.is_member(workspace_id)));

drop policy if exists loop_approval_signoffs_select on public.loop_approval_signoffs;
create policy loop_approval_signoffs_select on public.loop_approval_signoffs
  for select to authenticated
  using ((select private.is_member(workspace_id)));

drop policy if exists loop_approval_signoffs_insert on public.loop_approval_signoffs;
create policy loop_approval_signoffs_insert on public.loop_approval_signoffs
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (select private.is_member(workspace_id))
    and exists (
      select 1
      from public.loop_approvals as approval
      join public.loop_steps as step
        on step.loop_id = approval.loop_id
       and step.workspace_id = approval.workspace_id
       and step.position = approval.step_position
      join public.loop_step_reviewers as reviewer
        on reviewer.loop_step_id = step.id
       and reviewer.user_id = (select auth.uid())
      where approval.id = approval_id
    )
  );

revoke all on public.loop_step_reviewers from public, anon, authenticated;
revoke all on public.loop_approval_signoffs from public, anon, authenticated;
grant select on public.loop_step_reviewers to authenticated;
grant select, insert on public.loop_approval_signoffs to authenticated;
grant select, insert, update, delete on public.loop_step_reviewers to service_role;
grant select, insert, update, delete on public.loop_approval_signoffs to service_role;

-- Keep the assistant-use checks. Also refuse a task while an earlier human approval on the same run is still open.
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
    and not exists (
      select 1
      from public.loop_approvals as approval
      where t.loop_run_id is not null
        and approval.loop_run_id = t.loop_run_id
        and approval.workspace_id = t.workspace_id
        and approval.status = 'open'
        and approval.step_position <= coalesce(t.stage_index, 0)
    )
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
  if t.loop_run_id is not null and exists (
    select 1
    from public.loop_approvals as approval
    where approval.loop_run_id = t.loop_run_id
      and approval.workspace_id = t.workspace_id
      and approval.status = 'open'
      and approval.step_position <= coalesce(t.stage_index, 0)
  ) then
    return null;
  end if;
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

create or replace function private.reassign_agents_on_user_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  agent_row record;
  workspace_row record;
  next_owner uuid;
begin
  for agent_row in
    select id, workspace_id
    from public.agents
    where owner_user_id = old.id
  loop
    next_owner := null;

    select member.user_id into next_owner
    from public.workspace_members as member
    where member.workspace_id = agent_row.workspace_id
      and member.user_id <> old.id
      and member.role = 'owner'
    order by member.created_at
    limit 1;

    if next_owner is null then
      select member.user_id into next_owner
      from public.workspace_members as member
      where member.workspace_id = agent_row.workspace_id
        and member.user_id <> old.id
      order by case member.role when 'admin' then 0 else 1 end, member.created_at
      limit 1;
    end if;

    if next_owner is null then
      raise exception 'This person still owns assistants and there is nobody else in the workspace to take them'
        using errcode = '23503';
    end if;

    update public.agents
    set owner_user_id = next_owner
    where id = agent_row.id;

    update public.agent_use_approvals
    set owner_user_id = next_owner
    where agent_id = agent_row.id
      and owner_user_id = old.id;

    update public.agent_task_requests
    set target_owner_id = next_owner
    where target_agent_id = agent_row.id
      and target_owner_id = old.id;
  end loop;

  for workspace_row in
    select distinct reviewer.workspace_id
    from public.loop_step_reviewers as reviewer
    where reviewer.user_id = old.id
  loop
    next_owner := null;

    select member.user_id into next_owner
    from public.workspace_members as member
    where member.workspace_id = workspace_row.workspace_id
      and member.user_id <> old.id
      and member.role = 'owner'
    order by member.created_at
    limit 1;

    if next_owner is null then
      select member.user_id into next_owner
      from public.workspace_members as member
      where member.workspace_id = workspace_row.workspace_id
        and member.user_id <> old.id
      order by case member.role when 'admin' then 0 else 1 end, member.created_at
      limit 1;
    end if;

    if next_owner is null then
      delete from public.loop_step_reviewers
      where user_id = old.id
        and workspace_id = workspace_row.workspace_id;
    else
      delete from public.loop_step_reviewers as reviewer
      where reviewer.user_id = old.id
        and reviewer.workspace_id = workspace_row.workspace_id
        and exists (
          select 1
          from public.loop_step_reviewers as other
          where other.loop_step_id = reviewer.loop_step_id
            and other.user_id = next_owner
        );

      update public.loop_step_reviewers
      set user_id = next_owner
      where user_id = old.id
        and workspace_id = workspace_row.workspace_id;
    end if;
  end loop;

  update public.loop_steps as step
  set use_approval_status = 'revoked'
  where step.use_approval_id in (
      select approval.id
      from public.agent_use_approvals as approval
      where approval.requester_user_id = old.id
        and approval.status = 'pending'
    )
    or step.id in (
      select approval.loop_step_id
      from public.agent_use_approvals as approval
      where approval.requester_user_id = old.id
        and approval.status = 'pending'
        and approval.loop_step_id is not null
    );

  update public.tasks as task
  set use_approval_status = 'declined',
      assignee_agent_id = null
  where task.use_approval_id in (
      select approval.id
      from public.agent_use_approvals as approval
      where approval.requester_user_id = old.id
        and approval.status = 'pending'
    )
    or task.id in (
      select approval.task_id
      from public.agent_use_approvals as approval
      where approval.requester_user_id = old.id
        and approval.status = 'pending'
        and approval.task_id is not null
    );

  update public.board_tasks as task
  set use_approval_status = 'declined',
      assignee_agent_id = null
  where task.use_approval_id in (
      select approval.id
      from public.agent_use_approvals as approval
      where approval.requester_user_id = old.id
        and approval.status = 'pending'
    )
    or task.id in (
      select approval.board_task_id
      from public.agent_use_approvals as approval
      where approval.requester_user_id = old.id
        and approval.status = 'pending'
        and approval.board_task_id is not null
    );

  delete from public.agent_use_approvals
  where requester_user_id = old.id
    and status = 'pending';

  delete from public.agent_task_requests
  where requester_user_id = old.id
    and status = 'pending';

  delete from public.workspace_invites
  where invited_by = old.id
    and status = 'pending';

  if exists (select 1 from public.agents where owner_user_id = old.id)
     or exists (select 1 from public.agent_use_approvals where owner_user_id = old.id) then
    raise exception 'This person still owns assistants and there is nobody else in the workspace to take them'
      using errcode = '23503';
  end if;

  return old;
end;
$$;

notify pgrst, 'reload schema';
