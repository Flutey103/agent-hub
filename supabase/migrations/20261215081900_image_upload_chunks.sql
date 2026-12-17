-- Staging pieces for an image select sent over MCP.
-- The worker deletes these when the image is stored, the task is released,
-- or the lease expires. Additive. Does not rewrite existing image rows.

create table if not exists public.image_upload_chunks (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  upload_id     uuid not null references public.loop_image_selects (id) on delete cascade,
  task_id       uuid not null references public.tasks (id) on delete cascade,
  chunk_index   int not null check (chunk_index >= 0 and chunk_index < 80),
  byte_length   int not null check (byte_length between 1 and 524288),
  data          bytea not null,
  created_at    timestamptz not null default now(),
  unique (upload_id, chunk_index)
);

create index if not exists image_upload_chunks_upload_idx
  on public.image_upload_chunks (upload_id, chunk_index);

create index if not exists image_upload_chunks_task_idx
  on public.image_upload_chunks (task_id);

comment on table public.image_upload_chunks is
  'Pieces of an image select sent through MCP. Deleted when the image is stored, the task is released, or the lease expires. The stored image is not resized.';

alter table public.image_upload_chunks enable row level security;
alter table public.image_upload_chunks force row level security;

revoke all on public.image_upload_chunks from public, anon, authenticated;
grant select, insert, update, delete on public.image_upload_chunks to service_role;
