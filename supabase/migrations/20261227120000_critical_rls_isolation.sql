-- Critical isolation: members must not mutate core tables through the Data API,
-- and must not read another person's private tasks, board files, artifacts, or
-- loop files. Writes stay on the service role (the Worker). The browser keeps
-- SELECT, scoped to rows the signed-in member is allowed to see.
--
-- This file is additive. It does not rewrite earlier migrations.

-- ---------------------------------------------------------------------------
-- Helpers. security definer so a policy can inspect agents and tasks without
-- recursing through those tables' own RLS.
-- ---------------------------------------------------------------------------
create or replace function private.owns_agent(p_agent uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.agents as agent
    where agent.id = p_agent
      and (select auth.uid()) is not null
      and coalesce(agent.owner_user_id, agent.created_by) = (select auth.uid())
  );
$$;

revoke all on function private.owns_agent(uuid) from public, anon, authenticated;
grant execute on function private.owns_agent(uuid) to authenticated, service_role;

create or replace function private.can_see_task(p_task uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.tasks as task
    where task.id = p_task
      and private.is_member(task.workspace_id)
      and (
        (select private.member_role(task.workspace_id)) in ('owner', 'admin')
        or task.created_by = (select auth.uid())
        or task.owner_scope_user_id = (select auth.uid())
        or task.requested_by_user_id = (select auth.uid())
        or private.owns_agent(task.assignee_agent_id)
        or private.owns_agent(task.completed_by_agent_id)
        or private.owns_agent(task.created_by_agent)
        or private.owns_agent(task.pending_agent_id)
        or (
          task.loop_run_id is not null
          and exists (
            select 1
            from public.loop_runs as run
            join public.loop_steps as step
              on step.loop_id = run.loop_id
             and step.workspace_id = run.workspace_id
            where run.id = task.loop_run_id
              and private.owns_agent(step.agent_id)
          )
        )
      )
  );
$$;

revoke all on function private.can_see_task(uuid) from public, anon, authenticated;
grant execute on function private.can_see_task(uuid) to authenticated, service_role;

create or replace function private.can_see_loop_file(p_file uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.loop_files as file
    where file.id = p_file
      and private.is_member(file.workspace_id)
      and (
        (select private.member_role(file.workspace_id)) in ('owner', 'admin')
        or private.can_see_task(file.task_id)
        or private.owns_agent(file.created_by_agent)
        or exists (
          select 1
          from public.loop_steps as step
          where step.loop_id = file.loop_id
            and step.workspace_id = file.workspace_id
            and private.owns_agent(step.agent_id)
        )
      )
  );
$$;

revoke all on function private.can_see_loop_file(uuid) from public, anon, authenticated;
grant execute on function private.can_see_loop_file(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Drop the permissive FOR ALL policies. A FOR ALL policy plus a leftover
-- INSERT/UPDATE/DELETE grant is enough for a member JWT to skip the Worker.
-- ---------------------------------------------------------------------------
drop policy if exists tasks_member_all on public.tasks;
drop policy if exists loops_member_all on public.loops;
drop policy if exists loop_runs_member_all on public.loop_runs;
drop policy if exists artifacts_member_all on public.artifacts;
drop policy if exists handoff_notes_member_all on public.handoff_notes;
drop policy if exists facts_member_all on public.facts;
drop policy if exists activity_member_all on public.activity;
drop policy if exists tool_calls_member_all on public.tool_calls;
drop policy if exists loop_steps_member_all on public.loop_steps;
drop policy if exists loop_files_member_all on public.loop_files;
drop policy if exists loop_approvals_member_all on public.loop_approvals;
drop policy if exists board_files_member_all on public.board_files;
drop policy if exists file_comments_member_all on public.file_comments;
drop policy if exists loop_reworks_member_all on public.loop_reworks;

-- ---------------------------------------------------------------------------
-- SELECT policies. Membership is still required. Private rows stay with the
-- person who owns the task, board, assistant, or loop step.
-- tasks_request_audience remains as a restrictive SELECT policy.
-- ---------------------------------------------------------------------------
create policy tasks_member_select on public.tasks
  for select to authenticated
  using ((select private.can_see_task(id)));

create policy loops_member_select on public.loops
  for select to authenticated
  using ((select private.is_member(workspace_id)));

create policy loop_runs_member_select on public.loop_runs
  for select to authenticated
  using ((select private.is_member(workspace_id)));

create policy loop_steps_member_select on public.loop_steps
  for select to authenticated
  using ((select private.is_member(workspace_id)));

create policy loop_approvals_member_select on public.loop_approvals
  for select to authenticated
  using ((select private.is_member(workspace_id)));

create policy loop_reworks_member_select on public.loop_reworks
  for select to authenticated
  using ((select private.is_member(workspace_id)));

create policy facts_member_select on public.facts
  for select to authenticated
  using ((select private.is_member(workspace_id)));

create policy artifacts_member_select on public.artifacts
  for select to authenticated
  using (
    (select private.is_member(workspace_id))
    and (
      task_id is null
      or (select private.can_see_task(task_id))
      or private.owns_agent(created_by_agent)
    )
  );

create policy loop_files_member_select on public.loop_files
  for select to authenticated
  using ((select private.can_see_loop_file(id)));

create policy board_files_owner_select on public.board_files
  for select to authenticated
  using (
    (select private.is_member(workspace_id))
    and exists (
      select 1
      from public.board_tasks as board
      where board.id = board_files.board_task_id
        and board.owner_user_id = (select auth.uid())
    )
  );

create policy file_comments_member_select on public.file_comments
  for select to authenticated
  using (
    (select private.is_member(workspace_id))
    and (
      (loop_file_id is not null and (select private.can_see_loop_file(loop_file_id)))
      or (
        board_file_id is not null
        and exists (
          select 1
          from public.board_files as file
          join public.board_tasks as board on board.id = file.board_task_id
          where file.id = file_comments.board_file_id
            and board.owner_user_id = (select auth.uid())
        )
      )
    )
  );

create policy handoff_notes_member_select on public.handoff_notes
  for select to authenticated
  using (
    (select private.is_member(workspace_id))
    and (select private.can_see_task(task_id))
  );

create policy activity_member_select on public.activity
  for select to authenticated
  using (
    (select private.is_member(workspace_id))
    and (task_id is null or (select private.can_see_task(task_id)))
  );

create policy tool_calls_member_select on public.tool_calls
  for select to authenticated
  using (
    (select private.is_member(workspace_id))
    and (task_id is null or (select private.can_see_task(task_id)))
  );

-- ---------------------------------------------------------------------------
-- Grants. The UI reads these tables with the member JWT. Mutations go through
-- the Worker, which uses the service role and its own ownership checks.
-- ---------------------------------------------------------------------------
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

grant select, insert, update, delete on table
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
to service_role;
