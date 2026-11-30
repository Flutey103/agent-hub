-- General sections are knowledge documents the person writes by hand.
-- Facts stay in their table. A copied section does not delete them.

alter table public.knowledge_documents
  add column kind text not null default 'document' check (kind in ('document', 'general')),
  add column sort_order int not null default 0,
  add column section_key text;

comment on column public.knowledge_documents.kind is
  'document is a file in the library. general is a short text section such as company information.';

comment on column public.knowledge_documents.section_key is
  'Stable name for a section the app maintains, such as recorded-facts. Null for sections a person named.';

create index knowledge_documents_kind_idx on public.knowledge_documents (workspace_id, kind, sort_order);
create unique index knowledge_documents_section_key_idx
  on public.knowledge_documents (workspace_id, section_key)
  where section_key is not null;
