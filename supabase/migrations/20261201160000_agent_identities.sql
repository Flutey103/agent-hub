-- Product-wide assistant connection. One identity per connection, then a
-- separate approval and agents row for each workspace. agents.workspace_id
-- and the tenant trigger are unchanged. Existing rows are not merged: each
-- current agents row gets its own identity and one approved access row, and
-- keeps its id so tasks, tool calls, and check-in visits stay attached.
-- If two rows already share (created_by, connection_key), both still get an
-- identity. Only the oldest keeps that key, so the product unique index can
-- exist without collapsing them.

create table public.agent_identities (
  id uuid primary key default gen_random_uuid(),
  created_by uuid references auth.users (id) on delete set null,
  connection_key text,
  oauth_client_id text,
  name text not null,
  avatar_url text,
  avatar_source text,
  provider text not null check (provider in ('anthropic', 'openai', 'xai', 'other')),
  client_uri text,
  logo_uri text,
  website_url text,
  capabilities text[] not null default '{}',
  is_active boolean not null default true,
  last_seen_at timestamptz,
  api_key_hash text unique,
  home_workspace_id uuid references public.workspaces (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint agent_identities_connection_key_len check (connection_key is null or char_length(connection_key) between 1 and 200),
  constraint agent_identities_avatar_source_check check (avatar_source is null or avatar_source in ('fetch', 'upload'))
);

create unique index agent_identities_connection_idx
  on public.agent_identities (created_by, connection_key)
  where connection_key is not null and created_by is not null;

comment on table public.agent_identities is
  'One product connection. Name, avatar, API key, grant, and last-seen live here. Workspace tools stay on the per-workspace agents row.';

create table public.agent_workspace_access (
  id uuid primary key default gen_random_uuid(),
  identity_id uuid not null references public.agent_identities (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  status text not null check (status in ('pending', 'approved', 'revoked')),
  offered_by uuid references auth.users (id) on delete set null,
  approved_by uuid references auth.users (id) on delete set null,
  approved_at timestamptz,
  agent_id uuid references public.agents (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (identity_id, workspace_id)
);

create index agent_workspace_access_workspace_idx
  on public.agent_workspace_access (workspace_id, status);

comment on table public.agent_workspace_access is
  'Whether a product connection may use one workspace. Pending is visible only to the person who connected it and to owners and admins.';

alter table public.agents
  add column identity_id uuid references public.agent_identities (id) on delete set null;

create index agents_identity_idx on public.agents (identity_id);

comment on column public.agents.identity_id is
  'Product connection this workspace assistant belongs to. Null on rows created before the link was written.';

grant select (identity_id) on table public.agents to authenticated;

-- Backfill one identity and one approved access per existing assistant.
alter table public.agent_identities add column backfill_agent_id uuid;

insert into public.agent_identities (
  created_by, connection_key, oauth_client_id, name, avatar_url, avatar_source,
  provider, client_uri, logo_uri, website_url, capabilities, is_active, last_seen_at,
  api_key_hash, home_workspace_id, created_at, backfill_agent_id
)
select
  a.created_by,
  case
    when a.connection_key is null then null
    when row_number() over (partition by a.created_by, a.connection_key order by a.created_at, a.id) = 1 then a.connection_key
    else null
  end,
  a.oauth_client_id,
  a.name,
  a.avatar_url,
  a.avatar_source,
  a.provider,
  a.client_uri,
  a.logo_uri,
  a.website_url,
  a.capabilities,
  a.is_active,
  a.last_seen_at,
  a.api_key_hash,
  a.workspace_id,
  a.created_at,
  a.id
from public.agents a;

update public.agents as agent
set identity_id = ident.id
from public.agent_identities as ident
where ident.backfill_agent_id = agent.id;

insert into public.agent_workspace_access (
  identity_id, workspace_id, status, offered_by, approved_by, approved_at, agent_id
)
select ident.id, agent.workspace_id, 'approved', agent.created_by, agent.created_by, pg_catalog.now(), agent.id
from public.agents as agent
join public.agent_identities as ident on ident.backfill_agent_id = agent.id;

alter table public.agent_identities drop column backfill_agent_id;

-- A new owner or admin membership approves each product connection that person
-- already has, and creates the workspace agents row. A member insert does not.
-- create_workspace and personal-workspace signup both insert an owner row, so
-- they take this path. The agents row is new; its id is not reused, and its
-- API key stays on the identity.
create or replace function private.approve_owned_workspace_agents()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ident public.agent_identities;
  existing uuid;
  new_id uuid;
  new_slug text;
begin
  if new.role not in ('owner', 'admin') then
    return new;
  end if;
  for ident in
    select * from public.agent_identities
    where created_by = new.user_id and is_active = true
  loop
    existing := null;
    select access.agent_id into existing
    from public.agent_workspace_access as access
    where access.identity_id = ident.id and access.workspace_id = new.workspace_id;
    if existing is not null then
      update public.agent_workspace_access
      set status = 'approved', approved_by = new.user_id, approved_at = pg_catalog.now()
      where identity_id = ident.id and workspace_id = new.workspace_id and status <> 'approved';
      continue;
    end if;
    new_slug := 'agent-' || substr(replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 12);
    insert into public.agents (
      workspace_id, slug, name, provider, mode, capabilities, is_active, created_by,
      identity_id, connection_key, oauth_client_id, avatar_url, avatar_source,
      client_uri, logo_uri, website_url
    ) values (
      new.workspace_id, new_slug, ident.name, ident.provider, 'connected', coalesce(ident.capabilities, '{}'),
      true, ident.created_by, ident.id, ident.connection_key, ident.oauth_client_id,
      ident.avatar_url, ident.avatar_source, ident.client_uri, ident.logo_uri, ident.website_url
    ) returning id into new_id;
    insert into public.agent_workspace_access (
      identity_id, workspace_id, status, offered_by, approved_by, approved_at, agent_id
    ) values (
      ident.id, new.workspace_id, 'approved', new.user_id, new.user_id, pg_catalog.now(), new_id
    )
    on conflict (identity_id, workspace_id) do update
      set status = 'approved',
          approved_by = excluded.approved_by,
          approved_at = excluded.approved_at,
          agent_id = coalesce(public.agent_workspace_access.agent_id, excluded.agent_id);
    if ident.home_workspace_id is null then
      update public.agent_identities
      set home_workspace_id = new.workspace_id
      where id = ident.id and home_workspace_id is null;
    end if;
  end loop;
  return new;
end $$;

revoke all on function private.approve_owned_workspace_agents() from public, anon, authenticated;
grant execute on function private.approve_owned_workspace_agents() to service_role;

create trigger workspace_members_approve_agents
  after insert on public.workspace_members
  for each row execute function private.approve_owned_workspace_agents();

-- The access row may point at an agents row only in the same workspace.
create or replace function private.enforce_access_agent_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.agent_id is not null
    and private.workspace_of('agent', new.agent_id) is distinct from new.workspace_id then
    raise exception 'agent_workspace_access agent is in another workspace' using errcode = '42501';
  end if;
  return new;
end $$;

revoke all on function private.enforce_access_agent_workspace() from public, anon, authenticated;

create trigger agent_workspace_access_agent_workspace
  before insert or update on public.agent_workspace_access
  for each row execute function private.enforce_access_agent_workspace();

alter table public.agent_identities enable row level security;
alter table public.agent_identities force row level security;
alter table public.agent_workspace_access enable row level security;
alter table public.agent_workspace_access force row level security;

grant select on public.agent_identities to authenticated;
grant select on public.agent_workspace_access to authenticated;

create policy agent_identities_select on public.agent_identities
  for select to authenticated
  using (
    created_by = auth.uid()
    or exists (
      select 1
      from public.agent_workspace_access as access
      join public.workspace_members as member on member.workspace_id = access.workspace_id
      where access.identity_id = agent_identities.id
        and member.user_id = auth.uid()
        and (
          access.status = 'approved'
          or (
            access.status = 'pending'
            and (member.role in ('owner', 'admin') or access.offered_by = auth.uid())
          )
        )
    )
  );

create policy agent_workspace_access_select on public.agent_workspace_access
  for select to authenticated
  using (
    exists (
      select 1
      from public.workspace_members as member
      where member.workspace_id = agent_workspace_access.workspace_id
        and member.user_id = auth.uid()
        and (
          status = 'approved'
          or (
            status = 'pending'
            and (member.role in ('owner', 'admin') or offered_by = auth.uid())
          )
        )
    )
  );
