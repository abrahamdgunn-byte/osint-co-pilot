import pytest

from app import service
from app.report import ReportError


def _accept_all(conn):
    queue = service.review_queue(conn)
    for item in queue["entities"]:
        service.decide_assertion(
            conn,
            target_kind="entity_assertion",
            assertion_id=str(item["assertion_id"]),
            decision="accept",
            rationale="Accepted for the graph.",
        )
    for item in queue["relationships"]:
        service.decide_assertion(
            conn,
            target_kind="relationship_assertion",
            assertion_id=str(item["assertion_id"]),
            decision="accept",
            rationale="Accepted for the graph.",
        )
    for item in queue["merges"]:
        service.decide_merge(
            conn,
            proposal_entry_id=item["id"],
            decision="reject",
            rationale="Different company numbers.",
        )


def test_search_review_graph_and_cited_report(conn):
    result = service.seed_search(conn, "Northwind")
    conn.commit()
    assert result["sample_data"] is True
    assert len(result["hits"]) == 2
    assert result["merge_proposals"] == 1

    queue = service.review_queue(conn)
    assert queue["entities"]
    assert queue["relationships"]
    assert queue["merges"]

    _accept_all(conn)
    conn.commit()

    graph = service.graph(conn)
    names = {node["display_name"] for node in graph["nodes"]}
    assert "NORTHWIND ANALYTICS LTD" in names
    assert "DOE, Jane" in names
    assert graph["edges"]

    evidence = service.entity_evidence(conn, "company:12345678")
    assert evidence["evidence"]
    assert evidence["evidence"][0]["entry_hash"]

    report = service.build_report(
        conn,
        "Northwind",
        [
            {
                "text": "NORTHWIND ANALYTICS LTD appears in Companies House sample data.",
                "citation_ids": [evidence["evidence"][0]["id"]],
            }
        ],
    )
    assert "ledger:" in report

    with pytest.raises(ReportError):
        service.build_report(
            conn,
            "Northwind",
            [{"text": "An uncited claim.", "citation_ids": []}],
        )
