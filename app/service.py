"""Phase 1 investigation workflow: search, review, graph, ACH, and report."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

import psycopg

from app import ledger
from app.connectors import companies_house, list_connectors, opensanctions
from app.entity_resolution import names_look_similar, person_key
from app.report import ReportError, generate_report

ACTOR_SYSTEM = "system"
ACTOR_ANALYST = "analyst"


class ServiceError(Exception):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


def _jsonable(row: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in row.items():
        if isinstance(value, datetime):
            out[key] = value.isoformat()
        elif isinstance(value, uuid.UUID):
            out[key] = str(value)
        else:
            out[key] = value
    return out


def _excerpt(record: dict[str, Any]) -> str:
    body = record.get("body", record)
    source_id = str(record.get("source_id") or "source")
    if isinstance(body, dict):
        if "company_name" in body:
            return f"{body.get('company_name')} ({body.get('company_number')}), status {body.get('company_status')}"
        if "items" in body and isinstance(body["items"], list):
            titles = []
            for item in body["items"][:4]:
                if isinstance(item, dict):
                    titles.append(str(item.get("title") or item.get("name") or item.get("company_number")))
            return "; ".join(titles) if titles else f"{source_id} list response"
        if isinstance(body.get("responses"), dict):
            matches = opensanctions.flatten_matches({"body": body})
            if not matches:
                return "OpenSanctions: no match candidates"
            parts = []
            for item in matches[:4]:
                result = item.get("result") or {}
                parts.append(f"{result.get('caption') or result.get('id')} (score {result.get('score', 'n/a')})")
            return "; ".join(parts)
    return f"{source_id} record"


def _existing_entity_keys(conn: psycopg.Connection) -> set[str]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT DISTINCT entity_key
            FROM entity_assertion_status
            WHERE review_status <> 'reject'
            """
        )
        return {row["entity_key"] for row in cur.fetchall()}


def _existing_relationship(
    conn: psycopg.Connection, subject: str, rel_type: str, obj: str
) -> bool:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT 1
            FROM relationship_assertion_status
            WHERE subject_entity_key = %s
              AND relationship_type = %s
              AND object_entity_key = %s
              AND review_status <> 'reject'
            LIMIT 1
            """,
            (subject, rel_type, obj),
        )
        return cur.fetchone() is not None


def _merge_already_recorded(conn: psycopg.Connection, left: str, right: str) -> bool:
    a, b = sorted((left, right))
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT 1 FROM ledger_entries
            WHERE entry_type = 'merge_proposal'
              AND payload->>'left_entity_key' = %s
              AND payload->>'right_entity_key' = %s
            LIMIT 1
            """,
            (a, b),
        )
        if cur.fetchone():
            return True
        cur.execute(
            """
            SELECT 1 FROM merge_decisions
            WHERE (left_entity_key = %s AND right_entity_key = %s)
               OR (left_entity_key = %s AND right_entity_key = %s)
            LIMIT 1
            """,
            (a, b, b, a),
        )
        return cur.fetchone() is not None


def _write_evidence(conn: psycopg.Connection, record: dict[str, Any]) -> dict[str, Any]:
    payload = {
        "kind": record["kind"],
        "sample": record["sample"],
        "body": record["body"],
        "excerpt": _excerpt(record),
        "license": record.get("license"),
        "attribution": record.get("attribution"),
    }
    return ledger.append_entry(
        conn,
        entry_type="evidence",
        source_id=record["source_id"],
        source_url=record["source_url"],
        retrieved_at=record["retrieved_at"],
        actor=ACTOR_SYSTEM,
        payload=payload,
    )


def _assert_entity(
    conn: psycopg.Connection,
    *,
    entity_key: str,
    entity_type: str,
    display_name: str,
    identifiers: dict[str, Any],
    attributes: dict[str, Any],
    evidence_ids: list[int],
    source_id: str = companies_house.SOURCE_ID,
) -> dict[str, Any] | None:
    if entity_key in _existing_entity_keys(conn):
        return None
    assertion_id = str(uuid.uuid4())
    entry = ledger.append_entry(
        conn,
        entry_type="entity_assertion",
        source_id=source_id,
        actor=ACTOR_SYSTEM,
        payload={
            "assertion_id": assertion_id,
            "entity_key": entity_key,
            "entity_type": entity_type,
            "display_name": display_name,
            "identifiers": identifiers,
            "attributes": attributes,
            "evidence_entry_ids": evidence_ids,
        },
    )
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO entity_assertions (
                assertion_id, ledger_entry_id, entity_key, entity_type, display_name,
                identifiers, attributes, evidence_entry_ids
            )
            VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, %s)
            RETURNING *
            """,
            (
                assertion_id,
                entry["id"],
                entity_key,
                entity_type,
                display_name,
                ledger.canonical_json(identifiers),
                ledger.canonical_json(attributes),
                evidence_ids,
            ),
        )
        return cur.fetchone()


def _assert_relationship(
    conn: psycopg.Connection,
    *,
    relationship_type: str,
    subject: str,
    obj: str,
    attributes: dict[str, Any],
    evidence_ids: list[int],
    source_id: str = companies_house.SOURCE_ID,
) -> dict[str, Any] | None:
    if _existing_relationship(conn, subject, relationship_type, obj):
        return None
    assertion_id = str(uuid.uuid4())
    entry = ledger.append_entry(
        conn,
        entry_type="relationship_assertion",
        source_id=source_id,
        actor=ACTOR_SYSTEM,
        payload={
            "assertion_id": assertion_id,
            "relationship_type": relationship_type,
            "subject_entity_key": subject,
            "object_entity_key": obj,
            "attributes": attributes,
            "evidence_entry_ids": evidence_ids,
        },
    )
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO relationship_assertions (
                assertion_id, ledger_entry_id, relationship_type,
                subject_entity_key, object_entity_key, attributes, evidence_entry_ids
            )
            VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s)
            RETURNING *
            """,
            (
                assertion_id,
                entry["id"],
                relationship_type,
                subject,
                obj,
                ledger.canonical_json(attributes),
                evidence_ids,
            ),
        )
        return cur.fetchone()


def _propose_similar_company_merges(conn: psycopg.Connection) -> list[dict[str, Any]]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT entity_key, display_name, evidence_entry_ids
            FROM entity_assertion_status
            WHERE entity_type = 'company' AND review_status <> 'reject'
            ORDER BY entity_key
            """
        )
        companies = cur.fetchall()

    proposals = []
    for i, left in enumerate(companies):
        for right in companies[i + 1 :]:
            if left["entity_key"] == right["entity_key"]:
                continue
            if not names_look_similar(left["display_name"], right["display_name"]):
                continue
            a, b = sorted((left["entity_key"], right["entity_key"]))
            if _merge_already_recorded(conn, a, b):
                continue
            evidence_ids = sorted(set(left["evidence_entry_ids"]) | set(right["evidence_entry_ids"]))
            entry = ledger.append_entry(
                conn,
                entry_type="merge_proposal",
                source_id=companies_house.SOURCE_ID,
                actor=ACTOR_SYSTEM,
                payload={
                    "left_entity_key": a,
                    "right_entity_key": b,
                    "reason": "Company names are similar after normalization. Company numbers differ.",
                    "evidence_entry_ids": evidence_ids,
                },
            )
            proposals.append(entry)
    return proposals


def _screen_with_opensanctions(
    conn: psycopg.Connection, subjects: list[dict[str, Any]]
) -> dict[str, Any]:
    if not subjects:
        return {
            "proposed_entities": 0,
            "proposed_relationships": 0,
            "sample_data": opensanctions.using_sample_data(),
            "evidence_id": None,
        }
    match_record = opensanctions.match_entities(
        [
            {
                "schema": subject["schema"],
                "name": subject["name"],
                "company_number": subject.get("company_number"),
                "nationality": subject.get("nationality"),
            }
            for subject in subjects
        ]
    )
    evidence = _write_evidence(conn, match_record)
    proposed_entities = 0
    proposed_relationships = 0

    for match in opensanctions.flatten_matches(match_record):
        result = match.get("result") or {}
        os_id = str(result.get("id") or "").strip()
        if not os_id:
            continue
        schema = str(result.get("schema") or (match.get("query") or {}).get("schema") or "Person")
        entity_type = "organization" if schema in {"Company", "Organization"} else "person"
        display_name = str(result.get("caption") or result.get("id"))
        os_key = f"opensanctions:{os_id}"
        query_id = match.get("query_id")
        subject = next(
            (
                item
                for item in subjects
                if (
                    f"Company:{str(item.get('company_number') or '').casefold()}" == query_id
                    if item.get("schema") == "Company"
                    else f"Person:{str(item.get('name') or '').strip().casefold()}" == query_id
                )
            ),
            None,
        )
        if subject is None:
            continue
        asserted = _assert_entity(
            conn,
            entity_key=os_key,
            entity_type=entity_type,
            display_name=display_name,
            identifiers={
                "opensanctions_id": os_id,
                "datasets": result.get("datasets") or [],
            },
            attributes={
                "score": result.get("score"),
                "topics": (result.get("properties") or {}).get("topics") or [],
                "sample": match_record["sample"],
                "license": opensanctions.LICENSE,
                "attribution": opensanctions.ATTRIBUTION,
            },
            evidence_ids=[evidence["id"]],
            source_id=opensanctions.SOURCE_ID,
        )
        if asserted:
            proposed_entities += 1
        rel = _assert_relationship(
            conn,
            relationship_type="possible_sanctions_match",
            subject=subject["entity_key"],
            obj=os_key,
            attributes={
                "score": result.get("score"),
                "query_id": query_id,
                "sample": match_record["sample"],
            },
            evidence_ids=[evidence["id"]],
            source_id=opensanctions.SOURCE_ID,
        )
        if rel:
            proposed_relationships += 1

    return {
        "proposed_entities": proposed_entities,
        "proposed_relationships": proposed_relationships,
        "sample_data": match_record["sample"],
        "evidence_id": evidence["id"],
    }


def seed_search(conn: psycopg.Connection, query: str) -> dict[str, Any]:
    search = companies_house.search_companies(query)
    search_entry = _write_evidence(conn, search)
    hits = search["body"].get("items") or []
    proposed_entities = 0
    proposed_relationships = 0
    screen_subjects: list[dict[str, Any]] = []

    for hit in hits:
        number = str(hit.get("company_number") or "").strip()
        if not number:
            continue
        profile = companies_house.fetch_company(number)
        officers = companies_house.fetch_officers(number)
        profile_entry = _write_evidence(conn, profile)
        officers_entry = _write_evidence(conn, officers)
        company_key = f"company:{number.upper()}"
        company_name = str(profile["body"].get("company_name") or hit.get("title") or number)
        asserted = _assert_entity(
            conn,
            entity_key=company_key,
            entity_type="company",
            display_name=company_name,
            identifiers={"company_number": number.upper()},
            attributes={
                "company_status": profile["body"].get("company_status"),
                "date_of_creation": profile["body"].get("date_of_creation"),
                "sample": profile["sample"],
            },
            evidence_ids=[search_entry["id"], profile_entry["id"]],
            source_id=companies_house.SOURCE_ID,
        )
        if asserted:
            proposed_entities += 1
        screen_subjects.append(
            {
                "schema": "Company",
                "name": company_name,
                "company_number": number.upper(),
                "entity_key": company_key,
            }
        )

        for officer in officers["body"].get("items") or []:
            name = str(officer.get("name") or "").strip()
            if not name:
                continue
            officer_key = person_key(name)
            person = _assert_entity(
                conn,
                entity_key=officer_key,
                entity_type="person",
                display_name=name,
                identifiers={"name": name},
                attributes={"sample": officers["sample"]},
                evidence_ids=[officers_entry["id"]],
                source_id=companies_house.SOURCE_ID,
            )
            if person:
                proposed_entities += 1
            rel = _assert_relationship(
                conn,
                relationship_type="officer_of",
                subject=officer_key,
                obj=company_key,
                attributes={
                    "officer_role": officer.get("officer_role"),
                    "appointed_on": officer.get("appointed_on"),
                },
                evidence_ids=[officers_entry["id"]],
                source_id=companies_house.SOURCE_ID,
            )
            if rel:
                proposed_relationships += 1
            screen_subjects.append(
                {
                    "schema": "Person",
                    "name": name,
                    "nationality": officer.get("nationality"),
                    "entity_key": officer_key,
                }
            )

    sanctions = _screen_with_opensanctions(conn, screen_subjects)
    proposed_entities += sanctions["proposed_entities"]
    proposed_relationships += sanctions["proposed_relationships"]

    proposals = _propose_similar_company_merges(conn)
    return {
        "query": query.strip(),
        "sample_data": search["sample"] or sanctions["sample_data"],
        "hits": hits,
        "search_evidence_id": search_entry["id"],
        "proposed_entities": proposed_entities,
        "proposed_relationships": proposed_relationships,
        "merge_proposals": len(proposals),
        "opensanctions": {
            "sample_data": sanctions["sample_data"],
            "evidence_id": sanctions["evidence_id"],
            "proposed_entities": sanctions["proposed_entities"],
            "proposed_relationships": sanctions["proposed_relationships"],
        },
        "chain": ledger.verify_chain(conn),
    }


def review_queue(conn: psycopg.Connection) -> dict[str, Any]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT * FROM entity_assertion_status
            WHERE review_status IN ('pending', 'defer')
            ORDER BY asserted_at, id
            """
        )
        entities = [_jsonable(row) for row in cur.fetchall()]
        cur.execute(
            """
            SELECT * FROM relationship_assertion_status
            WHERE review_status IN ('pending', 'defer')
            ORDER BY asserted_at, id
            """
        )
        relationships = [_jsonable(row) for row in cur.fetchall()]
        cur.execute(
            """
            SELECT le.*
            FROM ledger_entries le
            WHERE le.entry_type = 'merge_proposal'
              AND NOT EXISTS (
                  SELECT 1 FROM merge_decisions md
                  WHERE (
                      md.left_entity_key = le.payload->>'left_entity_key'
                      AND md.right_entity_key = le.payload->>'right_entity_key'
                  )
                  AND md.decision IN ('accept', 'reject')
              )
            ORDER BY le.id
            """
        )
        merges = [_jsonable(row) for row in cur.fetchall()]
    return {"entities": entities, "relationships": relationships, "merges": merges}


def decide_assertion(
    conn: psycopg.Connection,
    *,
    target_kind: str,
    assertion_id: str,
    decision: str,
    rationale: str,
) -> dict[str, Any]:
    if target_kind not in {"entity_assertion", "relationship_assertion"}:
        raise ServiceError("unknown assertion kind")
    if decision not in {"accept", "reject", "defer"}:
        raise ServiceError("decision must be accept, reject, or defer")
    rationale = rationale.strip() or f"Analyst marked this {decision}."
    table = "entity_assertions" if target_kind == "entity_assertion" else "relationship_assertions"
    with conn.cursor() as cur:
        cur.execute(f"SELECT assertion_id FROM {table} WHERE assertion_id = %s", (assertion_id,))
        if cur.fetchone() is None:
            raise ServiceError("assertion not found", 404)
    decision_id = str(uuid.uuid4())
    entry = ledger.append_entry(
        conn,
        entry_type="review_decision",
        source_id="review_queue",
        actor=ACTOR_ANALYST,
        payload={
            "decision_id": decision_id,
            "target_kind": target_kind,
            "target_assertion_id": assertion_id,
            "decision": decision,
            "rationale": rationale,
        },
    )
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO review_decisions (
                decision_id, ledger_entry_id, target_kind, target_assertion_id,
                decision, rationale, decided_by
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            RETURNING *
            """,
            (decision_id, entry["id"], target_kind, assertion_id, decision, rationale, ACTOR_ANALYST),
        )
        row = cur.fetchone()
    return _jsonable(row)


def decide_merge(
    conn: psycopg.Connection,
    *,
    proposal_entry_id: int,
    decision: str,
    rationale: str,
    surviving_entity_key: str | None = None,
) -> dict[str, Any]:
    if decision not in {"accept", "reject", "defer"}:
        raise ServiceError("decision must be accept, reject, or defer")
    proposal = ledger.get_entry(conn, proposal_entry_id)
    if proposal is None or proposal["entry_type"] != "merge_proposal":
        raise ServiceError("merge proposal not found", 404)
    payload = proposal["payload"]
    left = payload["left_entity_key"]
    right = payload["right_entity_key"]
    rationale = rationale.strip() or f"Analyst marked this merge {decision}."
    survivor = None
    if decision == "accept":
        survivor = surviving_entity_key or left
        if survivor not in {left, right}:
            raise ServiceError("surviving entity must be one side of the proposed merge")
    evidence_ids = list(payload.get("evidence_entry_ids") or [proposal_entry_id])
    decision_id = str(uuid.uuid4())
    entry = ledger.append_entry(
        conn,
        entry_type="merge_decision",
        source_id="review_queue",
        actor=ACTOR_ANALYST,
        payload={
            "decision_id": decision_id,
            "proposal_entry_id": proposal_entry_id,
            "left_entity_key": left,
            "right_entity_key": right,
            "decision": decision,
            "surviving_entity_key": survivor,
            "rationale": rationale,
            "evidence_entry_ids": evidence_ids,
        },
    )
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO merge_decisions (
                decision_id, ledger_entry_id, left_entity_key, right_entity_key,
                decision, surviving_entity_key, rationale, evidence_entry_ids, decided_by
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING *
            """,
            (
                decision_id,
                entry["id"],
                left,
                right,
                decision,
                survivor,
                rationale,
                evidence_ids,
                ACTOR_ANALYST,
            ),
        )
        row = cur.fetchone()
    return _jsonable(row)


def _accepted_merge_map(conn: psycopg.Connection) -> dict[str, str]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT left_entity_key, right_entity_key, surviving_entity_key
            FROM merge_decisions
            WHERE decision = 'accept'
            ORDER BY id
            """
        )
        mapping: dict[str, str] = {}
        for row in cur.fetchall():
            survivor = row["surviving_entity_key"]
            mapping[row["left_entity_key"]] = survivor
            mapping[row["right_entity_key"]] = survivor
        return mapping


def _canonical_key(entity_key: str, merges: dict[str, str]) -> str:
    seen = set()
    current = entity_key
    while current in merges and current not in seen:
        seen.add(current)
        current = merges[current]
    return current


def graph(conn: psycopg.Connection) -> dict[str, Any]:
    merges = _accepted_merge_map(conn)
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT * FROM entity_assertion_status
            WHERE review_status = 'accept'
            ORDER BY display_name
            """
        )
        entities = cur.fetchall()
        cur.execute(
            """
            SELECT * FROM relationship_assertion_status
            WHERE review_status = 'accept'
            ORDER BY id
            """
        )
        relationships = cur.fetchall()

    nodes: dict[str, dict[str, Any]] = {}
    for entity in entities:
        key = _canonical_key(entity["entity_key"], merges)
        node = nodes.setdefault(
            key,
            {
                "entity_key": key,
                "entity_type": entity["entity_type"],
                "display_name": entity["display_name"],
                "assertion_ids": [],
                "evidence_entry_ids": [],
            },
        )
        node["assertion_ids"].append(str(entity["assertion_id"]))
        node["evidence_entry_ids"] = sorted(
            set(node["evidence_entry_ids"]) | set(entity["evidence_entry_ids"])
        )

    edges = []
    for rel in relationships:
        source = _canonical_key(rel["subject_entity_key"], merges)
        target = _canonical_key(rel["object_entity_key"], merges)
        if source not in nodes or target not in nodes or source == target:
            continue
        edges.append(
            {
                "assertion_id": str(rel["assertion_id"]),
                "relationship_type": rel["relationship_type"],
                "source": source,
                "target": target,
                "attributes": rel["attributes"],
                "evidence_entry_ids": rel["evidence_entry_ids"],
            }
        )
    return {"nodes": list(nodes.values()), "edges": edges}


def _evidence_payloads(conn: psycopg.Connection, entry_ids: list[int]) -> list[dict[str, Any]]:
    if not entry_ids:
        return []
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, entry_id, recorded_at, retrieved_at, source_id, source_url,
                   payload, payload_sha256, entry_hash, entry_type
            FROM ledger_entries
            WHERE id = ANY(%s)
            ORDER BY COALESCE(retrieved_at, recorded_at), id
            """,
            (entry_ids,),
        )
        rows = []
        for row in cur.fetchall():
            item = _jsonable(row)
            payload = row["payload"]
            item["excerpt"] = payload.get("excerpt") if isinstance(payload, dict) else None
            item["sample"] = payload.get("sample") if isinstance(payload, dict) else None
            rows.append(item)
        return rows


def entity_evidence(conn: psycopg.Connection, entity_key: str) -> dict[str, Any]:
    merges = _accepted_merge_map(conn)
    canonical = _canonical_key(entity_key, merges)
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT * FROM entity_assertion_status
            WHERE review_status = 'accept'
            """
        )
        assertions = [
            row
            for row in cur.fetchall()
            if _canonical_key(row["entity_key"], merges) == canonical
        ]
        cur.execute(
            """
            SELECT * FROM relationship_assertion_status
            WHERE review_status = 'accept'
            """
        )
        relationships = [
            row
            for row in cur.fetchall()
            if canonical
            in {
                _canonical_key(row["subject_entity_key"], merges),
                _canonical_key(row["object_entity_key"], merges),
            }
        ]
    if not assertions:
        raise ServiceError("accepted entity not found", 404)
    evidence_ids = sorted(
        {
            entry_id
            for row in assertions + relationships
            for entry_id in row["evidence_entry_ids"]
        }
    )
    return {
        "entity_key": canonical,
        "display_name": assertions[0]["display_name"],
        "entity_type": assertions[0]["entity_type"],
        "assertions": [_jsonable(row) for row in assertions],
        "relationships": [_jsonable(row) for row in relationships],
        "evidence": _evidence_payloads(conn, evidence_ids),
    }


def timeline(conn: psycopg.Connection) -> list[dict[str, Any]]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, entry_id, entry_type, source_id, source_url, retrieved_at,
                   recorded_at, actor, payload, entry_hash
            FROM ledger_entries
            WHERE entry_type = 'evidence'
            ORDER BY COALESCE(retrieved_at, recorded_at), id
            """
        )
        items = []
        for row in cur.fetchall():
            item = _jsonable(row)
            payload = row["payload"]
            item["excerpt"] = payload.get("excerpt") if isinstance(payload, dict) else None
            item["sample"] = payload.get("sample") if isinstance(payload, dict) else None
            items.append(item)
        return items


def ach_matrix(conn: psycopg.Connection) -> dict[str, Any]:
    evidence = timeline(conn)
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT payload
            FROM ledger_entries
            WHERE entry_type = 'ach_judgment'
            ORDER BY id
            """
        )
        judgments: dict[str, str] = {}
        hypotheses: list[str] = []
        for row in cur.fetchall():
            payload = row["payload"]
            hypothesis = payload.get("hypothesis")
            if hypothesis and hypothesis not in hypotheses:
                hypotheses.append(hypothesis)
            key = f"{payload.get('evidence_entry_id')}::{hypothesis}"
            judgments[key] = payload.get("score")
    if not hypotheses:
        hypotheses = [
            "The two Northwind companies are the same legal entity.",
            "The two Northwind companies are separate legal entities.",
        ]
    cells = []
    for item in evidence:
        for hypothesis in hypotheses:
            cells.append(
                {
                    "evidence_entry_id": item["id"],
                    "hypothesis": hypothesis,
                    "score": judgments.get(f"{item['id']}::{hypothesis}", "unscored"),
                }
            )
    return {"hypotheses": hypotheses, "evidence": evidence, "cells": cells}


def record_ach_judgment(
    conn: psycopg.Connection,
    *,
    evidence_entry_id: int,
    hypothesis: str,
    score: str,
) -> dict[str, Any]:
    if score not in {"consistent", "inconsistent", "neutral"}:
        raise ServiceError("score must be consistent, inconsistent, or neutral")
    hypothesis = hypothesis.strip()
    if not hypothesis:
        raise ServiceError("hypothesis is required")
    entry = ledger.get_entry(conn, evidence_entry_id)
    if entry is None or entry["entry_type"] != "evidence":
        raise ServiceError("ACH scores must cite an evidence ledger entry", 404)
    written = ledger.append_entry(
        conn,
        entry_type="ach_judgment",
        source_id="ach_matrix",
        actor=ACTOR_ANALYST,
        payload={
            "evidence_entry_id": evidence_entry_id,
            "hypothesis": hypothesis,
            "score": score,
        },
    )
    return _jsonable(written)


def ledger_id_set(conn: psycopg.Connection) -> set[int]:
    with conn.cursor() as cur:
        cur.execute("SELECT id FROM ledger_entries")
        return {row["id"] for row in cur.fetchall()}


def build_report(conn: psycopg.Connection, title: str, claims: list[dict[str, Any]]) -> str:
    try:
        return generate_report(title=title, claims=claims, ledger_ids=ledger_id_set(conn))
    except ReportError:
        raise


def status(conn: psycopg.Connection) -> dict[str, Any]:
    connectors = list_connectors()
    chain = ledger.verify_chain(conn)
    return {
        "sample_data": any(connector["sample_data"] for connector in connectors),
        "source": ", ".join(connector["label"] for connector in connectors),
        "connectors": connectors,
        "companies_house_api_key": companies_house.describe_configured_key_shape(),
        "chain": chain,
    }
