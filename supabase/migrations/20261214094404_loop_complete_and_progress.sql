-- A third finish setting: just complete and progress.
-- Existing rows are left as they are. New steps still default to read.

alter table public.loop_steps drop constraint if exists loop_steps_completion_mode_check;
alter table public.loop_steps
  add constraint loop_steps_completion_mode_check check (completion_mode in ('approval', 'read', 'progress'));

comment on column public.loop_steps.completion_mode is
  'read shows the output in the inbox and does not pause. progress saves the output and moves on with no message and no approval. approval waits for Approve or Rework. Contacts stay on accept or reject.';

notify pgrst, 'reload schema';
