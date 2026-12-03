# Upgrade notes: upstream v2.0 sync and Phase 1 admin layer

Branch: `sync/upstream-v2.0`. Nothing here touches the live deployment until
the branch is merged and deployed.

## Deploy order

1. Take a database backup.
2. Run the migrations (`npm run migrate` in `server/`), 0007 to 0012. All are
   idempotent.
3. Deploy the API and the web app together. Migration 0007 drops
   `deals.category` (replaced by configuration-driven categories), so an old
   web build against the new database will not show deal categories.

## Migrations

| File | Purpose |
|---|---|
| 0007_deal_categories | Moves deal categories into configuration |
| 0008_tag_delete_cleanup | Removes deleted tags from contacts |
| 0009_credential_versions | `users.credential_version`; single-use links, session invalidation |
| 0010_roles | `sales.role` (admin, contributor, viewer), synced with `administrator` |
| 0011_attachments | Ownership table for stored files, backfilled from existing records |
| 0012_audit_log | Append-only change history |

## New and changed environment variables

| Variable | Default | Notes |
|---|---|---|
| ENRICH_AVATARS | false | Was effectively on; now opt-in because it calls Gravatar and favicon services |
| ALLOW_SELF_SIGNUP | true | Set to false in production to stop new organizations being created from the login page |
| ATTACHMENT_URL_TTL_SECONDS | 43200 | Lifetime of signed attachment links |

## Behavior changes

- Attachments are no longer public. Reads need a signed link (embedded in the
  data the API returns) or a session of the owning organization. Files that no
  record references are not served after the backfill.
- A password change, reset or use of an invite link invalidates earlier tokens
  and links (`cv` claim).
- Viewers are read-only everywhere except changing their own password.
- The last active admin cannot be demoted, disabled or deleted.
- Admins get an Activity history page (user menu) backed by `GET /api/audit_log`.
  Entries record actor, action, record and changed field names, never values.

## Deliberate deviations from upstream

- Upstream's Supabase-only pieces (edge functions, RLS, storage policies,
  favicon fetch) are not ported; the Hono API provides the equivalents.
- Secondary emails: the upstream UI is hidden because the API has no column
  for it yet.
- Single-use links use a `credential_version` counter rather than upstream's
  mechanism.

## Not verified here

- The browser (Playwright/vitest browser project) tests could not run in the
  sandbox because Chromium cannot be downloaded. Run CI before merging.
