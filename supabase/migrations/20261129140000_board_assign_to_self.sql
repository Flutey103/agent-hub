-- A personal board task can be handed to the owner, not only to an assistant.
-- assignee_user_id is that owner. It never names another member.

alter table public.board_tasks
  add column assignee_user_id uuid references auth.users (id) on delete set null;

comment on column public.board_tasks.assignee_user_id is
  'Set when the owner took the task themself. Mutually exclusive with assignee_agent_id.';

create index board_tasks_assignee_user_idx on public.board_tasks (assignee_user_id);

alter table public.board_tasks drop constraint board_tasks_status_shape;

alter table public.board_tasks add constraint board_tasks_status_shape check (
  (status = 'inbox' and assignee_agent_id is null and assignee_user_id is null and claimed_by is null and lease_expires_at is null)
  or (
    status = 'assigned'
    and claimed_by is null
    and lease_expires_at is null
    and (
      (assignee_agent_id is not null and assignee_user_id is null)
      or (assignee_agent_id is null and assignee_user_id is not null)
    )
  )
  or (
    status = 'in_progress'
    and assignee_agent_id is not null
    and assignee_user_id is null
    and claimed_by is not null
    and lease_expires_at is not null
  )
  or (status = 'done' and completed_by is not null and completed_at is not null and claimed_by is null and lease_expires_at is null)
  or (status = 'dismissed' and assignee_agent_id is null and assignee_user_id is null and claimed_by is null and lease_expires_at is null)
);

alter table public.board_tasks
  add constraint board_tasks_self_assignee check (assignee_user_id is null or assignee_user_id = owner_user_id);

-- Deleting an assistant clears assignee_agent_id. Do not send the card back to
-- the inbox when this same update hands it to the owner instead.
create or replace function private.board_task_unassign_deleted_agent()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.assignee_agent_id is null
     and old.assignee_agent_id is not null
     and new.assignee_user_id is null
     and new.status in ('assigned', 'in_progress') then
    new.status := 'inbox';
    new.claimed_by := null;
    new.lease_expires_at := null;
  end if;
  return new;
end;
$$;
