import { readFile } from "node:fs/promises";
import path from "node:path";

const API_BASE = "https://api.company-information.service.gov.uk";
export const SOURCE_ID = "companies_house";
export const LABEL = "Companies House";
export const LICENSE = {
  spdx: "OGL-UK-3.0",
  name: "Open Government Licence v3.0",
  url: "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
  use: "attribution-required",
};
export const ATTRIBUTION =
  "Contains public sector information licensed under the Open Government Licence v3.0. Source: Companies House.";

export class CompaniesHouseError extends Error {}

function apiKey() {
  return process.env.COMPANIES_HOUSE_API_KEY?.trim() ?? "";
}

export function usingSampleData() {
  return apiKey() === "";
}

async function loadFixture(name) {
  const file = path.join(process.cwd(), "fixtures", "companies_house", name);
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    throw new CompaniesHouseError(`sample fixture missing: ${name}`);
  }
}

async function fixtureSearch(query) {
  const catalog = await loadFixture("search_northwind.json");
  const needle = query.trim().toLowerCase();
  const items = (catalog.items ?? []).filter((item) => {
    const title = String(item.title ?? "").toLowerCase();
    const number = String(item.company_number ?? "").toLowerCase();
    return needle && (title.includes(needle) || number === needle || number.includes(needle));
  });
  return { items };
}

async function liveGet(apiPath, params) {
  const key = apiKey();
  if (!key) throw new CompaniesHouseError("COMPANIES_HOUSE_API_KEY is not set");
  const url = new URL(apiPath, `${API_BASE}/`);
  if (url.origin !== API_BASE) {
    throw new CompaniesHouseError("refusing a Companies House URL outside the official API host");
  }
  if (params) {
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  }
  let response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/json",
        Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`,
      },
    });
  } catch (error) {
    throw new CompaniesHouseError(`Companies House request failed: ${error.message}`);
  }
  if (response.status === 404) return {};
  if (!response.ok) {
    throw new CompaniesHouseError(`Companies House returned HTTP ${response.status} for ${apiPath}`);
  }
  const data = await response.json();
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new CompaniesHouseError("Companies House returned a non-object response");
  }
  return data;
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

function cleanNumber(companyNumber) {
  const number = companyNumber.trim().toUpperCase();
  if (!/^[A-Z0-9]+$/.test(number)) {
    throw new CompaniesHouseError("company number must be alphanumeric");
  }
  return number;
}

export async function searchCompanies(query) {
  const cleaned = query.trim();
  if (!cleaned) throw new CompaniesHouseError("search query is empty");
  const sample = usingSampleData();
  if (sample) {
    return record("company_search", "fixture://companies_house/search", await fixtureSearch(cleaned), true);
  }
  const body = await liveGet("/search/companies", { q: cleaned, items_per_page: "10" });
  return record(
    "company_search",
    `${API_BASE}/search/companies?q=${encodeURIComponent(cleaned)}`,
    body,
    false,
  );
}

export async function fetchCompany(companyNumber) {
  const number = cleanNumber(companyNumber);
  const sample = usingSampleData();
  if (sample) {
    return record(
      "company_profile",
      `fixture://companies_house/company/${number}`,
      await loadFixture(`company_${number.toLowerCase()}.json`),
      true,
    );
  }
  const body = await liveGet(`/company/${encodeURIComponent(number)}`);
  if (!body.company_number) throw new CompaniesHouseError(`company ${number} was not found`);
  return record("company_profile", `${API_BASE}/company/${encodeURIComponent(number)}`, body, false);
}

export async function fetchOfficers(companyNumber) {
  const number = cleanNumber(companyNumber);
  const sample = usingSampleData();
  if (sample) {
    return record(
      "company_officers",
      `fixture://companies_house/company/${number}/officers`,
      await loadFixture(`officers_${number.toLowerCase()}.json`),
      true,
    );
  }
  const body = await liveGet(`/company/${encodeURIComponent(number)}/officers`, {
    items_per_page: "50",
  });
  return record(
    "company_officers",
    `${API_BASE}/company/${encodeURIComponent(number)}/officers`,
    body,
    false,
  );
}
