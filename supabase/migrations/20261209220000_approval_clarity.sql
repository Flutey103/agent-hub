-- Clearer agent-use approvals, and a safe way to delete a user who owns assistants.
--
-- requested_by is requester_user_id and requested_at is created_at. Those
-- already exist. This adds who decided, an optional decline reason, and a
-- flag for "the loop step changed, so approve it again". There are no live
-- approval rows, so the new columns stay at their defaults.
--
-- agents.owner_user_id is NOT NULL, but the original foreign key was
-- ON DELETE SET NULL. Deleting that user then fails the NOT NULL check.
-- Before the user row goes away, their assistants move to another owner in
-- the same workspace (another workspace owner, otherwise an admin, otherwise
-- any other member). If nobody else can take them, the delete is refused
-- with a clear message instead of blanking the column.

alter table public.agent_use_approvals
  add column if not exists decided_by uuid references auth.users (id),
  add column if not exists decline_reason text,
  add column if not exists reapproval boolean not null default false;

alter table public.agent_use_approvals
  drop constraint if exists agent_use_approvals_decline_reason_len;

alter table public.agent_use_approvals
  add constraint agent_use_approvals_decline_reason_len
  check (decline_reason is null or char_length(decline_reason) <= 500);

comment on column public.agent_use_approvals.created_at is
  'When the requester asked. This is the request time shown in the app.';
comment on column public.agent_use_approvals.decided_by is
  'The assistant owner who approved or declined. Null while the request is pending.';
comment on column public.agent_use_approvals.decline_reason is
  'Optional note the owner wrote when they declined.';
comment on column public.agent_use_approvals.reapproval is
  'True when this request replaces an earlier loop-step approval because the step was edited.';

alter table public.agents drop constraint if exists agents_owner_user_id_fkey;

alter table public.agents
  add constraint agents_owner_user_id_fkey
  foreign key (owner_user_id) references auth.users (id) on delete restrict;

create or replace function private.reassign_agents_on_user_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  agent_row record;
  next_owner uuid;
begin
  for agent_row in
    select id, workspace_id
    from public.agents
    where owner_user_id = old.id
  loop
    select member.user_id into next_owner
    from public.workspace_members as member
    where member.workspace_id = agent_row.workspace_id
      and member.user_id <> old.id
      and member.role = 'owner'
    order by member.created_at
    limit 1;

    if next_owner is null then
      select member.user_id into next_owner
      from public.workspace_members as member
      where member.workspace_id = agent_row.workspace_id
        and member.user_id <> old.id
      order by case member.role when 'admin' then 0 else 1 end, member.created_at
      limit 1;
    end if;

    if next_owner is null then
      raise exception 'This person still owns assistants and there is nobody else in the workspace to take them'
        using errcode = '23503';
    end if;

    update public.agents
    set owner_user_id = next_owner
    where id = agent_row.id;

    update public.agent_use_approvals
    set owner_user_id = next_owner
    where agent_id = agent_row.id
      and owner_user_id = old.id;
  end loop;

  update public.agent_use_approvals
  set decided_by = null
  where decided_by = old.id;

  delete from public.agent_use_approvals
  where requester_user_id = old.id;

  if exists (select 1 from public.agents where owner_user_id = old.id)
     or exists (select 1 from public.agent_use_approvals where owner_user_id = old.id) then
    raise exception 'This person still owns assistants and there is nobody else in the workspace to take them'
      using errcode = '23503';
  end if;

  return old;
end;
$$;

drop trigger if exists reassign_agents_before_user_delete on auth.users;

create trigger reassign_agents_before_user_delete
  before delete on auth.users
  for each row execute function private.reassign_agents_on_user_delete();

revoke all on function private.reassign_agents_on_user_delete() from public;

notify pgrst, 'reload schema';
