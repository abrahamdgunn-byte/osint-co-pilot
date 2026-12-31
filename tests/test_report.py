import pytest

from app.report import ReportError, generate_report


def test_report_includes_citations():
    markdown = generate_report(
        title="Seed review",
        claims=[{"text": "The company is active.", "citation_ids": [1]}],
        ledger_ids={1, 2},
    )
    assert "The company is active. [ledger:1]" in markdown


def test_report_refuses_uncited_claim():
    with pytest.raises(ReportError) as caught:
        generate_report(
            title="Seed review",
            claims=[{"text": "The company is active.", "citation_ids": []}],
            ledger_ids={1},
        )
    assert "no citation" in caught.value.problems[0]


def test_report_refuses_unknown_citation():
    with pytest.raises(ReportError) as caught:
        generate_report(
            title="Seed review",
            claims=[{"text": "The company is active.", "citation_ids": [99]}],
            ledger_ids={1},
        )
    assert "not in the ledger" in caught.value.problems[0]
