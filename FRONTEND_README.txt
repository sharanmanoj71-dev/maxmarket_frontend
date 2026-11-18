MAXMARKET FRONTEND — NOTEBOOK TEMPLATE IMPLEMENTATION

START
1. Extract this ZIP.
2. Open index.html to preview the public landing page, or upload the folder to your static hosting.
3. The previous Supabase catalog/admin interface is preserved at admin.html.
4. Click “Admin portal” in the footer to open admin.html.

IMPLEMENTED FROM YOUR SKETCH
- Logo, name, pickup/location line, search box, profile and navigation in the header.
- Large hero video area with “Love what you see / Buy it nearby”, action buttons and video controls.
- Horizontal category cards that auto-move roughly one card every second; previous/next buttons are also available.
- Like and Buy/Explore language, category selection, search interactions and shop-owner request form.
- Profile role selection for Customer / Vendor / Admin.
- Vendor requests are marked Pending review and saved to browser localStorage in this frontend demo.
- Admin portal link preserves the existing catalog/admin app.
- Responsive mobile layout.

IMPORTANT LIMITATIONS / NEXT INTEGRATION STEP
- No hero video was included with the sketch. The page uses assets/hero-poster.svg as a designed fallback. To use your own video, add an MP4 named assets/hero.mp4. Browser autoplay normally requires the video to be muted; users can use the Sound control.
- The landing page currently uses demonstration interactions. Live product search, product likes, vendor request submission, and customer/vendor/admin role permissions must be connected to Supabase before production. A browser-local role selector is NOT secure authorization.
- Vendor requests should be stored in a Supabase table with RLS and reviewed by an authenticated admin. Never grant admin access merely because a visitor selects Admin.
- Product images/search need to use the existing catalog/backend setup. This frontend does not expose private API keys.
- Existing catalog admin code, schema.sql, AI helper, and independent Google image search backend are preserved.


OFFICIAL BRAND ASSETS (ADDED)
- assets/maxmarket-logo.jpeg: supplied MAXMARKET logo
- assets/hero.mp4: supplied landing page background video
The homepage references assets/hero.mp4 for the muted, looping hero video. Keep both assets folders/files in place when uploading the site.
Brand palette updated to match the logo: blue, green and yellow.


UI update: The storefront catalog now follows the supplied notebook layout more closely, with a dedicated product search row, category filter, sort selector, show-count control, and responsive product cards. The controls filter the live catalog fetched from Supabase.
