import { withTransaction } from "./db.js";
import { CompaniesHouseError } from "./companiesHouse.js";
import { OpenSanctionsError } from "./openSanctions.js";
import { LedgerError } from "./ledger.js";
import { ReportError } from "./report.js";
import { ServiceError } from "./service.js";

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

export async function run(res, fn) {
  try {
    const result = await withTransaction(fn);
    res.status(200).json(result);
  } catch (error) {
    sendError(res, error);
  }
}
