import { run } from "../../lib/api.js";
import { seedSearch } from "../../lib/service.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ detail: "method not allowed" });
    return;
  }
  const queryText = String(req.body?.query ?? "").trim();
  if (!queryText || queryText.length > 200) {
    res.status(400).json({ detail: "query must be between 1 and 200 characters" });
    return;
  }
  await run(res, (query) => seedSearch(query, queryText));
}
