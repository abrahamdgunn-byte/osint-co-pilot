/**
 * OpenSanctions connector (non-commercial Creative Commons Attribution-NonCommercial 4.0).
 *
 * Live match calls need OPENSANCTIONS_API_KEY. When that variable is unset, the
 * connector uses labeled sample fixtures under fixtures/opensanctions/.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";

const API_BASE = "https://api.opensanctions.org";
export const SOURCE_ID = "opensanctions";
export const LABEL = "OpenSanctions";
export const LICENSE = {
  spdx: "CC-BY-NC-4.0",
  name: "Creative Commons Attribution-NonCommercial 4.0 International",
  url: "https://creativecommons.org/licenses/by-nc/4.0/",
  use: "non-commercial",
};
export const ATTRIBUTION =
  "OpenSanctions (https://www.opensanctions.org/), Creative Commons Attribution-NonCommercial 4.0.";

export class OpenSanctionsError extends Error {}

function apiKey() {
  return process.env.OPENSANCTIONS_API_KEY?.trim() ?? "";
}

export function usingSampleData() {
  return apiKey() === "";
}

async function loadFixture(name) {
  const file = path.join(process.cwd(), "fixtures", "opensanctions", name);
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    throw new OpenSanctionsError(`sample fixture missing: ${name}`);
  }
}

function record(kind, sourceUrl, body, sample) {
  return {
    kind,
    source_id: SOURCE_ID,
    source_url: sourceUrl,
    retrieved_at: new Date().toISOString(),
    sample,
    body,
    license: LICENSE,
    attribution: ATTRIBUTION,
  };
}

function queryKey(entity) {
  const schema = String(entity.schema || "Thing");
  const name = String(entity.name || "").trim().toLowerCase();
  const companyNumber = String(entity.company_number || "").trim().toLowerCase();
  return `${schema}:${companyNumber || name}`;
}

async function fixtureMatch(entities) {
  const catalog = await loadFixture("match_catalog.json");
  const responses = {};
  for (const entity of entities) {
    const key = queryKey(entity);
    const hit = catalog.queries?.[key] ?? { results: [] };
    responses[key] = {
      query: entity,
      results: hit.results ?? [],
    };
  }
  return { responses };
}

async function liveMatch(entities) {
  const key = apiKey();
  if (!key) throw new OpenSanctionsError("OPENSANCTIONS_API_KEY is not set");

  const queries = {};
  for (const entity of entities) {
    const id = queryKey(entity);
    const schema = entity.schema === "Company" ? "Company" : "Person";
    const properties = { name: [entity.name] };
    if (entity.company_number) properties.registrationNumber = [entity.company_number];
    if (entity.nationality) properties.nationality = [entity.nationality];
    queries[id] = { schema, properties };
  }

  const url = new URL(`/match/default`, `${API_BASE}/`);
  if (url.origin !== API_BASE) {
    throw new OpenSanctionsError("refusing an OpenSanctions URL outside the official API host");
  }

  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `ApiKey ${key}`,
      },
      body: JSON.stringify({ queries }),
    });
  } catch (error) {
    throw new OpenSanctionsError(`OpenSanctions request failed: ${error.message}`);
  }
  if (!response.ok) {
    throw new OpenSanctionsError(`OpenSanctions returned HTTP ${response.status}`);
  }
  const data = await response.json();
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new OpenSanctionsError("OpenSanctions returned a non-object response");
  }
  return data;
}

/**
 * Screen one or more seed entities against OpenSanctions.
 * @param {Array<{ schema: string, name: string, company_number?: string, nationality?: string }>} entities
 */
export async function matchEntities(entities) {
  const cleaned = (entities ?? [])
    .map((entity) => ({
      schema: entity.schema === "Company" ? "Company" : "Person",
      name: String(entity.name ?? "").trim(),
      company_number: entity.company_number ? String(entity.company_number).trim() : undefined,
      nationality: entity.nationality ? String(entity.nationality).trim() : undefined,
    }))
    .filter((entity) => entity.name);
  if (!cleaned.length) {
    throw new OpenSanctionsError("at least one named entity is required for OpenSanctions matching");
  }

  const sample = usingSampleData();
  if (sample) {
    return record(
      "sanctions_match",
      "fixture://opensanctions/match",
      await fixtureMatch(cleaned),
      true,
    );
  }
  return record(
    "sanctions_match",
    `${API_BASE}/match/default`,
    await liveMatch(cleaned),
    false,
  );
}

export function flattenMatches(record) {
  const responses = record?.body?.responses ?? {};
  const matches = [];
  for (const [queryId, response] of Object.entries(responses)) {
    const query = response.query ?? {};
    for (const result of response.results ?? []) {
      matches.push({
        query_id: queryId,
        query,
        result,
      });
    }
  }
  return matches;
}
