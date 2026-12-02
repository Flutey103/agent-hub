-- Copy personal board rows into tasks. Additive and idempotent.
-- Does not drop board_tasks, board_task_events, or their constraints.
--
-- Live counts read on 2026-12-02 from project yczqubykrkqzkutgkmtk:
--   board_tasks by status: done 3, dismissed 1.
--   No inbox, assigned, in_progress, or in_review rows.
-- New work is written to tasks, so the older board_tasks_status_check
-- gap (in_review was missing from an earlier check) no longer matters.

alter table public.tasks
  add column if not exists legacy_board_task_id uuid,
  add column if not exists dedupe_key text;

alter table public.tasks drop constraint if exists tasks_dedupe_key_check;
alter table public.tasks
  add constraint tasks_dedupe_key_check
  check (dedupe_key is null or char_length(btrim(dedupe_key)) between 1 and 500);

create unique index if not exists tasks_legacy_board_task_idx
  on public.tasks (legacy_board_task_id)
  where legacy_board_task_id is not null;

create unique index if not exists tasks_owner_dedupe_idx
  on public.tasks (workspace_id, created_by, dedupe_key)
  where dedupe_key is not null and created_by is not null;

comment on column public.tasks.legacy_board_task_id is
  'Set when this row was copied from board_tasks. Keeps the copy idempotent.';

comment on column public.tasks.dedupe_key is
  'Stable id for a scanned email, Slack, or Teams item. A repeat scan returns this row.';

-- Status map:
--   inbox                         -> queued, unassigned
--   assigned + assignee_agent_id  -> queued, same assistant
--   assigned + assignee_user_id   -> awaiting_human (the owner kept it)
--   in_progress                   -> claimed, same claim and lease
--   in_review                     -> in_review, requires_review true
--   done + completed_by agent     -> done, completed_by_agent_id set
--   done + completed_by human     -> done, completed_by_agent_id null
--   dismissed                     -> cancelled
insert into public.tasks (
  workspace_id,
  title,
  brief,
  status,
  priority,
  assignee_agent_id,
  is_human,
  claimed_by,
  lease_expires_at,
  claim_count,
  due_at,
  result_summary,
  created_by_agent,
  created_by,
  created_at,
  updated_at,
  completed_at,
  completed_by_agent_id,
  requires_review,
  abandoned_count,
  last_abandoned_at,
  last_abandoned_by,
  last_release_reason,
  legacy_board_task_id,
  dedupe_key,
  owner_scope_user_id
)
select
  b.workspace_id,
  b.title,
  coalesce(nullif(btrim(b.details), ''), b.title),
  (
    case
      when b.status = 'done' then 'done'
      when b.status = 'dismissed' then 'cancelled'
      when b.status = 'in_review' then 'in_review'
      when b.status = 'in_progress' then 'claimed'
      when b.status = 'assigned' and b.assignee_user_id is not null and b.assignee_agent_id is null then 'awaiting_human'
      else 'queued'
    end
  )::public.task_status,
  3,
  case
    when b.status = 'assigned' and b.assignee_user_id is not null and b.assignee_agent_id is null then null
    else b.assignee_agent_id
  end,
  b.status = 'assigned' and b.assignee_user_id is not null and b.assignee_agent_id is null,
  case when b.status = 'in_progress' then coalesce(b.claimed_by, b.assignee_agent_id) else null end,
  case when b.status = 'in_progress' then b.lease_expires_at else null end,
  coalesce(b.claim_count, 0),
  b.due_at,
  b.result_note,
  b.created_by_agent,
  b.owner_user_id,
  b.created_at,
  b.updated_at,
  case when b.status = 'done' then coalesce(b.completed_at, b.updated_at) else null end,
  case
    when b.status = 'done' and b.completed_by = 'agent' then coalesce(b.claimed_by, b.assignee_agent_id)
    else null
  end,
  coalesce(b.requires_review, false) or b.status = 'in_review',
  coalesce(b.abandoned_count, 0),
  b.last_abandoned_at,
  b.last_abandoned_by,
  b.last_release_reason,
  b.id,
  b.dedupe_key,
  b.owner_user_id
from public.board_tasks b
where not exists (
  select 1 from public.tasks t where t.legacy_board_task_id = b.id
);

-- Copy the metric events onto the new task. activity.task_id points at tasks,
-- so this runs after the copy. Re-running does not insert the same event twice.
insert into public.activity (workspace_id, agent_id, task_id, event, detail, created_at)
select
  t.workspace_id,
  e.agent_id,
  t.id,
  case e.event
    when 'agent_completed' then 'completed'
    when 'human_completed' then 'completed'
    else e.event
  end,
  jsonb_build_object(
    'from_board_task', b.id,
    'board_event', e.event,
    'source', b.source
  ),
  e.created_at
from public.board_task_events e
join public.board_tasks b on b.id = e.board_task_id
join public.tasks t on t.legacy_board_task_id = b.id
where e.event in ('created', 'assigned', 'abandoned', 'agent_completed', 'human_completed')
  and not exists (
    select 1
    from public.activity a
    where a.task_id = t.id
      and a.detail->>'from_board_task' = b.id::text
      and a.detail->>'board_event' = e.event
      and a.created_at = e.created_at
  );
