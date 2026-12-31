# OSINT Co-Pilot

Provenance-first OSINT workspace. Phase 1 collects from free sources, holds every assertion for review, and ties graph nodes, timeline items, ACH scores, and report claims to an append-only evidence ledger.

## Phase 1

- Free sources only. The vertical slice connector is Companies House. OpenSanctions non-commercial, official sanctions lists, RDAP, crt.sh, and the Wayback Machine are approved in the license matrix and are not connected yet.
- Screens: seed search, review queue, evidence-linked graph and timeline, basic ACH matrix, citation-forced report.
- Out of scope: monitoring, paid sources, and a full multi-agent critic.

See [docs/mvp_scope.md](docs/mvp_scope.md) and [docs/license_matrix.md](docs/license_matrix.md).

## Run

PostgreSQL must be running. The default URL is `postgresql://lume@127.0.0.1:5432/osint_copilot`.

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
createdb osint_copilot
.venv/bin/uvicorn app.main:app --reload --port 8000
```

Open `http://127.0.0.1:8000`.

Live Companies House calls need `COMPANIES_HOUSE_API_KEY`. If that variable is unset, the connector uses the labeled sample fixtures in `fixtures/companies_house/`.

## Evaluation

```bash
.venv/bin/python evaluation/harness.py evaluation/labeled_pairs.json
```

The harness reports precision, recall, F1, and false-merge rate for labeled entity-resolution pairs.

## Tests

```bash
.venv/bin/pytest
```

## Ledger

`schema/evidence_ledger.sql` defines the hash-chained ledger, entity assertions, relationship assertions, and merge decisions. Rows are append-only. A correction is a new entry.
