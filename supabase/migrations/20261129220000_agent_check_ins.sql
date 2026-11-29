-- When an assistant is expected to call in, and when it last did.
-- last_check_in_at is written by the worker. The person sets the schedule columns.
-- agents already forces row level security. These columns stay on that table.

alter table public.agents
  add column last_check_in_at timestamptz,
  add column check_in_kind text check (check_in_kind is null or check_in_kind in ('hourly', 'daily', 'weekdays', 'custom')),
  add column check_in_time text check (check_in_time is null or check_in_time ~ '^\d{2}:\d{2}$'),
  add column check_in_timezone text not null default 'Europe/London',
  add column check_in_cron text,
  add column check_in_set_at timestamptz;

comment on column public.agents.last_check_in_at is
  'Set when the assistant calls list_my_tasks or any other hub tool.';

comment on column public.agents.check_in_kind is
  'The cadence the person expects: hourly, daily, weekdays, or custom. Null until they set one.';

-- New columns are invisible to authenticated until they are granted.
-- The service role already has table-level update, which covers last_check_in_at.
grant select (
  last_check_in_at,
  check_in_kind,
  check_in_time,
  check_in_timezone,
  check_in_cron,
  check_in_set_at
) on table public.agents to authenticated;

grant update (
  check_in_kind,
  check_in_time,
  check_in_timezone,
  check_in_cron,
  check_in_set_at
) on table public.agents to authenticated;
