-- Mission model: a pillar and a confidentiality flag on deals, and an optional
-- pillar scope on users (a Challenge Lead sees only their own pillars).
alter table public.deals add column if not exists pillar text;
alter table public.deals add column if not exists confidential boolean not null default false;
alter table public.deals add column if not exists visible_to bigint[] not null default '{}';
alter table public.sales add column if not exists pillars text[] not null default '{}';

create index if not exists deals_pillar_idx on public.deals (organization_id, pillar);

-- Single source of truth for who may see a deal. Admins see everything; the
-- owner and anyone listed in visible_to always see it; everyone else sees it
-- only when it is not confidential and falls inside their pillar scope (an
-- empty scope means no restriction).
create or replace function public.deal_visible(
    deal_pillar text,
    deal_confidential boolean,
    deal_owner bigint,
    deal_visible_to bigint[],
    viewer_id bigint,
    viewer_is_admin boolean,
    viewer_pillars text[]
) returns boolean
    language sql immutable
as $$
    select viewer_is_admin
        or deal_owner = viewer_id
        or viewer_id = any (coalesce(deal_visible_to, '{}'))
        or (
            not deal_confidential
            and (
                coalesce(cardinality(viewer_pillars), 0) = 0
                or deal_pillar = any (viewer_pillars)
            )
        )
$$;
