-- PostgreSQL schema for the append-only evidence ledger.
-- Hash chaining, entity assertions, relationship assertions, and merge decisions.
-- Application code computes hashes; triggers refuse UPDATE and DELETE.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE ledger_entries (
    id              BIGSERIAL PRIMARY KEY,
    entry_id        UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    recorded_at     TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    entry_type      TEXT NOT NULL,
    source_id       TEXT NOT NULL,
    source_url      TEXT,
    retrieved_at    TIMESTAMPTZ,
    actor           TEXT NOT NULL,
    payload         JSONB NOT NULL,
    payload_sha256  CHAR(64) NOT NULL,
    prev_hash       CHAR(64) NOT NULL,
    entry_hash      CHAR(64) NOT NULL UNIQUE,
    CONSTRAINT ledger_entry_type_chk CHECK (entry_type IN (
        'evidence',
        'entity_assertion',
        'relationship_assertion',
        'merge_proposal',
        'merge_decision',
        'review_decision',
        'ach_judgment'
    )),
    CONSTRAINT ledger_payload_sha_chk CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ledger_prev_hash_chk CHECK (prev_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT ledger_entry_hash_chk CHECK (entry_hash ~ '^[0-9a-f]{64}$')
);

CREATE INDEX ledger_entries_type_idx ON ledger_entries (entry_type);
CREATE INDEX ledger_entries_recorded_idx ON ledger_entries (recorded_at);
CREATE INDEX ledger_entries_source_idx ON ledger_entries (source_id);

COMMENT ON TABLE ledger_entries IS
    'Append-only hash chain. prev_hash of the first row is 64 zero hex digits. '
    'entry_hash is SHA-256 over prev_hash, a newline, and the canonical JSON of the entry fields.';

CREATE TABLE entity_assertions (
    id                  BIGSERIAL PRIMARY KEY,
    assertion_id        UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    ledger_entry_id     BIGINT NOT NULL UNIQUE REFERENCES ledger_entries (id),
    entity_key          TEXT NOT NULL,
    entity_type         TEXT NOT NULL,
    display_name        TEXT NOT NULL,
    identifiers         JSONB NOT NULL DEFAULT '{}'::jsonb,
    attributes          JSONB NOT NULL DEFAULT '{}'::jsonb,
    evidence_entry_ids  BIGINT[] NOT NULL,
    asserted_at         TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT entity_type_chk CHECK (entity_type IN ('company', 'person', 'organization')),
    CONSTRAINT entity_evidence_nonempty CHECK (cardinality(evidence_entry_ids) >= 1)
);

CREATE INDEX entity_assertions_key_idx ON entity_assertions (entity_key);

CREATE TABLE relationship_assertions (
    id                  BIGSERIAL PRIMARY KEY,
    assertion_id        UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    ledger_entry_id     BIGINT NOT NULL UNIQUE REFERENCES ledger_entries (id),
    relationship_type   TEXT NOT NULL,
    subject_entity_key  TEXT NOT NULL,
    object_entity_key   TEXT NOT NULL,
    attributes          JSONB NOT NULL DEFAULT '{}'::jsonb,
    evidence_entry_ids  BIGINT[] NOT NULL,
    asserted_at         TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT relationship_evidence_nonempty CHECK (cardinality(evidence_entry_ids) >= 1),
    CONSTRAINT relationship_distinct_ends CHECK (subject_entity_key <> object_entity_key)
);

CREATE INDEX relationship_assertions_subject_idx ON relationship_assertions (subject_entity_key);
CREATE INDEX relationship_assertions_object_idx ON relationship_assertions (object_entity_key);

CREATE TABLE merge_decisions (
    id                      BIGSERIAL PRIMARY KEY,
    decision_id             UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    ledger_entry_id         BIGINT NOT NULL UNIQUE REFERENCES ledger_entries (id),
    left_entity_key         TEXT NOT NULL,
    right_entity_key        TEXT NOT NULL,
    decision                TEXT NOT NULL,
    surviving_entity_key    TEXT,
    rationale               TEXT NOT NULL,
    evidence_entry_ids      BIGINT[] NOT NULL,
    decided_at              TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    decided_by              TEXT NOT NULL,
    CONSTRAINT merge_decision_chk CHECK (decision IN ('accept', 'reject', 'defer')),
    CONSTRAINT merge_distinct_chk CHECK (left_entity_key <> right_entity_key),
    CONSTRAINT merge_survivor_chk CHECK (
        (decision = 'accept' AND surviving_entity_key IS NOT NULL)
        OR (decision <> 'accept' AND surviving_entity_key IS NULL)
    ),
    CONSTRAINT merge_evidence_nonempty CHECK (cardinality(evidence_entry_ids) >= 1)
);

CREATE INDEX merge_decisions_pair_idx ON merge_decisions (left_entity_key, right_entity_key);

-- Review decisions cover entity and relationship assertions.
-- Merge outcomes are recorded in merge_decisions.
CREATE TABLE review_decisions (
    id                  BIGSERIAL PRIMARY KEY,
    decision_id         UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    ledger_entry_id     BIGINT NOT NULL UNIQUE REFERENCES ledger_entries (id),
    target_kind         TEXT NOT NULL,
    target_assertion_id UUID NOT NULL,
    decision            TEXT NOT NULL,
    rationale           TEXT NOT NULL,
    decided_at          TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    decided_by          TEXT NOT NULL,
    CONSTRAINT review_target_chk CHECK (target_kind IN ('entity_assertion', 'relationship_assertion')),
    CONSTRAINT review_decision_chk CHECK (decision IN ('accept', 'reject', 'defer'))
);

CREATE INDEX review_decisions_target_idx ON review_decisions (target_kind, target_assertion_id);

CREATE OR REPLACE FUNCTION forbid_ledger_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
        USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

CREATE TRIGGER ledger_entries_append_only
    BEFORE UPDATE OR DELETE ON ledger_entries
    FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

CREATE TRIGGER entity_assertions_append_only
    BEFORE UPDATE OR DELETE ON entity_assertions
    FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

CREATE TRIGGER relationship_assertions_append_only
    BEFORE UPDATE OR DELETE ON relationship_assertions
    FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

CREATE TRIGGER merge_decisions_append_only
    BEFORE UPDATE OR DELETE ON merge_decisions
    FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

CREATE TRIGGER review_decisions_append_only
    BEFORE UPDATE OR DELETE ON review_decisions
    FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();

-- Current review state is derived. A later decision supersedes an earlier one.
CREATE VIEW entity_assertion_status AS
SELECT
    ea.*,
    COALESCE(latest.decision, 'pending') AS review_status,
    latest.decided_at AS reviewed_at,
    latest.rationale AS review_rationale
FROM entity_assertions ea
LEFT JOIN LATERAL (
    SELECT rd.decision, rd.decided_at, rd.rationale
    FROM review_decisions rd
    WHERE rd.target_kind = 'entity_assertion'
      AND rd.target_assertion_id = ea.assertion_id
    ORDER BY rd.decided_at DESC, rd.id DESC
    LIMIT 1
) latest ON TRUE;

CREATE VIEW relationship_assertion_status AS
SELECT
    ra.*,
    COALESCE(latest.decision, 'pending') AS review_status,
    latest.decided_at AS reviewed_at,
    latest.rationale AS review_rationale
FROM relationship_assertions ra
LEFT JOIN LATERAL (
    SELECT rd.decision, rd.decided_at, rd.rationale
    FROM review_decisions rd
    WHERE rd.target_kind = 'relationship_assertion'
      AND rd.target_assertion_id = ra.assertion_id
    ORDER BY rd.decided_at DESC, rd.id DESC
    LIMIT 1
) latest ON TRUE;
