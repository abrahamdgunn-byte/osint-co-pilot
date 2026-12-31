export class ReportError extends Error {
  constructor(message, problems) {
    super(message);
    this.problems = problems ?? [message];
  }
}

export function generateReport({ title, claims, ledgerIds }) {
  const cleanedTitle = String(title ?? "").trim() || "Investigation report";
  if (!Array.isArray(claims) || claims.length === 0) {
    throw new ReportError("a report needs at least one claim");
  }

  const problems = [];
  const rendered = [];

  claims.forEach((claim, index) => {
    const number = index + 1;
    const text = String(claim?.text ?? "").trim();
    const citations = claim?.citation_ids ?? [];
    if (!text) {
      problems.push(`claim ${number} is empty`);
      return;
    }
    if (!Array.isArray(citations) || citations.length === 0) {
      problems.push(`claim ${number} has no citation: ${text}`);
      return;
    }
    const normalized = [];
    let bad = false;
    for (const raw of citations) {
      const citationId = Number(raw);
      if (!Number.isInteger(citationId)) {
        problems.push(`claim ${number} has a non-numeric citation: ${raw}`);
        bad = true;
        continue;
      }
      if (!ledgerIds.has(citationId)) {
        problems.push(`claim ${number} cites ledger entry ${citationId}, which is not in the ledger`);
        bad = true;
        continue;
      }
      normalized.push(citationId);
    }
    if (bad || normalized.length === 0) return;
    const cites = normalized.map((id) => `ledger:${id}`).join(", ");
    rendered.push(`- ${text} [${cites}]`);
  });

  if (problems.length) {
    throw new ReportError("report refused: every claim must cite a ledger entry", problems);
  }

  return [
    `# ${cleanedTitle}`,
    "",
    "Each claim cites the evidence ledger. Uncited claims are refused.",
    "",
    "## Claims",
    "",
    ...rendered,
    "",
  ].join("\n");
}
