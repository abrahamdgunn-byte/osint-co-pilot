import { withTransaction } from "../../lib/db.js";
import { allowSearch, requireCaller, sendError } from "../../lib/api.js";
import { seedSearch } from "../../lib/service.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ detail: "method not allowed" });
    return;
  }
  const identity = await requireCaller(req, res);
  if (!identity) return;

  const queryText = String(req.body?.query ?? "").trim();
  if (!queryText || queryText.length > 200) {
    res.status(400).json({ detail: "query must be between 1 and 200 characters" });
    return;
  }
  if (!allowSearch(identity.sub)) {
    res.status(429).json({ detail: "search rate limit exceeded; try again in a few minutes" });
    return;
  }
  try {
    const result = await withTransaction((query) => seedSearch(query, queryText));
    res.status(200).json(result);
  } catch (error) {
    sendError(res, error);
  }
}
