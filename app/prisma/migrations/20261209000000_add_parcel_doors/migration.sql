-- Server-locked parcel doors & append-only signed visitor log (`bg-door/1`).
--
-- Additive: two new tables (`ParcelDoor`, `DoorVisitLog`), touching zero
-- existing tables, so it is safe on the live database and inert until
-- `BG_DOOR_ENABLED=true`.
--
-- Security posture, matching 20261023180000_add_block_event and
-- 20261016120000_anon_least_privilege:
--   * RLS enabled and forced on both tables; only the service_role bypass
--     policy is created (guarded for stock Postgres replay). No public read
--     policy: public door listings go through the API, which never returns
--     `allowList`, `revokedPassIds`, `insidePayload`, or `policyOwnerAddress`.
--   * No grant to anon / authenticated (explicitly revoked, belt and braces).
--   * Append-only `DoorVisitLog`: a trigger refuses UPDATE, DELETE and
--     TRUNCATE for every role, including the table owner.

CREATE TABLE "ParcelDoor" (
    "id" TEXT NOT NULL,
    "blockHeight" INTEGER NOT NULL,
    "parcelTxIndex" INTEGER NOT NULL,
    "label" TEXT NOT NULL DEFAULT 'Door',
    "policyOwnerAddress" TEXT NOT NULL,
    "allowList" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "revokedPassIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "insidePayload" TEXT,
    "posX" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "posY" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "posZ" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "rotY" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "widthM" DOUBLE PRECISION NOT NULL DEFAULT 1.2,
    "heightM" DOUBLE PRECISION NOT NULL DEFAULT 2.2,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ParcelDoor_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ParcelDoor_blockHeight_nonneg" CHECK ("blockHeight" >= 0),
    CONSTRAINT "ParcelDoor_parcelTxIndex_nonneg" CHECK ("parcelTxIndex" >= 0),
    CONSTRAINT "ParcelDoor_dimensions_positive" CHECK ("widthM" > 0 AND "heightM" > 0)
);

CREATE TABLE "DoorVisitLog" (
    "id" TEXT NOT NULL,
    "doorId" TEXT NOT NULL,
    "blockHeight" INTEGER NOT NULL,
    "parcelTxIndex" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL,
    "visitorAddress" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "authMethod" TEXT NOT NULL,
    "passId" TEXT,
    "passOwnerAddress" TEXT,
    "passSignature" TEXT,
    "knockMessage" TEXT NOT NULL,
    "visitorSignature" TEXT NOT NULL,
    "prevHash" TEXT NOT NULL,
    "entryHash" TEXT NOT NULL,
    "serverSig" TEXT,
    "serverKid" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DoorVisitLog_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DoorVisitLog_seq_positive" CHECK ("seq" >= 1),
    CONSTRAINT "DoorVisitLog_decision_valid" CHECK ("decision" IN ('allow', 'deny')),
    CONSTRAINT "DoorVisitLog_authMethod_valid" CHECK ("authMethod" IN ('owner', 'allowlist', 'owner_pass', 'denied'))
);

CREATE INDEX "ParcelDoor_blockHeight_idx" ON "ParcelDoor"("blockHeight");
CREATE INDEX "ParcelDoor_blockHeight_parcelTxIndex_idx" ON "ParcelDoor"("blockHeight", "parcelTxIndex");

CREATE UNIQUE INDEX "DoorVisitLog_entryHash_key" ON "DoorVisitLog"("entryHash");
CREATE UNIQUE INDEX "DoorVisitLog_doorId_seq_key" ON "DoorVisitLog"("doorId", "seq");
CREATE INDEX "DoorVisitLog_doorId_occurredAt_idx" ON "DoorVisitLog"("doorId", "occurredAt");

ALTER TABLE "DoorVisitLog"
    ADD CONSTRAINT "DoorVisitLog_doorId_fkey"
    FOREIGN KEY ("doorId") REFERENCES "ParcelDoor"("id")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "public"."ParcelDoor" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."ParcelDoor" FORCE ROW LEVEL SECURITY;

ALTER TABLE "public"."DoorVisitLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."DoorVisitLog" FORCE ROW LEVEL SECURITY;

-- Supabase-only roles: guarded so a stock Postgres replay (no service_role/anon role) still applies.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'DROP POLICY IF EXISTS "Service role bypass" ON "public"."ParcelDoor"';
    EXECUTE 'CREATE POLICY "Service role bypass" ON "public"."ParcelDoor" AS PERMISSIVE TO service_role USING (true) WITH CHECK (true)';
    EXECUTE 'DROP POLICY IF EXISTS "Service role bypass" ON "public"."DoorVisitLog"';
    EXECUTE 'CREATE POLICY "Service role bypass" ON "public"."DoorVisitLog" AS PERMISSIVE TO service_role USING (true) WITH CHECK (true)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON "public"."ParcelDoor" FROM anon';
    EXECUTE 'REVOKE ALL ON "public"."DoorVisitLog" FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON "public"."ParcelDoor" FROM authenticated';
    EXECUTE 'REVOKE ALL ON "public"."DoorVisitLog" FROM authenticated';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION "public"."door_visit_log_append_only"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'DoorVisitLog is append-only (% refused)', TG_OP;
END
$$;

DROP TRIGGER IF EXISTS "DoorVisitLog_append_only_row" ON "public"."DoorVisitLog";
CREATE TRIGGER "DoorVisitLog_append_only_row"
  BEFORE UPDATE OR DELETE ON "public"."DoorVisitLog"
  FOR EACH ROW EXECUTE FUNCTION "public"."door_visit_log_append_only"();

DROP TRIGGER IF EXISTS "DoorVisitLog_append_only_truncate" ON "public"."DoorVisitLog";
CREATE TRIGGER "DoorVisitLog_append_only_truncate"
  BEFORE TRUNCATE ON "public"."DoorVisitLog"
  FOR EACH STATEMENT EXECUTE FUNCTION "public"."door_visit_log_append_only"();
