"""Companies House connector.

Live calls go only to api.company-information.service.gov.uk.
When COMPANIES_HOUSE_API_KEY is unset, recorded fixtures are used and marked as sample data.
"""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx

API_HOST = "api.company-information.service.gov.uk"
API_BASE = f"https://{API_HOST}"
FIXTURE_DIR = Path(__file__).resolve().parents[2] / "fixtures" / "companies_house"
SOURCE_ID = "companies_house"
LABEL = "Companies House"
LICENSE = {
    "spdx": "OGL-UK-3.0",
    "name": "Open Government Licence v3.0",
    "url": "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
    "use": "attribution-required",
}
ATTRIBUTION = (
    "Contains public sector information licensed under the Open Government Licence v3.0. "
    "Source: Companies House."
)


class CompaniesHouseError(Exception):
    """Raised when a Companies House lookup fails."""


def api_key() -> str:
    return os.environ.get("COMPANIES_HOUSE_API_KEY", "").strip()


def using_sample_data() -> bool:
    return api_key() == ""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _load_fixture(name: str) -> dict[str, Any]:
    path = FIXTURE_DIR / name
    if not path.is_file():
        raise CompaniesHouseError(f"sample fixture missing: {name}")
    return json.loads(path.read_text(encoding="utf-8"))


def _fixture_search(query: str) -> dict[str, Any]:
    catalog = _load_fixture("search_northwind.json")
    needle = query.strip().casefold()
    items = []
    for item in catalog.get("items", []):
        title = str(item.get("title", "")).casefold()
        number = str(item.get("company_number", "")).casefold()
        if needle and (needle in title or needle == number or needle in number):
            items.append(item)
    return {"items": items}


def _live_get(path: str, params: dict[str, str] | None = None) -> dict[str, Any]:
    key = api_key()
    if not key:
        raise CompaniesHouseError("COMPANIES_HOUSE_API_KEY is not set")
    url = f"{API_BASE}{path}"
    if not url.startswith(API_BASE + "/"):
        raise CompaniesHouseError("refusing a Companies House URL outside the official API host")
    try:
        response = httpx.get(
            url,
            params=params,
            auth=(key, ""),
            timeout=20.0,
            headers={"Accept": "application/json"},
        )
    except httpx.HTTPError as exc:
        raise CompaniesHouseError(f"Companies House request failed: {exc}") from exc
    if response.status_code == 404:
        return {}
    if response.status_code >= 400:
        raise CompaniesHouseError(
            f"Companies House returned HTTP {response.status_code} for {path}"
        )
    data = response.json()
    if not isinstance(data, dict):
        raise CompaniesHouseError("Companies House returned a non-object response")
    return data


def _record(
    *,
    kind: str,
    source_url: str,
    body: dict[str, Any],
    sample: bool,
) -> dict[str, Any]:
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


def search_companies(query: str) -> dict[str, Any]:
    cleaned = query.strip()
    if not cleaned:
        raise CompaniesHouseError("search query is empty")
    sample = using_sample_data()
    if sample:
        body = _fixture_search(cleaned)
        source_url = "fixture://companies_house/search"
    else:
        body = _live_get("/search/companies", {"q": cleaned, "items_per_page": "10"})
        source_url = f"{API_BASE}/search/companies?q={quote(cleaned)}"
    return _record(kind="company_search", source_url=source_url, body=body, sample=sample)


def fetch_company(company_number: str) -> dict[str, Any]:
    number = company_number.strip().upper()
    if not number.isalnum():
        raise CompaniesHouseError("company number must be alphanumeric")
    sample = using_sample_data()
    if sample:
        body = _load_fixture(f"company_{number.lower()}.json")
        source_url = f"fixture://companies_house/company/{number}"
    else:
        body = _live_get(f"/company/{quote(number)}")
        source_url = f"{API_BASE}/company/{quote(number)}"
        if not body:
            raise CompaniesHouseError(f"company {number} was not found")
    return _record(kind="company_profile", source_url=source_url, body=body, sample=sample)


def fetch_officers(company_number: str) -> dict[str, Any]:
    number = company_number.strip().upper()
    if not number.isalnum():
        raise CompaniesHouseError("company number must be alphanumeric")
    sample = using_sample_data()
    if sample:
        body = _load_fixture(f"officers_{number.lower()}.json")
        source_url = f"fixture://companies_house/company/{number}/officers"
    else:
        body = _live_get(f"/company/{quote(number)}/officers", {"items_per_page": "50"})
        source_url = f"{API_BASE}/company/{quote(number)}/officers"
    return _record(kind="company_officers", source_url=source_url, body=body, sample=sample)
