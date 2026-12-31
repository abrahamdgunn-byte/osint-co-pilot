"""Append-only evidence ledger writer with SHA-256 hash chaining."""

from __future__ import annotations

import hashlib
import json
import uuid
from datetime import datetime, timezone
from typing import Any

import psycopg

GENESIS_HASH = "0" * 64
LEDGER_LOCK_KEY = 872314


class LedgerError(Exception):
    """Raised when a ledger write or chain check fails."""


def canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def payload_digest(payload: dict[str, Any]) -> str:
    return sha256_hex(canonical_json(payload))


def compute_entry_hash(prev_hash: str, fields: dict[str, Any]) -> str:
    return sha256_hex(prev_hash + "\n" + canonical_json(fields))


def _iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat()


def _hash_fields(
    *,
    entry_id: str,
    recorded_at: datetime,
    entry_type: str,
    source_id: str,
    source_url: str | None,
    retrieved_at: datetime | None,
    actor: str,
    payload: dict[str, Any],
    payload_sha256: str,
    prev_hash: str,
) -> dict[str, Any]:
    return {
        "entry_id": entry_id,
        "recorded_at": _iso(recorded_at),
        "entry_type": entry_type,
        "source_id": source_id,
        "source_url": source_url,
        "retrieved_at": _iso(retrieved_at),
        "actor": actor,
        "payload": payload,
        "payload_sha256": payload_sha256,
        "prev_hash": prev_hash,
    }


def append_entry(
    conn: psycopg.Connection,
    *,
    entry_type: str,
    source_id: str,
    actor: str,
    payload: dict[str, Any],
    source_url: str | None = None,
    retrieved_at: datetime | None = None,
) -> dict[str, Any]:
    """Append one ledger row. The caller owns the transaction."""
    recorded_at = datetime.now(timezone.utc)
    entry_id = str(uuid.uuid4())
    digest = payload_digest(payload)

    with conn.cursor() as cur:
        cur.execute("SELECT pg_advisory_xact_lock(%s)", (LEDGER_LOCK_KEY,))
        cur.execute("SELECT entry_hash FROM ledger_entries ORDER BY id DESC LIMIT 1")
        latest = cur.fetchone()
        prev_hash = latest["entry_hash"] if latest else GENESIS_HASH
        fields = _hash_fields(
            entry_id=entry_id,
            recorded_at=recorded_at,
            entry_type=entry_type,
            source_id=source_id,
            source_url=source_url,
            retrieved_at=retrieved_at,
            actor=actor,
            payload=payload,
            payload_sha256=digest,
            prev_hash=prev_hash,
        )
        entry_hash = compute_entry_hash(prev_hash, fields)
        cur.execute(
            """
            INSERT INTO ledger_entries (
                entry_id, recorded_at, entry_type, source_id, source_url,
                retrieved_at, actor, payload, payload_sha256, prev_hash, entry_hash
            )
            VALUES (
                %(entry_id)s, %(recorded_at)s, %(entry_type)s, %(source_id)s, %(source_url)s,
                %(retrieved_at)s, %(actor)s, %(payload)s::jsonb, %(payload_sha256)s,
                %(prev_hash)s, %(entry_hash)s
            )
            RETURNING *
            """,
            {
                "entry_id": entry_id,
                "recorded_at": recorded_at,
                "entry_type": entry_type,
                "source_id": source_id,
                "source_url": source_url,
                "retrieved_at": retrieved_at,
                "actor": actor,
                "payload": canonical_json(payload),
                "payload_sha256": digest,
                "prev_hash": prev_hash,
                "entry_hash": entry_hash,
            },
        )
        row = cur.fetchone()
    if row is None:
        raise LedgerError("ledger insert returned no row")
    return row


def verify_chain(conn: psycopg.Connection) -> dict[str, Any]:
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM ledger_entries ORDER BY id ASC")
        rows = cur.fetchall()

    expected_prev = GENESIS_HASH
    for row in rows:
        payload = row["payload"]
        if isinstance(payload, str):
            payload = json.loads(payload)
        digest = payload_digest(payload)
        if digest != row["payload_sha256"]:
            raise LedgerError(f"payload hash mismatch at ledger id {row['id']}")
        if row["prev_hash"] != expected_prev:
            raise LedgerError(f"broken chain at ledger id {row['id']}")
        fields = _hash_fields(
            entry_id=str(row["entry_id"]),
            recorded_at=row["recorded_at"],
            entry_type=row["entry_type"],
            source_id=row["source_id"],
            source_url=row["source_url"],
            retrieved_at=row["retrieved_at"],
            actor=row["actor"],
            payload=payload,
            payload_sha256=row["payload_sha256"],
            prev_hash=row["prev_hash"],
        )
        expected_hash = compute_entry_hash(row["prev_hash"], fields)
        if expected_hash != row["entry_hash"]:
            raise LedgerError(f"entry hash mismatch at ledger id {row['id']}")
        expected_prev = row["entry_hash"]

    return {
        "ok": True,
        "entries": len(rows),
        "head_hash": expected_prev if rows else GENESIS_HASH,
    }


def get_entry(conn: psycopg.Connection, entry_id: int) -> dict[str, Any] | None:
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM ledger_entries WHERE id = %s", (entry_id,))
        return cur.fetchone()
