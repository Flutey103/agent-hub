-- A person's display name. Signup and Settings write this row and also
-- user_metadata.full_name. Other members read the name from here.
-- Deleting the auth user removes the profile (ON DELETE CASCADE) so it does
-- not block the agent-owner reassignment trigger. Not applied from here.

create table if not exists public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  updated_at timestamptz not null default now(),
  constraint profiles_display_name_len check (
    display_name is null or char_length(btrim(display_name)) between 1 and 80
  )
);

comment on table public.profiles is
  'Display name for an account. Null until the person sets one; the app then shows the email name.';

insert into public.profiles (user_id, display_name)
select users.id, nullif(btrim(coalesce(users.raw_user_meta_data->>'full_name', '')), '')
from auth.users as users
on conflict (user_id) do nothing;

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
  return new;
end;
$$;

drop trigger if exists create_profile_for_user on auth.users;

create trigger create_profile_for_user
  after insert on auth.users
  for each row execute function private.create_profile_for_user();

revoke all on function private.create_profile_for_user() from public;

alter table public.profiles enable row level security;
alter table public.profiles force row level security;

drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or exists (
      select 1
      from public.workspace_members as mine
      join public.workspace_members as theirs on theirs.workspace_id = mine.workspace_id
      where mine.user_id = (select auth.uid())
        and theirs.user_id = profiles.user_id
    )
  );

drop policy if exists profiles_insert on public.profiles;
create policy profiles_insert on public.profiles
  for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on public.profiles from public, anon;
grant select, insert, update on public.profiles to authenticated;
grant select, insert, update, delete on public.profiles to service_role;

notify pgrst, 'reload schema';
