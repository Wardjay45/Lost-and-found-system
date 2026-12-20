# Incremental Smart Matching and handover

## Rollout

1. Apply [the incremental matching migration](../supabase/migrations/20261220073346_incremental_matching.sql) once after the base schema, cancellation and notification migrations. Test on a staging copy first. The migration hashes existing image fields and queues preparation, which can take a table lock. Schedule a quiet period for a large database.
2. Deploy the server and web changes together after the migration. Keep the existing AI service and Supabase server credentials. No new browser secrets or mobile app release are required.
3. Verify a test upload, a pending handover, and a repeated Smart Matching query with synthetic reports. The approval RPC checks the administrator, transitions a pending report once and inserts the audit entry in the same transaction.
4. If rollback is needed, restore the previous web and server versions together. Leave the additive schema in place until all workers using it have stopped.

## How it works

- A report write sets `embedding_due`. The API immediately starts preparation in the background. Each worker leases one row for five minutes. An edit resets the lease, so a previous worker cannot save stale results. Failed work becomes eligible again after one minute. A missing photo requires no image work.
- The Node server checks up to five due rows per table every 30 seconds after the previous cycle completes. Vercel makes an opportunistic retry pass on authenticated dashboard stats visits, at most once per minute per warm instance. Without visits, retries on Vercel wait. For continuous processing keep a Node worker running.
- Mobile search retains the existing E5 and CLIP columns. Smart Matching uses its own photo preprocessing. Its CLIP features are prepared on upload, other comparison models on first use. Existing reports with photos need a one-time preparation pass. Text-only edits preserve photo features. Use a new storage path for each replacement photo. Replacing bytes in place at an unchanged URL is invisible to the database.
- Approval never waits for AI. The next Smart Matching request uses the active reports (existing limit of 500 per side), compares missing pairs and saves scores. It does not confirm a match or release a report. Combined ranking still weights image at 70% and text at 30% before choosing the top five per lost report.
- Service-only tables store model/version/content keys, numeric vectors, sparse score maps and a current ranking per model. The ranking stores IDs and scores, and uses current report metadata when read. A repeat with unchanged inputs bypasses inference and pair scoring. The noncompact comparison endpoint retains its existing read-only behavior.
- Bump `MODEL_VERSION` in `server/services/reportModelMatching.js` before replacing model weights or preprocessing. Existing persisted keys then become unreachable. The original mobile models have separate embedding columns and require their existing re-embedding process if those models change.
- Cache entries can outlive deleted or edited reports. Review storage growth and retention. Clearing the two cache tables together during a maintenance window forces recomputation on demand. Neither table is a source of verified claims or activity history.

## Read-only checks

```sql
select 'lost' as kind, count(*) filter (where embedding_due <= now()) as due
from public.lost_items
union all
select 'found', count(*) filter (where embedding_due <= now()) from public.found_items;

select split_part(feature_key, ':', 1) as model, count(*)
from public.report_embeddings group by 1;
select count(*) as cached_rows from public.similarity_results;
```

Run `npm test` in server and web. The server suite uses isolated PostgreSQL fixtures and mocked inference.
