-- Supabase Auth invites. Existing copy-link rows stay, but pending tokens are
-- replaced so an old link cannot be accepted. Role stays member or admin.
-- An owner is never granted by an invite.

alter table public.workspace_invites
  add column if not exists status text,
  add column if not exists accepted_by uuid references auth.users (id);

update public.workspace_invites
set status = case
  when accepted_at is not null then 'accepted'
  when revoked_at is not null then 'revoked'
  when expires_at <= now() then 'expired'
  else 'pending'
end
where status is null;

alter table public.workspace_invites
  alter column status set default 'pending';

alter table public.workspace_invites
  alter column status set not null;

alter table public.workspace_invites drop constraint if exists workspace_invites_status_check;
alter table public.workspace_invites
  add constraint workspace_invites_status_check
  check (status in ('pending', 'accepted', 'revoked', 'expired'));

alter table public.workspace_invites drop constraint if exists workspace_invites_role_check;
alter table public.workspace_invites
  add constraint workspace_invites_role_check
  check (role in ('member', 'admin'));

-- Old pending links stored a hash of a token we handed out. Replace those
-- hashes so the old /invite/:token path cannot resolve them.
update public.workspace_invites
set token_hash = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
where status = 'pending';

comment on table public.workspace_invites is
  'Server-side invite. Email and role live here. The auth email carries only this id.';

create index if not exists workspace_invites_status_idx
  on public.workspace_invites (workspace_id, status, expires_at);

revoke insert, update, delete on table public.workspace_invites from public, anon, authenticated;

create or replace function public.auth_user_by_email(p_email text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select users.id
  from auth.users as users
  where lower(users.email) = lower(p_email)
  limit 1
$$;

revoke all on function public.auth_user_by_email(text) from public, anon, authenticated;
grant execute on function public.auth_user_by_email(text) to service_role;

create or replace function public.accept_workspace_invite(p_invite uuid, p_user uuid, p_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  inv public.workspace_invites%rowtype;
begin
  select * into inv
  from public.workspace_invites
  where id = p_invite
  for update;
  if not found then
    raise exception 'not found' using errcode = 'P0002';
  end if;
  if inv.revoked_at is not null or inv.status = 'revoked' then
    raise exception 'revoked' using errcode = '42501';
  end if;
  if inv.accepted_at is not null or inv.status = 'accepted' then
    raise exception 'used' using errcode = '42501';
  end if;
  if inv.status <> 'pending' then
    raise exception 'not pending' using errcode = '42501';
  end if;
  if inv.expires_at <= now() then
    update public.workspace_invites set status = 'expired' where id = inv.id;
    raise exception 'expired' using errcode = '22023';
  end if;
  if lower(inv.email) is distinct from lower(p_email) then
    raise exception 'email mismatch' using errcode = '42501';
  end if;
  if inv.role not in ('member', 'admin') then
    raise exception 'role refused' using errcode = '42501';
  end if;
  insert into public.workspace_members (workspace_id, user_id, role)
  values (inv.workspace_id, p_user, inv.role)
  on conflict (workspace_id, user_id) do nothing;
  update public.workspace_invites
  set status = 'accepted', accepted_at = now(), accepted_by = p_user
  where id = inv.id and status = 'pending';
  if not found then
    raise exception 'used' using errcode = '42501';
  end if;
end $$;

revoke all on function public.accept_workspace_invite(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.accept_workspace_invite(uuid, uuid, text) to service_role;
