-- Recorded check-in visits. A visit is a list_my_tasks call, debounced to 15 minutes.
-- last_check_in_at and last_seen_at keep their current meaning.

create table public.agent_check_ins (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  agent_id uuid not null references public.agents (id) on delete cascade,
  checked_in_at timestamptz not null
);

comment on table public.agent_check_ins is
  'One row per check-in visit. Calls closer than 15 minutes stay as one visit.';

create index agent_check_ins_agent_idx
  on public.agent_check_ins (workspace_id, agent_id, checked_in_at desc);

alter table public.agents
  add column usual_check_in_interval_seconds int,
  add column usual_check_in_sample_count int,
  add column usual_check_in_computed_at timestamptz;

comment on column public.agents.usual_check_in_interval_seconds is
  'Cached median gap between check-in visits, in seconds. Null until there are enough visits.';

alter table public.agent_check_ins enable row level security;
alter table public.agent_check_ins force row level security;

create policy agent_check_ins_member_select on public.agent_check_ins
  for select to authenticated
  using ((select private.is_member(workspace_id)));

revoke all on public.agent_check_ins from public, anon, authenticated;
grant select on public.agent_check_ins to authenticated;
grant select, insert, update, delete on public.agent_check_ins to service_role;

-- The new columns are on agents, which authenticated can already select by column list.
grant select (
  usual_check_in_interval_seconds,
  usual_check_in_sample_count,
  usual_check_in_computed_at
) on table public.agents to authenticated;

create or replace function private.enforce_check_in_workspace()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  parent_ws uuid;
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'workspace_id cannot be changed' using errcode = '42501';
  end if;
  if new.workspace_id is null then
    raise exception 'workspace_id is required' using errcode = '23502';
  end if;
  parent_ws := private.workspace_of('agent', new.agent_id);
  if parent_ws is null or parent_ws <> new.workspace_id then
    raise exception 'cross-workspace reference refused' using errcode = '42501';
  end if;
  return new;
end $$;

revoke all on function private.enforce_check_in_workspace() from public;
grant execute on function private.enforce_check_in_workspace() to authenticated, service_role;

create trigger agent_check_ins_tenant_boundary
  before insert or update on public.agent_check_ins
  for each row execute function private.enforce_check_in_workspace();

-- Backfill from existing check-in tool calls. This runs when the migration is applied.
insert into public.agent_check_ins (workspace_id, agent_id, checked_in_at)
select workspace_id, agent_id, created_at
from (
  select
    workspace_id,
    agent_id,
    created_at,
    lag(created_at) over (partition by workspace_id, agent_id order by created_at, id) as prev
  from public.tool_calls
  where tool = 'list_my_tasks' and agent_id is not null
) visits
where prev is null or created_at - prev > interval '15 minutes';
