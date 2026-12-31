# OSINT Co-Pilot

Provenance-first OSINT workspace. Phase 1 collects from free sources, holds every assertion for review, and ties graph nodes, timeline items, ACH scores, and report claims to an append-only evidence ledger.

## Phase 1

- Free sources only. Connected: Companies House and OpenSanctions (non-commercial Creative Commons Attribution-NonCommercial 4.0). Approved but not connected: official sanctions lists, RDAP, crt.sh, and the Wayback Machine.
- Screens: seed search, review queue, evidence-linked graph and timeline, basic ACH matrix, citation-forced report.
- Out of scope: monitoring, paid sources, and a full multi-agent critic.

See [docs/mvp_scope.md](docs/mvp_scope.md) and [docs/license_matrix.md](docs/license_matrix.md).

## Run

The hosted app stores the ledger in Postgres. Locally, with `DATABASE_URL` unset, it uses an embedded Postgres database in `.pglite/`.

```bash
npm install
env -u DATABASE_URL npm run dev
```

Open `http://127.0.0.1:3000`.

Live Companies House calls need `COMPANIES_HOUSE_API_KEY`. If that variable is unset, the connector uses the labeled sample fixtures in `fixtures/companies_house/`.

Live OpenSanctions match calls need `OPENSANCTIONS_API_KEY`. If that variable is unset, the connector uses the labeled sample fixtures in `fixtures/opensanctions/`. OpenSanctions data is Creative Commons Attribution-NonCommercial 4.0 and Phase 1 use is non-commercial only.

The Python modules under `app/` remain the original Phase 1 implementation and are covered by pytest against a local PostgreSQL database.

## Evaluation

```bash
npm run eval
# or
.venv/bin/python evaluation/harness.py evaluation/labeled_pairs.json
```

The harness scores labeled entity-resolution pairs against the live Phase 1 merge-proposer rules. It reports precision, recall, F1, and false-merge rate. Pass `--recorded` to score `predicted_merge` values stored in the file instead.

## Tests

```bash
npm test
.venv/bin/pytest
```

## Ledger

`schema/evidence_ledger.sql` defines the hash-chained ledger, entity assertions, relationship assertions, and merge decisions. Rows are append-only. A correction is a new entry.
