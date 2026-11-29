-- When a loop runs, and the rule that only one run of it can be open.
-- next_run_at stays the single future instant. Missed windows do not pile up.

alter table public.workspaces
  add column timezone text not null default 'Europe/London';

alter table public.workspaces
  add constraint workspaces_timezone_known check (timezone <> '');

alter table public.loops
  add column schedule_kind text not null default 'manual'
    check (schedule_kind in ('manual', 'hourly', 'every_n_hours', 'daily', 'weekly', 'cron')),
  add column schedule_interval int check (schedule_interval is null or schedule_interval between 1 and 23),
  add column schedule_time text check (schedule_time is null or schedule_time ~ '^\d{2}:\d{2}$'),
  add column schedule_days smallint[] check (schedule_days is null or schedule_days <@ array[0,1,2,3,4,5,6]::smallint[]),
  add column schedule_timezone text not null default 'Europe/London';

comment on column public.loops.schedule_timezone is
  'IANA zone the schedule clock uses. Defaults to Europe/London, or the workspace zone when a loop is created.';

comment on column public.loops.cron is
  'Five-field cron in schedule_timezone. Null when the loop is manual. Maintained with the schedule columns.';

-- One open run per loop. A second insert while status is running fails.
create unique index loop_runs_one_active_idx
  on public.loop_runs (loop_id)
  where status = 'running';
