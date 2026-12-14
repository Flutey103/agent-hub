-- Design systems stay in their own area. They are not knowledge documents
-- and they cannot sit in a shared or Personal folder.
-- Existing documents are not deleted. A document that was filed in a
-- design-system folder is moved back to the top of the library.

do $$
declare
  constraint_name text;
begin
  for constraint_name in
    select con.conname
    from pg_constraint as con
    where con.conrelid = 'public.knowledge_folders'::regclass
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) like '%kind%'
  loop
    execute format('alter table public.knowledge_folders drop constraint %I', constraint_name);
  end loop;
end $$;

alter table public.knowledge_folders
  add constraint knowledge_folders_kind_check check (kind in ('shared', 'personal', 'design'));

create unique index if not exists knowledge_folders_one_design_idx
  on public.knowledge_folders (workspace_id)
  where kind = 'design';

insert into public.knowledge_folders (workspace_id, name, kind)
select workspace.id, 'Design systems', 'design'
from public.workspaces as workspace
on conflict (workspace_id) where kind = 'design' do nothing;

create or replace function private.ensure_workspace_design_folder()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.knowledge_folders (workspace_id, name, kind)
  values (new.id, 'Design systems', 'design')
  on conflict (workspace_id) where kind = 'design' do nothing;
  return new;
end $$;

drop trigger if exists ensure_workspace_design_folder on public.workspaces;
create trigger ensure_workspace_design_folder
  after insert on public.workspaces
  for each row execute function private.ensure_workspace_design_folder();

revoke all on function private.ensure_workspace_design_folder() from public, anon, authenticated;

update public.knowledge_documents as document
set folder_id = null
where document.folder_id in (
  select folder.id from public.knowledge_folders as folder where folder.kind = 'design'
);

alter table public.loops
  add column if not exists design_system_id uuid references public.design_systems (id) on delete set null;

create index if not exists loops_design_system_idx on public.loops (design_system_id);

comment on column public.loops.design_system_id is
  'Optional design system for this loop. Null means steps use the workspace default. The system stays in Design systems, not in a document folder.';

create or replace function private.reject_document_in_design_folder()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.folder_id is not null and exists (
    select 1 from public.knowledge_folders as folder
    where folder.id = new.folder_id and folder.kind = 'design'
  ) then
    raise exception 'Design systems are not a place for documents';
  end if;
  return new;
end $$;

drop trigger if exists reject_document_in_design_folder on public.knowledge_documents;
create trigger reject_document_in_design_folder
  before insert or update of folder_id on public.knowledge_documents
  for each row execute function private.reject_document_in_design_folder();

create or replace function private.keep_design_folder_separate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.kind = 'design' and (new.owner_user_id is not null or new.parent_id is not null) then
    raise exception 'The Design systems area stays at the top and is not personal';
  end if;
  if new.parent_id is not null and exists (
    select 1 from public.knowledge_folders as parent
    where parent.id = new.parent_id and parent.kind = 'design'
  ) then
    raise exception 'Folders cannot sit inside Design systems';
  end if;
  return new;
end $$;

drop trigger if exists keep_design_folder_separate on public.knowledge_folders;
create trigger keep_design_folder_separate
  before insert or update on public.knowledge_folders
  for each row execute function private.keep_design_folder_separate();

revoke all on function private.reject_document_in_design_folder() from public, anon, authenticated;
revoke all on function private.keep_design_folder_separate() from public, anon, authenticated;

notify pgrst, 'reload schema';
