-- A step is just read unless it is explicitly marked as needing approval.
-- Not applied from here.
--
-- Live check on 9 Dec 2026 (project yczqubykrkqzkutgkmtk), read only:
-- loop_steps has no completion_mode column. Approval was implied, not stored
-- per step. 14 steps: 10 agent (5 brief, 2 checklist, 1 contacts, 1 csv, 1 pdf)
-- and 4 approval.
-- loop_approvals: 7 approved, 0 open.
-- loop_runs: 15 done, 0 running, none waiting on approval.
-- Existing steps are therefore set to read. An approval that is already open
-- is left open, so that run can still be approved. Live has none.
-- source_loop_run_id is ON DELETE SET NULL and does not reference auth.users.

alter table public.loop_steps
  add column if not exists completion_mode text not null default 'read';

alter table public.loop_steps drop constraint if exists loop_steps_completion_mode_check;
alter table public.loop_steps
  add constraint loop_steps_completion_mode_check check (completion_mode in ('approval', 'read'));

update public.loop_steps
  set completion_mode = 'read'
  where completion_mode is distinct from 'approval';

alter table public.loop_approvals
  add column if not exists review_mode text not null default 'approval';

alter table public.loop_approvals drop constraint if exists loop_approvals_review_mode_check;
alter table public.loop_approvals
  add constraint loop_approvals_review_mode_check check (review_mode in ('approval', 'read'));

alter table public.tasks
  add column if not exists review_mode text;

alter table public.tasks drop constraint if exists tasks_review_mode_check;
alter table public.tasks
  add constraint tasks_review_mode_check check (review_mode is null or review_mode in ('approval', 'read'));

alter table public.tasks
  add column if not exists source_loop_run_id uuid references public.loop_runs (id) on delete set null;

alter table public.agent_task_requests
  add column if not exists source_loop_run_id uuid references public.loop_runs (id) on delete set null;

comment on column public.loop_steps.completion_mode is
  'read shows the output and does not pause the loop. approval waits for Approve or Rework. Contacts stay on accept or reject.';

notify pgrst, 'reload schema';
