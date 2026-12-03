-- Append-only record of who changed what. No foreign keys on purpose: entries
-- must outlive the users and organizations they describe.
create table if not exists public.audit_log (
    id bigint generated always as identity primary key,
    organization_id bigint not null,
    actor_sale_id bigint,
    action text not null,
    resource text,
    record_id text,
    detail jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create index if not exists audit_log_org_created_idx
    on public.audit_log (organization_id, created_at desc, id desc);

create or replace function public.audit_log_is_append_only() returns trigger
    language plpgsql as $$
begin
    raise exception 'audit_log is append-only';
end;
$$;

drop trigger if exists audit_log_no_change on public.audit_log;
create trigger audit_log_no_change
    before update or delete on public.audit_log
    for each row execute function public.audit_log_is_append_only();
