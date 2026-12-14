-- Image selects. An assistant proposes images with the text that goes with
-- each one. A reviewer can comment on an item and send those comments back
-- through the existing rework ticket, or approve the set.
-- Additive. Does not rewrite existing step rows.

alter table public.loop_steps drop constraint if exists loop_steps_expected_output_check;
alter table public.loop_steps
  add constraint loop_steps_expected_output_check
  check (expected_output in ('brief', 'pdf', 'docx', 'csv', 'checklist', 'contacts', 'emails', 'image_selects'));

alter table public.loop_steps drop constraint if exists loop_steps_image_selects_need_approval;
alter table public.loop_steps
  add constraint loop_steps_image_selects_need_approval
  check (expected_output is distinct from 'image_selects' or completion_mode = 'approval');

comment on column public.loop_steps.expected_output is
  'What the assistant must return: brief, pdf, docx, csv, checklist, contacts, emails, or image_selects. Email drafts and image selects always wait for approval.';

alter table public.agent_task_requests drop constraint if exists agent_task_requests_expected_output_check;
alter table public.agent_task_requests
  add constraint agent_task_requests_expected_output_check
  check (expected_output in ('brief', 'pdf', 'docx', 'csv', 'checklist', 'contacts', 'emails', 'image_selects'));

create table if not exists public.loop_image_selects (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  loop_id           uuid references public.loops (id) on delete cascade,
  loop_run_id       uuid references public.loop_runs (id) on delete cascade,
  task_id           uuid not null references public.tasks (id) on delete cascade,
  round             int not null default 1 check (round >= 1),
  position          int not null check (position >= 0),
  text              text not null check (char_length(btrim(text)) between 1 and 4000),
  image_path        text not null check (char_length(image_path) between 1 and 500),
  content_type      text not null check (content_type in ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  alt_text          text not null default '',
  reviewer_comment  text,
  status            text not null default 'pending' check (status in ('pending', 'approved', 'rework')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index if not exists loop_image_selects_task_idx on public.loop_image_selects (task_id, round, position);
create index if not exists loop_image_selects_run_idx on public.loop_image_selects (loop_run_id);
create index if not exists loop_image_selects_workspace_idx on public.loop_image_selects (workspace_id);

comment on table public.loop_image_selects is
  'Images and text from an image selects step. A reviewer comments on an item and raises a rework ticket, or approves the set. Image bytes stay in the private loop files bucket.';

drop trigger if exists loop_image_selects_updated_at on public.loop_image_selects;
create trigger loop_image_selects_updated_at
  before update on public.loop_image_selects
  for each row execute function public.set_updated_at();

alter table public.loop_image_selects enable row level security;
alter table public.loop_image_selects force row level security;

drop policy if exists loop_image_selects_member_select on public.loop_image_selects;
create policy loop_image_selects_member_select on public.loop_image_selects
  for select to authenticated
  using ((select private.is_member(workspace_id)));

revoke all on public.loop_image_selects from public, anon, authenticated;
grant select on public.loop_image_selects to authenticated;
grant select, insert, update, delete on public.loop_image_selects to service_role;
