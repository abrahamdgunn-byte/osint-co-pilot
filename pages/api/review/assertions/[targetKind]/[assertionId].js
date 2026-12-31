import { run } from "../../../../../lib/api.js";
import { decideAssertion } from "../../../../../lib/service.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ detail: "method not allowed" });
    return;
  }
  await run(req, res, (query) =>
    decideAssertion(query, {
      targetKind: String(req.query.targetKind),
      assertionId: String(req.query.assertionId),
      decision: String(req.body?.decision ?? ""),
      rationale: String(req.body?.rationale ?? ""),
    }),
  );
}
