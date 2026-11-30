-- Knowledge is stored once and referenced from many places.
-- A task attachment and a loop file stay where they are. Promoting one copies it here.

create table public.knowledge_documents (
  id                  uuid primary key default gen_random_uuid(),
  workspace_id        uuid not null references public.workspaces (id) on delete cascade,
  title               text not null check (char_length(btrim(title)) between 1 and 200),
  description         text not null default '' check (char_length(description) <= 2000),
  current_version_id  uuid,
  auto_accept         boolean not null default false,
  created_by_user     uuid references auth.users (id) on delete set null,
  created_by_agent    uuid references public.agents (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

comment on table public.knowledge_documents is
  'A persistent document such as a policy or a spec. Design systems stay in their own tables.';

comment on column public.knowledge_documents.auto_accept is
  'When true, an assistant update becomes current immediately. Off by default.';

create index knowledge_documents_workspace_idx on public.knowledge_documents (workspace_id, updated_at desc);
create index knowledge_documents_user_idx on public.knowledge_documents (created_by_user);
create index knowledge_documents_agent_idx on public.knowledge_documents (created_by_agent);

create table public.knowledge_versions (
  id                 uuid primary key default gen_random_uuid(),
  workspace_id       uuid not null references public.workspaces (id) on delete cascade,
  document_id        uuid not null references public.knowledge_documents (id) on delete cascade,
  version            int not null check (version >= 1),
  status             text not null check (status in ('current', 'pending', 'rejected', 'superseded')),
  original_file_path text,
  mime               text not null check (char_length(mime) between 1 and 160),
  markdown           text not null check (char_length(markdown) between 1 and 200000),
  summary            text not null default '' check (char_length(summary) <= 2000),
  token_count        int not null default 0 check (token_count >= 0),
  source             text not null check (source in ('upload', 'manual', 'agent', 'promoted')),
  created_by_user    uuid references auth.users (id) on delete set null,
  created_by_agent   uuid references public.agents (id) on delete set null,
  created_at         timestamptz not null default now(),
  unique (document_id, version)
);

comment on table public.knowledge_versions is
  'One copy of a knowledge document. An assistant proposal stays pending until a person approves it.';

create index knowledge_versions_document_idx on public.knowledge_versions (document_id, version desc);
create index knowledge_versions_workspace_idx on public.knowledge_versions (workspace_id, status);
create index knowledge_versions_user_idx on public.knowledge_versions (created_by_user);
create index knowledge_versions_agent_idx on public.knowledge_versions (created_by_agent);
create index knowledge_versions_fts on public.knowledge_versions using gin (to_tsvector('simple', left(markdown, 100000)));

alter table public.knowledge_documents
  add constraint knowledge_documents_current_fk
  foreign key (current_version_id) references public.knowledge_versions (id) on delete set null;

create table public.knowledge_associations (
  id                 uuid primary key default gen_random_uuid(),
  workspace_id       uuid not null references public.workspaces (id) on delete cascade,
  document_id        uuid not null references public.knowledge_documents (id) on delete cascade,
  entity_type        text not null check (entity_type in ('workspace', 'board', 'loop', 'loop_step', 'task')),
  entity_id          uuid not null,
  retrieval_mode     text not null check (retrieval_mode in ('always', 'on_demand')),
  pinned_version_id  uuid references public.knowledge_versions (id) on delete set null,
  created_at         timestamptz not null default now(),
  unique (document_id, entity_type, entity_id)
);

comment on table public.knowledge_associations is
  'Where a document is used. pinned_version_id null means Latest.';

create index knowledge_associations_entity_idx on public.knowledge_associations (workspace_id, entity_type, entity_id);
create index knowledge_associations_document_idx on public.knowledge_associations (document_id);
create index knowledge_associations_pin_idx on public.knowledge_associations (pinned_version_id);

create table public.knowledge_chunks (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  document_id   uuid not null references public.knowledge_documents (id) on delete cascade,
  version_id    uuid not null references public.knowledge_versions (id) on delete cascade,
  position      int not null check (position >= 0),
  content       text not null default '',
  created_at    timestamptz not null default now()
);

comment on table public.knowledge_chunks is
  'Reserved for a later embedding pass. The table is empty in this version.';

create index knowledge_chunks_version_idx on public.knowledge_chunks (version_id, position);

alter table public.knowledge_documents enable row level security;
alter table public.knowledge_documents force row level security;
alter table public.knowledge_versions enable row level security;
alter table public.knowledge_versions force row level security;
alter table public.knowledge_associations enable row level security;
alter table public.knowledge_associations force row level security;
alter table public.knowledge_chunks enable row level security;
alter table public.knowledge_chunks force row level security;

create policy knowledge_documents_member_select on public.knowledge_documents
  for select to authenticated
  using ((select private.is_member(workspace_id)));

create policy knowledge_versions_member_select on public.knowledge_versions
  for select to authenticated
  using ((select private.is_member(workspace_id)));

create policy knowledge_associations_member_select on public.knowledge_associations
  for select to authenticated
  using ((select private.is_member(workspace_id)));

create policy knowledge_chunks_member_select on public.knowledge_chunks
  for select to authenticated
  using ((select private.is_member(workspace_id)));

revoke all on public.knowledge_documents, public.knowledge_versions, public.knowledge_associations, public.knowledge_chunks from public, anon, authenticated;
grant select on public.knowledge_documents, public.knowledge_versions, public.knowledge_associations, public.knowledge_chunks to authenticated;
grant select, insert, update, delete on public.knowledge_documents, public.knowledge_versions, public.knowledge_associations, public.knowledge_chunks to service_role;
