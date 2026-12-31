import { run } from "../../lib/api.js";
import { listLedger } from "../../lib/service.js";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.status(405).json({ detail: "method not allowed" });
    return;
  }
  await run(req, res, (query) => listLedger(query));
}
