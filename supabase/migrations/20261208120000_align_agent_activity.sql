-- Align the profile clocks with the rows Analytics already reads.
-- A check-in is a list_my_tasks visit in agent_check_ins.
-- Last activity is the newest real tool call, or that visit when it is newer.
-- Token refresh, initialize, tools/list, and ping are not tool_calls, so they fall away.
-- Depends on agents, agent_check_ins, and tool_calls, which already exist.

comment on column public.agents.last_check_in_at is
  'Latest agent_check_ins.checked_in_at for this assistant. A check-in is list_my_tasks, debounced to 15 minutes. Overdue uses this column.';

comment on column public.agents.last_seen_at is
  'Latest meaningful MCP tool call. Not an OAuth token refresh, initialize, tools/list, ping, or an auth check.';

update public.agents as agent
set last_check_in_at = visits.latest
from (
  select agent_id, max(checked_in_at) as latest
  from public.agent_check_ins
  group by agent_id
) as visits
where agent.id = visits.agent_id;

update public.agents as agent
set last_check_in_at = null
where not exists (
  select 1
  from public.agent_check_ins as visit
  where visit.agent_id = agent.id
);

update public.agents as agent
set last_seen_at = greatest(
  agent.last_check_in_at,
  (
    select max(call.created_at)
    from public.tool_calls as call
    where call.agent_id = agent.id
  )
);

notify pgrst, 'reload schema';
