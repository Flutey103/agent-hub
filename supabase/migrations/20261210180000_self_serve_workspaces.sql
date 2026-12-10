-- Each self-serve account gets its own workspace. Invited accounts do not:
-- they join only the workspace that invited them.
-- workspaces_one_active_idx allowed a single active workspace in the whole
-- database. Drop it. An archived workspace stays archived.
-- Not applied from here.

drop index if exists public.workspaces_one_active_idx;

create or replace function private.provision_personal_workspace(p_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing uuid;
  archived timestamptz;
  base_slug text;
  ws_slug text;
  ws_name text;
  user_email text;
  meta jsonb;
begin
  if p_user_id is null then
    raise exception 'user id required';
  end if;
  -- session_user is the logged-in role. current_user would be the owner
  -- because this function is security definer.
  if auth.uid() is not null and auth.uid() is distinct from p_user_id then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if auth.uid() is null and session_user not in ('service_role', 'postgres', 'supabase_admin', 'supabase_auth_admin') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_user_id::text)::bigint);

  select m.workspace_id into existing
  from public.workspace_members m
  join public.workspaces w on w.id = m.workspace_id
  where m.user_id = p_user_id
    and w.archived_at is null
  order by w.created_at
  limit 1;
  if existing is not null then
    return existing;
  end if;

  base_slug := 'personal-' || substr(replace(p_user_id::text, '-', ''), 1, 12);
  select w.id, w.archived_at into existing, archived
  from public.workspaces w
  where w.slug = base_slug;
  if existing is not null and archived is null then
    insert into public.workspace_members (workspace_id, user_id, role)
    values (existing, p_user_id, 'owner')
    on conflict (workspace_id, user_id) do nothing;
    return existing;
  end if;

  ws_slug := base_slug;
  if existing is not null then
    ws_slug := base_slug || '-' || substr(replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 8);
  end if;

  select u.email, coalesce(u.raw_user_meta_data, '{}'::jsonb)
    into user_email, meta
  from auth.users u
  where u.id = p_user_id;

  ws_name := coalesce(
    nullif(btrim(meta->>'full_name'), ''),
    nullif(btrim(meta->>'name'), ''),
    nullif(split_part(coalesce(user_email, ''), '@', 1), ''),
    'Personal'
  );
  ws_name := left(ws_name, 60) || '''s workspace';

  insert into public.workspaces (name, slug, created_by)
  values (ws_name, ws_slug, p_user_id)
  returning id into existing;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (existing, p_user_id, 'owner');
  return existing;
exception
  when unique_violation then
    select w.id into existing
    from public.workspaces w
    where w.slug = ws_slug
      and w.archived_at is null;
    if existing is null then
      raise;
    end if;
    insert into public.workspace_members (workspace_id, user_id, role)
    values (existing, p_user_id, 'owner')
    on conflict (workspace_id, user_id) do nothing;
    return existing;
end $$;

create or replace function public.provision_personal_workspace(p_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user_id is null then
    raise exception 'user id required';
  end if;
  if current_user not in ('service_role', 'postgres', 'supabase_admin', 'supabase_auth_admin')
     and session_user not in ('service_role', 'postgres', 'supabase_admin', 'supabase_auth_admin') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return private.provision_personal_workspace(p_user_id);
end $$;

revoke all on function public.provision_personal_workspace(uuid) from public, anon, authenticated;
grant execute on function public.provision_personal_workspace(uuid) to service_role;

create or replace function public.ensure_personal_workspace()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  return private.provision_personal_workspace(uid);
end $$;

revoke all on function public.ensure_personal_workspace() from public, anon;
grant execute on function public.ensure_personal_workspace() to authenticated;

-- Profile insert stays. A self-serve signup then gets a workspace. An invite
-- signup carries invite_id and waits for accept_workspace_invite.
create or replace function private.create_profile_for_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (user_id, display_name)
  values (new.id, nullif(btrim(coalesce(new.raw_user_meta_data->>'full_name', '')), ''))
  on conflict (user_id) do nothing;
  if coalesce(new.raw_user_meta_data, '{}'::jsonb) ? 'invite_id' then
    return new;
  end if;
  perform private.provision_personal_workspace(new.id);
  return new;
end $$;

revoke all on function private.create_profile_for_user() from public, anon, authenticated;

revoke truncate, references, trigger on table public.workspaces from anon, authenticated;
revoke truncate, references, trigger on table public.workspace_members from anon, authenticated;

notify pgrst, 'reload schema';
