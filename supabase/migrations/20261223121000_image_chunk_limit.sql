-- Raise the per-image piece cap so a few-hundred-byte piece can still carry a 15 MB image.
-- 65,536 pieces of 240 bytes is exactly 15 MB. Piece size and checksum checks stay the same.
-- Existing chunk rows are unchanged.

alter table public.image_upload_chunks
  drop constraint if exists image_upload_chunks_chunk_index_check;

alter table public.image_upload_chunks
  add constraint image_upload_chunks_chunk_index_check
  check (chunk_index >= 0 and chunk_index < 65536);
