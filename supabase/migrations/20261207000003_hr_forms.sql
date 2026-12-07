begin;

create table public.hr_forms (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id),
    created_by uuid not null references auth.users(id),
    share_token uuid not null unique default gen_random_uuid(),
    title text not null,
    description text not null default '',
    questions jsonb not null check (jsonb_typeof(questions) = 'array'),
    status text not null default 'draft' check (status in ('draft','open','closed')),
    version integer not null default 1,
    response_count integer not null default 0,
    overview jsonb,
    updated_at timestamptz not null default now()
);
create index hr_forms_org_updated on public.hr_forms (organization_id, updated_at desc, id);

create table public.hr_form_responses (
    form_id uuid not null references public.hr_forms(id),
    number integer not null,
    submission_id uuid not null,
    submitted_at timestamptz not null default now(),
    version integer not null,
    questions jsonb not null,
    answers jsonb not null,
    primary key (form_id, number),
    unique (form_id, submission_id)
);
alter table public.hr_forms enable row level security;
alter table public.hr_form_responses enable row level security;
revoke all on public.hr_forms, public.hr_form_responses from public, anon, authenticated;
grant select, insert, update on public.hr_forms to service_role;
grant select, insert on public.hr_form_responses to service_role;

-- The API validates answers against this exact version. Serialize acceptance with edits, closing and retries.
create function public.hr_form_submit(p_token uuid, p_version integer, p_submission uuid, p_answers jsonb)
returns text language plpgsql set search_path = public as $$
declare f public.hr_forms%rowtype;
begin
    select * into f from public.hr_forms where share_token = p_token for update;
    if not found then return 'unavailable'; end if;
    if exists(select 1 from public.hr_form_responses where form_id=f.id and submission_id=p_submission) then
        return 'received';
    end if;
    if f.status <> 'open' then return 'unavailable'; end if;
    if f.version <> p_version then return 'changed'; end if;
    insert into public.hr_form_responses(form_id, number, submission_id, version, questions, answers)
        values (f.id, f.response_count+1, p_submission, f.version, f.questions, p_answers);
    update public.hr_forms set response_count=response_count+1 where id=f.id;
    return 'received';
end $$;

-- Use the question as asked, including its options at submission time, for historical breakdowns.
create function public.hr_form_counts(p_form uuid, p_through integer) returns jsonb
language sql stable set search_path = public as $$
    with items as (
        select q, r.answers->(q->>'id') as answer
        from public.hr_form_responses r cross join lateral jsonb_array_elements(r.questions) q
        where r.form_id=p_form and r.number<=p_through
          and r.answers ? (q->>'id') and q->>'kind' in ('choice','checkbox','dropdown','scale')
    ), counts as (
        select q, value, count(*) as n from items
        cross join lateral jsonb_array_elements_text(
            case when jsonb_typeof(answer)='array' then answer else jsonb_build_array(answer) end
        ) v(value) group by q, value
    ), grouped as (
        select q, jsonb_object_agg(value,n) as counts from counts group by q
    )
    select coalesce(jsonb_agg(jsonb_build_object('question',q,'counts',counts,'answered',
        (select count(*) from items i where i.q=g.q)) order by q->>'label'), '[]'::jsonb) from grouped g
$$;
revoke all on function public.hr_form_submit(uuid,integer,uuid,jsonb), public.hr_form_counts(uuid,integer) from public, anon, authenticated;
grant execute on function public.hr_form_submit(uuid,integer,uuid,jsonb), public.hr_form_counts(uuid,integer) to service_role;

-- Preserve the full 20261201000002 job list when registering the form overview.
alter table public.task_manager_ai_models drop constraint if exists task_manager_ai_models_job_check;
alter table public.task_manager_ai_models add constraint task_manager_ai_models_job_check check (job in (
    'wa_understand', 'wa_reply', 'wa_tidy', 'voice_transcribe', 'voice_cleanup', 'import_image', 'import_text',
    'superuser_chat', 'learning_loop', 'duplicate_check',
    'candidate_parse', 'candidate_rank', 'candidate_fix', 'candidate_suggest', 'candidate_extract', 'brain_turn',
    'assistant_interpret', 'hr_plan', 'hr_answer', 'wiki_answer', 'document_ocr', 'invoice_text', 'ocr_vision',
    'bill_ocr', 'meter_ocr', 'electricity_explain', 'sop_photo', 'sop_layout',
    'ticket_classify', 'admin_chatbot', 'coaching_feedback', 'mailbox_digest', 'satej_fast', 'satej_smart',
    'council_default', 'call_transcribe', 'call_analyse', 'ticket_rules_draft', 'ticket_photo', 'ticket_category_suggest',
    'candidate_assignment_score', 'candidate_screening_questions', 'candidate_dashboard_brief', 'candidate_mail_triage',
    'candidate_mail_profile', 'candidate_assistant_route', 'candidate_assistant_answer', 'abm_assist', 'hr_form_overview'
));
notify pgrst, 'reload schema';
commit;
