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
| 0013_mission_model | `deals.pillar`, `deals.confidential`, `deals.visible_to`, `sales.pillars`, SQL function `deal_visible` |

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

## Mission model (branch feat/mission-model)

- A deal has a `pillar`, a `confidential` flag and a `visible_to` list of users.
- Visibility rule (`public.deal_visible`): admins, the owner and listed users
  always see a deal; everyone else sees it only if it is not confidential and
  inside their pillar scope. A user with no pillars set has no restriction.
- The rule applies to deals, deal notes, the activity feed and global search.
  A hidden deal answers 404, and a note on one is refused with 400, so hidden
  and absent look the same.
- Only an admin or the deal owner can change `confidential` or `visible_to`;
  only admins can set a user's pillars.
- Stage gates: set `stageGates` in the organization configuration, for example
  `{"won": ["amount", "pillar"]}`. A deal cannot enter that stage until those
  fields are filled (HTTP 422).
- Task owners were already users (`tasks.sales_id`), so no change was needed.

Settings > Mission edits the pillar list and the stage gates. Deal cards show a
lock for confidential deals and the pillar; the deal list has a pillar filter;
a Kanban drag blocked by a stage gate shows the server message and the card
snaps back. Company deal counts only include deals the viewer may see.

Deal import reads optional `pillar` and `confidential` columns (a configured
pillar list matches by value or label and drops unknown ones; `confidential`
accepts true/yes/1). Export already includes both fields. Contact merge does
not touch deals, so nothing changed there.

Known gap: deals without a configured pillar list still use free text.

## Mission dashboard (Phase 3)

The dashboard gains a Mission overview card: pipeline by pillar and stage,
deals closing within 30 days or overdue, deals with no update for 30 days, and
overdue tasks (admins see every owner, everyone else only their own). It reads
`GET /api/mission_overview`, which applies the same visibility rule as the deal
list, so confidential deals and their amounts never show to people who cannot
open them. No migration. The card is hidden on the demo data provider.
