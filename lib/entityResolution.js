/**
 * Entity-resolution helpers used by the seed workflow and the evaluation harness.
 *
 * Company merge proposals fire when company numbers differ but normalized names
 * look similar. Person keys are currently name-only (person:slug), so officers
 * who share a display name already collapse to one entity key.
 */

export function normalizeCompanyName(name) {
  return String(name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\b(ltd|limited|plc|llp|llc)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function namesLookSimilar(left, right) {
  const a = normalizeCompanyName(left);
  const b = normalizeCompanyName(right);
  if (!a || !b) return false;
  if (a === b) return true;
  return a.startsWith(b) || b.startsWith(a);
}

export function personKey(name) {
  const slug = String(name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `person:${slug || "unknown"}`;
}

/**
 * Predict whether the current Phase 1 merge proposer would treat two mentions
 * as the same entity or as a merge candidate.
 *
 * Rules mirror lib/service.js:
 * - identical entity keys are the same entity
 * - distinct company:* keys with similar display names are merge candidates
 * - all other pairs are not proposed
 */
export function predictMerge(pair) {
  const left = String(pair.left ?? "");
  const right = String(pair.right ?? "");
  if (!left || !right) return false;
  if (left === right) return true;

  const leftIsCompany = left.startsWith("company:");
  const rightIsCompany = right.startsWith("company:");
  if (leftIsCompany && rightIsCompany) {
    return namesLookSimilar(pair.left_name ?? "", pair.right_name ?? "");
  }
  return false;
}

export function applySystemPredictions(pairs) {
  return pairs.map((pair) => ({
    ...pair,
    predicted_merge: predictMerge(pair),
  }));
}
