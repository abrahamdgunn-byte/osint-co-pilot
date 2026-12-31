# Source license matrix

Phase 1 uses free sources only. A source is approved when its terms allow collection and retention of the records this tool stores in the evidence ledger, for a non-commercial investigation workflow.

Status values:

- **Approved for Phase 1** — free, and usable under the terms noted here.
- **Deferred** — paid, commercially restricted, or otherwise outside Phase 1.

This matrix is an engineering record of the Phase 1 decision. It is not legal advice. Re-check the publisher's current terms before a production deployment.

## Approved for Phase 1

| Source | Access | License / terms (summary) | Phase 1 status | Notes |
| --- | --- | --- | --- | --- |
| Companies House | Free API, key required for live calls | Crown copyright. Companies House data is available under the Open Government Licence, with Companies House API terms. | Approved for Phase 1 | Vertical-slice connector. Attribute Companies House. Respect rate limits. |
| OpenSanctions | Free bulk data without a key; live match API needs `OPENSANCTIONS_API_KEY` | Creative Commons Attribution-NonCommercial 4.0 for the free dataset. Commercial use needs a separate license. | Approved for Phase 1 | Non-commercial use only. Connector screens Companies House seed entities. Ledger evidence stores license SPDX `CC-BY-NC-4.0` and OpenSanctions attribution. Live match is optional; fixtures are used when the key is unset. |
| Official sanctions lists | Free official publications | Published by the issuing authority for public screening and compliance use. Terms differ by publisher (for example OFAC, UK Sanctions List, EU consolidated list, UN Security Council). | Approved for Phase 1 | Store the publisher, list name, and retrieval time. Connector not in the first slice. |
| RDAP | Free public registration data | RDAP responses are public registration data. Use is subject to the relevant registry or registrar RDAP terms and rate limits. | Approved for Phase 1 | Query the authoritative RDAP service. Do not treat redacted fields as absent facts. Connector not in the first slice. |
| crt.sh | Free certificate transparency search | Public certificate transparency logs, queried through crt.sh. Respect the service's fair-use expectations. | Approved for Phase 1 | A certificate is evidence of a logged issuance, not of current control. Connector not in the first slice. |
| Wayback Machine | Free public archive | Internet Archive Wayback Machine. Archived pages remain subject to the original site's rights; the archive is a retrieval source. | Approved for Phase 1 | Cite the archive URL and the capture time. Connector not in the first slice. |

## Deferred

| Source | Why it is deferred | Phase 1 status |
| --- | --- | --- |
| OpenSanctions commercial API / commercial dataset license | Paid or commercially licensed. Phase 1 is non-commercial and free-source only. | Deferred |
| Bureau van Dijk / Orbis | Paid commercial database. | Deferred |
| Sayari | Paid commercial platform. | Deferred |
| Dow Jones Risk & Compliance | Paid commercial data. | Deferred |
| LexisNexis | Paid commercial data, with contractual use limits. | Deferred |
| Refinitiv World-Check | Paid commercial screening data. | Deferred |
| Dun & Bradstreet | Paid commercial data. | Deferred |
| PitchBook | Paid commercial data. | Deferred |
| Crunchbase (paid tiers and restricted API use) | Commercial terms and paid access. | Deferred |
| Have I Been Pwned (paid API) | Paid API. Also outside the company-and-sanctions seed path for this slice. | Deferred |
| Commercial WHOIS / domain intelligence APIs | Paid, and often restricted beyond RDAP. | Deferred |
| Social-media firehose or paid social APIs | Paid or contract-restricted, and outside Phase 1 collection. | Deferred |

## Rules that follow from this matrix

- The Phase 1 collector may call only sources marked approved for Phase 1.
- A deferred source stays out of the collector, the review queue, and generated reports.
- OpenSanctions in Phase 1 means the non-commercial dataset only.
- Sample fixtures used when an API key is absent are labeled as sample data. They are not a substitute source.
