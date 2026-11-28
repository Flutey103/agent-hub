-- Stable identity for an OAuth connector inside one workspace, for one person.
-- Dynamic client registration issues a new client id on every connect, so the
-- key is the normalized client name plus the app's public host. API-key agents
-- leave this null. Existing rows stay null until an approval or the merge
-- endpoint fills them, so this index does not rewrite or delete any rows.

alter table public.agents
  add column connection_key text;

alter table public.agents
  add constraint agents_connection_key_len
  check (connection_key is null or char_length(connection_key) between 1 and 200);

comment on column public.agents.connection_key is
  'Normalized client name @ public host. Same user, workspace, and key reuse one agent row. Null for API-key agents and for clients with no public host.';

create unique index agents_connection_identity_idx
  on public.agents (workspace_id, created_by, connection_key)
  where connection_key is not null and created_by is not null;
