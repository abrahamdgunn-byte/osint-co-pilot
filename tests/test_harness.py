from pathlib import Path

from app.entity_resolution import predict_merge
from evaluation.harness import load_pairs, score_pairs


def test_sample_pairs_metrics_from_system_predictions():
    pairs = load_pairs(Path("evaluation/labeled_pairs.json"), use_system_predictions=True)
    metrics = score_pairs(pairs)
    assert metrics["true_positive"] == 1
    assert metrics["false_positive"] == 1
    assert metrics["false_negative"] == 1
    assert metrics["true_negative"] == 2
    assert metrics["precision"] == 0.5
    assert metrics["recall"] == 0.5
    assert metrics["f1"] == 0.5
    assert metrics["false_merge_rate"] == 1 / 3


def test_system_predictions_match_proposer_rules():
    pairs = load_pairs(Path("evaluation/labeled_pairs.json"), use_system_predictions=True)
    by_id = {pair["pair_id"]: pair for pair in pairs}
    assert by_id["same-company-number"]["predicted_merge"] is True
    assert by_id["similar-name-different-company"]["predicted_merge"] is True
    assert by_id["officer-and-unrelated-company"]["predicted_merge"] is False
    assert by_id["missed-same-officer"]["predicted_merge"] is False
    assert by_id["distinct-companies"]["predicted_merge"] is False


def test_predict_merge_requires_similar_company_names():
    assert (
        predict_merge(
            {
                "left": "company:1",
                "right": "company:2",
                "left_name": "NORTHWIND ANALYTICS LTD",
                "right_name": "NORTHWIND ANALYTICS HOLDINGS LTD",
            }
        )
        is True
    )
    assert (
        predict_merge(
            {
                "left": "company:1",
                "right": "company:2",
                "left_name": "NORTHWIND ANALYTICS LTD",
                "right_name": "UNRELATED SHIPPING LTD",
            }
        )
        is False
    )
