-- Owner 2026-12-16 ("server failed to respond", log-outs): Realtime's change reader was the largest single user of
-- database time since 2026-11-30 (about 20,400 s over 1.7 million polls). Every change to a table in the
-- supabase_realtime publication is decoded whether or not anyone listens. These four tables are published but no
-- screen subscribes to them (no postgres_changes listener in frontend/, app/ or components/), so they come off.
-- No data changes. Rollback: alter publication supabase_realtime add table public.<name>;
begin;

do $$
declare t text;
begin
  foreach t in array array['mst_daily_scores','payment_sheets','payment_sheet_items','payment_tracker_settings'] loop
    if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime drop table public.%I', t);
    end if;
  end loop;
end $$;

commit;
