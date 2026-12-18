-- Keep the old function available while the previous app version is still serving requests.
begin;
create or replace function public.candidate_resume_summary_v2(p_organization_id uuid, p_user_id uuid)
returns jsonb language sql stable security invoker set search_path = '' set timezone = 'UTC' as $$
  with per_device as (
    select device_label,
      count(*) filter (where status = 'ready') as files,
      sum(file_size) filter (where status = 'ready') as bytes,
      min(downloaded_at) filter (where status = 'ready') as oldest,
      max(downloaded_at) filter (where status = 'ready') as newest,
      max(created_at) filter (where status = 'ready') as last_upload,
      count(*) filter (where status = 'ready' and candidate_id is not null) as linked,
      count(*) filter (where status = 'ready' and text_status in ('pending','working','scan','scanning')) as pending,
      count(*) filter (where status = 'ready' and text_status in ('scan','scanning')) as scans,
      count(*) filter (where status = 'ready' and text_status in ('unreadable','failed')) as unreadable,
      count(*) filter (where status = 'ready' and text_status in ('pending','working','scan','scanning','ready')
                       and extract_status in ('pending','working')) as extracting,
      count(*) filter (where status = 'rejected') as rejected,
      count(*) filter (where status = 'other') as other
    from public.candidate_resume_files
    where organization_id = p_organization_id and status in ('ready','rejected','other')
    group by device_label
  )
  select jsonb_build_object(
    'total', coalesce(sum(files), 0), 'totalBytes', coalesce(sum(bytes), 0),
    'oldest', to_char(min(oldest), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'newest', to_char(max(newest), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'linked', coalesce(sum(linked), 0), 'unlinked', coalesce(sum(files - linked), 0),
    'textPending', coalesce(sum(pending), 0), 'scanPending', coalesce(sum(scans), 0),
    'unreadable', coalesce(sum(unreadable), 0), 'extractPending', coalesce(sum(extracting), 0),
    'rejected', coalesce(sum(rejected), 0), 'other', coalesce(sum(other), 0),
    'uploader', (select full_name from public.users where id = p_user_id),
    'devices', coalesce((
      select jsonb_agg(jsonb_build_object(
        'label', device_label, 'count', files, 'bytes', bytes,
        'oldest', to_char(oldest, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'newest', to_char(newest, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'lastUploadedAt', to_char(last_upload, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      ) order by device_label nulls last)
      from (select * from per_device where files > 0 order by device_label nulls last limit 50) displayed
    ), '[]'::jsonb)
  ) from per_device;
$$;
revoke all on function public.candidate_resume_summary_v2(uuid, uuid) from public, anon, authenticated;
grant execute on function public.candidate_resume_summary_v2(uuid, uuid) to service_role;
notify pgrst, 'reload schema';
commit;
