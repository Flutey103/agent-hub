-- A document-producing step asks where to save the written result.
-- Brief, PDF, Word, and CSV create a document. Checklist, contacts, and
-- email drafts do not, so they do not need this stage.
-- Existing document steps are marked done for the new stage so loops that
-- are already ready, including Sales Report, stay ready. The updated_at
-- trigger is paused for that fill so those timestamps stay as they are.
-- is_active is not changed.

alter table public.loop_steps disable trigger loop_steps_updated_at;

update public.loop_steps
set stage_done = stage_done || '{"document": true}'::jsonb
where kind = 'agent'
  and expected_output in ('brief', 'pdf', 'docx', 'csv')
  and coalesce(stage_done->>'document' = 'true', false) is not true;

alter table public.loop_steps enable trigger loop_steps_updated_at;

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
        coalesce(step.expected_output, '') not in ('brief', 'pdf', 'docx', 'csv')
        or coalesce(step.stage_done->>'document' = 'true', false)
      )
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
