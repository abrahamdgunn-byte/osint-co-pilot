"""Entity-resolution helpers shared by the seed workflow and evaluation harness.

Company merge proposals fire when company numbers differ but normalized names
look similar. Person keys are currently name-only (person:slug), so officers
who share a display name already collapse to one entity key.
"""

from __future__ import annotations

import re
from typing import Any


def normalize_company_name(name: str) -> str:
    text = name.casefold()
    text = re.sub(r"[^a-z0-9\s]", " ", text)
    text = re.sub(r"\b(ltd|limited|plc|llp|llc)\b", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def names_look_similar(left: str, right: str) -> bool:
    a = normalize_company_name(left)
    b = normalize_company_name(right)
    if not a or not b:
        return False
    if a == b:
        return True
    return a.startswith(b) or b.startswith(a)


def person_key(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.casefold()).strip("-")
    return f"person:{slug or 'unknown'}"


def predict_merge(pair: dict[str, Any]) -> bool:
    """Predict whether the Phase 1 merge proposer would treat two mentions as a match.

    Rules mirror app.service / lib.service:
    - identical entity keys are the same entity
    - distinct company:* keys with similar display names are merge candidates
    - all other pairs are not proposed
    """
    left = str(pair.get("left") or "")
    right = str(pair.get("right") or "")
    if not left or not right:
        return False
    if left == right:
        return True

    left_is_company = left.startswith("company:")
    right_is_company = right.startswith("company:")
    if left_is_company and right_is_company:
        return names_look_similar(
            str(pair.get("left_name") or ""),
            str(pair.get("right_name") or ""),
        )
    return False


def apply_system_predictions(pairs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    scored = []
    for pair in pairs:
        item = dict(pair)
        item["predicted_merge"] = predict_merge(pair)
        scored.append(item)
    return scored
