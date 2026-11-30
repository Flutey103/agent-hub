-- Logo variants on a design system. Bytes stay in the private loop-files bucket.
-- Members can read the rows. The worker writes them. Nothing here is a public object.

alter table public.design_assets
  add column description text not null default '',
  add column use_instructions text not null default '',
  add column usage jsonb not null default '{}'::jsonb,
  add column is_primary boolean not null default false,
  add column sort_order int not null default 0,
  add column width int,
  add column height int;

alter table public.design_assets
  add constraint design_assets_description_len check (char_length(description) <= 280),
  add constraint design_assets_instructions_len check (char_length(use_instructions) <= 2000),
  add constraint design_assets_sort_check check (sort_order >= 0),
  add constraint design_assets_width_check check (width is null or width > 0),
  add constraint design_assets_height_check check (height is null or height > 0);

comment on column public.design_assets.usage is
  'Optional structured use rules: when_to_use, min_size, clear_space, allowed, forbidden, background, treatment.';

create unique index design_assets_one_primary
  on public.design_assets (design_system_id)
  where is_primary and kind = 'logo';

create index design_assets_logo_order_idx
  on public.design_assets (design_system_id, sort_order, created_at);
