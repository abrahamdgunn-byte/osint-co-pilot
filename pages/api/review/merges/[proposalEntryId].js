import { run } from "../../../../lib/api.js";
import { decideMerge } from "../../../../lib/service.js";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ detail: "method not allowed" });
    return;
  }
  await run(req, res, (query) =>
    decideMerge(query, {
      proposalEntryId: Number(req.query.proposalEntryId),
      decision: String(req.body?.decision ?? ""),
      rationale: String(req.body?.rationale ?? ""),
      survivingEntityKey: req.body?.surviving_entity_key ?? null,
    }),
  );
}
