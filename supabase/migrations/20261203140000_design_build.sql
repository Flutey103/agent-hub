-- Draft design-system builds. Existing versions stay published.
-- schema_version already exists on design_system_versions; do not add it again.
-- One live system and one version were present when this was written. The
-- status default backfills that version as published before any draft exists.

alter table public.tasks drop constraint if exists tasks_system_kind_check;
alter table public.tasks add constraint tasks_system_kind_check
  check (system_kind is null or system_kind in (
    'system_capability_sync',
    'system_health_check',
    'design_system_share',
    'design_system_build',
    'loop_delivery'
  ));

alter table public.design_system_versions
  add column if not exists status text not null default 'published',
  add column if not exists source_repo text,
  add column if not exists source_branch text,
  add column if not exists source_commit text,
  add column if not exists build_task_id uuid references public.tasks (id) on delete set null;

alter table public.design_system_versions drop constraint if exists design_system_versions_status_check;
alter table public.design_system_versions
  add constraint design_system_versions_status_check
  check (status in ('draft', 'in_review', 'published', 'discarded'));

comment on column public.design_system_versions.status is
  'draft and in_review are not served to agents. published is the snapshot they read. Existing rows default to published.';

create index if not exists design_system_versions_status_idx
  on public.design_system_versions (design_system_id, status, version desc);
create index if not exists design_system_versions_build_task_idx
  on public.design_system_versions (build_task_id)
  where build_task_id is not null;

create table if not exists public.design_system_items (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  version_id    uuid not null references public.design_system_versions (id) on delete cascade,
  kind          text not null check (kind in ('tokens', 'type_style', 'card', 'component', 'screen', 'guide')),
  name          text not null check (char_length(btrim(name)) between 1 and 120),
  item_group    text not null default '',
  data          jsonb not null default '{}'::jsonb,
  sort          int not null default 0 check (sort >= 0),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

comment on table public.design_system_items is
  'One piece of a design-system version. item_group is the group (colour, type, components). A version is a full snapshot.';
comment on column public.design_system_items.item_group is
  'Group name. Stored as item_group because group is a reserved word.';

create index if not exists design_system_items_version_idx
  on public.design_system_items (version_id, kind, sort);
create index if not exists design_system_items_workspace_idx
  on public.design_system_items (workspace_id);

drop trigger if exists design_system_items_updated_at on public.design_system_items;
create trigger design_system_items_updated_at
  before update on public.design_system_items
  for each row execute function public.set_updated_at();

create table if not exists public.design_files (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  version_id    uuid not null references public.design_system_versions (id) on delete cascade,
  kind          text not null check (kind in ('font', 'logo', 'icon', 'image')),
  name          text not null check (char_length(btrim(name)) between 1 and 120),
  path          text not null,
  mime          text not null,
  size          int not null check (size > 0),
  sha256        text not null check (char_length(sha256) = 64),
  created_at    timestamptz not null default now(),
  unique (version_id, sha256)
);

comment on table public.design_files is
  'Fonts and images for one design-system version. Bytes live in the private design-files bucket. The same sha256 is stored once per version.';

create index if not exists design_files_version_idx on public.design_files (version_id, kind);
create index if not exists design_files_workspace_idx on public.design_files (workspace_id);

alter table public.design_system_items enable row level security;
alter table public.design_system_items force row level security;
alter table public.design_files enable row level security;
alter table public.design_files force row level security;

drop policy if exists design_system_items_member_select on public.design_system_items;
create policy design_system_items_member_select on public.design_system_items
  for select to authenticated
  using ((select private.is_member(workspace_id)));

drop policy if exists design_files_member_select on public.design_files;
create policy design_files_member_select on public.design_files
  for select to authenticated
  using ((select private.is_member(workspace_id)));

revoke all on public.design_system_items, public.design_files from public, anon, authenticated;
grant select on public.design_system_items, public.design_files to authenticated;
grant select, insert, update, delete on public.design_system_items, public.design_files to service_role;

do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public)
    values ('design-files', 'design-files', false)
    on conflict (id) do nothing;
  end if;
end $$;
