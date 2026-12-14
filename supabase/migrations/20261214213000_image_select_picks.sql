-- Reviewers pick which image selects progress. Full-size uploads can
-- land after the row is reserved, so image_ready stays false until the
-- file is confirmed. Additive. Does not rewrite existing image bytes
-- or approval status. Existing rows stay ready to view.

alter table public.loop_image_selects
  add column if not exists selected boolean not null default false;

alter table public.loop_image_selects
  add column if not exists image_ready boolean not null default true;

comment on column public.loop_image_selects.selected is
  'True when a reviewer included this image. Only selected images progress to the next step.';

comment on column public.loop_image_selects.image_ready is
  'False while the assistant still has to upload the full image. Ready rows are the ones a reviewer can see.';
