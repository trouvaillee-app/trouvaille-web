const PREFIX = "TRV1:";
const MAX_INPUT_LENGTH = 8192;

export const STOCK_LABELS = Object.freeze({
  "portra-atelier": "Aurelia 400",
  "gold-400": "Solis 400",
  "classic-neg-200": "Kyoto 200",
  "reala-100": "Alabaster 100",
  "aster-400": "Reverie 400",
  "tokyo-neg": "Flaneur 400",
  "koda-64": "Heirloom 64",
  "pastel-400h": "Ephemeral 400H",
  "flash-35": "Kairos 400",
  "gold-100": "Apricity 100",
  "ccd-200": "Luster 200",
  "aero-400": "Vermilion 400",
  "dramatic-neutral": "Nemesis 200",
  "dramatic-warm": "Metanoia 200",
  "dramatic-cool": "Boreal 200",
  "eterna-3513": "Solace 250",
  "cine-2383": "Meraki 250",
  "night-500t": "Nocturne 500T",
  "halide-800t": "Vesper 800T",
  "teal-200": "Mirage 200",
  "mono-dramatic": "Void 100",
  "silvertone-100": "Lumen 100",
  "silver-50": "Vellum 50",
  "selenium-400": "Elegy 400",
  "tri-400": "Verite 400",
  "noir-800": "Umbra 800",
});

function formatFallbackStock(id) {
  return id
    .replace(/[-_]+/g, " ")
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase())
    .slice(0, 32);
}

function fromBase64Url(b64u) {
  if (!/^[A-Za-z0-9_-]+$/.test(b64u)) throw new Error("Invalid base64url");
  const padded = b64u.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64u.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function buildOpenInAppUrl(code) {
  return `trouvaille://recipe?c=${encodeURIComponent(code)}`;
}

function buildMetrics(r) {
  const out = [];
  const num = (v) => typeof v === "number" && Number.isFinite(v);
  const signed = (v) => `${v >= 0 ? "+" : ""}${Math.round(v)}`;
  if (num(r.light)) {
    const ev = (r.light - 50) / 25;
    out.push({ label: "EV", value: `${ev >= 0 ? "+" : ""}${ev.toFixed(1)}` });
  }
  if (num(r.color)) out.push({ label: "Color", value: String(Math.round(r.color)) });
  if (num(r.grain)) out.push({ label: "Grain", value: String(Math.round(r.grain)) });
  if (num(r.fade)) out.push({ label: "Fade", value: String(Math.round(r.fade)) });
  if (num(r.halation)) out.push({ label: "Halation", value: String(Math.round(r.halation)) });
  if (num(r.bloom)) out.push({ label: "Bloom", value: String(Math.round(r.bloom)) });
  if (num(r.contrast)) out.push({ label: "Contrast", value: signed(r.contrast) });
  if (num(r.temp)) out.push({ label: "Temp", value: signed(r.temp) });
  if (num(r.tint)) out.push({ label: "Tint", value: signed(r.tint) });
  if (typeof r.optics === "string" && r.optics.trim()) {
    out.push({ label: "Optics", value: formatFallbackStock(r.optics.trim()) });
  }
  return out.slice(0, 8);
}

export function decodeWebRecipeCode(rawInput) {
  if (typeof rawInput !== "string") return null;
  let code = rawInput.trim();
  if (!code || code.length > MAX_INPUT_LENGTH) return null;

  if (!code.startsWith(PREFIX)) {
    try {
      const parsedUrl = new URL(code);
      code = (parsedUrl.searchParams.get("c") || parsedUrl.searchParams.get("code") || "").trim();
    } catch {
      return null;
    }
  }
  if (!code.startsWith(PREFIX) || code.length > MAX_INPUT_LENGTH) return null;

  try {
    const jsonText = new TextDecoder().decode(fromBase64Url(code.slice(PREFIX.length)));
    const parsed = JSON.parse(jsonText);
    if (!parsed || parsed.v !== 1 || !parsed.r || typeof parsed.r !== "object") return null;
    const stockId = typeof parsed.r.stock === "string" ? parsed.r.stock.trim() : "";
    if (!stockId) return null;

    const stockLabel = STOCK_LABELS[stockId] || formatFallbackStock(stockId);
    const rawName = typeof parsed.n === "string" ? parsed.n.trim() : "";
    const name = rawName ? rawName.slice(0, 40) : stockLabel;

    return {
      code,
      name,
      stockId,
      stockLabel,
      metrics: buildMetrics(parsed.r),
      deepLink: buildOpenInAppUrl(code),
    };
  } catch {
    return null;
  }
}

function initRecipePage() {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get("c") || params.get("code") || "";
  const decoded = decodeWebRecipeCode(raw);

  const titleEl = document.getElementById("recipeTitle");
  const stockEl = document.getElementById("recipeStock");
  const subEl = document.getElementById("recipeSub");
  const gridEl = document.getElementById("recipeMetrics");
  const openBtn = document.getElementById("openAppBtn");
  const copyBtn = document.getElementById("copyCodeBtn");
  if (!titleEl || !stockEl || !subEl || !gridEl || !openBtn || !copyBtn) return;

  if (!decoded) {
    titleEl.textContent = "Film Recipe";
    stockEl.hidden = true;
    gridEl.hidden = true;
    openBtn.hidden = true;
    copyBtn.hidden = true;
    subEl.textContent =
      "Open a Trouvaille recipe card link or scan its QR code to load the film look directly in the app.";
    return;
  }

  document.title = `${decoded.name} · Film Recipe | Trouvaille`;
  titleEl.textContent = decoded.name;
  stockEl.textContent = `EMULSION · ${decoded.stockLabel.toUpperCase()}`;
  stockEl.hidden = false;
  subEl.textContent =
    "Tap Open in Trouvaille to load this film recipe on your iPhone, or copy the code into Profile → Saved Looks.";

  openBtn.href = decoded.deepLink;
  openBtn.hidden = false;
  copyBtn.hidden = false;

  gridEl.replaceChildren();
  const items = decoded.metrics.length
    ? decoded.metrics
    : [{ label: "Stock", value: decoded.stockLabel }];
  for (const item of items) {
    const cell = document.createElement("div");
    cell.className = "recipe-metric";
    const lbl = document.createElement("span");
    lbl.className = "recipe-metric__label";
    lbl.textContent = item.label;
    const val = document.createElement("strong");
    val.className = "recipe-metric__val";
    val.textContent = item.value;
    cell.append(lbl, val);
    gridEl.append(cell);
  }
  gridEl.hidden = false;

  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(decoded.code);
      copyBtn.textContent = "Copied Recipe Code";
      window.setTimeout(() => {
        copyBtn.textContent = "Copy Recipe Code";
      }, 2200);
    } catch {
      copyBtn.textContent = "Copy Unavailable";
    }
  });
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initRecipePage, { once: true });
  } else {
    initRecipePage();
  }
}
