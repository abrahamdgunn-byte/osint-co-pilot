from app.connectors import list_connectors, opensanctions
from app import service


def test_sample_opensanctions_match(monkeypatch):
    monkeypatch.delenv("OPENSANCTIONS_API_KEY", raising=False)
    assert opensanctions.using_sample_data() is True
    record = opensanctions.match_entities(
        [
            {"schema": "Person", "name": "DOE, Jane"},
            {
                "schema": "Company",
                "name": "NORTHWIND ANALYTICS LTD",
                "company_number": "12345678",
            },
        ]
    )
    assert record["sample"] is True
    assert record["license"]["spdx"] == "CC-BY-NC-4.0"
    assert "OpenSanctions" in record["attribution"]
    matches = opensanctions.flatten_matches(record)
    assert len(matches) == 1
    assert matches[0]["result"]["id"] == "os-sample-jane-doe"


def test_connector_registry_lists_both_sources():
    ids = sorted(connector["source_id"] for connector in list_connectors())
    assert ids == ["companies_house", "opensanctions"]


def test_seed_search_queues_opensanctions_assertions(conn, monkeypatch):
    monkeypatch.delenv("COMPANIES_HOUSE_API_KEY", raising=False)
    monkeypatch.delenv("OPENSANCTIONS_API_KEY", raising=False)
    result = service.seed_search(conn, "Northwind")
    conn.commit()
    assert result["opensanctions"]["proposed_entities"] == 1
    assert result["opensanctions"]["proposed_relationships"] == 1

    queue = service.review_queue(conn)
    os_entities = [
        item for item in queue["entities"] if str(item["entity_key"]).startswith("opensanctions:")
    ]
    os_rels = [
        item
        for item in queue["relationships"]
        if item["relationship_type"] == "possible_sanctions_match"
    ]
    assert len(os_entities) == 1
    assert os_entities[0]["review_status"] == "pending"
    assert len(os_rels) == 1
    assert os_rels[0]["review_status"] == "pending"

    with conn.cursor() as cur:
        cur.execute(
            "SELECT payload FROM ledger_entries WHERE id = %s",
            (result["opensanctions"]["evidence_id"],),
        )
        payload = cur.fetchone()["payload"]
    assert payload["license"]["spdx"] == "CC-BY-NC-4.0"
    assert "OpenSanctions" in payload["attribution"]
