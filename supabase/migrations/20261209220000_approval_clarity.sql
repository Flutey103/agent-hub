-- Clearer agent-use approvals, and a safe way to delete a user who owns assistants.
--
-- requested_by is requester_user_id and requested_at is created_at. Those
-- already exist. This adds who decided, an optional decline reason, and a
-- flag for "the loop step changed, so approve it again".
--
-- Approved and declined approval rows already exist. Deleting the person who
-- asked must not remove that history. Pending requests are the only ones
-- removed. Decided rows keep their status and stay attached to the loop step
-- or task; requester_user_id becomes null and the app shows "Deleted user".
--
-- agents.owner_user_id is NOT NULL. The original foreign key was
-- ON DELETE SET NULL, which fails that check. Before the user row goes away,
-- their assistants move to another owner in the same workspace (another
-- workspace owner, otherwise an admin, otherwise any other member). The
-- delete is refused only when nobody else is in the workspace.

alter table public.agent_use_approvals
  add column if not exists decided_by uuid references auth.users (id) on delete set null,
  add column if not exists decline_reason text,
  add column if not exists reapproval boolean not null default false;

alter table public.agent_use_approvals
  drop constraint if exists agent_use_approvals_decline_reason_len;

alter table public.agent_use_approvals
  add constraint agent_use_approvals_decline_reason_len
  check (decline_reason is null or char_length(decline_reason) <= 500);

comment on column public.agent_use_approvals.created_at is
  'When the requester asked. This is the request time shown in the app.';
comment on column public.agent_use_approvals.decided_by is
  'The assistant owner who approved or declined. Null while the request is pending, or when that person has been deleted.';
comment on column public.agent_use_approvals.decline_reason is
  'Optional note the owner wrote when they declined.';
comment on column public.agent_use_approvals.reapproval is
  'True when this request replaces an earlier loop-step approval because the step was edited.';

-- History stays when the requester is deleted. Pending rows are removed in
-- the trigger below, before this foreign key would null them.
alter table public.agent_use_approvals
  alter column requester_user_id drop not null;

alter table public.agent_use_approvals
  drop constraint if exists agent_use_approvals_requester_user_id_fkey;

alter table public.agent_use_approvals
  add constraint agent_use_approvals_requester_user_id_fkey
  foreign key (requester_user_id) references auth.users (id) on delete set null;

comment on column public.agent_use_approvals.requester_user_id is
  'Who asked. Null when that account has been deleted; the approval itself is kept.';

alter table public.agents drop constraint if exists agents_owner_user_id_fkey;

alter table public.agents
  add constraint agents_owner_user_id_fkey
  foreign key (owner_user_id) references auth.users (id) on delete restrict;

-- Invites and cross-owner task requests also pointed at auth.users with no
-- delete action, so removing a workspace owner failed even after their
-- assistants were reassigned.
alter table public.workspace_invites
  alter column invited_by drop not null;

alter table public.workspace_invites
  drop constraint if exists workspace_invites_invited_by_fkey;

alter table public.workspace_invites
  add constraint workspace_invites_invited_by_fkey
  foreign key (invited_by) references auth.users (id) on delete set null;

alter table public.workspace_invites
  drop constraint if exists workspace_invites_accepted_by_fkey;

alter table public.workspace_invites
  add constraint workspace_invites_accepted_by_fkey
  foreign key (accepted_by) references auth.users (id) on delete set null;

alter table public.agent_task_requests
  alter column requester_user_id drop not null;

alter table public.agent_task_requests
  alter column target_owner_id drop not null;

alter table public.agent_task_requests
  drop constraint if exists agent_task_requests_requester_user_id_fkey;

alter table public.agent_task_requests
  add constraint agent_task_requests_requester_user_id_fkey
  foreign key (requester_user_id) references auth.users (id) on delete set null;

alter table public.agent_task_requests
  drop constraint if exists agent_task_requests_target_owner_id_fkey;

alter table public.agent_task_requests
  add constraint agent_task_requests_target_owner_id_fkey
  foreign key (target_owner_id) references auth.users (id) on delete set null;

create or replace function private.reassign_agents_on_user_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  agent_row record;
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

  -- A pending request dies with the person who sent it. Mark the work it was
  -- gating first, so a loop step is not left approved (or still pending) with
  -- no approval row behind it.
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

drop trigger if exists reassign_agents_before_user_delete on auth.users;

create trigger reassign_agents_before_user_delete
  before delete on auth.users
  for each row execute function private.reassign_agents_on_user_delete();

revoke all on function private.reassign_agents_on_user_delete() from public;

notify pgrst, 'reload schema';
