from app.connectors import companies_house


def test_sample_search_finds_northwind(monkeypatch):
    monkeypatch.delenv("COMPANIES_HOUSE_API_KEY", raising=False)
    result = companies_house.search_companies("Northwind")
    assert result["sample"] is True
    numbers = {item["company_number"] for item in result["body"]["items"]}
    assert numbers == {"12345678", "12345679"}


def test_sample_profile_and_officers(monkeypatch):
    monkeypatch.delenv("COMPANIES_HOUSE_API_KEY", raising=False)
    profile = companies_house.fetch_company("12345678")
    officers = companies_house.fetch_officers("12345678")
    assert profile["body"]["company_name"] == "NORTHWIND ANALYTICS LTD"
    assert officers["body"]["items"][0]["name"] == "DOE, Jane"
