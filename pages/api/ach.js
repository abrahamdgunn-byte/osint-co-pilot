import { run } from "../../lib/api.js";
import { achMatrix, recordAchJudgment } from "../../lib/service.js";

export default async function handler(req, res) {
  if (req.method === "GET") {
    await run(req, res, (query) => achMatrix(query));
    return;
  }
  if (req.method === "POST") {
    await run(req, res, (query) =>
      recordAchJudgment(query, {
        evidenceEntryId: Number(req.body?.evidence_entry_id),
        hypothesis: String(req.body?.hypothesis ?? ""),
        score: String(req.body?.score ?? ""),
      }),
    );
    return;
  }
  res.status(405).json({ detail: "method not allowed" });
}
