-- Credential versions make password links single-use and let a password change
-- sign every earlier session out. Tokens carry the version they were issued
-- under (`cv`); a mismatch with this column means the credentials have changed
-- since. Tokens issued before this migration carry no `cv` and count as 0.
alter table public.users
    add column if not exists credential_version integer not null default 0;

alter table public.users
    add column if not exists password_changed_at timestamptz;
