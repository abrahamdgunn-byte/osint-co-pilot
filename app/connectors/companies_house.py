"""Companies House connector.

Live calls go only to api.company-information.service.gov.uk.
When COMPANIES_HOUSE_API_KEY is unset, recorded fixtures are used and marked as sample data.

Auth uses HTTP Basic with the API key as the username and an empty password.
Companies House returns HTTP 400 "Invalid Authorization header" for a
structurally malformed Basic header and for a well-formed header whose decoded
username contains non-token bytes (paste junk, smart quotes, zero-width chars).
A clean wrong key returns 401.
"""

from __future__ import annotations

import base64
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlencode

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
MAX_ITEMS_PER_PAGE = 100
DEFAULT_SEARCH_PAGE_SIZE = 10
DEFAULT_OFFICERS_PAGE_SIZE = 50
_UUID_RE = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
    re.IGNORECASE,
)
_UUID_FULL_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)
_KEY_JUNK = re.compile(r"[\x00-\x1f\x7f-\x9f\ufeff\u200b-\u200d\u2060\u00ad]")
_WRAPPING_QUOTES = re.compile(r"""^[\s"'“”‘’`]+|[\s"'“”‘’`]+$""")
_BASIC_AUTH_HEADER = re.compile(r"^Basic [A-Za-z0-9+/]+={0,2}$")


class CompaniesHouseError(Exception):
    """Raised when a Companies House lookup fails."""


def sanitize_api_key(raw: str | None) -> str:
    """Normalize a Companies House API key for Basic auth.

    Prefers a UUID substring when present so paste/injection junk around a real
    key cannot survive into the encoded username (which CH rejects with HTTP 400).
    """
    text = str(raw or "")
    match = _UUID_RE.search(text)
    if match:
        return match.group(0)

    key = _WRAPPING_QUOTES.sub("", _KEY_JUNK.sub("", text)).strip()
    if len(key) >= 2 and (
        (key.startswith('"') and key.endswith('"'))
        or (key.startswith("'") and key.endswith("'"))
    ):
        key = _KEY_JUNK.sub("", key[1:-1]).strip()
    return _KEY_JUNK.sub("", key).strip()


def api_key() -> str:
    return sanitize_api_key(os.environ.get("COMPANIES_HOUSE_API_KEY", ""))


def using_sample_data() -> bool:
    return api_key() == ""


def build_authorization_header(key: str) -> str:
    """Return Authorization value: 'Basic ' + base64(api_key + ':')."""
    cleaned = sanitize_api_key(key)
    if not cleaned:
        raise CompaniesHouseError("COMPANIES_HOUSE_API_KEY is not set")
    credentials = f"{cleaned}:"
    token = base64.b64encode(credentials.encode("utf-8")).decode("ascii")
    header = f"Basic {token}"
    if not is_authorization_header_well_formed(header, cleaned):
        raise CompaniesHouseError("Companies House auth header formatting failed")
    return header


def is_authorization_header_well_formed(header: str, expected_key: str) -> bool:
    if not isinstance(header, str) or not _BASIC_AUTH_HEADER.fullmatch(header):
        return False
    if header.startswith("Basic  "):
        return False
    token = header[len("Basic ") :]
    try:
        decoded = base64.b64decode(token, validate=True).decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        return False
    if decoded != f"{expected_key}:":
        return False
    if re.search(r"[\x00-\x1f\x7f]", decoded):
        return False
    return True


def describe_configured_key_shape(raw: str | None = None) -> dict[str, Any]:
    """Non-secret diagnostics for the configured Companies House API key."""
    cleaned = sanitize_api_key(
        raw if raw is not None else os.environ.get("COMPANIES_HOUSE_API_KEY", "")
    )
    well_formed = False
    if cleaned:
        try:
            well_formed = is_authorization_header_well_formed(
                build_authorization_header(cleaned), cleaned
            )
        except CompaniesHouseError:
            well_formed = False
    return {
        "configured": len(cleaned) > 0,
        "length": len(cleaned),
        "looks_like_uuid": bool(cleaned) and bool(_UUID_FULL_RE.fullmatch(cleaned)),
        "authorization_header_well_formed": well_formed,
    }


def looks_like_company_number(query: str) -> bool:
    return bool(re.fullmatch(r"[A-Za-z0-9]{6,8}", str(query or "").strip()))


def clean_number(company_number: str) -> str:
    number = str(company_number or "").strip().upper()
    if not re.fullmatch(r"[A-Z0-9]{6,8}", number):
        raise CompaniesHouseError("company number must be 6 to 8 alphanumeric characters")
    return number


def build_search_url(query: str, items_per_page: int = DEFAULT_SEARCH_PAGE_SIZE) -> str:
    cleaned = str(query or "").strip()
    if not cleaned:
        raise CompaniesHouseError("search query is empty")
    page_size = min(max(int(items_per_page or DEFAULT_SEARCH_PAGE_SIZE), 1), MAX_ITEMS_PER_PAGE)
    return (
        f"{API_BASE}/search/companies?"
        + urlencode({"q": cleaned, "items_per_page": str(page_size)})
    )


def build_company_url(company_number: str) -> str:
    number = clean_number(company_number)
    return f"{API_BASE}/company/{quote(number)}"


def build_officers_url(
    company_number: str, items_per_page: int = DEFAULT_OFFICERS_PAGE_SIZE
) -> str:
    number = clean_number(company_number)
    page_size = min(max(int(items_per_page or DEFAULT_OFFICERS_PAGE_SIZE), 1), MAX_ITEMS_PER_PAGE)
    return (
        f"{API_BASE}/company/{quote(number)}/officers?"
        + urlencode({"items_per_page": str(page_size)})
    )


def format_http_error(status: int, api_path: str, body_text: str, key: str) -> str:
    safe_path = str(api_path or "").split("?", 1)[0]
    detail = ""
    raw = str(body_text or "")
    if key:
        raw = raw.replace(key, "[redacted]")
    raw = raw.strip()
    if raw:
        try:
            parsed = json.loads(raw)
            detail = str(parsed.get("error") or parsed.get("message") or "").strip()
        except json.JSONDecodeError:
            detail = raw[:240]
    if key and detail:
        detail = detail.replace(key, "[redacted]")
    detail = re.sub(r"\s+", " ", detail).strip()
    if detail:
        return f"Companies House returned HTTP {status} for {safe_path}: {detail}"
    return f"Companies House returned HTTP {status} for {safe_path}"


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


def _profile_to_search_hit(profile: dict[str, Any]) -> dict[str, Any]:
    address = profile.get("registered_office_address") or {}
    snippet_parts = [
        address.get("address_line_1"),
        address.get("locality"),
        address.get("postal_code"),
    ]
    return {
        "title": profile.get("company_name"),
        "company_number": profile.get("company_number"),
        "company_status": profile.get("company_status"),
        "company_type": profile.get("type"),
        "address_snippet": ", ".join(part for part in snippet_parts if part) or None,
        "date_of_creation": profile.get("date_of_creation"),
    }


def _live_get(url: str) -> dict[str, Any]:
    key = api_key()
    if not key:
        raise CompaniesHouseError("COMPANIES_HOUSE_API_KEY is not set")
    if not url.startswith(API_BASE + "/"):
        raise CompaniesHouseError("refusing a Companies House URL outside the official API host")
    try:
        response = httpx.get(
            url,
            timeout=20.0,
            headers={
                "Accept": "application/json",
                "Authorization": build_authorization_header(key),
            },
        )
    except httpx.HTTPError as exc:
        raise CompaniesHouseError(f"Companies House request failed: {exc}") from exc
    if response.status_code == 404:
        return {}
    if response.status_code >= 400:
        raise CompaniesHouseError(
            format_http_error(response.status_code, url, response.text, key)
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

    if looks_like_company_number(cleaned):
        number = clean_number(cleaned)
        if sample:
            try:
                profile = _load_fixture(f"company_{number.lower()}.json")
                body = {"items": [_profile_to_search_hit(profile)]}
                source_url = f"fixture://companies_house/company/{number}"
            except CompaniesHouseError:
                body = _fixture_search(cleaned)
                source_url = "fixture://companies_house/search"
        else:
            profile = _live_get(build_company_url(number))
            if not profile.get("company_number"):
                raise CompaniesHouseError(f"company {number} was not found")
            body = {"items": [_profile_to_search_hit(profile)]}
            source_url = build_company_url(number)
        return _record(kind="company_search", source_url=source_url, body=body, sample=sample)

    if sample:
        body = _fixture_search(cleaned)
        source_url = "fixture://companies_house/search"
    else:
        source_url = build_search_url(cleaned, DEFAULT_SEARCH_PAGE_SIZE)
        body = _live_get(source_url)
    return _record(kind="company_search", source_url=source_url, body=body, sample=sample)


def fetch_company(company_number: str) -> dict[str, Any]:
    number = clean_number(company_number)
    sample = using_sample_data()
    if sample:
        body = _load_fixture(f"company_{number.lower()}.json")
        source_url = f"fixture://companies_house/company/{number}"
    else:
        source_url = build_company_url(number)
        body = _live_get(source_url)
        if not body:
            raise CompaniesHouseError(f"company {number} was not found")
    return _record(kind="company_profile", source_url=source_url, body=body, sample=sample)


def fetch_officers(company_number: str) -> dict[str, Any]:
    number = clean_number(company_number)
    sample = using_sample_data()
    if sample:
        body = _load_fixture(f"officers_{number.lower()}.json")
        source_url = f"fixture://companies_house/company/{number}/officers"
    else:
        source_url = build_officers_url(number, DEFAULT_OFFICERS_PAGE_SIZE)
        body = _live_get(source_url)
    return _record(kind="company_officers", source_url=source_url, body=body, sample=sample)
