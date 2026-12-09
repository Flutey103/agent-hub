-- Contacts return type. A loop step stores people as rows so a person can
-- accept or reject each one. Only accepted rows are handed to the next step.
-- Additive. Does not drop anything. Not applied to the live database from here.

alter table public.loop_steps drop constraint if exists loop_steps_expected_output_check;
alter table public.loop_steps
  add constraint loop_steps_expected_output_check
  check (expected_output in ('brief', 'pdf', 'docx', 'csv', 'checklist', 'contacts'));

comment on column public.loop_steps.expected_output is
  'What the assistant must return: brief, pdf, docx, csv, checklist, or contacts. Default brief.';

create table if not exists public.loop_contacts (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces (id) on delete cascade,
  loop_id         uuid not null references public.loops (id) on delete cascade,
  loop_run_id     uuid not null references public.loop_runs (id) on delete cascade,
  task_id         uuid not null references public.tasks (id) on delete cascade,
  email           text not null check (char_length(btrim(email)) between 3 and 200),
  name            text not null check (char_length(btrim(name)) between 1 and 200),
  company         text,
  role            text,
  url             text,
  about           text,
  fit_reason      text,
  sources         jsonb not null default '[]'::jsonb,
  decision        text check (decision is null or decision in ('accepted', 'rejected')),
  decision_note   text,
  decided_at      timestamptz,
  outcome         text check (outcome is null or outcome in ('done', 'failed')),
  outcome_note    text,
  outcome_at      timestamptz,
  outcome_agent_id uuid references public.agents (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create unique index if not exists loop_contacts_run_email_idx
  on public.loop_contacts (loop_run_id, email);

create index if not exists loop_contacts_task_idx on public.loop_contacts (task_id);
create index if not exists loop_contacts_workspace_idx on public.loop_contacts (workspace_id);

comment on table public.loop_contacts is
  'People returned by a contacts loop step. Email is unique inside one run. decision stays null until a person reviews the row.';

drop trigger if exists loop_contacts_updated_at on public.loop_contacts;
create trigger loop_contacts_updated_at
  before update on public.loop_contacts
  for each row execute function public.set_updated_at();

alter table public.loop_contacts enable row level security;
alter table public.loop_contacts force row level security;

drop policy if exists loop_contacts_member_select on public.loop_contacts;
create policy loop_contacts_member_select on public.loop_contacts
  for select to authenticated
  using ((select private.is_member(workspace_id)));

revoke all on public.loop_contacts from public, anon, authenticated;
grant select on public.loop_contacts to authenticated;
grant select, insert, update, delete on public.loop_contacts to service_role;

notify pgrst, 'reload schema';
