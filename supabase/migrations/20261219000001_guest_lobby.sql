insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('guest-lobby', 'guest-lobby', false, 4194304, array['image/webp'])
on conflict (id) do nothing;

-- Only the server manages lobby images, even where older storage policies are broad.
create policy guest_lobby_private on storage.objects as restrictive for all to public
using (bucket_id <> 'guest-lobby') with check (bucket_id <> 'guest-lobby');
