import assert from "node:assert/strict";
import { test } from "node:test";
import { designInventory, keyColorSwatches, starterTokens } from "../../shared/design-tokens.js";

test("a design tile keeps a few distinct colours and a count of the stored tokens", () => {
  const tokens = starterTokens();
  const swatches = keyColorSwatches(tokens);
  assert.ok(swatches.length >= 3 && swatches.length <= 6);
  assert.equal(new Set(swatches.map((swatch) => swatch.hex.toLowerCase())).size, swatches.length);
  assert.equal(swatches[0]?.name, "primary");
  const counts = designInventory(tokens);
  assert.ok(counts.tokens > counts.components);
  assert.equal(counts.components, tokens.components.length);
});
