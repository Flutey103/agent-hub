-- Email drafts. An assistant proposes messages. A person approves, rejects,
-- or edits each one. Nothing here sends mail. Approved text is what an
-- assistant later sends from their own Gmail or Outlook account.
-- Additive. Does not delete or rewrite existing rows.

alter table public.loop_steps drop constraint if exists loop_steps_expected_output_check;
alter table public.loop_steps
  add constraint loop_steps_expected_output_check
  check (expected_output in ('brief', 'pdf', 'docx', 'csv', 'checklist', 'contacts', 'emails'));

alter table public.loop_steps drop constraint if exists loop_steps_emails_need_approval;
alter table public.loop_steps
  add constraint loop_steps_emails_need_approval
  check (expected_output is distinct from 'emails' or completion_mode = 'approval');

comment on column public.loop_steps.expected_output is
  'What the assistant must return: brief, pdf, docx, csv, checklist, contacts, or emails. Email drafts always wait for approval.';

alter table public.agent_task_requests drop constraint if exists agent_task_requests_expected_output_check;
alter table public.agent_task_requests
  add constraint agent_task_requests_expected_output_check
  check (expected_output in ('brief', 'pdf', 'docx', 'csv', 'checklist', 'contacts', 'emails'));

create table if not exists public.loop_emails (
  id                   uuid primary key default gen_random_uuid(),
  workspace_id         uuid not null references public.workspaces (id) on delete cascade,
  loop_id              uuid references public.loops (id) on delete cascade,
  loop_run_id          uuid references public.loop_runs (id) on delete cascade,
  task_id              uuid not null references public.tasks (id) on delete cascade,
  to_name              text not null check (char_length(btrim(to_name)) between 1 and 200),
  to_email             text not null check (char_length(btrim(to_email)) between 3 and 200),
  cc                   jsonb not null default '[]'::jsonb,
  subject              text not null check (char_length(btrim(subject)) between 1 and 300),
  body                 text not null check (char_length(btrim(body)) between 1 and 20000),
  in_reply_to          text,
  reason               text,
  final_to_name        text,
  final_to_email       text,
  final_cc             jsonb,
  final_subject        text,
  final_body           text,
  final_in_reply_to    text,
  decision             text check (decision is null or decision in ('accepted', 'rejected')),
  decision_note        text,
  decided_at           timestamptz,
  send_status          text check (send_status is null or send_status in ('sent', 'failed')),
  provider             text check (provider is null or provider in ('gmail', 'outlook')),
  provider_message_id  text,
  send_note            text,
  sent_at              timestamptz,
  sent_by_agent        uuid references public.agents (id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint loop_emails_send_requires_approval check (send_status is null or decision = 'accepted')
);

create index if not exists loop_emails_task_idx on public.loop_emails (task_id);
create index if not exists loop_emails_run_idx on public.loop_emails (loop_run_id);
create index if not exists loop_emails_workspace_idx on public.loop_emails (workspace_id);

comment on table public.loop_emails is
  'Email drafts from an emails step or task. decision stays null until a person approves or rejects. send_status is set by an assistant after they send the approved text from their own mailbox. Agent Hub does not send email.';

drop trigger if exists loop_emails_updated_at on public.loop_emails;
create trigger loop_emails_updated_at
  before update on public.loop_emails
  for each row execute function public.set_updated_at();

alter table public.loop_emails enable row level security;
alter table public.loop_emails force row level security;

drop policy if exists loop_emails_member_select on public.loop_emails;
create policy loop_emails_member_select on public.loop_emails
  for select to authenticated
  using ((select private.is_member(workspace_id)));

revoke all on public.loop_emails from public, anon, authenticated;
grant select on public.loop_emails to authenticated;
grant select, insert, update, delete on public.loop_emails to service_role;

notify pgrst, 'reload schema';
