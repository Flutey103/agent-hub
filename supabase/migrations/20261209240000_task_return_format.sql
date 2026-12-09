-- Standalone tasks can ask for a return format. Plain text stays the default.
-- Contacts reuse the loop contact rows: a task that is not part of a loop
-- leaves loop_id and loop_run_id null. Email stays unique inside that task.
-- Additive. Not applied to the live database from here.

alter table public.loop_contacts
  alter column loop_id drop not null,
  alter column loop_run_id drop not null;

create unique index if not exists loop_contacts_task_email_idx
  on public.loop_contacts (task_id, email)
  where loop_run_id is null;

comment on table public.loop_contacts is
  'People returned by a contacts loop step or a standalone contacts task. Email is unique inside one run, or inside one task when there is no run. decision stays null until a person reviews the row. No postal address.';

comment on column public.tasks.expected_output is
  'What the assistant must return. Null or brief is plain text. contacts asks for a contact list via put_task_contacts. Loop steps may also copy pdf, docx, csv, or checklist onto the task.';

alter table public.agent_task_requests
  add column if not exists expected_output text not null default 'brief';

alter table public.agent_task_requests
  drop constraint if exists agent_task_requests_expected_output_check;

alter table public.agent_task_requests
  add constraint agent_task_requests_expected_output_check
  check (expected_output in ('brief', 'contacts'));

comment on column public.agent_task_requests.expected_output is
  'Return format to copy onto the task when the owner approves. brief or contacts.';

notify pgrst, 'reload schema';
