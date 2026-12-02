-- A claim that expires without complete, submit-for-review, or release is abandoned
-- once, then returned to the same assistant so they can claim it again.

alter table public.tasks
  add column abandoned_count int not null default 0,
  add column last_abandoned_at timestamptz,
  add column last_abandoned_by uuid references public.agents (id) on delete set null,
  add column last_release_reason text;

comment on column public.tasks.abandoned_count is
  'How many times a lease expired while this task was still claimed.';
comment on column public.tasks.last_abandoned_at is
  'When the latest unfinished claim was released because the lease expired.';
comment on column public.tasks.last_abandoned_by is
  'The assistant that held the lease when it expired.';
comment on column public.tasks.last_release_reason is
  'The reason from the latest release_task call, if one was given.';

alter table public.board_tasks
  add column abandoned_count int not null default 0,
  add column last_abandoned_at timestamptz,
  add column last_abandoned_by uuid references public.agents (id) on delete set null,
  add column last_release_reason text;

comment on column public.board_tasks.abandoned_count is
  'How many times a lease expired while this personal task was in progress.';
comment on column public.board_tasks.last_abandoned_at is
  'When the latest unfinished claim was released because the lease expired.';
comment on column public.board_tasks.last_abandoned_by is
  'The assistant that held the lease when it expired.';
comment on column public.board_tasks.last_release_reason is
  'The reason from the latest release_task call, if one was given.';

alter table public.board_task_events drop constraint board_task_events_event_check;

alter table public.board_task_events add constraint board_task_events_event_check
  check (event in ('created', 'assigned', 'agent_completed', 'human_completed', 'abandoned'));

create or replace function public.expire_leases()
returns int
language plpgsql
set search_path = public
as $$
declare
  n int := 0;
  r record;
  next_count int;
begin
  for r in
    select * from public.tasks
    where status = 'claimed'
      and lease_expires_at is not null
      and lease_expires_at < now()
    for update skip locked
  loop
    update public.tasks set
      status = 'queued',
      assignee_agent_id = coalesce(assignee_agent_id, claimed_by),
      claimed_by = null,
      lease_expires_at = null,
      abandoned_count = abandoned_count + 1,
      last_abandoned_at = now(),
      last_abandoned_by = claimed_by
    where id = r.id
      and workspace_id = r.workspace_id
      and status = 'claimed'
      and lease_expires_at is not null
      and lease_expires_at < now()
    returning abandoned_count into next_count;

    if next_count is null then
      continue;
    end if;

    insert into public.activity (workspace_id, agent_id, task_id, event, detail)
      values (
        r.workspace_id,
        r.claimed_by,
        r.id,
        'abandoned',
        jsonb_build_object('abandoned_count', next_count, 'reason', 'lease expired')
      );

    n := n + 1;
  end loop;
  return n;
end $$;
