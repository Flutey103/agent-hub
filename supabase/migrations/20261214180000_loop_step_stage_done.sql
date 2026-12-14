-- A loop step can be saved before every stage is marked complete.
-- stage_done records which stages the builder marked. Turning a loop on
-- checks those marks and any assistant sign-off. This does not change
-- is_active, and it does not replace workspace_members_approve_agents
-- or the other guard triggers.

alter table public.loop_steps
  add column if not exists stage_done jsonb not null default '{}'::jsonb;

comment on column public.loop_steps.stage_done is
  'Stages marked complete in the loop builder. A draft step can be saved with only some of them. Activation requires every applicable stage, plus sign-off when the assistant belongs to another member.';

-- Existing steps are marked complete only for stages their stored fields already satisfy.
-- The one live step with empty instructions stays unmarked for that stage.
-- No loop's is_active value is written.
update public.loop_steps as step
set stage_done = jsonb_strip_nulls(jsonb_build_object(
  'title', case when char_length(btrim(step.title)) > 0 then true else null end,
  'instructions', case when char_length(btrim(step.instructions)) > 0 then true else null end,
  'agent', case when step.kind = 'approval' or step.agent_id is not null then true else null end,
  'format', case when step.kind = 'agent' and coalesce(step.expected_output, '') <> '' then true else null end,
  'action', case when step.completion_mode is not null then true else null end,
  'review', case
    when step.kind = 'agent' and (step.completion_mode = 'approval' or step.expected_output in ('emails', 'contacts', 'checklist')) then true
    else null
  end,
  'extras', case when step.kind = 'agent' then true else null end
));

create or replace function private.loop_step_is_ready(step public.loop_steps)
returns boolean
language sql
stable
set search_path = ''
as $$
  select case
    when step.kind = 'approval' then
      coalesce(step.stage_done->>'title' = 'true', false)
      and char_length(btrim(step.title)) > 0
      and coalesce(step.stage_done->>'instructions' = 'true', false)
      and char_length(btrim(step.instructions)) > 0
      and coalesce(step.stage_done->>'action' = 'true', false)
      and step.completion_mode is not null
    else
      coalesce(step.stage_done->>'title' = 'true', false)
      and char_length(btrim(step.title)) > 0
      and coalesce(step.stage_done->>'instructions' = 'true', false)
      and char_length(btrim(step.instructions)) > 0
      and coalesce(step.stage_done->>'agent' = 'true', false)
      and step.agent_id is not null
      and coalesce(step.stage_done->>'format' = 'true', false)
      and coalesce(step.expected_output, '') <> ''
      and coalesce(step.stage_done->>'action' = 'true', false)
      and step.completion_mode is not null
      and coalesce(step.stage_done->>'extras' = 'true', false)
      and (
        step.completion_mode is distinct from 'approval'
        and step.expected_output is distinct from 'emails'
        and step.expected_output is distinct from 'contacts'
        and step.expected_output is distinct from 'checklist'
        or coalesce(step.stage_done->>'review' = 'true', false)
      )
      and (step.use_approval_status is null or step.use_approval_status = 'approved')
  end
$$;

revoke all on function private.loop_step_is_ready(public.loop_steps) from public, anon, authenticated;
grant execute on function private.loop_step_is_ready(public.loop_steps) to service_role;

create or replace function private.loops_require_ready_steps()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
    and new.is_active is true
    and old.is_active is distinct from true
    and new.archived_at is null then
    if not exists (select 1 from public.loop_steps where loop_id = new.id) then
      raise exception 'Add a step before turning this loop on.' using errcode = '23514';
    end if;
    if exists (
      select 1 from public.loop_steps as step
      where step.loop_id = new.id
        and not private.loop_step_is_ready(step)
    ) then
      raise exception 'This loop is not ready to turn on. Finish every step, including any assistant sign-off, before making it active.' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;

revoke all on function private.loops_require_ready_steps() from public, anon, authenticated;
grant execute on function private.loops_require_ready_steps() to service_role;

drop trigger if exists loops_require_ready_steps on public.loops;
create trigger loops_require_ready_steps
  before update on public.loops
  for each row execute function private.loops_require_ready_steps();
