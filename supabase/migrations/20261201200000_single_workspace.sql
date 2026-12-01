-- One active workspace. Extra workspaces are archived, not deleted, so dropping
-- archived_at later can restore them. Signed-in users can no longer create a
-- workspace or write memberships, workspace settings, or facts directly.

alter table public.workspaces
  add column archived_at timestamptz;

comment on column public.workspaces.archived_at is
  'Set when this workspace is not the active one. Memberships and rows stay. Null means active.';

create unique index workspaces_one_active_idx
  on public.workspaces ((true))
  where archived_at is null;

-- Keep Jordan's Space. Archive the two empty workspaces. Reversible by clearing archived_at
-- after dropping workspaces_one_active_idx.
update public.workspaces
set archived_at = now()
where id in (
  '37944591-4f01-4c26-a6cf-8730547d8eb9',
  '3a5a9b57-07b4-489d-8086-0c1980ccaf65'
);

create or replace function private.is_member(p_workspace uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspace_members m
    join public.workspaces w on w.id = m.workspace_id
    where m.workspace_id = p_workspace
      and m.user_id = (select auth.uid())
      and w.archived_at is null
  );
$$;

create or replace function private.member_role(p_workspace uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select m.role
  from public.workspace_members m
  join public.workspaces w on w.id = m.workspace_id
  where m.workspace_id = p_workspace
    and m.user_id = (select auth.uid())
    and w.archived_at is null;
$$;

drop trigger if exists on_auth_user_created on auth.users;

revoke all on function public.ensure_personal_workspace() from public, anon, authenticated;
revoke all on function public.create_workspace(text) from public, anon, authenticated;

revoke insert, update, delete on table public.workspaces from public, anon, authenticated;
revoke insert, update, delete on table public.workspace_members from public, anon, authenticated;
revoke insert, update, delete on table public.facts from public, anon, authenticated;

create table public.workspace_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  email text not null,
  role text not null default 'member' check (role = 'member'),
  token_hash text not null unique,
  invited_by uuid not null references auth.users (id),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index workspace_invites_workspace_idx on public.workspace_invites (workspace_id, email);

comment on table public.workspace_invites is
  'Copy-link invite. The token is stored only as a hash. Role is always member.';

alter table public.workspace_invites enable row level security;
alter table public.workspace_invites force row level security;

revoke all on public.workspace_invites from public, anon, authenticated;
grant select on public.workspace_invites to authenticated;
grant select, insert, update, delete on public.workspace_invites to service_role;

create policy workspace_invites_select on public.workspace_invites
  for select to authenticated
  using ((select private.member_role(workspace_id)) in ('owner', 'admin'));

create or replace function private.enforce_invite_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'workspace_id cannot be changed' using errcode = '42501';
  end if;
  if not exists (select 1 from public.workspaces where id = new.workspace_id) then
    raise exception 'workspace is missing' using errcode = '23503';
  end if;
  return new;
end $$;

revoke all on function private.enforce_invite_workspace() from public, anon, authenticated;

create trigger workspace_invites_tenant_boundary
  before insert or update on public.workspace_invites
  for each row execute function private.enforce_invite_workspace();
