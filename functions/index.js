// Redirect sub-domain root "/" to the main-site category page on duelfolk.com.
// Exact route "/" only: /games/*, /b/*, /api/* and language sub-paths (e.g. /zh/) are unaffected.
const SUPPORTED_LANGS = new Set(["en", "zh", "zh-hant", "ja", "ko", "es", "fr", "de", "pt"]);

export function onRequest({ request, next }) {
  const url = new URL(request.url);
  if (url.hostname.endsWith(".recallduel-web.pages.dev")) return next();
  const lang = (url.searchParams.get("lang") || "").trim().toLowerCase();
  const prefix = lang && lang !== "en" && SUPPORTED_LANGS.has(lang) ? `/${lang}` : "";
  return new Response(null, {
    status: 301,
    headers: {
      Location: `https://duelfolk.com${prefix}/quiz/`,
      "Cache-Control": "public, max-age=300",
    },
  });
}
