import psycopg
import pytest

from app import ledger


def test_hash_chain_verifies(conn):
    first = ledger.append_entry(
        conn,
        entry_type="evidence",
        source_id="companies_house",
        actor="system",
        payload={"excerpt": "first"},
    )
    second = ledger.append_entry(
        conn,
        entry_type="evidence",
        source_id="companies_house",
        actor="system",
        payload={"excerpt": "second"},
    )
    conn.commit()
    assert first["prev_hash"] == ledger.GENESIS_HASH
    assert second["prev_hash"] == first["entry_hash"]
    result = ledger.verify_chain(conn)
    assert result["ok"] is True
    assert result["entries"] == 2
    assert result["head_hash"] == second["entry_hash"]


def test_ledger_rejects_update_and_delete(conn):
    row = ledger.append_entry(
        conn,
        entry_type="evidence",
        source_id="companies_house",
        actor="system",
        payload={"excerpt": "immutable"},
    )
    conn.commit()
    with pytest.raises(psycopg.Error):
        with conn.cursor() as cur:
            cur.execute("UPDATE ledger_entries SET actor = 'other' WHERE id = %s", (row["id"],))
        conn.commit()
    conn.rollback()
    with pytest.raises(psycopg.Error):
        with conn.cursor() as cur:
            cur.execute("DELETE FROM ledger_entries WHERE id = %s", (row["id"],))
        conn.commit()
    conn.rollback()
    assert ledger.verify_chain(conn)["entries"] == 1
