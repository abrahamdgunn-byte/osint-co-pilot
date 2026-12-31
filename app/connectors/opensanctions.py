"""OpenSanctions connector for non-commercial Creative Commons Attribution-NonCommercial 4.0 use.

Live match calls need OPENSANCTIONS_API_KEY. When that variable is unset, labeled
sample fixtures under fixtures/opensanctions/ are used instead.
"""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

API_HOST = "api.opensanctions.org"
API_BASE = f"https://{API_HOST}"
FIXTURE_DIR = Path(__file__).resolve().parents[2] / "fixtures" / "opensanctions"
SOURCE_ID = "opensanctions"
LABEL = "OpenSanctions"
LICENSE = {
    "spdx": "CC-BY-NC-4.0",
    "name": "Creative Commons Attribution-NonCommercial 4.0 International",
    "url": "https://creativecommons.org/licenses/by-nc/4.0/",
    "use": "non-commercial",
}
ATTRIBUTION = (
    "OpenSanctions (https://www.opensanctions.org/), "
    "Creative Commons Attribution-NonCommercial 4.0."
)


class OpenSanctionsError(Exception):
    """Raised when an OpenSanctions lookup fails."""


def api_key() -> str:
    return os.environ.get("OPENSANCTIONS_API_KEY", "").strip()


def using_sample_data() -> bool:
    return api_key() == ""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _load_fixture(name: str) -> dict[str, Any]:
    path = FIXTURE_DIR / name
    if not path.is_file():
        raise OpenSanctionsError(f"sample fixture missing: {name}")
    return json.loads(path.read_text(encoding="utf-8"))


def _query_key(entity: dict[str, Any]) -> str:
    schema = str(entity.get("schema") or "Thing")
    name = str(entity.get("name") or "").strip().casefold()
    company_number = str(entity.get("company_number") or "").strip().casefold()
    return f"{schema}:{company_number or name}"


def _record(*, kind: str, source_url: str, body: dict[str, Any], sample: bool) -> dict[str, Any]:
    return {
        "kind": kind,
        "source_id": SOURCE_ID,
        "source_url": source_url,
        "retrieved_at": _now(),
        "sample": sample,
        "body": body,
        "license": LICENSE,
        "attribution": ATTRIBUTION,
    }


def _fixture_match(entities: list[dict[str, Any]]) -> dict[str, Any]:
    catalog = _load_fixture("match_catalog.json")
    responses: dict[str, Any] = {}
    queries = catalog.get("queries") or {}
    for entity in entities:
        key = _query_key(entity)
        hit = queries.get(key) or {"results": []}
        responses[key] = {"query": entity, "results": hit.get("results") or []}
    return {"responses": responses}


def _live_match(entities: list[dict[str, Any]]) -> dict[str, Any]:
    key = api_key()
    if not key:
        raise OpenSanctionsError("OPENSANCTIONS_API_KEY is not set")
    queries: dict[str, Any] = {}
    for entity in entities:
        query_id = _query_key(entity)
        schema = "Company" if entity.get("schema") == "Company" else "Person"
        properties: dict[str, list[str]] = {"name": [str(entity["name"])]}
        if entity.get("company_number"):
            properties["registrationNumber"] = [str(entity["company_number"])]
        if entity.get("nationality"):
            properties["nationality"] = [str(entity["nationality"])]
        queries[query_id] = {"schema": schema, "properties": properties}

    url = f"{API_BASE}/match/default"
    try:
        response = httpx.post(
            url,
            json={"queries": queries},
            headers={
                "Accept": "application/json",
                "Authorization": f"ApiKey {key}",
            },
            timeout=20.0,
        )
    except httpx.HTTPError as exc:
        raise OpenSanctionsError(f"OpenSanctions request failed: {exc}") from exc
    if response.status_code >= 400:
        raise OpenSanctionsError(f"OpenSanctions returned HTTP {response.status_code}")
    data = response.json()
    if not isinstance(data, dict):
        raise OpenSanctionsError("OpenSanctions returned a non-object response")
    return data


def match_entities(entities: list[dict[str, Any]]) -> dict[str, Any]:
    cleaned: list[dict[str, Any]] = []
    for entity in entities or []:
        name = str(entity.get("name") or "").strip()
        if not name:
            continue
        item = {
            "schema": "Company" if entity.get("schema") == "Company" else "Person",
            "name": name,
        }
        if entity.get("company_number"):
            item["company_number"] = str(entity["company_number"]).strip()
        if entity.get("nationality"):
            item["nationality"] = str(entity["nationality"]).strip()
        cleaned.append(item)
    if not cleaned:
        raise OpenSanctionsError("at least one named entity is required for OpenSanctions matching")

    sample = using_sample_data()
    if sample:
        body = _fixture_match(cleaned)
        source_url = "fixture://opensanctions/match"
    else:
        body = _live_match(cleaned)
        source_url = f"{API_BASE}/match/default"
    return _record(kind="sanctions_match", source_url=source_url, body=body, sample=sample)


def flatten_matches(record: dict[str, Any]) -> list[dict[str, Any]]:
    responses = (record.get("body") or {}).get("responses") or {}
    matches: list[dict[str, Any]] = []
    for query_id, response in responses.items():
        query = (response or {}).get("query") or {}
        for result in (response or {}).get("results") or []:
            matches.append({"query_id": query_id, "query": query, "result": result})
    return matches
