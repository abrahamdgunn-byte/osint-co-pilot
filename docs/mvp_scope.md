# Phase 1 MVP scope

OSINT Co-Pilot is a provenance-first investigation tool. Every fact that reaches a graph, a timeline, an ACH cell, or a report must point back to a ledger entry: source, retrieval time, content hash, and the raw excerpt.

Phase 1 is a single-analyst vertical slice. It collects from free sources, holds assertions for human review, and refuses a report claim that has no citation.

## In scope

### Sources

Phase 1 uses free sources only:

| Source | Role in Phase 1 |
| --- | --- |
| Companies House | UK company search, profile, and officers. This is the connector in the vertical slice. |
| OpenSanctions (non-commercial) | Screens seed companies and officers. Matches become pending review assertions only. Live match needs an optional API key; fixtures are used otherwise. |
| Official sanctions lists | Documented and license-approved. Connector deferred. |
| RDAP | Documented and license-approved. Connector deferred. |
| crt.sh | Documented and license-approved. Connector deferred. |
| Wayback Machine | Documented and license-approved. Connector deferred. |

See [license_matrix.md](license_matrix.md) for the approval status of each source.

### Screens

1. **Seed search.** The analyst enters a company name or Companies House number. The connector stores each response as evidence, then proposes entity and relationship assertions.
2. **Review queue.** Pending entity assertions, relationship assertions, and merge proposals wait for accept, reject, or defer. Each decision is a new ledger entry. Nothing is overwritten.
3. **Evidence-linked graph and timeline.** Accepted entities and relationships appear on the graph. Clicking a node opens the evidence behind it. The timeline lists the same evidence in retrieval order.
4. **Basic ACH matrix.** The analyst scores accepted evidence against competing hypotheses as consistent, inconsistent, or neutral. Scores are manual.
5. **Citation-forced report.** The analyst writes claims and attaches ledger citations. The generator refuses any factual claim that has no citation, and any citation that does not match a ledger entry.

### Ledger rules

- Evidence, assertions, and decisions are append-only.
- Each ledger entry stores the previous hash and its own SHA-256 hash.
- Corrections are new entries. Existing rows are not updated or deleted.
- A graph node or report claim is shown only with the evidence that supports it.

## Non-goals

Phase 1 does not include:

- Monitoring, alerting, or scheduled re-collection.
- Paid sources, or sources whose license restricts this use.
- A full multi-agent critic, automated hypothesis ranking, or unattended report writing.
- Connectors beyond Companies House and OpenSanctions (non-commercial) in this vertical slice.
- Account systems, multi-tenant case management, or sharing workflows.

## Exit criteria for the vertical slice

An analyst can search Companies House (live, or from labeled sample data when no API key is set), review the proposed assertions, open a node and read its evidence, score a small ACH matrix, and generate a Markdown report in which every claim cites a ledger entry.
