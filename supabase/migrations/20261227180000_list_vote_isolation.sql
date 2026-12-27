-- Vote reads follow the same audience as the task, and a ballot stays hidden
-- from other reviewers until the vote is decided. Scores stay hidden until
-- every assigned reviewer has ranked, or until a tie is open.
-- Additive. Does not rewrite earlier migrations. Not applied from here.

create or replace function private.can_see_vote(p_task uuid, p_approval uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.can_see_task(p_task)
    or exists (
      select 1
      from public.loop_approvals as approval
      join public.loop_steps as step
        on step.loop_id = approval.loop_id
       and step.workspace_id = approval.workspace_id
       and (step.position = approval.step_position or step.position = approval.step_position - 1)
      join public.loop_step_reviewers as reviewer
        on reviewer.loop_step_id = step.id
       and reviewer.user_id = (select auth.uid())
      where approval.id = p_approval
        and private.is_member(approval.workspace_id)
    );
$$;

revoke all on function private.can_see_vote(uuid, uuid) from public, anon, authenticated;
grant execute on function private.can_see_vote(uuid, uuid) to authenticated, service_role;

drop policy if exists loop_vote_ballots_select on public.loop_vote_ballots;
create policy loop_vote_ballots_select on public.loop_vote_ballots
  for select to authenticated
  using (
    (select private.can_see_vote(task_id, approval_id))
    and (
      user_id = (select auth.uid())
      or exists (
        select 1
        from public.loop_vote_results as result
        where result.approval_id = loop_vote_ballots.approval_id
          and result.phase = 'decided'
      )
    )
  );

drop policy if exists loop_vote_results_select on public.loop_vote_results;
create policy loop_vote_results_select on public.loop_vote_results
  for select to authenticated
  using (
    (select private.can_see_vote(task_id, approval_id))
    and phase in ('tie', 'decided')
  );

revoke all on public.loop_vote_ballots from public, anon, authenticated;
revoke all on public.loop_vote_results from public, anon, authenticated;
grant select on public.loop_vote_ballots to authenticated;
grant select on public.loop_vote_results to authenticated;
grant select, insert, update, delete on public.loop_vote_ballots to service_role;
grant select, insert, update, delete on public.loop_vote_results to service_role;

notify pgrst, 'reload schema';
