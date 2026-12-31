import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { readdir, readFile } from "node:fs/promises";
import * as ledger from "../../lib/ledger.js";

async function openMigratedDb() {
  const db = new PGlite();
  await db.exec("create table if not exists schema_migrations (name text primary key)");
  const files = (await readdir("migrations"))
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const sql = await readFile(`migrations/${file}`, "utf8");
    await db.exec(sql);
    await db.query("insert into schema_migrations (name) values ($1)", [file]);
  }
  return db;
}

describe("ledger integrity on PGlite", () => {
  /** @type {import('@electric-sql/pglite').PGlite} */
  let db;

  before(async () => {
    db = await openMigratedDb();
  });

  after(async () => {
    await db?.close();
  });

  it("chains hashes and rejects updates", async () => {
    const query = async (text, params = []) => (await db.query(text, params)).rows;

    const first = await ledger.appendEntry(query, {
      entryType: "evidence",
      sourceId: "companies_house",
      actor: "system",
      payload: { excerpt: "first" },
    });
    const second = await ledger.appendEntry(query, {
      entryType: "evidence",
      sourceId: "companies_house",
      actor: "system",
      payload: { excerpt: "second" },
    });

    assert.equal(first.prev_hash, ledger.GENESIS_HASH);
    assert.equal(second.prev_hash, first.entry_hash);

    const verified = await ledger.verifyChain(query);
    assert.equal(verified.ok, true);
    assert.equal(verified.entries, 2);
    assert.equal(verified.head_hash, second.entry_hash);

    await assert.rejects(
      () => query("update ledger_entries set actor = $1 where id = $2", ["other", first.id]),
      /append-only/i,
    );
  });
});
