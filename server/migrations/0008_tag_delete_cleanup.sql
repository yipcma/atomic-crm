-- Deleting a tag removes it from every contact of the SAME organization.
-- Contacts keep their tag ids in an array, so there is no foreign key to
-- cascade; without this a deleted tag id would linger and resolve to nothing.
create or replace function public.handle_tag_deleted()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
    update public.contacts
    set tags = array_remove(tags, old.id)
    where organization_id = old.organization_id
      and tags @> array[old.id];
    return old;
end;
$$;

drop trigger if exists on_tag_deleted on public.tags;
create trigger on_tag_deleted
    after delete on public.tags
    for each row execute function public.handle_tag_deleted();
