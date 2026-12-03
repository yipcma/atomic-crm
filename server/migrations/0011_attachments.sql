-- Who owns each stored file. Until now /storage/attachments/<uuid> was public
-- and the UUID was the only protection; reads now need a session of the owning
-- organization or a short-lived signed link, and both need a row here.
create table if not exists public.attachments (
    name text primary key,
    organization_id bigint not null references public.organizations(id) on delete cascade,
    uploaded_by bigint,
    created_at timestamptz not null default now()
);

create index if not exists attachments_organization_id_idx
    on public.attachments (organization_id);

-- Files uploaded before this table existed: attribute each to the organization
-- whose records reference it. A file nothing references stays unowned and is no
-- longer served. Safe to run twice (ON CONFLICT).
insert into public.attachments (name, organization_id)
select distinct m[1], t.organization_id
from public.contact_notes t,
     regexp_matches(t.attachments::text, '/storage/attachments/([A-Za-z0-9._-]+)', 'g') as m
where t.attachments is not null
on conflict (name) do nothing;

insert into public.attachments (name, organization_id)
select distinct m[1], t.organization_id
from public.deal_notes t,
     regexp_matches(t.attachments::text, '/storage/attachments/([A-Za-z0-9._-]+)', 'g') as m
where t.attachments is not null
on conflict (name) do nothing;

insert into public.attachments (name, organization_id)
select distinct m[1], t.organization_id
from public.contacts t,
     regexp_matches(t.avatar::text, '/storage/attachments/([A-Za-z0-9._-]+)', 'g') as m
where t.avatar is not null
on conflict (name) do nothing;

insert into public.attachments (name, organization_id)
select distinct m[1], t.organization_id
from public.companies t,
     regexp_matches(t.logo::text, '/storage/attachments/([A-Za-z0-9._-]+)', 'g') as m
where t.logo is not null
on conflict (name) do nothing;

insert into public.attachments (name, organization_id)
select distinct m[1], t.organization_id
from public.sales t,
     regexp_matches(t.avatar::text, '/storage/attachments/([A-Za-z0-9._-]+)', 'g') as m
where t.avatar is not null
on conflict (name) do nothing;

insert into public.attachments (name, organization_id)
select distinct m[1], t.id
from public.organizations t,
     regexp_matches(t.config::text, '/storage/attachments/([A-Za-z0-9._-]+)', 'g') as m
where t.config is not null
on conflict (name) do nothing;
