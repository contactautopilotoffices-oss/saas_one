-- A muted message consumes its scheduled turn so the next independently enabled reminder can run.
create or replace function public.mh2_finish_document_mail(p_case uuid,p_claim uuid,p_outcome text) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare finished boolean := p_outcome in ('sent','skipped');
begin
  update mh2_document_mail set claim=null,
    sent_count=case when p_outcome='blocked' or (finished and item_id is not null) then 3
      when finished then sent_count+1 else sent_count end,
    due_at=now()+case when finished then interval '24 hours' else interval '30 minutes' end
    where case_id=p_case and claim=p_claim;
end $$;
