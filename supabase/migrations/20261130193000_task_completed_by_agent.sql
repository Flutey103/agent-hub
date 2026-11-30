-- Who finished a shared task. A person leaves this null. Existing rows are filled
-- from the completion event, or from the last claim when that event was never written.

alter table public.tasks
  add column completed_by_agent_id uuid references public.agents (id) on delete set null;

comment on column public.tasks.completed_by_agent_id is
  'The assistant who marked the task done. Null when a person finished it.';

create index tasks_completed_by_agent_idx on public.tasks (completed_by_agent_id);

update public.tasks as task
set completed_by_agent_id = picked.agent_id
from (
  select distinct on (task_id) task_id, agent_id
  from public.activity
  where event = 'completed' and agent_id is not null and task_id is not null
  order by task_id, created_at desc
) as picked
where task.id = picked.task_id
  and task.status = 'done'
  and task.completed_by_agent_id is null;

insert into public.activity (workspace_id, agent_id, task_id, event, detail, created_at)
select task.workspace_id, claimed.agent_id, task.id, 'completed', '{"source":"backfill"}'::jsonb, coalesce(task.completed_at, task.updated_at, now())
from public.tasks as task
join lateral (
  select activity.agent_id
  from public.activity as activity
  where activity.task_id = task.id and activity.event = 'claimed' and activity.agent_id is not null
  order by activity.created_at desc
  limit 1
) as claimed on true
where task.status = 'done'
  and task.completed_by_agent_id is null
  and not exists (
    select 1
    from public.activity as existing
    where existing.task_id = task.id and existing.event = 'completed' and existing.agent_id is not null
  );

update public.tasks as task
set completed_by_agent_id = picked.agent_id
from (
  select distinct on (task_id) task_id, agent_id
  from public.activity
  where event in ('completed', 'approved') and agent_id is not null and task_id is not null
  order by task_id, created_at desc
) as picked
where task.id = picked.task_id
  and task.status = 'done'
  and task.completed_by_agent_id is null;
