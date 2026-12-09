-- Standalone tasks can ask for every loop response type.
-- Not applied from here. No new foreign key to auth.users.
-- Checklist rows and files for a task that is not a loop leave the loop ids null.

alter table public.agent_task_requests
  drop constraint if exists agent_task_requests_expected_output_check;

alter table public.agent_task_requests
  add constraint agent_task_requests_expected_output_check
  check (expected_output in ('brief', 'pdf', 'docx', 'csv', 'checklist', 'contacts'));

comment on column public.agent_task_requests.expected_output is
  'Return format copied onto the task when the owner approves. Same kinds as a loop step.';

comment on column public.tasks.expected_output is
  'What the assistant must return. brief is plain text. contacts, checklist, pdf, docx, and csv match a loop step.';

alter table public.loop_checklist_items alter column loop_run_id drop not null;

alter table public.loop_files alter column loop_id drop not null;
alter table public.loop_files alter column loop_run_id drop not null;

notify pgrst, 'reload schema';
