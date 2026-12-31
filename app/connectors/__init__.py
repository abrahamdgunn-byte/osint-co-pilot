"""Source connectors approved for collection."""

from __future__ import annotations

from typing import Any

from app.connectors import companies_house, opensanctions

CONNECTORS = {
    companies_house.SOURCE_ID: companies_house,
    opensanctions.SOURCE_ID: opensanctions,
}


def get_connector(source_id: str):
    try:
        return CONNECTORS[source_id]
    except KeyError as exc:
        raise KeyError(f"unknown connector: {source_id}") from exc


def list_connectors() -> list[dict[str, Any]]:
    return [
        {
            "source_id": module.SOURCE_ID,
            "label": module.LABEL,
            "sample_data": module.using_sample_data(),
            "license": module.LICENSE,
            "attribution": module.ATTRIBUTION,
        }
        for module in CONNECTORS.values()
    ]
