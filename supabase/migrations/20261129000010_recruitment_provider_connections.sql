begin;
alter table public.organization_settings add column recruitment_sender_mailbox_id uuid references public.candidate_resume_mail_connections(id);
create table public.recruitment_provider_connections (
 organization_id uuid not null references organizations(id) on delete cascade, provider text not null check(provider in ('google_calendar','zoho_calendar','zoho_sign')),
 refresh_token_enc text not null, client_id text not null, dc text not null default 'com', calendar_id text,
 connected_by uuid references auth.users(id) on delete set null, updated_at timestamptz not null default now(), primary key(organization_id,provider)
);
create table public.recruitment_provider_oauth (
 state text primary key, organization_id uuid not null references organizations(id) on delete cascade, provider text not null,
 created_by uuid not null references auth.users(id) on delete cascade, redirect_uri text not null, client_id text not null, dc text not null,
 expires_at timestamptz not null, consumed_at timestamptz
);
create table public.recruitment_provider_links (
 organization_id uuid not null references organizations(id) on delete cascade, provider text not null, entity_id uuid not null,
 remote_id text, remote_calendar_id text, etag text, document_hash text, status text not null default 'processing', updated_at timestamptz not null default now(),
 primary key(organization_id,provider,entity_id)
);
alter table public.recruitment_provider_connections enable row level security;
alter table public.recruitment_provider_oauth enable row level security;
alter table public.recruitment_provider_links enable row level security;
revoke all on public.recruitment_provider_connections,public.recruitment_provider_oauth,public.recruitment_provider_links from anon,authenticated;
grant select,insert,update,delete on public.recruitment_provider_connections,public.recruitment_provider_oauth,public.recruitment_provider_links to service_role;
notify pgrst,'reload schema';
commit;
