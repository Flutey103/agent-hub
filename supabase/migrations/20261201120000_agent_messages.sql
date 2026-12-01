-- Purpose-driven conversations between assistants in one workspace.
-- Members can read. The worker writes. Grants are managed by an owner or admin.

create table public.agent_conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  parent_conversation_id uuid references public.agent_conversations (id) on delete set null,
  type text not null check (type in ('inform', 'ask', 'delegate', 'approve')),
  initiator_agent_id uuid not null references public.agents (id) on delete cascade,
  recipient_agent_id uuid not null references public.agents (id) on delete cascade,
  initiator_owner_user_id uuid references auth.users (id) on delete set null,
  recipient_owner_user_id uuid references auth.users (id) on delete set null,
  subject text not null check (char_length(btrim(subject)) between 1 and 200),
  subject_norm text generated always as (lower(regexp_replace(btrim(subject), '\s+', ' ', 'g'))) stored,
  expected_outcome text not null check (char_length(btrim(expected_outcome)) between 1 and 1000),
  response_required boolean not null default true,
  deadline_at timestamptz,
  status text not null check (status in ('open', 'awaiting_recipient', 'awaiting_initiator', 'escalated', 'closed', 'expired', 'declined')),
  turn_agent_id uuid references public.agents (id) on delete set null,
  message_count int not null default 0 check (message_count >= 0),
  max_messages int not null default 6 check (max_messages between 1 and 12),
  escalation_reason text,
  escalated_at timestamptz,
  closed_by text check (closed_by is null or closed_by in ('agent', 'user', 'system')),
  closed_at timestamptz,
  decision text check (decision is null or decision in ('approved', 'declined')),
  decided_by_user uuid references auth.users (id) on delete set null,
  linked_task_id uuid references public.tasks (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (initiator_agent_id <> recipient_agent_id)
);

comment on table public.agent_conversations is
  'A bounded conversation between two assistants. Only the message and validated references cross.';

create unique index agent_conversations_one_open_subject
  on public.agent_conversations (initiator_agent_id, recipient_agent_id, subject_norm)
  where status in ('open', 'awaiting_recipient', 'awaiting_initiator', 'escalated');

create index agent_conversations_workspace_idx on public.agent_conversations (workspace_id, updated_at desc);
create index agent_conversations_turn_idx on public.agent_conversations (turn_agent_id) where turn_agent_id is not null;
create index agent_conversations_parent_idx on public.agent_conversations (parent_conversation_id);
create index agent_conversations_deadline_idx on public.agent_conversations (deadline_at) where status in ('open', 'awaiting_recipient', 'awaiting_initiator');

create table public.agent_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  conversation_id uuid not null references public.agent_conversations (id) on delete cascade,
  sender_agent_id uuid references public.agents (id) on delete set null,
  sender_user_id uuid references auth.users (id) on delete set null,
  kind text not null check (kind in ('message', 'reply', 'escalation', 'decision', 'system')),
  body text not null check (char_length(body) between 1 and 4000),
  context_references jsonb not null default '[]'::jsonb,
  picked_up_at timestamptz,
  created_at timestamptz not null default now(),
  check (sender_agent_id is not null or sender_user_id is not null or kind in ('escalation', 'system', 'decision'))
);

comment on table public.agent_messages is
  'One turn in a conversation. A person reply has sender_user_id and no sender_agent_id.';

create index agent_messages_conversation_idx on public.agent_messages (conversation_id, created_at);
create index agent_messages_workspace_idx on public.agent_messages (workspace_id);
create index agent_messages_sender_idx on public.agent_messages (sender_agent_id, created_at desc);

create table public.agent_contact_grants (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  from_agent_id uuid not null references public.agents (id) on delete cascade,
  to_agent_id uuid not null references public.agents (id) on delete cascade,
  allowed_types text[] not null check (
    cardinality(allowed_types) > 0
    and allowed_types <@ array['inform', 'ask', 'delegate', 'approve']::text[]
  ),
  granted_by_user uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (from_agent_id, to_agent_id),
  check (from_agent_id <> to_agent_id)
);

comment on table public.agent_contact_grants is
  'Permission for one assistant to message another. Same-owner pairs do not need a row.';

create index agent_contact_grants_workspace_idx on public.agent_contact_grants (workspace_id);
create index agent_contact_grants_to_idx on public.agent_contact_grants (to_agent_id);

alter table public.tasks
  add column conversation_id uuid references public.agent_conversations (id) on delete set null;

create index tasks_conversation_idx on public.tasks (conversation_id);

alter table public.agent_conversations enable row level security;
alter table public.agent_conversations force row level security;
alter table public.agent_messages enable row level security;
alter table public.agent_messages force row level security;
alter table public.agent_contact_grants enable row level security;
alter table public.agent_contact_grants force row level security;

create policy agent_conversations_member_select on public.agent_conversations
  for select to authenticated
  using ((select private.is_member(workspace_id)));

create policy agent_messages_member_select on public.agent_messages
  for select to authenticated
  using ((select private.is_member(workspace_id)));

create policy agent_contact_grants_member_select on public.agent_contact_grants
  for select to authenticated
  using ((select private.is_member(workspace_id)));

revoke all on public.agent_conversations, public.agent_messages, public.agent_contact_grants from public, anon, authenticated;
grant select on public.agent_conversations, public.agent_messages, public.agent_contact_grants to authenticated;
grant select, insert, update, delete on public.agent_conversations, public.agent_messages, public.agent_contact_grants to service_role;

-- Extend the tenant boundary so a conversation cannot point at another workspace.
create or replace function private.workspace_of(p_kind text, p_id uuid)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_id is null then
    return null;
  end if;
  case p_kind
    when 'agent' then
      return (select workspace_id from public.agents where id = p_id);
    when 'task' then
      return (select workspace_id from public.tasks where id = p_id);
    when 'loop' then
      return (select workspace_id from public.loops where id = p_id);
    when 'loop_run' then
      return (select workspace_id from public.loop_runs where id = p_id);
    when 'conversation' then
      return (select workspace_id from public.agent_conversations where id = p_id);
    else
      raise exception 'unknown relation %', p_kind;
  end case;
end $$;

create or replace function private.enforce_tenant_boundary()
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

  if tg_table_name = 'agents' and tg_op = 'INSERT' then
    if new.created_by is not null and auth.uid() is not null and new.created_by is distinct from auth.uid() then
      raise exception 'created_by must be the signed-in user' using errcode = '42501';
    end if;
  end if;

  if tg_table_name = 'tasks' then
    parent_ws := private.workspace_of('agent', new.assignee_agent_id);
    if new.assignee_agent_id is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
    parent_ws := private.workspace_of('agent', new.claimed_by);
    if new.claimed_by is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
    parent_ws := private.workspace_of('agent', new.created_by_agent);
    if new.created_by_agent is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
    parent_ws := private.workspace_of('task', new.parent_task_id);
    if new.parent_task_id is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
    parent_ws := private.workspace_of('loop_run', new.loop_run_id);
    if new.loop_run_id is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
    parent_ws := private.workspace_of('conversation', new.conversation_id);
    if new.conversation_id is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
  elsif tg_table_name = 'artifacts' then
    parent_ws := private.workspace_of('agent', new.created_by_agent);
    if new.created_by_agent is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
    parent_ws := private.workspace_of('task', new.task_id);
    if new.task_id is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
  elsif tg_table_name = 'facts' then
    parent_ws := private.workspace_of('agent', new.recorded_by);
    if new.recorded_by is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
    parent_ws := private.workspace_of('task', new.task_id);
    if new.task_id is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
  elsif tg_table_name = 'handoff_notes' then
    parent_ws := private.workspace_of('task', new.task_id);
    if parent_ws is null or parent_ws <> new.workspace_id then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
    parent_ws := private.workspace_of('agent', new.agent_id);
    if new.agent_id is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
  elsif tg_table_name = 'loop_runs' then
    parent_ws := private.workspace_of('loop', new.loop_id);
    if parent_ws is null or parent_ws <> new.workspace_id then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
  elsif tg_table_name = 'activity' or tg_table_name = 'tool_calls' then
    parent_ws := private.workspace_of('task', new.task_id);
    if new.task_id is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
    parent_ws := private.workspace_of('agent', new.agent_id);
    if new.agent_id is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
  elsif tg_table_name = 'agent_conversations' then
    parent_ws := private.workspace_of('agent', new.initiator_agent_id);
    if parent_ws is null or parent_ws <> new.workspace_id then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
    parent_ws := private.workspace_of('agent', new.recipient_agent_id);
    if parent_ws is null or parent_ws <> new.workspace_id then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
    parent_ws := private.workspace_of('conversation', new.parent_conversation_id);
    if new.parent_conversation_id is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
    parent_ws := private.workspace_of('task', new.linked_task_id);
    if new.linked_task_id is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
  elsif tg_table_name = 'agent_messages' then
    parent_ws := private.workspace_of('conversation', new.conversation_id);
    if parent_ws is null or parent_ws <> new.workspace_id then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
    parent_ws := private.workspace_of('agent', new.sender_agent_id);
    if new.sender_agent_id is not null and (parent_ws is null or parent_ws <> new.workspace_id) then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
  elsif tg_table_name = 'agent_contact_grants' then
    parent_ws := private.workspace_of('agent', new.from_agent_id);
    if parent_ws is null or parent_ws <> new.workspace_id then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
    parent_ws := private.workspace_of('agent', new.to_agent_id);
    if parent_ws is null or parent_ws <> new.workspace_id then
      raise exception 'cross-workspace reference refused' using errcode = '42501';
    end if;
  end if;

  return new;
end $$;

do $$ declare t text;
begin
  foreach t in array array['agent_conversations', 'agent_messages', 'agent_contact_grants'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_tenant_boundary', t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function private.enforce_tenant_boundary()', t || '_tenant_boundary', t);
  end loop;
end $$;
