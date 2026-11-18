"use strict";

// Standalone Node.js image-search proxy for MAXMARKET. Requires Node.js 18+.
// This service is provider-neutral and is not an EdgeOne function.
const http = require("node:http");
const { URL } = require("node:url");
const PORT = Number(process.env.PORT || 8080);
const GOOGLE_API_KEY = process.env.GOOGLE_API_KEY || "";
const GOOGLE_CX = process.env.GOOGLE_CX || "";
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "*").split(",").map(s => s.trim()).filter(Boolean);

function corsHeaders(origin) {
  const allowOrigin = ALLOWED_ORIGINS.includes("*") ? "*" : (ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]);
  return { "Access-Control-Allow-Origin": allowOrigin, "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Vary": "Origin" };
}
function send(res, status, data, origin) {
  res.writeHead(status, { ...corsHeaders(origin), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(data));
}
const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || "";
  if (req.method === "OPTIONS") { res.writeHead(204, corsHeaders(origin)); return res.end(); }
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (url.pathname === "/health") return send(res, 200, { ok: true, service: "maxmarket-google-image-search" }, origin);
  if (url.pathname !== "/search-google-images") return send(res, 404, { error: "Not found" }, origin);
  if (req.method !== "GET") return send(res, 405, { error: "Use GET" }, origin);
  if (!GOOGLE_API_KEY || !GOOGLE_CX) return send(res, 503, { error: "Image search is not configured. Set GOOGLE_API_KEY and GOOGLE_CX on the backend service." }, origin);
  const q = (url.searchParams.get("q") || "").trim().slice(0, 180);
  // Frontend uses start=0 for the first batch; Google starts at 1.
  const rawStart = Math.max(0, Number.parseInt(url.searchParams.get("start") || "0", 10) || 0);
  const start = rawStart === 0 ? 1 : rawStart;
  const count = Math.min(10, Math.max(1, Number.parseInt(url.searchParams.get("count") || "5", 10) || 5));
  if (!q) return send(res, 400, { error: "Missing search query q" }, origin);
  if (start > 91) return send(res, 400, { error: "Google image search supports start values up to 91" }, origin);
  try {
    const api = new URL("https://www.googleapis.com/customsearch/v1");
    api.searchParams.set("key", GOOGLE_API_KEY); api.searchParams.set("cx", GOOGLE_CX);
    api.searchParams.set("q", q); api.searchParams.set("searchType", "image");
    api.searchParams.set("num", String(count)); api.searchParams.set("start", String(start)); api.searchParams.set("safe", "active");
    const response = await fetch(api, { headers: { Accept: "application/json" } });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reason = payload?.error?.errors?.[0]?.reason || "";
      const message = payload?.error?.message || "Google image search request failed";
      return send(res, response.status === 403 ? 502 : response.status, {
        error: reason === "accessNotConfigured" ? "Google Custom Search JSON API is not enabled or this project is not eligible to use it. Use an eligible project or configure a different image-search provider." : message
      }, origin);
    }
    const images = (payload.items || []).map(item => ({ url: item.link, thumbnail: item.image?.thumbnailLink || item.link, title: item.title || q, source: item.displayLink || "" })).filter(item => item.url && /^https?:\/\//i.test(item.url));
    return send(res, 200, { images }, origin);
  } catch (_) {
    return send(res, 502, { error: "Could not contact the image-search provider. Check backend network access and configuration." }, origin);
  }
});
server.listen(PORT, "0.0.0.0", () => console.log(`MAXMARKET image-search backend listening on port ${PORT}`));
