import { withTransaction } from "../../lib/db.js";
import { requireCaller, sendError } from "../../lib/api.js";
import { buildReport } from "../../lib/service.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ detail: "method not allowed" });
    return;
  }
  const identity = await requireCaller(req, res);
  if (!identity) return;
  try {
    const markdown = await withTransaction((query) =>
      buildReport(query, String(req.body?.title ?? ""), req.body?.claims ?? []),
    );
    res.status(200).json({ markdown });
  } catch (error) {
    sendError(res, error);
  }
}
