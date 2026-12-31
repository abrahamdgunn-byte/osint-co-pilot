from evaluation.harness import load_pairs, score_pairs
from pathlib import Path


def test_sample_pairs_metrics():
    pairs = load_pairs(Path("evaluation/labeled_pairs.json"))
    metrics = score_pairs(pairs)
    assert metrics["true_positive"] == 1
    assert metrics["false_positive"] == 1
    assert metrics["false_negative"] == 1
    assert metrics["true_negative"] == 2
    assert metrics["precision"] == 0.5
    assert metrics["recall"] == 0.5
    assert metrics["f1"] == 0.5
    assert metrics["false_merge_rate"] == 1 / 3
