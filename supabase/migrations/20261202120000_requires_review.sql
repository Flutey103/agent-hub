-- A person can require approval before a task is done. Capability routing columns stay.
-- Direct writes stay on the server, the same as tasks and board tasks already do.

alter table public.tasks
  add column requires_review boolean not null default false;

alter table public.tasks
  add column input_document_ids uuid[] not null default '{}';

comment on column public.tasks.requires_review is
  'When true, an assistant finish waits in the owner inbox until a person approves it.';

comment on column public.tasks.input_document_ids is
  'Knowledge documents attached to this task. Not artifacts or loop files.';

alter table public.board_tasks
  add column requires_review boolean not null default false;

comment on column public.board_tasks.requires_review is
  'When true, finishing the personal task waits for the owner to approve it.';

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
  or (
    status = 'in_review'
    and requires_review
    and assignee_agent_id is not null
    and assignee_user_id is null
    and claimed_by is null
    and lease_expires_at is null
    and completed_by is null
    and completed_at is null
  )
  or (status = 'done' and completed_by is not null and completed_at is not null and claimed_by is null and lease_expires_at is null)
  or (status = 'dismissed' and assignee_agent_id is null and assignee_user_id is null and claimed_by is null and lease_expires_at is null)
);

revoke insert, update, delete on table public.tasks from public, anon, authenticated;
revoke insert, update, delete on table public.board_tasks from public, anon, authenticated;
