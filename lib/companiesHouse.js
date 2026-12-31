/**
 * Companies House connector.
 *
 * Live calls go only to api.company-information.service.gov.uk.
 * When COMPANIES_HOUSE_API_KEY is unset, recorded fixtures are used and marked as sample data.
 *
 * Auth: HTTP Basic with the API key as the username and an empty password
 * (Authorization: Basic base64("KEY:")). A malformed Basic header yields HTTP 400
 * from Companies House ("Invalid Authorization header"), not 401.
 */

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

/** Max items_per_page accepted by Companies House public data endpoints. */
export const MAX_ITEMS_PER_PAGE = 100;
const DEFAULT_SEARCH_PAGE_SIZE = 10;
const DEFAULT_OFFICERS_PAGE_SIZE = 50;

export class CompaniesHouseError extends Error {}

/**
 * Normalize a Companies House API key for Basic auth.
 * Strips surrounding quotes and control whitespace that produce HTTP 400
 * "Invalid Authorization header" responses.
 */
export function sanitizeApiKey(raw) {
  let key = String(raw ?? "").trim();
  if (
    (key.startsWith('"') && key.endsWith('"') && key.length >= 2) ||
    (key.startsWith("'") && key.endsWith("'") && key.length >= 2)
  ) {
    key = key.slice(1, -1).trim();
  }
  return key.replace(/[\u0000-\u001F\u007F]/g, "").trim();
}

function apiKey() {
  return sanitizeApiKey(process.env.COMPANIES_HOUSE_API_KEY);
}

export function usingSampleData() {
  return apiKey() === "";
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Non-secret diagnostics for the configured Companies House API key.
 * Never include the key value itself.
 */
export function describeConfiguredKeyShape(raw = process.env.COMPANIES_HOUSE_API_KEY) {
  const cleaned = sanitizeApiKey(raw);
  return {
    configured: cleaned.length > 0,
    length: cleaned.length,
    looks_like_uuid: cleaned.length > 0 ? UUID_RE.test(cleaned) : false,
  };
}

/** Build the Basic auth header value for a Companies House API key (no "Basic " prefix). */
export function basicAuthToken(key) {
  const cleaned = sanitizeApiKey(key);
  if (!cleaned) throw new CompaniesHouseError("COMPANIES_HOUSE_API_KEY is not set");
  return Buffer.from(`${cleaned}:`, "utf8").toString("base64");
}

/**
 * True when the query looks like a full UK company number (letters and digits, 6 to 8 chars).
 * Known numbers should use GET /company/{company_number}, not /search/companies.
 */
export function looksLikeCompanyNumber(query) {
  return /^[A-Z0-9]{6,8}$/i.test(String(query ?? "").trim());
}

export function cleanNumber(companyNumber) {
  const number = String(companyNumber ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9]{6,8}$/.test(number)) {
    throw new CompaniesHouseError("company number must be 6 to 8 alphanumeric characters");
  }
  return number;
}

export function buildSearchUrl(query, itemsPerPage = DEFAULT_SEARCH_PAGE_SIZE) {
  const cleaned = String(query ?? "").trim();
  if (!cleaned) throw new CompaniesHouseError("search query is empty");
  const pageSize = Math.min(Math.max(Number(itemsPerPage) || DEFAULT_SEARCH_PAGE_SIZE, 1), MAX_ITEMS_PER_PAGE);
  const url = new URL("/search/companies", `${API_BASE}/`);
  url.searchParams.set("q", cleaned);
  url.searchParams.set("items_per_page", String(pageSize));
  return url;
}

export function buildCompanyUrl(companyNumber) {
  const number = cleanNumber(companyNumber);
  return new URL(`/company/${encodeURIComponent(number)}`, `${API_BASE}/`);
}

export function buildOfficersUrl(companyNumber, itemsPerPage = DEFAULT_OFFICERS_PAGE_SIZE) {
  const number = cleanNumber(companyNumber);
  const pageSize = Math.min(Math.max(Number(itemsPerPage) || DEFAULT_OFFICERS_PAGE_SIZE, 1), MAX_ITEMS_PER_PAGE);
  const url = new URL(`/company/${encodeURIComponent(number)}/officers`, `${API_BASE}/`);
  url.searchParams.set("items_per_page", String(pageSize));
  return url;
}

function redactSecrets(text, key) {
  let out = String(text ?? "");
  if (key) {
    out = out.split(key).join("[redacted]");
    try {
      out = out.split(basicAuthToken(key)).join("[redacted]");
    } catch {
      // ignore token errors while redacting
    }
  }
  return out;
}

export function formatHttpError(status, apiPath, bodyText, key) {
  const safePath = String(apiPath || "").split("?")[0];
  let detail = "";
  const raw = redactSecrets(bodyText, key).trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      detail = String(parsed.error || parsed.message || "").trim();
    } catch {
      detail = raw.slice(0, 240);
    }
  }
  detail = redactSecrets(detail, key).replace(/\s+/g, " ").trim();
  if (detail) {
    return `Companies House returned HTTP ${status} for ${safePath}: ${detail}`;
  }
  return `Companies House returned HTTP ${status} for ${safePath}`;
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

function profileToSearchHit(profile) {
  return {
    title: profile.company_name,
    company_number: profile.company_number,
    company_status: profile.company_status,
    company_type: profile.type,
    address_snippet: profile.registered_office_address
      ? [
          profile.registered_office_address.address_line_1,
          profile.registered_office_address.locality,
          profile.registered_office_address.postal_code,
        ]
          .filter(Boolean)
          .join(", ")
      : undefined,
    date_of_creation: profile.date_of_creation,
  };
}

async function liveGet(url, { key = apiKey() } = {}) {
  if (!key) throw new CompaniesHouseError("COMPANIES_HOUSE_API_KEY is not set");
  if (!(url instanceof URL)) throw new CompaniesHouseError("liveGet requires a URL");
  if (url.origin !== API_BASE) {
    throw new CompaniesHouseError("refusing a Companies House URL outside the official API host");
  }

  let response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/json",
        Authorization: `Basic ${basicAuthToken(key)}`,
      },
    });
  } catch (error) {
    throw new CompaniesHouseError(`Companies House request failed: ${error.message}`);
  }

  if (response.status === 404) return {};

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    throw new CompaniesHouseError(
      formatHttpError(response.status, `${url.pathname}${url.search}`, bodyText, key),
    );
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

export async function searchCompanies(query) {
  const cleaned = String(query ?? "").trim();
  if (!cleaned) throw new CompaniesHouseError("search query is empty");
  const sample = usingSampleData();

  if (looksLikeCompanyNumber(cleaned)) {
    const number = cleanNumber(cleaned);
    if (sample) {
      try {
        const profile = await loadFixture(`company_${number.toLowerCase()}.json`);
        return record(
          "company_search",
          `fixture://companies_house/company/${number}`,
          { items: [profileToSearchHit(profile)] },
          true,
        );
      } catch {
        return record("company_search", "fixture://companies_house/search", await fixtureSearch(cleaned), true);
      }
    }
    const profile = await liveGet(buildCompanyUrl(number));
    if (!profile.company_number) {
      throw new CompaniesHouseError(`company ${number} was not found`);
    }
    return record(
      "company_search",
      buildCompanyUrl(number).toString(),
      { items: [profileToSearchHit(profile)] },
      false,
    );
  }

  if (sample) {
    return record("company_search", "fixture://companies_house/search", await fixtureSearch(cleaned), true);
  }
  const url = buildSearchUrl(cleaned, DEFAULT_SEARCH_PAGE_SIZE);
  const body = await liveGet(url);
  return record("company_search", url.toString(), body, false);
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
  const url = buildCompanyUrl(number);
  const body = await liveGet(url);
  if (!body.company_number) throw new CompaniesHouseError(`company ${number} was not found`);
  return record("company_profile", url.toString(), body, false);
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
  const url = buildOfficersUrl(number, DEFAULT_OFFICERS_PAGE_SIZE);
  const body = await liveGet(url);
  return record("company_officers", url.toString(), body, false);
}
