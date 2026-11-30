-- Shared design systems. Members read them. The worker writes validated versions.
-- Older versions stay so an agent re-sync can be compared with the last one.

alter table public.tasks drop constraint if exists tasks_system_kind_check;
alter table public.tasks add constraint tasks_system_kind_check
  check (system_kind is null or system_kind in ('system_capability_sync', 'system_health_check', 'design_system_share'));

create table public.design_systems (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  name          text not null check (char_length(btrim(name)) between 1 and 80),
  slug          text not null check (char_length(slug) between 1 and 60),
  is_default    boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (workspace_id, slug)
);

comment on table public.design_systems is
  'A named design system in a workspace. One of them is the default.';

create unique index design_systems_one_default
  on public.design_systems (workspace_id)
  where is_default;

create table public.design_system_versions (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  design_system_id  uuid not null references public.design_systems (id) on delete cascade,
  version           int not null check (version >= 1),
  schema_version    int not null check (schema_version >= 1),
  payload           jsonb not null,
  source            text not null check (source in ('manual', 'agent')),
  agent_id          uuid references public.agents (id) on delete set null,
  task_id           uuid references public.tasks (id) on delete set null,
  created_at        timestamptz not null default now(),
  unique (design_system_id, version)
);

comment on table public.design_system_versions is
  'One saved copy of the tokens. A later sync inserts another row.';

create index design_system_versions_system_idx
  on public.design_system_versions (design_system_id, version desc);
create index design_system_versions_workspace_idx
  on public.design_system_versions (workspace_id);

create table public.design_assets (
  id                uuid primary key default gen_random_uuid(),
  workspace_id      uuid not null references public.workspaces (id) on delete cascade,
  design_system_id  uuid not null references public.design_systems (id) on delete cascade,
  name              text not null check (char_length(btrim(name)) between 1 and 80),
  kind              text not null check (kind in ('logo', 'icon', 'image')),
  storage_path      text not null,
  content_type      text not null,
  size_bytes        int not null check (size_bytes > 0),
  created_by_agent  uuid references public.agents (id) on delete set null,
  created_at        timestamptz not null default now()
);

comment on table public.design_assets is
  'A logo, icon, or image stored for a design system. The bytes live in private storage.';

create index design_assets_system_idx on public.design_assets (design_system_id, created_at desc);
create index design_assets_workspace_idx on public.design_assets (workspace_id);

alter table public.design_systems enable row level security;
alter table public.design_systems force row level security;
alter table public.design_system_versions enable row level security;
alter table public.design_system_versions force row level security;
alter table public.design_assets enable row level security;
alter table public.design_assets force row level security;

create policy design_systems_member_select on public.design_systems
  for select to authenticated
  using ((select private.is_member(workspace_id)));

create policy design_system_versions_member_select on public.design_system_versions
  for select to authenticated
  using ((select private.is_member(workspace_id)));

create policy design_assets_member_select on public.design_assets
  for select to authenticated
  using ((select private.is_member(workspace_id)));

revoke all on public.design_systems, public.design_system_versions, public.design_assets from public, anon, authenticated;
grant select on public.design_systems, public.design_system_versions, public.design_assets to authenticated;
grant select, insert, update, delete on public.design_systems, public.design_system_versions, public.design_assets to service_role;
