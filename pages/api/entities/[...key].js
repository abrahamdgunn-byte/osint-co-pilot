import { run } from "../../../lib/api.js";
import { entityEvidence } from "../../../lib/service.js";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.status(405).json({ detail: "method not allowed" });
    return;
  }
  const parts = req.query.key;
  const entityKey = Array.isArray(parts) ? parts.join("/") : String(parts ?? "");
  await run(req, res, (query) => entityEvidence(query, decodeURIComponent(entityKey)));
}
