import { getIdentity } from "../cursor/identity.js";
import { withTransaction } from "./db.js";
import { CompaniesHouseError } from "./companiesHouse.js";
import { OpenSanctionsError } from "./openSanctions.js";
import { LedgerError } from "./ledger.js";
import { ReportError } from "./report.js";
import { ServiceError } from "./service.js";

const SEARCH_WINDOW_MS = 5 * 60 * 1000;
const SEARCH_MAX_PER_WINDOW = 20;
/** @type {Map<string, number[]>} */
const searchHitsByCaller = new Map();

export function sendError(res, error) {
  if (error instanceof ServiceError) {
    res.status(error.statusCode).json({ detail: error.message });
    return;
  }
  if (error instanceof ReportError) {
    res.status(400).json({ detail: { message: error.message, problems: error.problems } });
    return;
  }
  if (error instanceof CompaniesHouseError || error instanceof OpenSanctionsError) {
    res.status(400).json({ detail: error.message });
    return;
  }
  if (error instanceof LedgerError) {
    res.status(500).json({ detail: error.message });
    return;
  }
  console.error(error);
  res.status(500).json({ detail: "internal error" });
}

/**
 * Require a verified Cursor app viewer (or the local simulated viewer).
 * Writes 401 and returns null when the caller is not verified.
 */
export async function requireCaller(req, res) {
  const identity = await getIdentity(req);
  res.setHeader("Cache-Control", "private, no-store");
  if (!identity.verified) {
    res.status(401).json({ detail: "unauthorized", reason: identity.reason });
    return null;
  }
  return identity;
}

/**
 * Cap paid upstream searches per caller. Returns true when the request may proceed.
 */
export function allowSearch(callerKey, now = Date.now()) {
  const key = String(callerKey || "anonymous");
  const cutoff = now - SEARCH_WINDOW_MS;
  const recent = (searchHitsByCaller.get(key) || []).filter((ts) => ts > cutoff);
  if (recent.length >= SEARCH_MAX_PER_WINDOW) {
    searchHitsByCaller.set(key, recent);
    return false;
  }
  recent.push(now);
  searchHitsByCaller.set(key, recent);
  return true;
}

/** Test helper: clear the in-memory search rate window. */
export function resetSearchRateLimit() {
  searchHitsByCaller.clear();
}

export async function run(req, res, fn) {
  const identity = await requireCaller(req, res);
  if (!identity) return;
  try {
    const result = await withTransaction(fn);
    res.status(200).json(result);
  } catch (error) {
    sendError(res, error);
  }
}
