-- A finished loop leaves one inbox task for the owner. The facts and step approvals stay as they are.

alter table public.tasks drop constraint if exists tasks_system_kind_check;
alter table public.tasks add constraint tasks_system_kind_check
  check (system_kind is null or system_kind in (
    'system_capability_sync',
    'system_health_check',
    'design_system_share',
    'loop_delivery'
  ));

comment on column public.tasks.system_kind is
  'A task the hub created. loop_delivery is the note left when a loop run finishes.';
