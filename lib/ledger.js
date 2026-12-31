import { createHash, randomUUID } from "node:crypto";

export const GENESIS_HASH = "0".repeat(64);
const LEDGER_LOCK_KEY = 872314;

export class LedgerError extends Error {}

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortValue(value[key]);
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(sortValue(value));
}

export function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function isoUtc(value) {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().replace("Z", "+00:00");
}

function hashFields(fields) {
  return {
    entry_id: String(fields.entry_id),
    recorded_at: isoUtc(fields.recorded_at),
    entry_type: fields.entry_type,
    source_id: fields.source_id,
    source_url: fields.source_url ?? null,
    retrieved_at: isoUtc(fields.retrieved_at),
    actor: fields.actor,
    payload: fields.payload,
    payload_sha256: fields.payload_sha256,
    prev_hash: fields.prev_hash,
  };
}

export async function appendEntry(query, entry) {
  const recordedAt = new Date();
  const entryId = randomUUID();
  const payloadSha = sha256Hex(canonicalJson(entry.payload));
  await query("select pg_advisory_xact_lock($1)", [LEDGER_LOCK_KEY]);
  const latest = await query("select entry_hash from ledger_entries order by id desc limit 1");
  const prevHash = latest[0]?.entry_hash ?? GENESIS_HASH;
  const fields = hashFields({
    entry_id: entryId,
    recorded_at: recordedAt,
    entry_type: entry.entryType,
    source_id: entry.sourceId,
    source_url: entry.sourceUrl ?? null,
    retrieved_at: entry.retrievedAt ?? null,
    actor: entry.actor,
    payload: entry.payload,
    payload_sha256: payloadSha,
    prev_hash: prevHash,
  });
  const entryHash = sha256Hex(`${prevHash}\n${canonicalJson(fields)}`);
  const rows = await query(
    `insert into ledger_entries (
        entry_id, recorded_at, entry_type, source_id, source_url,
        retrieved_at, actor, payload, payload_sha256, prev_hash, entry_hash
     ) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)
     returning *`,
    [
      entryId,
      recordedAt.toISOString(),
      entry.entryType,
      entry.sourceId,
      entry.sourceUrl ?? null,
      entry.retrievedAt ? new Date(entry.retrievedAt).toISOString() : null,
      entry.actor,
      canonicalJson(entry.payload),
      payloadSha,
      prevHash,
      entryHash,
    ],
  );
  if (!rows[0]) throw new LedgerError("ledger insert returned no row");
  return rows[0];
}

export async function verifyChain(query) {
  const rows = await query("select * from ledger_entries order by id asc");
  let expectedPrev = GENESIS_HASH;
  for (const row of rows) {
    const payload = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
    const digest = sha256Hex(canonicalJson(payload));
    if (digest !== row.payload_sha256) {
      throw new LedgerError(`payload hash mismatch at ledger id ${row.id}`);
    }
    if (row.prev_hash !== expectedPrev) {
      throw new LedgerError(`broken chain at ledger id ${row.id}`);
    }
    const fields = hashFields({ ...row, payload });
    const expectedHash = sha256Hex(`${row.prev_hash}\n${canonicalJson(fields)}`);
    if (expectedHash !== row.entry_hash) {
      throw new LedgerError(`entry hash mismatch at ledger id ${row.id}`);
    }
    expectedPrev = row.entry_hash;
  }
  return {
    ok: true,
    entries: rows.length,
    head_hash: rows.length ? expectedPrev : GENESIS_HASH,
  };
}

export async function getEntry(query, entryId) {
  const rows = await query("select * from ledger_entries where id = $1", [entryId]);
  return rows[0] ?? null;
}
