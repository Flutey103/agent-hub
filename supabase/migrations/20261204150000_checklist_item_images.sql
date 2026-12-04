-- Images on checklist items. Additive. Safe to run more than once.
-- Creates one new table. Does not update or delete existing rows.
-- Depends on loop_checklist_items, loop_files, loop_runs, tasks, workspaces, and agents,
-- which already exist. The private loop-files bucket is unchanged; these rows point at objects in it.

create table if not exists public.loop_checklist_item_images (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  loop_run_id       uuid not null references public.loop_runs (id) on delete cascade,
  task_id           uuid not null references public.tasks (id) on delete cascade,
  item_id           uuid not null references public.loop_checklist_items (id) on delete cascade,
  round             int not null check (round >= 1),
  storage_path      text not null check (char_length(storage_path) between 1 and 500),
  content_type      text not null check (content_type in ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  size_bytes        int not null check (size_bytes > 0 and size_bytes <= 5242880),
  width             int check (width is null or width > 0),
  height            int check (height is null or height > 0),
  alt_text          text not null default '' check (char_length(alt_text) <= 300),
  sort              int not null check (sort >= 0 and sort < 4),
  sha256            text not null check (char_length(sha256) = 64),
  loop_file_id      uuid references public.loop_files (id) on delete set null,
  created_by_agent  uuid references public.agents (id) on delete set null,
  created_at        timestamptz not null default now(),
  unique (item_id, sort)
);

comment on table public.loop_checklist_item_images is
  'Up to 4 images on a checklist item. Bytes live in the private loop-files bucket. An approver cannot change them.';

create index if not exists loop_checklist_item_images_item_idx on public.loop_checklist_item_images (item_id, sort);
create index if not exists loop_checklist_item_images_task_idx on public.loop_checklist_item_images (task_id, round);
create index if not exists loop_checklist_item_images_run_idx on public.loop_checklist_item_images (loop_run_id);
create index if not exists loop_checklist_item_images_workspace_idx on public.loop_checklist_item_images (workspace_id);

alter table public.loop_checklist_item_images enable row level security;
alter table public.loop_checklist_item_images force row level security;

drop policy if exists loop_checklist_item_images_member_select on public.loop_checklist_item_images;
create policy loop_checklist_item_images_member_select on public.loop_checklist_item_images
  for select to authenticated
  using ((select private.is_member(workspace_id)));

revoke all on public.loop_checklist_item_images from public, anon, authenticated;
grant select on public.loop_checklist_item_images to authenticated;
grant select, insert, update, delete on public.loop_checklist_item_images to service_role;
