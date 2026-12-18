-- Owner 2026-12-16 ("server failed to respond", log-outs): candidate_contact_keys was read in full 247,327 times
-- since 2026-11-30 (~2.1 billion rows). The contact-key branch of candidate_identity_matches joined a function result
-- the planner could not size, so it hashed the whole table instead of using the primary key (organization_id, kind,
-- value). recruitment_ingest_mail called it for every email in every sync batch, including emails already saved.
--
--   1. candidate_identity_matches: same result, but each incoming email / phone is looked up on its own through the
--      primary key and the candidates email / phone indexes.
--   2. recruitment_ingest_mail: an email already saved only gets its folder / thread refreshed, as before, and no
--      longer runs the identity lookup; only new emails are matched to a candidate.
-- No data changes. Rollback: re-run the two function definitions from 20261129000012_candidate_identity.sql and
-- 20261129000014_recruitment_inbox.sql.
begin;

create or replace function public.candidate_identity_matches(p_org uuid,p_profile jsonb) returns setof uuid
language sql stable set search_path=public as $$
  with incoming as materialized (select * from candidate_identity_keys(p_profile)), owners as (
    select key_owner.candidate_id as id from incoming i cross join lateral (
      select k.candidate_id from candidate_contact_keys k
      where k.organization_id=p_org and k.kind=i.kind and k.value=i.value limit 1
    ) key_owner
    union select by_contact.id from incoming i cross join lateral (
      select c.id from candidates c where i.kind='email' and c.organization_id=p_org and c.email_key=i.value
      union all
      select c.id from candidates c where i.kind='phone' and c.organization_id=p_org and c.phone_key=i.value
    ) by_contact
    union select c.id from candidate_identity_reviews r join incoming i on r.source_ref=i.kind||':'||md5(i.value)
      join candidates c on c.organization_id=r.organization_id and c.id=any(r.candidate_ids)
      where r.organization_id=p_org and r.source='existing' and r.status='open' and exists(
        select 1 from candidate_identity_keys(to_jsonb(c)) own join incoming x using(kind,value))
  ) select distinct c.id from candidates c join owners o on o.id=c.id where c.organization_id=p_org and c.merged_into is null
$$;

create or replace function public.recruitment_ingest_mail(p_org uuid,p_connection uuid,p_items jsonb) returns integer
language plpgsql set search_path=public as $$ declare item jsonb; matches uuid[]; inserted integer; total integer:=0; begin
  if not exists(select 1 from candidate_resume_mail_connections where organization_id=p_org and id=p_connection and active) then raise exception 'Mailbox is unavailable'; end if;
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)>100 then raise exception 'Invalid mail batch'; end if;
  for item in select * from jsonb_array_elements(p_items) loop
    -- Already saved: refresh folder / thread only (unchanged behaviour), without the identity lookup.
    if exists(select 1 from recruitment_mail_messages where connection_id=p_connection and message_id=item->>'message_id') then
      update recruitment_mail_messages set folder_id=item->>'folder_id',thread_id=coalesce(thread_id,nullif(item->>'thread_id',''))
        where organization_id=p_org and connection_id=p_connection and message_id=item->>'message_id'
          and (folder_id is distinct from item->>'folder_id' or (thread_id is null and nullif(item->>'thread_id','') is not null));
      continue;
    end if;
    select array_agg(id) into matches from candidate_identity_matches(p_org,jsonb_build_object('email',item->>'sender')) id;
    insert into recruitment_mail_messages(organization_id,connection_id,candidate_id,message_id,thread_id,folder_id,direction,status,sender,recipient,subject,body,received_at)
      values(p_org,p_connection,case when cardinality(matches)=1 then matches[1] end,item->>'message_id',nullif(item->>'thread_id',''),item->>'folder_id','incoming','received',item->>'sender',item->>'recipient',item->>'subject',item->>'body',(item->>'received_at')::timestamptz)
      on conflict(connection_id,message_id) do nothing;
    get diagnostics inserted=row_count;total:=total+inserted;
  end loop;
  return total;
end $$;

revoke all on function public.recruitment_ingest_mail(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.recruitment_ingest_mail(uuid,uuid,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
