-- Comments pinned to a file, files on personal board tasks, and rework history.
-- Bytes stay in the private loop-files bucket. These policies are for the browser.

alter table public.loop_files
  add column text_preview text check (text_preview is null or char_length(text_preview) <= 200000);

comment on column public.loop_files.text_preview is
  'UTF-8 text kept for in-app preview of markdown, text, csv, and json. Empty for images and PDFs.';

create table public.board_files (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  board_task_id     uuid not null references public.board_tasks (id) on delete cascade,
  name              text not null check (char_length(btrim(name)) between 1 and 120),
  content_type      text not null check (char_length(content_type) between 1 and 120),
  size_bytes        int not null check (size_bytes > 0 and size_bytes <= 8388608),
  storage_path      text not null,
  text_preview      text check (text_preview is null or char_length(text_preview) <= 200000),
  created_by_agent  uuid references public.agents (id) on delete set null,
  created_at        timestamptz not null default now()
);

create index board_files_task_idx on public.board_files (board_task_id, created_at);
create index board_files_workspace_idx on public.board_files (workspace_id);
create index board_files_agent_idx on public.board_files (created_by_agent);

create table public.file_comments (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  loop_file_id      uuid references public.loop_files (id) on delete cascade,
  board_file_id     uuid references public.board_files (id) on delete cascade,
  parent_id         uuid references public.file_comments (id) on delete cascade,
  body              text not null check (char_length(btrim(body)) between 1 and 4000),
  anchor            jsonb not null default '{"type":"file"}'::jsonb,
  created_by_user   uuid references auth.users (id) on delete set null,
  created_by_agent  uuid references public.agents (id) on delete set null,
  resolved_at       timestamptz,
  created_at        timestamptz not null default now(),
  constraint file_comments_one_file check (num_nonnulls(loop_file_id, board_file_id) = 1)
);

comment on table public.file_comments is
  'A comment pinned to a file. Replies use parent_id. resolved_at is set on the root comment.';

create index file_comments_loop_file_idx on public.file_comments (loop_file_id, created_at);
create index file_comments_board_file_idx on public.file_comments (board_file_id, created_at);
create index file_comments_parent_idx on public.file_comments (parent_id);
create index file_comments_workspace_idx on public.file_comments (workspace_id);
create index file_comments_user_idx on public.file_comments (created_by_user);
create index file_comments_agent_idx on public.file_comments (created_by_agent);

create table public.loop_reworks (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  loop_id           uuid not null references public.loops (id) on delete cascade,
  loop_run_id       uuid not null references public.loop_runs (id) on delete cascade,
  step_position     int not null check (step_position >= 0),
  task_id           uuid references public.tasks (id) on delete set null,
  previous_task_id  uuid references public.tasks (id) on delete set null,
  agent_id          uuid references public.agents (id) on delete set null,
  note              text not null check (char_length(btrim(note)) between 1 and 8000),
  created_by        uuid references auth.users (id) on delete set null,
  created_at        timestamptz not null default now()
);

comment on table public.loop_reworks is
  'A person sent a completed step back to the assistant who did it. The new task is task_id.';

create index loop_reworks_run_idx on public.loop_reworks (loop_run_id, step_position, created_at);
create index loop_reworks_workspace_idx on public.loop_reworks (workspace_id);
create index loop_reworks_loop_idx on public.loop_reworks (loop_id);
create index loop_reworks_task_idx on public.loop_reworks (task_id);
create index loop_reworks_previous_idx on public.loop_reworks (previous_task_id);
create index loop_reworks_agent_idx on public.loop_reworks (agent_id);
create index loop_reworks_user_idx on public.loop_reworks (created_by);

alter table public.board_files enable row level security;
alter table public.board_files force row level security;
alter table public.file_comments enable row level security;
alter table public.file_comments force row level security;
alter table public.loop_reworks enable row level security;
alter table public.loop_reworks force row level security;

create policy board_files_member_all on public.board_files
  for all to authenticated
  using ((select private.is_member(workspace_id)))
  with check ((select private.is_member(workspace_id)));

create policy file_comments_member_all on public.file_comments
  for all to authenticated
  using ((select private.is_member(workspace_id)))
  with check ((select private.is_member(workspace_id)));

create policy loop_reworks_member_all on public.loop_reworks
  for all to authenticated
  using ((select private.is_member(workspace_id)))
  with check ((select private.is_member(workspace_id)));

revoke all on public.board_files, public.file_comments, public.loop_reworks from public, anon;

grant select, insert, update, delete on
  public.board_files,
  public.file_comments,
  public.loop_reworks
to authenticated, service_role;
