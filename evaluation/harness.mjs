#!/usr/bin/env node
/**
 * Score labeled entity-resolution pairs using the Next.js merge-proposer rules.
 *
 * Default: fill predicted_merge from lib/entityResolution.js.
 * Pass --recorded to score predicted_merge values already stored in the file.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applySystemPredictions } from "../lib/entityResolution.js";

function asBool(value, field, pairId) {
  if (typeof value === "boolean") return value;
  throw new Error(`pair ${pairId}: ${field} must be a boolean`);
}

export async function loadPairs(filePath, { useSystemPredictions = true } = {}) {
  const raw = JSON.parse(await readFile(filePath, "utf8"));
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("labeled pairs must be a non-empty JSON array");
  }
  const pairs = raw.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`pair at index ${index} must be an object`);
    }
    const pairId = String(item.pair_id ?? index);
    const pair = {
      pair_id: pairId,
      left: String(item.left ?? ""),
      right: String(item.right ?? ""),
      left_name: String(item.left_name ?? ""),
      right_name: String(item.right_name ?? ""),
      same_entity: asBool(item.same_entity, "same_entity", pairId),
    };
    if ("predicted_merge" in item) {
      pair.predicted_merge = asBool(item.predicted_merge, "predicted_merge", pairId);
    }
    return pair;
  });

  if (useSystemPredictions) return applySystemPredictions(pairs);

  for (const pair of pairs) {
    if (!("predicted_merge" in pair)) {
      throw new Error(`pair ${pair.pair_id}: predicted_merge is required with --recorded`);
    }
  }
  return pairs;
}

export function scorePairs(pairs) {
  let truePositive = 0;
  let falsePositive = 0;
  let falseNegative = 0;
  let trueNegative = 0;

  for (const pair of pairs) {
    const actual = pair.same_entity;
    const predicted = pair.predicted_merge;
    if (predicted && actual) truePositive += 1;
    else if (predicted && !actual) falsePositive += 1;
    else if (!predicted && actual) falseNegative += 1;
    else trueNegative += 1;
  }

  const predictedPositive = truePositive + falsePositive;
  const actualPositive = truePositive + falseNegative;
  const actualNegative = falsePositive + trueNegative;

  const precision = predictedPositive ? truePositive / predictedPositive : 0;
  const recall = actualPositive ? truePositive / actualPositive : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  const falseMergeRate = actualNegative ? falsePositive / actualNegative : 0;

  return {
    pairs: pairs.length,
    true_positive: truePositive,
    false_positive: falsePositive,
    false_negative: falseNegative,
    true_negative: trueNegative,
    precision,
    recall,
    f1,
    false_merge_rate: falseMergeRate,
  };
}

export function formatReport(metrics) {
  return [
    `pairs: ${metrics.pairs}`,
    `true_positive: ${metrics.true_positive}`,
    `false_positive: ${metrics.false_positive}`,
    `false_negative: ${metrics.false_negative}`,
    `true_negative: ${metrics.true_negative}`,
    `precision: ${metrics.precision.toFixed(4)}`,
    `recall: ${metrics.recall.toFixed(4)}`,
    `f1: ${metrics.f1.toFixed(4)}`,
    `false_merge_rate: ${metrics.false_merge_rate.toFixed(4)}`,
  ].join("\n");
}

async function main(argv) {
  const args = [...argv];
  const asJson = args.includes("--json");
  const recorded = args.includes("--recorded");
  const positional = args.filter((arg) => !arg.startsWith("--"));
  if (positional.length !== 1) {
    console.error("usage: node evaluation/harness.mjs <pairs.json> [--json] [--recorded]");
    return 1;
  }

  try {
    const pairs = await loadPairs(positional[0], { useSystemPredictions: !recorded });
    const metrics = scorePairs(pairs);
    if (asJson) console.log(JSON.stringify(metrics, null, 2));
    else console.log(formatReport(metrics));
    return 0;
  } catch (error) {
    console.error(`harness error: ${error.message}`);
    return 1;
  }
}

const isDirectRun = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  process.exit(await main(process.argv.slice(2)));
}
