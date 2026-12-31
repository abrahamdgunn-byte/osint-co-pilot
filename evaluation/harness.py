#!/usr/bin/env python3
"""Score labeled entity-resolution pairs.

Each pair records whether two mentions are the same entity. By default the
harness fills predicted_merge from the live Phase 1 merge-proposer rules in
app.entity_resolution. Pass --recorded to score a file that already stores
predicted_merge values.

Positive class: a predicted merge.

- precision = true merges / predicted merges
- recall = true merges / pairs that are the same entity
- F1 = harmonic mean of precision and recall
- false-merge rate = predicted merges among pairs that are not the same entity
  / pairs that are not the same entity

A zero denominator yields 0.0 for that metric.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.entity_resolution import apply_system_predictions


def _as_bool(value: Any, field: str, pair_id: str) -> bool:
    if isinstance(value, bool):
        return value
    raise ValueError(f"pair {pair_id}: {field} must be a boolean")


def load_pairs(path: Path, *, use_system_predictions: bool = True) -> list[dict[str, Any]]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, list) or not raw:
        raise ValueError("labeled pairs must be a non-empty JSON array")
    pairs = []
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            raise ValueError(f"pair at index {index} must be an object")
        pair_id = str(item.get("pair_id", index))
        pair = {
            "pair_id": pair_id,
            "left": str(item.get("left") or ""),
            "right": str(item.get("right") or ""),
            "left_name": str(item.get("left_name") or ""),
            "right_name": str(item.get("right_name") or ""),
            "same_entity": _as_bool(item.get("same_entity"), "same_entity", pair_id),
        }
        if "predicted_merge" in item:
            pair["predicted_merge"] = _as_bool(
                item.get("predicted_merge"), "predicted_merge", pair_id
            )
        pairs.append(pair)

    if use_system_predictions:
        return apply_system_predictions(pairs)

    for pair in pairs:
        if "predicted_merge" not in pair:
            raise ValueError(
                f"pair {pair['pair_id']}: predicted_merge is required with --recorded"
            )
    return pairs


def score_pairs(pairs: list[dict[str, Any]]) -> dict[str, float | int]:
    true_positive = false_positive = false_negative = true_negative = 0
    for pair in pairs:
        actual = pair["same_entity"]
        predicted = pair["predicted_merge"]
        if predicted and actual:
            true_positive += 1
        elif predicted and not actual:
            false_positive += 1
        elif not predicted and actual:
            false_negative += 1
        else:
            true_negative += 1

    predicted_positive = true_positive + false_positive
    actual_positive = true_positive + false_negative
    actual_negative = false_positive + true_negative

    precision = true_positive / predicted_positive if predicted_positive else 0.0
    recall = true_positive / actual_positive if actual_positive else 0.0
    f1 = (
        2 * precision * recall / (precision + recall)
        if (precision + recall)
        else 0.0
    )
    false_merge_rate = false_positive / actual_negative if actual_negative else 0.0

    return {
        "pairs": len(pairs),
        "true_positive": true_positive,
        "false_positive": false_positive,
        "false_negative": false_negative,
        "true_negative": true_negative,
        "precision": precision,
        "recall": recall,
        "f1": f1,
        "false_merge_rate": false_merge_rate,
    }


def format_report(metrics: dict[str, float | int]) -> str:
    lines = [
        f"pairs: {metrics['pairs']}",
        f"true_positive: {metrics['true_positive']}",
        f"false_positive: {metrics['false_positive']}",
        f"false_negative: {metrics['false_negative']}",
        f"true_negative: {metrics['true_negative']}",
        f"precision: {metrics['precision']:.4f}",
        f"recall: {metrics['recall']:.4f}",
        f"f1: {metrics['f1']:.4f}",
        f"false_merge_rate: {metrics['false_merge_rate']:.4f}",
    ]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pairs", type=Path, help="JSON file of labeled pairs")
    parser.add_argument("--json", action="store_true", help="print metrics as JSON")
    parser.add_argument(
        "--recorded",
        action="store_true",
        help="score predicted_merge values stored in the file instead of the live proposer",
    )
    args = parser.parse_args(argv)

    try:
        metrics = score_pairs(
            load_pairs(args.pairs, use_system_predictions=not args.recorded)
        )
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"harness error: {exc}", file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(metrics, indent=2))
    else:
        print(format_report(metrics))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
