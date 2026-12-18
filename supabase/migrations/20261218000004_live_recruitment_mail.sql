-- Apply before deploying the live mailbox. Existing history and old columns stay intact.
begin;
alter table public.candidate_resume_mail_items alter column mailbox drop not null;

-- Only recruitment traffic updates a work thread. A browser lookup must never start AI.
drop trigger if exists recruitment_track_mail on public.recruitment_mail_messages;
create trigger recruitment_track_mail after insert or update of status,thread_id
on public.recruitment_mail_messages for each row
when (coalesce(current_setting('recruitment.track_mail',true),'') <> 'off'
  and (new.direction='incoming' or new.candidate_id is not null or new.reply_to_id is not null))
execute function public.recruitment_track_mail();

create or replace function public.recruitment_mail_task(p_org uuid,p_id uuid)
returns void language plpgsql set search_path=public as $$
begin
  insert into recruitment_mail_tasks(organization_id,connection_id,thread_key,latest_message_id,last_message_at,state,unread,ai_status)
    select organization_id,connection_id,coalesce(thread_id,message_id,id::text),id,received_at,
      case when direction='incoming' then 'open' else 'waiting' end,false,'done'
    from recruitment_mail_messages where organization_id=p_org and id=p_id and status in ('received','sent') and sender<>''
    on conflict(organization_id,connection_id,thread_key) do nothing;
end $$;

create or replace function public.recruitment_ingest_mail(p_org uuid,p_connection uuid,p_items jsonb) returns integer
language plpgsql set search_path=public as $$
declare item jsonb; matches uuid[]; inserted integer; total integer:=0; dir text; who text;
  is_ref boolean; signal text; tracked boolean; mid uuid; previous text:=current_setting('recruitment.track_mail',true);
begin
  if not exists(select 1 from candidate_resume_mail_connections where organization_id=p_org and id=p_connection and active) then raise exception 'Mailbox is unavailable'; end if;
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)>100 then raise exception 'Invalid mail batch'; end if;
  for item in select * from jsonb_array_elements(p_items) loop
    dir:=case when item->>'direction'='outgoing' then 'outgoing' else 'incoming' end;
    is_ref:=coalesce((item->>'reference')::boolean,false);
    signal:=coalesce(item->>'signal','review');
    who:=case when dir='incoming' then item->>'sender' else split_part(item->>'recipient',',',1) end;
    if nullif(item->>'message_id','') is null then raise exception 'Missing Zoho id'; end if;
    select id into mid from recruitment_mail_messages where organization_id=p_org and connection_id=p_connection and message_id=item->>'message_id';
    if mid is not null then
      update recruitment_mail_messages set folder_id=item->>'folder_id'
        where id=mid and sender<>'' and folder_id is distinct from item->>'folder_id' and item->>'folder_id' is not null;
      if is_ref or signal='skip' then continue; end if;
    end if;
    select array_agg(id) into matches from candidate_identity_matches(p_org,jsonb_build_object('email',trim(who))) id;
    tracked:=not is_ref and signal<>'skip' and (coalesce(cardinality(matches),0)=1 or signal in ('application','review')
      or exists(select 1 from recruitment_mail_tasks t where t.organization_id=p_org and t.connection_id=p_connection
        and t.thread_key=item->>'thread_id' and (t.owner_id is not null or t.starred or t.priority_override is not null)));
    if not is_ref and not tracked then continue; end if;
    perform set_config('recruitment.track_mail',case when tracked then 'on' else 'off' end,true);
    insert into recruitment_mail_messages(organization_id,connection_id,candidate_id,message_id,thread_id,folder_id,direction,status,sender,recipient,subject,received_at,to_list,cc_list)
    values(p_org,p_connection,case when cardinality(matches)=1 then matches[1] end,item->>'message_id',nullif(item->>'thread_id',''),item->>'folder_id',dir,
      case when dir='incoming' then 'received' else 'sent' end,item->>'sender',item->>'recipient',item->>'subject',(item->>'received_at')::timestamptz,
      array(select jsonb_array_elements_text(item->'to_list')),array(select jsonb_array_elements_text(item->'cc_list')))
    on conflict(connection_id,message_id) do nothing;
    get diagnostics inserted=row_count;
    total:=total+inserted;
    -- If opened before the scanner reached it, promote the reference exactly once.
    if inserted=0 and tracked and dir='incoming' then
      update recruitment_mail_messages m set status=m.status
      where m.organization_id=p_org and m.connection_id=p_connection and m.message_id=item->>'message_id'
        and m.sender<>'' and m.status='received'
        and not exists(select 1 from recruitment_mail_tasks t where t.organization_id=p_org and t.connection_id=p_connection
          and t.thread_key=coalesce(m.thread_id,m.message_id));
    end if;
  end loop;
  perform set_config('recruitment.track_mail',coalesce(previous,''),true);
  return total;
end $$;
revoke all on function public.recruitment_mail_task(uuid,uuid),public.recruitment_ingest_mail(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.recruitment_mail_task(uuid,uuid),public.recruitment_ingest_mail(uuid,uuid,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
