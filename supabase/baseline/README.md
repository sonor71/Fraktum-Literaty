# Supabase schema reconciliation

The shared production project predates this repository and also contains non-Literature schemas. Never run `db reset` against it.

Safe reconciliation procedure:

1. Export production **schema only** with the Supabase CLI using a read-only/operator credential.
2. Compare `supabase migration list --linked` with the committed manifest below.
3. Mark already-applied historical migrations as repaired only after matching their SQL effects; never replay them blindly.
4. Apply the additive Literature migrations in timestamp order with `supabase db push --dry-run`, review the diff, then push.
5. Do not include or alter TCG/game objects in a Literature baseline.

The repository snapshot has no Supabase access token or database password, so a trustworthy live-schema dump cannot be generated here. `MIGRATION_MANIFEST.md` records the known boundary explicitly rather than fabricating production history.

## Independent Literary project and v0.20 rollout

1. Obtain an authorized schema-only inventory of the source project and compare
   it with the manifest. Run `supabase/security_audit.sql` in an authorized
   read-only session. Check the actual column types, constraints, default
   privileges and policies on `lit_works`, `lit_work_versions`, `lit_reviews`,
   `lit_fragments`, `lit_review_annotations` and `storage.objects`. Check what
   reaches users through Realtime, legacy REST grants and definer routines.
2. Create a separately administered Literary Supabase project and a disposable
   staging project. Prepare a Literature-only pre-v0.19 baseline plus the
   ordered migrations in this directory. Keep authentication, site URLs,
   redirect allowlists, SMTP, SMS, storage buckets, backups and API keys specific
   to Literary. Verify both OTP methods and the persisted admin role with
   test accounts before import.
3. Plan an authorized migration of existing Literary data by dependency order.
   Map Auth accounts to stable IDs via a supported Supabase import or verified
   re-enrolment. Reconcile all foreign keys, any cross-application users and
   Storage path prefixes before cutover. Preserve original literary authorship,
   versions, reviews, media and access rights. Do not transfer refresh tokens,
   credentials, game tables or game files.
4. Snapshot the database and Storage and inventory published asset references.
   Rehearse migration `20261129174211_foundation_studio_privacy.sql` on staging.
   Check row and object counts, readers with old and new publications, owners
   with old drafts, users without permission, old signed links, concurrent
   saves, review closure and rollback on an invalid taxonomy. Use the Supabase
   Advisors on that project after applying the migration.
5. Coordinate database migration and frontend cutover. v0.19 directly writes
   legacy work/version/review tables and reads public URLs. v0.20 requires
   RPCs, columns and policies introduced by the migration. Republishing old
   content or rolling back the frontend alone is unsafe. In a failed cutover,
   use maintenance mode and retain the SQL-backed drafts and Storage protection
   until a compatible frontend is restored. Plan a reviewed forward fix or a
   data-preserving coordinated rollback.
6. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` to the Literary
   project. Users sign in via Literary OTP. A same-project legacy session can
   be recovered only when its issuer matches the configured project. Test the
   build against staging and obtain separate approval before any production
   database change.
