import base64

from app.connectors import companies_house


def test_build_authorization_header_exact_for_known_uuid():
    uuid = "11111111-2222-3333-4444-555555555555"
    expected = "Basic " + base64.b64encode(f"{uuid}:".encode("utf-8")).decode("ascii")
    assert expected == "Basic MTExMTExMTEtMjIyMi0zMzMzLTQ0NDQtNTU1NTU1NTU1NTU1Og=="
    assert companies_house.build_authorization_header(uuid) == expected


def test_sanitize_api_key_extracts_uuid_from_paste_junk():
    uuid = "11111111-2222-3333-4444-555555555555"
    assert companies_house.sanitize_api_key(f'\u200b"{uuid}"\n') == uuid
    assert companies_house.sanitize_api_key(f"\u201c{uuid}\u201d") == uuid
    assert companies_house.sanitize_api_key(f"Basic {uuid}") == uuid
    assert companies_house.sanitize_api_key('  "abc123"\n') == "abc123"


def test_build_search_url_caps_page_size():
    url = companies_house.build_search_url("tesco", 10)
    assert url.startswith("https://api.company-information.service.gov.uk/search/companies?")
    assert "q=tesco" in url
    assert "items_per_page=10" in url
    assert "items_per_page=100" in companies_house.build_search_url("tesco", 1000)


def test_company_number_detection_and_direct_url():
    assert companies_house.looks_like_company_number("00445790") is True
    assert companies_house.looks_like_company_number("Northwind") is False
    assert companies_house.build_company_url("00445790").endswith("/company/00445790")


def test_search_by_company_number_uses_profile_endpoint(monkeypatch):
    monkeypatch.setenv("COMPANIES_HOUSE_API_KEY", "test-key\n")
    calls = []

    class FakeResponse:
        status_code = 200
        text = ""

        def json(self):
            return {
                "company_number": "00445790",
                "company_name": "TESCO PLC",
                "company_status": "active",
                "type": "plc",
                "date_of_creation": "1947-11-27",
            }

    def fake_get(url, timeout=20.0, headers=None, auth=None):
        calls.append({"url": url, "auth": auth, "headers": headers})
        return FakeResponse()

    monkeypatch.setattr(companies_house.httpx, "get", fake_get)
    result = companies_house.search_companies("00445790")
    assert result["sample"] is False
    assert result["body"]["items"][0]["company_number"] == "00445790"
    assert len(calls) == 1
    assert calls[0]["url"].endswith("/company/00445790")
    assert "/search/companies" not in calls[0]["url"]
    assert calls[0]["auth"] is None
    assert calls[0]["headers"]["Authorization"] == companies_house.build_authorization_header(
        "test-key"
    )


def test_name_search_uses_search_endpoint(monkeypatch):
    monkeypatch.setenv("COMPANIES_HOUSE_API_KEY", "test-key")
    calls = []

    class FakeResponse:
        status_code = 200
        text = ""

        def json(self):
            return {"items": [{"title": "TESCO PLC", "company_number": "00445790"}]}

    def fake_get(url, timeout=20.0, headers=None, auth=None):
        calls.append({"url": url, "auth": auth})
        return FakeResponse()

    monkeypatch.setattr(companies_house.httpx, "get", fake_get)
    companies_house.search_companies("tesco")
    assert "/search/companies?" in calls[0]["url"]
    assert "q=tesco" in calls[0]["url"]
    assert "items_per_page=10" in calls[0]["url"]


def test_format_http_error_includes_body_without_key():
    message = companies_house.format_http_error(
        400,
        "/search/companies?q=00445790",
        '{"error":"Invalid Authorization header","type":"ch:service"}',
        "secret-key-value",
    )
    assert "HTTP 400" in message
    assert "Invalid Authorization header" in message
    assert "secret-key-value" not in message
    assert "?q=" not in message


def test_describe_configured_key_shape_hides_value():
    assert companies_house.describe_configured_key_shape(
        "11111111-2222-3333-4444-555555555555"
    ) == {
        "configured": True,
        "length": 36,
        "looks_like_uuid": True,
        "authorization_header_well_formed": True,
    }
    assert companies_house.describe_configured_key_shape("this is not a key") == {
        "configured": True,
        "length": 17,
        "looks_like_uuid": False,
        "authorization_header_well_formed": True,
    }
    assert companies_house.describe_configured_key_shape("") == {
        "configured": False,
        "length": 0,
        "looks_like_uuid": False,
        "authorization_header_well_formed": False,
    }
    junked = companies_house.describe_configured_key_shape(
        '\u200b"11111111-2222-3333-4444-555555555555"\n'
    )
    assert junked["looks_like_uuid"] is True
    assert junked["length"] == 36
    assert junked["authorization_header_well_formed"] is True
