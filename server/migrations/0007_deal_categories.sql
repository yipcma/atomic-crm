-- Deals can carry several categories (upstream v2.0). The single-valued
-- `category` column is folded into the new `categories` array, then dropped.
-- Safe to run twice: the backfill only runs while `category` still exists.
alter table public.deals add column if not exists categories text[];

do $$
begin
    if exists (
        select 1
        from information_schema.columns
        where table_schema = 'public'
          and table_name = 'deals'
          and column_name = 'category'
    ) then
        update public.deals
        set categories = array[category]
        where category is not null
          and categories is null;

        alter table public.deals drop column category;
    end if;
end
$$;
