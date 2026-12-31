import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  namesLookSimilar,
  normalizeCompanyName,
  personKey,
  predictMerge,
} from "../../lib/entityResolution.js";
import { loadPairs, scorePairs } from "../../evaluation/harness.mjs";

describe("entity resolution", () => {
  it("normalizes company suffixes", () => {
    assert.equal(normalizeCompanyName("Northwind Analytics Ltd."), "northwind analytics");
    assert.equal(normalizeCompanyName("NORTHWIND ANALYTICS LIMITED"), "northwind analytics");
  });

  it("detects similar company names", () => {
    assert.equal(
      namesLookSimilar("NORTHWIND ANALYTICS LTD", "NORTHWIND ANALYTICS HOLDINGS LTD"),
      true,
    );
    assert.equal(
      namesLookSimilar("NORTHWIND ANALYTICS LTD", "UNRELATED SHIPPING LTD"),
      false,
    );
  });

  it("builds person keys from display names", () => {
    assert.equal(personKey("DOE, Jane"), "person:doe-jane");
  });

  it("predicts merges with the Phase 1 proposer rules", () => {
    assert.equal(
      predictMerge({
        left: "company:12345678",
        right: "company:12345678",
        left_name: "NORTHWIND ANALYTICS LTD",
        right_name: "NORTHWIND ANALYTICS LTD",
      }),
      true,
    );
    assert.equal(
      predictMerge({
        left: "company:12345678",
        right: "company:12345679",
        left_name: "NORTHWIND ANALYTICS LTD",
        right_name: "NORTHWIND ANALYTICS HOLDINGS LTD",
      }),
      true,
    );
    assert.equal(
      predictMerge({
        left: "person:jane-doe:12345678",
        right: "person:jane-doe:55550000",
        left_name: "DOE, Jane",
        right_name: "DOE, Jane",
      }),
      false,
    );
  });
});

describe("evaluation harness", () => {
  it("scores labeled pairs from live system predictions", async () => {
    const pairs = await loadPairs("evaluation/labeled_pairs.json");
    const metrics = scorePairs(pairs);
    assert.equal(metrics.true_positive, 1);
    assert.equal(metrics.false_positive, 1);
    assert.equal(metrics.false_negative, 1);
    assert.equal(metrics.true_negative, 2);
    assert.equal(metrics.precision, 0.5);
    assert.equal(metrics.recall, 0.5);
    assert.equal(metrics.f1, 0.5);
    assert.equal(metrics.false_merge_rate, 1 / 3);
  });
});
