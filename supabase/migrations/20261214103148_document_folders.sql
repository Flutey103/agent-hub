-- Folders for knowledge documents.
-- Placeholder timestamp 20261214120000. Rename this file to the version
-- Supabase records when the migration is applied, if that version differs.
-- Existing documents stay unfiled (folder_id null). They are not made personal.

create table public.knowledge_folders (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references public.workspaces (id) on delete cascade,
  parent_id      uuid references public.knowledge_folders (id) on delete restrict,
  name           text not null check (char_length(btrim(name)) between 1 and 80),
  owner_user_id  uuid references auth.users (id) on delete set null,
  kind           text not null default 'shared' check (kind in ('shared', 'personal')),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

comment on table public.knowledge_folders is
  'A place for knowledge documents. kind personal is visible only to owner_user_id. Shared folders are visible to workspace members.';

create index knowledge_folders_workspace_idx on public.knowledge_folders (workspace_id, parent_id);
create unique index knowledge_folders_personal_root_idx
  on public.knowledge_folders (workspace_id, owner_user_id)
  where kind = 'personal' and parent_id is null;

alter table public.knowledge_documents
  add column folder_id uuid references public.knowledge_folders (id) on delete set null;

alter table public.knowledge_documents
  add column source_task_id uuid references public.tasks (id) on delete set null;

create index knowledge_documents_folder_idx on public.knowledge_documents (folder_id);
create unique index knowledge_documents_source_task_idx
  on public.knowledge_documents (source_task_id)
  where source_task_id is not null;

comment on column public.knowledge_documents.folder_id is
  'Null means the document is at the top of the shared library. Deleting a folder sets this null so the document is kept.';

alter table public.loop_steps
  add column document_destination text not null default 'none' check (document_destination in ('none', 'personal', 'folder'));

alter table public.loop_steps
  add column document_folder_id uuid references public.knowledge_folders (id) on delete set null;

comment on column public.loop_steps.document_destination is
  'none keeps today''s behaviour. personal saves the step result in the loop owner''s Personal folder. folder uses document_folder_id, and a missing folder falls back to the top.';

alter table public.knowledge_folders enable row level security;
alter table public.knowledge_folders force row level security;

create or replace function private.knowledge_folder_visible(folder uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.knowledge_folders as item
    where item.id = folder
      and private.is_member(item.workspace_id)
      and (item.kind = 'shared' or item.owner_user_id = (select auth.uid()))
  );
$$;

revoke all on function private.knowledge_folder_visible(uuid) from public, anon, authenticated;
grant execute on function private.knowledge_folder_visible(uuid) to authenticated;

drop policy if exists knowledge_documents_member_select on public.knowledge_documents;
create policy knowledge_documents_member_select on public.knowledge_documents
  for select to authenticated
  using (
    (select private.is_member(workspace_id))
    and (folder_id is null or (select private.knowledge_folder_visible(folder_id)))
  );

drop policy if exists knowledge_versions_member_select on public.knowledge_versions;
create policy knowledge_versions_member_select on public.knowledge_versions
  for select to authenticated
  using (
    (select private.is_member(workspace_id))
    and exists (
      select 1
      from public.knowledge_documents as document
      where document.id = document_id
        and (document.folder_id is null or (select private.knowledge_folder_visible(document.folder_id)))
    )
  );

drop policy if exists knowledge_associations_member_select on public.knowledge_associations;
create policy knowledge_associations_member_select on public.knowledge_associations
  for select to authenticated
  using (
    (select private.is_member(workspace_id))
    and exists (
      select 1
      from public.knowledge_documents as document
      where document.id = document_id
        and (document.folder_id is null or (select private.knowledge_folder_visible(document.folder_id)))
    )
  );

drop policy if exists knowledge_chunks_member_select on public.knowledge_chunks;
create policy knowledge_chunks_member_select on public.knowledge_chunks
  for select to authenticated
  using (
    (select private.is_member(workspace_id))
    and exists (
      select 1
      from public.knowledge_documents as document
      where document.id = document_id
        and (document.folder_id is null or (select private.knowledge_folder_visible(document.folder_id)))
    )
  );

create policy knowledge_folders_select on public.knowledge_folders
  for select to authenticated
  using (
    (select private.is_member(workspace_id))
    and (kind = 'shared' or owner_user_id = (select auth.uid()))
  );

create policy knowledge_folders_insert on public.knowledge_folders
  for insert to authenticated
  with check (
    (select private.is_member(workspace_id))
    and kind = 'shared'
    and owner_user_id is null
    and (
      parent_id is null
      or exists (
        select 1
        from public.knowledge_folders as parent
        where parent.id = parent_id
          and parent.workspace_id = knowledge_folders.workspace_id
          and parent.kind = 'shared'
      )
    )
  );

create policy knowledge_folders_update on public.knowledge_folders
  for update to authenticated
  using ((select private.is_member(workspace_id)) and kind = 'shared')
  with check ((select private.is_member(workspace_id)) and kind = 'shared' and owner_user_id is null);

create policy knowledge_folders_delete on public.knowledge_folders
  for delete to authenticated
  using ((select private.is_member(workspace_id)) and kind = 'shared');

revoke all on public.knowledge_folders from public, anon, authenticated;
grant select, insert, update, delete on public.knowledge_folders to authenticated;
grant select, insert, update, delete on public.knowledge_folders to service_role;

create or replace function private.ensure_member_personal_folder()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.knowledge_folders (workspace_id, name, owner_user_id, kind)
  values (new.workspace_id, 'Personal', new.user_id, 'personal')
  on conflict (workspace_id, owner_user_id) where kind = 'personal' and parent_id is null do nothing;
  return new;
end $$;

drop trigger if exists ensure_member_personal_folder on public.workspace_members;
create trigger ensure_member_personal_folder
  after insert on public.workspace_members
  for each row execute function private.ensure_member_personal_folder();

revoke all on function private.ensure_member_personal_folder() from public, anon, authenticated;

insert into public.knowledge_folders (workspace_id, name, owner_user_id, kind)
select member.workspace_id, 'Personal', member.user_id, 'personal'
from public.workspace_members as member
on conflict (workspace_id, owner_user_id) where kind = 'personal' and parent_id is null do nothing;

-- A removed member's personal documents move to the next owner's Personal folder.
-- If nobody else remains, the folder stays and becomes hidden. Documents are not deleted.
create or replace function private.reassign_personal_folders_on_user_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  folder_row record;
  next_owner uuid;
  next_folder uuid;
begin
  for folder_row in
    select id, workspace_id
    from public.knowledge_folders
    where owner_user_id = old.id
      and kind = 'personal'
      and parent_id is null
  loop
    next_owner := null;
    select member.user_id into next_owner
    from public.workspace_members as member
    where member.workspace_id = folder_row.workspace_id
      and member.user_id <> old.id
      and member.role = 'owner'
    order by member.created_at
    limit 1;

    if next_owner is null then
      select member.user_id into next_owner
      from public.workspace_members as member
      where member.workspace_id = folder_row.workspace_id
        and member.user_id <> old.id
      order by case member.role when 'admin' then 0 else 1 end, member.created_at
      limit 1;
    end if;

    if next_owner is null then
      continue;
    end if;

    insert into public.knowledge_folders (workspace_id, name, owner_user_id, kind)
    values (folder_row.workspace_id, 'Personal', next_owner, 'personal')
    on conflict (workspace_id, owner_user_id) where kind = 'personal' and parent_id is null do nothing;

    select id into next_folder
    from public.knowledge_folders
    where workspace_id = folder_row.workspace_id
      and owner_user_id = next_owner
      and kind = 'personal'
      and parent_id is null;

    update public.knowledge_documents
    set folder_id = next_folder
    where folder_id in (
      select id
      from public.knowledge_folders
      where workspace_id = folder_row.workspace_id
        and owner_user_id = old.id
    );

    delete from public.knowledge_folders
    where workspace_id = folder_row.workspace_id
      and owner_user_id = old.id
      and id <> next_folder;
  end loop;
  return old;
end $$;

drop trigger if exists reassign_personal_folders_on_user_delete on auth.users;
create trigger reassign_personal_folders_on_user_delete
  before delete on auth.users
  for each row execute function private.reassign_personal_folders_on_user_delete();

revoke all on function private.reassign_personal_folders_on_user_delete() from public, anon, authenticated;

notify pgrst, 'reload schema';
