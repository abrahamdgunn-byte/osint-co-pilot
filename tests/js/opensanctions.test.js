import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { readdir, readFile } from "node:fs/promises";
import { listConnectors, openSanctions } from "../../lib/connectors.js";
import * as service from "../../lib/service.js";

async function openMigratedDb() {
  const db = new PGlite();
  await db.exec("create table if not exists schema_migrations (name text primary key)");
  const files = (await readdir("migrations"))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of files) {
    await db.exec(await readFile(`migrations/${file}`, "utf8"));
    await db.query("insert into schema_migrations (name) values ($1)", [file]);
  }
  return db;
}

describe("OpenSanctions connector", () => {
  it("uses sample fixtures without an API key", async () => {
    delete process.env.OPENSANCTIONS_API_KEY;
    assert.equal(openSanctions.usingSampleData(), true);
    const record = await openSanctions.matchEntities([
      { schema: "Person", name: "DOE, Jane" },
      { schema: "Company", name: "NORTHWIND ANALYTICS LTD", company_number: "12345678" },
    ]);
    assert.equal(record.sample, true);
    assert.equal(record.license.spdx, "CC-BY-NC-4.0");
    assert.match(record.attribution, /OpenSanctions/);
    const matches = openSanctions.flattenMatches(record);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].result.id, "os-sample-jane-doe");
  });

  it("registers Companies House and OpenSanctions", () => {
    const ids = listConnectors().map((connector) => connector.source_id).sort();
    assert.deepEqual(ids, ["companies_house", "opensanctions"]);
  });
});

describe("seed search with OpenSanctions", () => {
  /** @type {import('@electric-sql/pglite').PGlite} */
  let db;
  /** @type {(text: string, params?: unknown[]) => Promise<any[]>} */
  let query;

  before(async () => {
    delete process.env.COMPANIES_HOUSE_API_KEY;
    delete process.env.OPENSANCTIONS_API_KEY;
    db = await openMigratedDb();
    query = async (text, params = []) => (await db.query(text, params)).rows;
  });

  after(async () => {
    await db?.close();
  });

  it("proposes pending sanctions assertions and never auto-accepts them", async () => {
    const result = await service.seedSearch(query, "Northwind");
    assert.equal(result.opensanctions.proposed_entities, 1);
    assert.equal(result.opensanctions.proposed_relationships, 1);

    const queue = await service.reviewQueue(query);
    const osEntity = queue.entities.find((item) => String(item.entity_key).startsWith("opensanctions:"));
    const osRel = queue.relationships.find((item) => item.relationship_type === "possible_sanctions_match");
    assert.ok(osEntity);
    assert.equal(osEntity.review_status, "pending");
    assert.ok(osRel);
    assert.equal(osRel.review_status, "pending");

    const evidence = await query(
      "select payload from ledger_entries where id = $1",
      [result.opensanctions.evidence_id],
    );
    const payload = typeof evidence[0].payload === "string" ? JSON.parse(evidence[0].payload) : evidence[0].payload;
    assert.equal(payload.license.spdx, "CC-BY-NC-4.0");
    assert.match(payload.attribution, /OpenSanctions/);
  });
});
