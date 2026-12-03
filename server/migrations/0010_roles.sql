-- Roles: admin (everything), contributor (create, edit and delete CRM content,
-- no users, settings or audit log) and viewer (read-only). `administrator`
-- stays, kept in step with `role` by the trigger below, so the existing UI and
-- any client still writing the boolean keep working.
alter table public.sales add column if not exists role text;

update public.sales
set role = case when administrator then 'admin' else 'contributor' end
where role is null;

alter table public.sales alter column role set default 'contributor';
alter table public.sales alter column role set not null;

do $$
begin
    if not exists (
        select 1 from pg_constraint where conname = 'sales_role_check'
    ) then
        alter table public.sales
            add constraint sales_role_check
            check (role in ('admin', 'contributor', 'viewer'));
    end if;
end
$$;

create or replace function public.sync_sales_role()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
    if tg_op = 'INSERT' then
        -- A row inserted with only the legacy flag still means "admin".
        if new.role = 'contributor' and new.administrator then
            new.role := 'admin';
        end if;
        new.administrator := (new.role = 'admin');
    elsif new.role is distinct from old.role then
        new.administrator := (new.role = 'admin');
    elsif new.administrator is distinct from old.administrator then
        new.role := case
            when new.administrator then 'admin'
            when old.role = 'admin' then 'contributor'
            else old.role
        end;
    end if;
    return new;
end;
$$;

drop trigger if exists sales_sync_role on public.sales;
create trigger sales_sync_role
    before insert or update on public.sales
    for each row execute function public.sync_sales_role();
