import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildOpenInAppUrl,
  decodeWebRecipeCode,
  STOCK_LABELS,
} from "../r/recipe-viewer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeTrv1(payload) {
  const b64u = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `TRV1:${b64u}`;
}

test("decodes valid TRV1 payload from raw code and query URL", () => {
  const code = makeTrv1({
    v: 1,
    n: "Tokyo Golden Dusk",
    r: {
      stock: "classic-neg-200",
      light: 62,
      color: 58,
      grain: 34,
      fade: 12,
      halation: 28,
      temp: 14,
      tint: -4,
      contrast: 10,
    },
  });

  const fromRaw = decodeWebRecipeCode(code);
  assert.ok(fromRaw);
  assert.equal(fromRaw.name, "Tokyo Golden Dusk");
  assert.equal(fromRaw.stockId, "classic-neg-200");
  assert.equal(fromRaw.stockLabel, "Kyoto 200");
  assert.equal(fromRaw.deepLink, buildOpenInAppUrl(code));
  assert.ok(fromRaw.deepLink.startsWith("trouvaille://recipe?c=TRV1%3A"));
  assert.ok(fromRaw.metrics.some((m) => m.label === "EV" && m.value === "+0.5"));
  assert.ok(fromRaw.metrics.some((m) => m.label === "Grain" && m.value === "34"));

  const fromUrl = decodeWebRecipeCode(
    `https://trouvaille-web.trouvaillee-app.workers.dev/r/?c=${encodeURIComponent(code)}`,
  );
  assert.deepEqual(fromUrl, fromRaw);
});

test("rejects empty, malformed, wrong version, missing stock, and oversized input", () => {
  assert.equal(decodeWebRecipeCode(""), null);
  assert.equal(decodeWebRecipeCode("TRV1:%%%invalid%%%"), null);
  assert.equal(decodeWebRecipeCode(makeTrv1({ v: 2, n: "Bad", r: { stock: "gold-400" } })), null);
  assert.equal(decodeWebRecipeCode(makeTrv1({ v: 1, n: "NoStock", r: {} })), null);
  assert.equal(decodeWebRecipeCode(`TRV1:${"a".repeat(8200)}`), null);
});

test("handles XSS payload safely as plain text trimmed to 40 chars and avoids innerHTML", () => {
  const xssName = "<script>alert('xss')</script> <b>Injected Title Beyond Forty Chars</b>";
  const code = makeTrv1({ v: 1, n: xssName, r: { stock: "cine-2383", grain: 22 } });
  const decoded = decodeWebRecipeCode(code);
  assert.ok(decoded);
  assert.equal(decoded.name.length, 40);
  assert.equal(decoded.name, xssName.slice(0, 40));

  const viewerSource = fs.readFileSync(path.join(__dirname, "../r/recipe-viewer.js"), "utf8");
  assert.equal(/\.innerHTML\b/.test(viewerSource), false, "recipe-viewer.js must never use innerHTML");
});

test("falls back gracefully on unknown stock IDs and covers all 26 active stocks", () => {
  assert.equal(Object.keys(STOCK_LABELS).length, 26);
  const code = makeTrv1({ v: 1, n: "", r: { stock: "legacy-chrome-99" } });
  const decoded = decodeWebRecipeCode(code);
  assert.ok(decoded);
  assert.equal(decoded.stockLabel, "Legacy Chrome 99");
  assert.equal(decoded.name, "Legacy Chrome 99");
});
