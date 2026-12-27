-- High isolation follow-up: leftover table privileges, and claim_task must
-- honour the same owner_scope_user_id gate as tasks_for_agent.
--
-- This file is additive. It does not rewrite earlier migrations.
-- It has not been applied to the live database by this change.

-- ---------------------------------------------------------------------------
-- Privileges. TRUNCATE bypasses RLS, so authenticated must keep SELECT only.
-- ---------------------------------------------------------------------------
revoke truncate, trigger, references on table
  public.tasks,
  public.loops,
  public.loop_steps,
  public.loop_runs,
  public.loop_approvals,
  public.loop_reworks,
  public.loop_files,
  public.board_files,
  public.artifacts,
  public.facts,
  public.file_comments,
  public.handoff_notes,
  public.activity,
  public.tool_calls
from public, anon, authenticated;

revoke insert, update, delete on table
  public.tasks,
  public.loops,
  public.loop_steps,
  public.loop_runs,
  public.loop_approvals,
  public.loop_reworks,
  public.loop_files,
  public.board_files,
  public.artifacts,
  public.facts,
  public.file_comments,
  public.handoff_notes,
  public.activity,
  public.tool_calls
from public, anon, authenticated;

grant select on table
  public.tasks,
  public.loops,
  public.loop_steps,
  public.loop_runs,
  public.loop_approvals,
  public.loop_reworks,
  public.loop_files,
  public.board_files,
  public.artifacts,
  public.facts,
  public.file_comments,
  public.handoff_notes,
  public.activity,
  public.tool_calls
to authenticated;

-- Loop mutations belong to the person who created the loop, an owner of an
-- assistant on its steps, or a workspace owner/admin. Existing rows stay null
-- and keep the assistant-owner / admin fallback.
alter table public.loops add column if not exists created_by uuid;

-- ---------------------------------------------------------------------------
-- claim_task: refuse an unassigned owner-scoped task unless this assistant is
-- already the assignee or belongs to the scoped owner.
-- ---------------------------------------------------------------------------
create or replace function public.claim_task(p_task_id uuid, p_agent_id uuid, p_lease_minutes int default 30)
returns public.tasks
language plpgsql
set search_path = public
as $$
declare
  t public.tasks;
  agent_ws uuid;
  agent_owner uuid;
begin
  select workspace_id, coalesce(owner_user_id, created_by)
    into agent_ws, agent_owner
    from agents
   where id = p_agent_id;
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
  if t.owner_scope_user_id is not null
     and t.assignee_agent_id is distinct from p_agent_id
     and t.owner_scope_user_id is distinct from agent_owner then
    return null;
  end if;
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
