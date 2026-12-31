import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  basicAuthToken,
  buildAuthorizationHeader,
  buildCompanyUrl,
  buildSearchUrl,
  describeConfiguredKeyShape,
  formatHttpError,
  looksLikeCompanyNumber,
  sanitizeApiKey,
  searchCompanies,
} from "../../lib/companiesHouse.js";

const originalFetch = globalThis.fetch;
const originalKey = process.env.COMPANIES_HOUSE_API_KEY;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.COMPANIES_HOUSE_API_KEY;
  else process.env.COMPANIES_HOUSE_API_KEY = originalKey;
});

describe("Companies House request shape", () => {
  it("builds the exact Basic header for a known UUID", () => {
    const uuid = "11111111-2222-3333-4444-555555555555";
    const expected =
      "Basic " + Buffer.from(`${uuid}:`, "utf8").toString("base64");
    assert.equal(expected, "Basic MTExMTExMTEtMjIyMi0zMzMzLTQ0NDQtNTU1NTU1NTU1NTU1Og==");
    assert.equal(buildAuthorizationHeader(uuid), expected);
    assert.equal(basicAuthToken(uuid), expected.slice("Basic ".length));
  });

  it("extracts a UUID even when paste junk wraps the key", () => {
    const uuid = "11111111-2222-3333-4444-555555555555";
    assert.equal(sanitizeApiKey(`\u200B"${uuid}"\n`), uuid);
    assert.equal(sanitizeApiKey(`\u201C${uuid}\u201D`), uuid);
    assert.equal(sanitizeApiKey(`Basic ${uuid}`), uuid);
    assert.equal(sanitizeApiKey('  "abc123"\n'), "abc123");
  });

  it("sanitizes keys so Basic auth is key-as-username with empty password", () => {
    const token = basicAuthToken("abc123");
    assert.equal(Buffer.from(token, "base64").toString("utf8"), "abc123:");
  });

  it("builds search URLs within the items_per_page maximum", () => {
    const url = buildSearchUrl("tesco", 10);
    assert.equal(url.origin, "https://api.company-information.service.gov.uk");
    assert.equal(url.pathname, "/search/companies");
    assert.equal(url.searchParams.get("q"), "tesco");
    assert.equal(url.searchParams.get("items_per_page"), "10");
    assert.equal(buildSearchUrl("tesco", 1000).searchParams.get("items_per_page"), "100");
  });

  it("detects company numbers and builds direct company profile URLs", () => {
    assert.equal(looksLikeCompanyNumber("00445790"), true);
    assert.equal(looksLikeCompanyNumber("Northwind"), false);
    const url = buildCompanyUrl("00445790");
    assert.equal(url.pathname, "/company/00445790");
  });

  it("uses GET /company/{number} for number-shaped seeds and sends Basic auth", async () => {
    process.env.COMPANIES_HOUSE_API_KEY = "test-key\n";
    const calls = [];
    globalThis.fetch = async (url, options = {}) => {
      calls.push({ url: String(url), options });
      return {
        status: 200,
        ok: true,
        async json() {
          return {
            company_number: "00445790",
            company_name: "TESCO PLC",
            company_status: "active",
            type: "plc",
            date_of_creation: "1947-11-27",
          };
        },
        async text() {
          return "";
        },
      };
    };

    const result = await searchCompanies("00445790");
    assert.equal(result.sample, false);
    assert.equal(result.body.items[0].company_number, "00445790");
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/company\/00445790$/);
    assert.doesNotMatch(calls[0].url, /\/search\/companies/);
    const auth = calls[0].options.headers.Authorization;
    assert.equal(auth, buildAuthorizationHeader("test-key"));
    assert.equal(Buffer.from(auth.slice(6), "base64").toString("utf8"), "test-key:");
  });

  it("keeps name search on /search/companies with capped page size", async () => {
    process.env.COMPANIES_HOUSE_API_KEY = "test-key";
    const calls = [];
    globalThis.fetch = async (url, options = {}) => {
      calls.push({ url: String(url), options });
      return {
        status: 200,
        ok: true,
        async json() {
          return { items: [{ title: "TESCO PLC", company_number: "00445790" }] };
        },
        async text() {
          return "";
        },
      };
    };

    await searchCompanies("tesco");
    assert.equal(calls.length, 1);
    const url = new URL(calls[0].url);
    assert.equal(url.pathname, "/search/companies");
    assert.equal(url.searchParams.get("q"), "tesco");
    assert.equal(url.searchParams.get("items_per_page"), "10");
  });

  it("surfaces the API error body without leaking the key", () => {
    const message = formatHttpError(
      400,
      "/search/companies?q=00445790",
      JSON.stringify({ error: "Invalid Authorization header", type: "ch:service" }),
      "secret-key-value",
    );
    assert.match(message, /HTTP 400/);
    assert.match(message, /Invalid Authorization header/);
    assert.doesNotMatch(message, /secret-key-value/);
    assert.doesNotMatch(message, /\?q=/);
  });

  it("reports key shape without exposing the value", () => {
    const uuidShape = describeConfiguredKeyShape("11111111-2222-3333-4444-555555555555");
    assert.deepEqual(uuidShape, {
      configured: true,
      length: 36,
      looks_like_uuid: true,
      authorization_header_well_formed: true,
    });
    const proseShape = describeConfiguredKeyShape("this is not a key");
    assert.deepEqual(proseShape, {
      configured: true,
      length: 17,
      looks_like_uuid: false,
      authorization_header_well_formed: true,
    });
    assert.deepEqual(describeConfiguredKeyShape(""), {
      configured: false,
      length: 0,
      looks_like_uuid: false,
      authorization_header_well_formed: false,
    });
    const junked = describeConfiguredKeyShape('\u200B"11111111-2222-3333-4444-555555555555"\n');
    assert.equal(junked.looks_like_uuid, true);
    assert.equal(junked.length, 36);
    assert.equal(junked.authorization_header_well_formed, true);
  });
});
