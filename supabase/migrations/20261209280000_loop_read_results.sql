-- A step can be marked read instead of approved. A task created from a
-- loop result points back at the run. Not applied from here.
-- source_loop_run_id uses ON DELETE SET NULL and does not reference auth.users.

alter table public.loop_steps
  add column if not exists completion_mode text not null default 'approval';

alter table public.loop_steps drop constraint if exists loop_steps_completion_mode_check;
alter table public.loop_steps
  add constraint loop_steps_completion_mode_check check (completion_mode in ('approval', 'read'));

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
  'approval keeps Approve and Rework. read leaves a result to mark read. Contacts stay on accept or reject.';

notify pgrst, 'reload schema';
