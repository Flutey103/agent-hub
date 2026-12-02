-- Hide finished tasks and deleted loops without removing their history.
-- Additive. Safe to run more than once.

alter table public.tasks add column if not exists archived_at timestamptz;
alter table public.loops add column if not exists archived_at timestamptz;

comment on column public.tasks.archived_at is
  'When set, the task is hidden from the board and active lists. The row, notes, and files stay.';

comment on column public.loops.archived_at is
  'When set, the loop is hidden, assistants do not see it, and no new run is scheduled. Runs, files, and tasks stay.';

create index if not exists tasks_active_idx on public.tasks (workspace_id) where archived_at is null;
create index if not exists loops_active_idx on public.loops (workspace_id) where archived_at is null;
