/**
 * Companies House connector.
 *
 * Live calls go only to api.company-information.service.gov.uk.
 * When COMPANIES_HOUSE_API_KEY is unset, recorded fixtures are used and marked as sample data.
 *
 * Auth: HTTP Basic with the API key as the username and an empty password
 * (Authorization: Basic base64("KEY:")). Companies House returns HTTP 400
 * "Invalid Authorization header" for a structurally malformed Basic header AND
 * for a well-formed header whose decoded username contains non-token bytes
 * (paste junk, smart quotes, zero-width chars). A clean wrong key returns 401.
 */

import { Buffer } from "node:buffer";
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

const UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const UUID_FULL_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** C0/C1 controls, DEL, BOM, bidi/format chars, and zero-width spaces. */
const KEY_JUNK_RE =
  /[\u0000-\u001F\u007F-\u009F\uFEFF\u200B-\u200D\u2060\u00AD]/g;
/** Straight and curly quotes often introduced by secret forms or rich paste. */
const WRAPPING_QUOTES_RE = /^[\s"'“”‘’`]+|[\s"'“”‘’`]+$/g;
const BASIC_AUTH_HEADER_RE = /^Basic [A-Za-z0-9+/]+={0,2}$/;

export class CompaniesHouseError extends Error {}

/**
 * Normalize a Companies House API key for Basic auth.
 * Prefers a UUID substring when present so paste/injection junk around a real
 * key cannot survive into the encoded username (which CH rejects with HTTP 400).
 */
export function sanitizeApiKey(raw) {
  const text = String(raw ?? "");
  const uuid = text.match(UUID_RE);
  if (uuid) return uuid[0];

  let key = text.replace(KEY_JUNK_RE, "").replace(WRAPPING_QUOTES_RE, "").trim();
  if (
    (key.startsWith('"') && key.endsWith('"') && key.length >= 2) ||
    (key.startsWith("'") && key.endsWith("'") && key.length >= 2)
  ) {
    key = key.slice(1, -1).replace(KEY_JUNK_RE, "").trim();
  }
  return key.replace(KEY_JUNK_RE, "").trim();
}

function apiKey() {
  // Bracket access keeps the lookup dynamic if a bundler tries to inline env.
  return sanitizeApiKey(process.env["COMPANIES_HOUSE_API_KEY"]);
}

export function usingSampleData() {
  return apiKey() === "";
}

/**
 * Non-secret diagnostics for the configured Companies House API key.
 * Never include the key value or the Authorization header itself.
 */
export function describeConfiguredKeyShape(raw = process.env["COMPANIES_HOUSE_API_KEY"]) {
  const cleaned = sanitizeApiKey(raw);
  let authorizationHeaderWellFormed = false;
  if (cleaned) {
    try {
      authorizationHeaderWellFormed = isAuthorizationHeaderWellFormed(
        buildAuthorizationHeader(cleaned),
        cleaned,
      );
    } catch {
      authorizationHeaderWellFormed = false;
    }
  }
  return {
    configured: cleaned.length > 0,
    length: cleaned.length,
    looks_like_uuid: cleaned.length > 0 ? UUID_FULL_RE.test(cleaned) : false,
    authorization_header_well_formed: authorizationHeaderWellFormed,
  };
}

/** Standard Base64 (RFC 4648) with padding; never inserts whitespace. */
function encodeBase64Utf8(text) {
  const token = Buffer.from(String(text), "utf8").toString("base64");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(token)) {
    throw new CompaniesHouseError("Companies House auth encoding produced a non-standard token");
  }
  if (Buffer.from(token, "base64").toString("utf8") !== String(text)) {
    throw new CompaniesHouseError("Companies House auth encoding failed round-trip");
  }
  return token;
}

/**
 * Build the Authorization header value: "Basic " + base64(apiKey + ":").
 * Single space after Basic; colon inside the encoded credentials; no newline.
 */
export function buildAuthorizationHeader(key) {
  const cleaned = sanitizeApiKey(key);
  if (!cleaned) throw new CompaniesHouseError("COMPANIES_HOUSE_API_KEY is not set");
  const credentials = `${cleaned}:`;
  const token = encodeBase64Utf8(credentials);
  const header = `Basic ${token}`;
  if (!isAuthorizationHeaderWellFormed(header, cleaned)) {
    throw new CompaniesHouseError("Companies House auth header formatting failed");
  }
  return header;
}

/** Build the Basic auth token only (no "Basic " prefix). */
export function basicAuthToken(key) {
  return buildAuthorizationHeader(key).slice("Basic ".length);
}

export function isAuthorizationHeaderWellFormed(header, expectedKey) {
  if (typeof header !== "string" || !BASIC_AUTH_HEADER_RE.test(header)) return false;
  if (header.startsWith("Basic  ")) return false;
  const token = header.slice("Basic ".length);
  let decoded;
  try {
    decoded = Buffer.from(token, "base64").toString("utf8");
  } catch {
    return false;
  }
  if (decoded !== `${expectedKey}:`) return false;
  if (/[\u0000-\u001F\u007F]/.test(decoded)) return false;
  return true;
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
        Authorization: buildAuthorizationHeader(key),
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
