# MAXMARKET Google Image Search Backend

Standalone Node.js service, not tied to EdgeOne. Deploy on any Node.js 18+ host or your own server. It uses Node built-ins only; no npm dependencies are required.

## Deploy
1. Deploy this folder as a Node.js service.
2. Set secret environment variables on that service: `GOOGLE_API_KEY`, `GOOGLE_CX`, and `ALLOWED_ORIGINS` (comma-separated exact website origins in production).
3. Use `npm start` as the start command.
4. Check `https://YOUR-BACKEND-HOST/health`.
5. Test `https://YOUR-BACKEND-HOST/search-google-images?q=coffee&start=0&count=5`.
6. In `js/config.js`, set `window.MAXMARKET_IMAGE_SEARCH_ENDPOINT` to `https://YOUR-BACKEND-HOST/search-google-images`.

## Endpoint
`GET /search-google-images?q=product-name&start=0&count=5`

Returns `{"images":[{"url":"https://...","thumbnail":"https://...","title":"...","source":"..."}]}`. The first frontend request uses `start=0`; the backend converts it to Google's `start=1`.

## Security
Never put `GOOGLE_API_KEY` in frontend JavaScript. Restrict the key in Google Cloud where possible, configure `ALLOWED_ORIGINS`, and use host-level rate limiting for a public endpoint.

## Google API eligibility warning
A backend proxy cannot bypass Google's Custom Search JSON API access restrictions. If Google responds with `accessNotConfigured` or an access/eligibility denial, you must use an eligible Google project or another image-search provider. Recreating API keys alone does not override access restrictions.
