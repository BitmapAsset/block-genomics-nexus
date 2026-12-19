-- bg-event/1: the post-quantum (ML-DSA-65, FIPS 204) signature next to each event's ed25519 attestation.
--
-- Additive: one new table, no change to any existing table or column. "BlockEvent" is untouched, so every
-- existing query on it (they select all of its columns) works the same before and after this migration.
-- Until it is applied (production-db environment, migrate-production.yml, with the owner's approval):
--   * with BG_EVENT_PQ_SIGNING_KEY unset nothing writes here, and a proof read that finds the table missing
--     simply has no `pqSig` (no event can have one yet);
--   * with BG_EVENT_PQ_SIGNING_KEY set, every emit fails closed: no event is published, each is a counted loss
--     and GET /api/v1/health/events names the missing table. So: apply this BEFORE setting the key.
--
-- The emitter writes the row in the same transaction as its "BlockEvent" row, after both signatures exist.
-- Security posture as 20261023180000_add_block_event: RLS enabled and forced with only the service_role
-- bypass, no grant to anon / authenticated, append-only for every role (UPDATE, DELETE, TRUNCATE refused).

CREATE TABLE "BlockEventPqSig" (
    "eventId" TEXT NOT NULL,
    "alg" TEXT NOT NULL,
    "kid" TEXT NOT NULL,
    "sig" BYTEA NOT NULL,

    CONSTRAINT "BlockEventPqSig_pkey" PRIMARY KEY ("eventId"),
    CONSTRAINT "BlockEventPqSig_alg" CHECK ("alg" = 'ML-DSA-65'),
    CONSTRAINT "BlockEventPqSig_kid" CHECK ("kid" ~ '^bg-pq-[0-9a-f]{16}$'),
    CONSTRAINT "BlockEventPqSig_sig_len" CHECK (octet_length("sig") = 3309)
);

ALTER TABLE "BlockEventPqSig" ADD CONSTRAINT "BlockEventPqSig_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "BlockEvent"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "public"."BlockEventPqSig" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."BlockEventPqSig" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Service role bypass" ON "public"."BlockEventPqSig";

-- Supabase-only roles: guarded so a stock Postgres replay (no service_role / anon role) still applies.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'CREATE POLICY "Service role bypass" ON "public"."BlockEventPqSig" AS PERMISSIVE TO service_role USING (true) WITH CHECK (true)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON "public"."BlockEventPqSig" FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON "public"."BlockEventPqSig" FROM authenticated';
  END IF;
END
$$;

-- Same refusing function as "BlockEvent" (created by 20261023180000_add_block_event).
DROP TRIGGER IF EXISTS "BlockEventPqSig_append_only_row" ON "public"."BlockEventPqSig";
CREATE TRIGGER "BlockEventPqSig_append_only_row"
  BEFORE UPDATE OR DELETE ON "public"."BlockEventPqSig"
  FOR EACH ROW EXECUTE FUNCTION "public"."block_event_append_only"();

DROP TRIGGER IF EXISTS "BlockEventPqSig_append_only_truncate" ON "public"."BlockEventPqSig";
CREATE TRIGGER "BlockEventPqSig_append_only_truncate"
  BEFORE TRUNCATE ON "public"."BlockEventPqSig"
  FOR EACH STATEMENT EXECUTE FUNCTION "public"."block_event_append_only"();
