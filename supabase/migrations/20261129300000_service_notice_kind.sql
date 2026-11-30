-- A second kind of inbox note, for an assistant whose check-ins cannot keep up
-- with stacked loops. The original unique agent_id allowed only the missing-runs
-- note. One row per kind still sends each note once.

alter table public.agent_service_notices
  add column kind text not null default 'missing_runs'
    check (kind in ('missing_runs', 'load'));

comment on column public.agent_service_notices.kind is
  'missing_runs is the pickup flag. load is the check-in cadence flag. Each is sent once per assistant.';

alter table public.agent_service_notices drop constraint if exists agent_service_notices_agent_id_key;

create unique index if not exists agent_service_notices_one_kind
  on public.agent_service_notices (agent_id, kind);
