"""HTTP API and static UI for the Phase 1 vertical slice."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app import db, service
from app.connectors.companies_house import CompaniesHouseError
from app.connectors.opensanctions import OpenSanctionsError
from app.ledger import LedgerError
from app.report import ReportError

STATIC_DIR = Path(__file__).resolve().parent / "static"

app = FastAPI(title="OSINT Co-Pilot", version="0.1.0")
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.on_event("startup")
def startup() -> None:
    db.apply_schema()


class SearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=200)


class DecisionRequest(BaseModel):
    decision: str
    rationale: str = ""
    surviving_entity_key: str | None = None


class AchRequest(BaseModel):
    evidence_entry_id: int
    hypothesis: str
    score: str


class Claim(BaseModel):
    text: str
    citation_ids: list[int] = Field(default_factory=list)


class ReportRequest(BaseModel):
    title: str = "Investigation report"
    claims: list[Claim]


def _run(fn, *args, **kwargs):
    conn = db.connect()
    try:
        result = fn(conn, *args, **kwargs)
        conn.commit()
        return result
    except HTTPException:
        conn.rollback()
        raise
    except service.ServiceError as exc:
        conn.rollback()
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    except ReportError as exc:
        conn.rollback()
        raise HTTPException(
            status_code=400,
            detail={"message": str(exc), "problems": exc.problems},
        ) from exc
    except (CompaniesHouseError, OpenSanctionsError) as exc:
        conn.rollback()
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except LedgerError as exc:
        conn.rollback()
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


@app.get("/")
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/status")
def api_status() -> dict[str, Any]:
    return _run(service.status)


@app.post("/api/search")
def api_search(body: SearchRequest) -> dict[str, Any]:
    return _run(service.seed_search, body.query)


@app.get("/api/review")
def api_review() -> dict[str, Any]:
    return _run(service.review_queue)


@app.post("/api/review/assertions/{target_kind}/{assertion_id}")
def api_decide_assertion(target_kind: str, assertion_id: str, body: DecisionRequest) -> dict[str, Any]:
    return _run(
        service.decide_assertion,
        target_kind=target_kind,
        assertion_id=assertion_id,
        decision=body.decision,
        rationale=body.rationale,
    )


@app.post("/api/review/merges/{proposal_entry_id}")
def api_decide_merge(proposal_entry_id: int, body: DecisionRequest) -> dict[str, Any]:
    return _run(
        service.decide_merge,
        proposal_entry_id=proposal_entry_id,
        decision=body.decision,
        rationale=body.rationale,
        surviving_entity_key=body.surviving_entity_key,
    )


@app.get("/api/graph")
def api_graph() -> dict[str, Any]:
    return _run(service.graph)


@app.get("/api/entities/{entity_key:path}")
def api_entity(entity_key: str) -> dict[str, Any]:
    return _run(service.entity_evidence, entity_key)


@app.get("/api/timeline")
def api_timeline() -> list[dict[str, Any]]:
    return _run(service.timeline)


@app.get("/api/ach")
def api_ach() -> dict[str, Any]:
    return _run(service.ach_matrix)


@app.post("/api/ach")
def api_ach_score(body: AchRequest) -> dict[str, Any]:
    return _run(
        service.record_ach_judgment,
        evidence_entry_id=body.evidence_entry_id,
        hypothesis=body.hypothesis,
        score=body.score,
    )


@app.post("/api/report")
def api_report(body: ReportRequest) -> dict[str, str]:
    markdown = _run(
        service.build_report,
        body.title,
        [claim.model_dump() for claim in body.claims],
    )
    return {"markdown": markdown}


@app.get("/api/ledger")
def api_ledger() -> list[dict[str, Any]]:
    def _list(conn):
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, entry_type, source_id, source_url, recorded_at, payload
                FROM ledger_entries
                ORDER BY id
                """
            )
            return [service._jsonable(row) for row in cur.fetchall()]

    return _run(_list)
