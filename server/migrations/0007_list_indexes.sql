-- Composite indexes matching how the app actually lists records.
--
-- Every tenant table already has a single-column (organization_id) index from
-- 0003. That finds the tenant's rows but leaves Postgres sorting the whole
-- tenant partition for every page, because each list query is
--   where organization_id = $1 [and ...] order by <col> limit n offset m
-- Leading with organization_id and continuing with the column the list sorts
-- by lets the index satisfy the ordering too.
--
-- The sort columns below are the defaults the UI issues, not guesses:
-- contacts by last_seen desc (ContactList), companies by name (CompanyList),
-- deals by index within stage (the board), notes by date desc, tasks by
-- due_date.
--
-- No CONCURRENTLY: migrate.ts wraps each file in a single transaction, and
-- CREATE INDEX CONCURRENTLY cannot run inside one. At current data volumes the
-- blocking build is instantaneous; revisit if a tenant ever grows large enough
-- for the lock to matter.

create index if not exists contacts_org_last_seen_idx
    on public.contacts (organization_id, last_seen desc);

create index if not exists contacts_org_name_idx
    on public.contacts (organization_id, last_name, first_name);

create index if not exists companies_org_name_idx
    on public.companies (organization_id, name);

-- The board reads one stage at a time and orders by index, always excluding
-- archived deals -- so the partial index is both smaller and a closer match.
create index if not exists deals_org_stage_index_idx
    on public.deals (organization_id, stage, index)
    where archived_at is null;

-- The archived list is the complement of the board's filter.
create index if not exists deals_org_archived_idx
    on public.deals (organization_id, archived_at desc)
    where archived_at is not null;

create index if not exists contact_notes_org_date_idx
    on public.contact_notes (organization_id, date desc);

create index if not exists deal_notes_org_date_idx
    on public.deal_notes (organization_id, date desc);

-- Task lists show outstanding work, so the partial index skips completed rows.
create index if not exists tasks_org_due_date_idx
    on public.tasks (organization_id, due_date)
    where done_date is null;
