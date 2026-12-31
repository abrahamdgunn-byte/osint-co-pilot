"""PostgreSQL connection and schema setup."""

from __future__ import annotations

import os
from pathlib import Path

import psycopg
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parent.parent
SCHEMA_PATH = ROOT / "schema" / "evidence_ledger.sql"

DEFAULT_DATABASE_URL = "postgresql://lume@127.0.0.1:5432/osint_copilot"


def database_url() -> str:
    return os.environ.get("DATABASE_URL", DEFAULT_DATABASE_URL).strip() or DEFAULT_DATABASE_URL


def connect() -> psycopg.Connection:
    return psycopg.connect(database_url(), row_factory=dict_row)


def apply_schema(conn: psycopg.Connection | None = None) -> None:
    owns_connection = conn is None
    if conn is None:
        conn = connect()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT 1 FROM information_schema.tables "
                "WHERE table_schema = 'public' AND table_name = 'ledger_entries'"
            )
            if cur.fetchone() is None:
                cur.execute(SCHEMA_PATH.read_text(encoding="utf-8"))
        conn.commit()
    finally:
        if owns_connection:
            conn.close()
