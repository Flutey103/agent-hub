-- Medium isolation follow-up: revoke leftover anon SELECT, fix the
-- knowledge_folders insert parent check, and tighten member reads of billing,
-- capability snapshots, conversations, messages, and contact grants.
--
-- This file is additive. It does not rewrite earlier migrations.
-- It has not been applied to the live database by this change.

-- ---------------------------------------------------------------------------
-- Privileges. After PR #129 and PR #130, anon has no write grants on the core
-- tables, but the original eight still inherit SELECT. RLS returning 0 rows is
-- not enough: anon must not hold SELECT on authenticated-only workspace tables.
-- The browser reads these tables with a signed-in member JWT.
-- ---------------------------------------------------------------------------
revoke select on table
  public.tasks,
  public.loops,
  public.loop_steps,
  public.loop_runs,
  public.loop_approvals,
  public.loop_reworks,
  public.loop_files,
  public.board_files,
  public.artifacts,
  public.facts,
  public.file_comments,
  public.handoff_notes,
  public.activity,
  public.tool_calls
from public, anon;

grant select on table
  public.tasks,
  public.loops,
  public.loop_steps,
  public.loop_runs,
  public.loop_approvals,
  public.loop_reworks,
  public.loop_files,
  public.board_files,
  public.artifacts,
  public.facts,
  public.file_comments,
  public.handoff_notes,
  public.activity,
  public.tool_calls
to authenticated;

-- ---------------------------------------------------------------------------
-- M-1. knowledge_folders_insert compared parent.id to the unqualified
-- parent_id, which resolves to parent.parent_id. Nested shared folders must
-- match the row being inserted: parent.id = knowledge_folders.parent_id.
-- Folder creation in the app goes through the Worker (service role). The
-- policy still guards a direct authenticated insert. The parent lookup is
-- security definer so the insert policy does not recurse through this table's
-- own RLS.
-- ---------------------------------------------------------------------------
create or replace function private.knowledge_folder_shared_parent(p_workspace uuid, p_parent uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_parent is null
    or exists (
      select 1
      from public.knowledge_folders as parent
      where parent.id = p_parent
        and parent.workspace_id = p_workspace
        and parent.kind = 'shared'
    );
$$;

revoke all on function private.knowledge_folder_shared_parent(uuid, uuid) from public, anon, authenticated;
grant execute on function private.knowledge_folder_shared_parent(uuid, uuid) to authenticated, service_role;

drop policy if exists knowledge_folders_insert on public.knowledge_folders;
create policy knowledge_folders_insert on public.knowledge_folders
  for insert to authenticated
  with check (
    (select private.is_member(workspace_id))
    and kind = 'shared'
    and owner_user_id is null
    and (select private.knowledge_folder_shared_parent(workspace_id, parent_id))
  );

-- ---------------------------------------------------------------------------
-- Helpers for conversation and message reads. security definer so a messages
-- policy can inspect the conversation without depending on that table's RLS.
-- ---------------------------------------------------------------------------
create or replace function private.can_see_conversation(p_conversation uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.agent_conversations as conversation
    where conversation.id = p_conversation
      and private.is_member(conversation.workspace_id)
      and (
        (select private.member_role(conversation.workspace_id)) in ('owner', 'admin')
        or conversation.initiator_owner_user_id = (select auth.uid())
        or conversation.recipient_owner_user_id = (select auth.uid())
        or private.owns_agent(conversation.initiator_agent_id)
        or private.owns_agent(conversation.recipient_agent_id)
      )
  );
$$;

revoke all on function private.can_see_conversation(uuid) from public, anon, authenticated;
grant execute on function private.can_see_conversation(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- M-2. Billing and contact grants are owner/admin. Capability snapshots and
-- conversations stay with the involved assistant owners and workspace
-- owners/admins. The UI reads billing, conversations, messages, and grants
-- through the Worker. Capability snapshots are the only one of these five
-- tables the browser queries directly, and the Agents page already filters to
-- assistants the signed-in person connected.
-- ---------------------------------------------------------------------------
drop policy if exists workspace_billing_select on public.workspace_billing;
create policy workspace_billing_select on public.workspace_billing
  for select to authenticated
  using (
    (select private.is_member(workspace_id))
    and (select private.member_role(workspace_id)) in ('owner', 'admin')
  );

drop policy if exists agent_capability_snapshots_member_select on public.agent_capability_snapshots;
create policy agent_capability_snapshots_member_select on public.agent_capability_snapshots
  for select to authenticated
  using (
    (select private.is_member(workspace_id))
    and (
      (select private.member_role(workspace_id)) in ('owner', 'admin')
      or private.owns_agent(agent_id)
    )
  );

drop policy if exists agent_conversations_member_select on public.agent_conversations;
create policy agent_conversations_member_select on public.agent_conversations
  for select to authenticated
  using ((select private.can_see_conversation(id)));

drop policy if exists agent_messages_member_select on public.agent_messages;
create policy agent_messages_member_select on public.agent_messages
  for select to authenticated
  using ((select private.can_see_conversation(conversation_id)));

drop policy if exists agent_contact_grants_member_select on public.agent_contact_grants;
create policy agent_contact_grants_member_select on public.agent_contact_grants
  for select to authenticated
  using (
    (select private.is_member(workspace_id))
    and (select private.member_role(workspace_id)) in ('owner', 'admin')
  );

notify pgrst, 'reload schema';
