import os

import psycopg
import pytest

from app import db

TEST_DATABASE_URL = os.environ.get(
    "TEST_DATABASE_URL",
    "postgresql://lume@127.0.0.1:5432/osint_copilot_test",
)


@pytest.fixture()
def conn(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", TEST_DATABASE_URL)
    monkeypatch.delenv("COMPANIES_HOUSE_API_KEY", raising=False)
    admin = psycopg.connect("postgresql://lume@127.0.0.1:5432/postgres", autocommit=True)
    with admin.cursor() as cur:
        cur.execute("SELECT 1 FROM pg_database WHERE datname = 'osint_copilot_test'")
        if cur.fetchone() is None:
            cur.execute("CREATE DATABASE osint_copilot_test")
    admin.close()

    connection = db.connect()
    with connection.cursor() as cur:
        cur.execute("DROP SCHEMA public CASCADE")
        cur.execute("CREATE SCHEMA public")
    connection.commit()
    db.apply_schema(connection)
    try:
        yield connection
    finally:
        connection.close()
