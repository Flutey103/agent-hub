-- Human who created a task from the dashboard. Null when an agent created it.
-- The delete API lets this person remove the task, along with owners and admins.
-- Members cannot rewrite the column after insert.

alter table public.tasks
  add column created_by uuid references auth.users (id) on delete set null;

comment on column public.tasks.created_by is
  'Dashboard user who created the task. Null for tasks created by an agent. Owners, admins, and this user may delete the task.';

create index tasks_created_by_idx on public.tasks (created_by);

create or replace function private.stamp_task_creator()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- security definer makes current_user the owner, so the session role is session_user.
  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      new.created_by := auth.uid();
    end if;
    return new;
  end if;
  if session_user not in ('service_role', 'postgres', 'supabase_admin', 'supabase_auth_admin') then
    new.created_by := old.created_by;
  end if;
  return new;
end;
$$;

revoke all on function private.stamp_task_creator() from public;

create trigger tasks_stamp_creator
  before insert or update on public.tasks
  for each row execute function private.stamp_task_creator();
