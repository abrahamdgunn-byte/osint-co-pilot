import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { allowSearch, resetSearchRateLimit } from "../../lib/api.js";

afterEach(() => {
  resetSearchRateLimit();
});

describe("API search rate limit", () => {
  it("allows a burst under the cap and then rejects", () => {
    const key = "user:test-caller";
    let allowed = 0;
    for (let i = 0; i < 25; i += 1) {
      if (allowSearch(key, 1_000_000 + i)) allowed += 1;
    }
    assert.equal(allowed, 20);
    assert.equal(allowSearch(key, 1_000_000 + 100), false);
  });

  it("tracks callers separately", () => {
    for (let i = 0; i < 20; i += 1) {
      assert.equal(allowSearch("user:a", 2_000_000 + i), true);
    }
    assert.equal(allowSearch("user:a", 2_000_000 + 50), false);
    assert.equal(allowSearch("user:b", 2_000_000 + 50), true);
  });
});
