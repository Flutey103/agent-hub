-- Per-step return type. Existing steps stay briefs, so current loops do not change.
-- Additive. Safe to run more than once. Does not drop anything.

alter table public.loop_steps
  add column if not exists expected_output text not null default 'brief',
  add column if not exists output_spec jsonb not null default '{}'::jsonb;

alter table public.loop_steps drop constraint if exists loop_steps_expected_output_check;
alter table public.loop_steps
  add constraint loop_steps_expected_output_check
  check (expected_output in ('brief', 'pdf', 'docx', 'csv', 'checklist'));

comment on column public.loop_steps.expected_output is
  'What the assistant must return: brief, pdf, docx, csv, or checklist. Default brief.';

comment on column public.loop_steps.output_spec is
  'CSV columns, or checklist min_items, max_items, pick, and allow_edits.';

alter table public.tasks
  add column if not exists expected_output text,
  add column if not exists output_spec jsonb;

comment on column public.tasks.expected_output is
  'Copied from the loop step when the task opens, so a later edit of the step does not change this run.';

create table if not exists public.loop_checklist_items (
  id              uuid primary key default gen_random_uuid(),
  workspace_id    uuid not null references public.workspaces (id) on delete cascade,
  loop_run_id     uuid not null references public.loop_runs (id) on delete cascade,
  task_id         uuid not null references public.tasks (id) on delete cascade,
  round           int not null default 1 check (round >= 1),
  agent_item_id   text not null check (char_length(btrim(agent_item_id)) between 1 and 80),
  title           text not null check (char_length(btrim(title)) between 1 and 200),
  body            text not null default '' check (char_length(body) <= 4000),
  metadata        jsonb not null default '{}'::jsonb,
  selected        boolean,
  edited_title    text,
  edited_body     text,
  note            text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (task_id, round, agent_item_id)
);

comment on table public.loop_checklist_items is
  'Checklist rows for one loop step. selected stays null until a person approves. Earlier rounds stay.';

create index if not exists loop_checklist_items_task_idx on public.loop_checklist_items (task_id, round);
create index if not exists loop_checklist_items_run_idx on public.loop_checklist_items (loop_run_id, round);
create index if not exists loop_checklist_items_workspace_idx on public.loop_checklist_items (workspace_id);

drop trigger if exists loop_checklist_items_updated_at on public.loop_checklist_items;
create trigger loop_checklist_items_updated_at
  before update on public.loop_checklist_items
  for each row execute function public.set_updated_at();

alter table public.loop_checklist_items enable row level security;
alter table public.loop_checklist_items force row level security;

drop policy if exists loop_checklist_items_member_select on public.loop_checklist_items;
create policy loop_checklist_items_member_select on public.loop_checklist_items
  for select to authenticated
  using ((select private.is_member(workspace_id)));

revoke all on public.loop_checklist_items from public, anon, authenticated;
grant select on public.loop_checklist_items to authenticated;
grant select, insert, update, delete on public.loop_checklist_items to service_role;
