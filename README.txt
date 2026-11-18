MAXMARKET — PORTABLE STATIC FRONTEND

This project is designed to be hosted on any static hosting provider. EdgeOne is not required by the application code.

FRONTEND
- Upload index.html, css/, and js/ to any static host.
- Supabase is used for authentication, database records, and image storage.
- Configure the public Supabase URL and publishable/anon key in js/config.js. Never put a service_role/secret key in browser code.

PRODUCT DESCRIPTIONS
- Description generation runs locally in js/app.js; no host-specific endpoint or API key is needed.
- It is a rule-based generator, not a hosted large-language model.

GOOGLE IMAGE SEARCH
- Optional. It requires a separately hosted API endpoint because private API credentials must not be exposed in frontend code.
- Set window.MAXMARKET_IMAGE_SEARCH_ENDPOINT in js/config.js to a full HTTPS endpoint. It should accept q, start, count and return JSON shaped like: {"images":[{"url":"https://...","thumbnail":"https://...","title":"...","source":"..."}]}.
- Do not put a Google API key in js/config.js. Choose File and Take Photo work without the optional search backend.
- Google Custom Search JSON API access may be restricted for newly created projects; confirm API eligibility before depending on it.

PORTABILITY
There are no EdgeOne-specific functions or EdgeOne runtime dependencies in this package. A backend may be hosted separately with any provider, provided it implements the documented endpoint contract.

INDEPENDENT GOOGLE IMAGE SEARCH BACKEND
- Included in backend/google-image-search/.
- It is a standalone Node.js service, not an EdgeOne function.
- Deploy it separately on any Node.js hosting provider and set GOOGLE_API_KEY, GOOGLE_CX, and ALLOWED_ORIGINS as backend environment variables.
- Then set MAXMARKET_IMAGE_SEARCH_ENDPOINT in js/config.js to that service's /search-google-images HTTPS URL.
- Google Custom Search JSON API eligibility restrictions still apply; the proxy cannot bypass Google's access policy.


GOOGLE PROGRAMMABLE SEARCH WIDGET (PROTOTYPE)
- The Add Product page now embeds your Programmable Search Engine ID: 405109245379e4957.
- This standard Google CSE embed uses the CX ID and does not require the Google API key in frontend code.
- Enable image search in the Programmable Search Engine control panel if you want an Images tab.
- The embedded widget is for browsing/searching; it cannot automatically hand an image URL to MAXMARKET's product-image selector because Google renders its results inside a cross-origin widget. For selecting a result directly into the product form, configure an eligible image-search API on the independent backend included in this package.
- Do not place private API keys in browser files. If the pasted API key is a real key, restrict or rotate it because it has been shared in chat.
