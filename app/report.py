"""Markdown report generator that refuses uncited claims."""

from __future__ import annotations

from typing import Any


class ReportError(Exception):
    """Raised when a report cannot be generated."""

    def __init__(self, message: str, problems: list[str] | None = None):
        super().__init__(message)
        self.problems = problems or [message]


def generate_report(
    *,
    title: str,
    claims: list[dict[str, Any]],
    ledger_ids: set[int],
) -> str:
    cleaned_title = title.strip() or "Investigation report"
    if not claims:
        raise ReportError("a report needs at least one claim")

    problems: list[str] = []
    rendered: list[str] = []

    for index, claim in enumerate(claims, start=1):
        text = str(claim.get("text", "")).strip()
        citations = claim.get("citation_ids") or []
        if not text:
            problems.append(f"claim {index} is empty")
            continue
        if not isinstance(citations, list) or len(citations) == 0:
            problems.append(f"claim {index} has no citation: {text}")
            continue
        normalized: list[int] = []
        bad = False
        for raw in citations:
            try:
                citation_id = int(raw)
            except (TypeError, ValueError):
                problems.append(f"claim {index} has a non-numeric citation: {raw}")
                bad = True
                continue
            if citation_id not in ledger_ids:
                problems.append(
                    f"claim {index} cites ledger entry {citation_id}, which is not in the ledger"
                )
                bad = True
                continue
            normalized.append(citation_id)
        if bad or not normalized:
            continue
        cites = ", ".join(f"ledger:{citation_id}" for citation_id in normalized)
        rendered.append(f"- {text} [{cites}]")

    if problems:
        raise ReportError("report refused: every claim must cite a ledger entry", problems)

    lines = [
        f"# {cleaned_title}",
        "",
        "Each claim cites the evidence ledger. Uncited claims are refused.",
        "",
        "## Claims",
        "",
        *rendered,
        "",
    ]
    return "\n".join(lines)
