MAXMARKET Firebase Auth Setup
==============================
Firebase project: localmarket-auth
Supabase project: nqpxqhwdvjovcfgunroi
Firebase Auth is used by BOTH the customer storefront and admin panel.

WHAT IS ALREADY CONFIGURED IN THIS ZIP
--------------------------------------
- Firebase web configuration in js/config.js.
- Firebase Auth (Google + email/password) initialization in js/firebase-init.js.
- Supabase JS client passes the current Firebase ID token using accessToken().
- Customer profile upsert to public.customer_profiles.
- Customer saved products read/write to public.customer_saved_products.
- Manual location and browser GPS coordinates saved to customer_profiles.
- Admin page requires Firebase custom claim app_role=admin.
- Firebase Functions source assigns role=authenticated to new users and grants app_role=admin only to the verified email vsssteam05@gmail.com.
- Admin product/vendor creation uses nullable owner_user_id and admin-only RLS.

REQUIRED FIREBASE CONSOLE STEPS
-------------------------------
1. Open https://console.firebase.google.com/project/localmarket-auth/authentication
2. Enable Google and Email/Password sign-in providers.
3. In Authentication > Settings > Authorized domains, add localhost and your deployed MAXMARKET domain.
4. Verify the admin email vsssteam05@gmail.com. Google sign-in normally supplies a verified email.

REQUIRED SUPABASE DASHBOARD STEP
--------------------------------
1. Open https://supabase.com/dashboard/project/nqpxqhwdvjovcfgunroi/auth/third-party
2. Add Firebase as a Third-Party Auth provider.
3. Enter Firebase Project ID: localmarket-auth.
4. Save the integration.

FIREBASE CUSTOM CLAIMS FUNCTION
-------------------------------
From the maxmarket_frontend folder, install and deploy:
  cd firebase-functions
  npm install
  cd ..
  firebase deploy --only functions

The included .firebaserc selects localmarket-auth. Cloud Functions deployment may require the Firebase project to be on the Blaze billing plan.

EXISTING FIREBASE USERS
-----------------------
The onCreate trigger only runs for newly created Firebase users. To set claims on existing users, run from firebase-functions after installing dependencies and authenticating with Firebase Admin credentials:
  node scripts/set-existing-user-claims.js vsssteam05@gmail.com

For any existing customer account, run the same script with that customer's email to assign role=authenticated. Admin app_role is assigned only to the verified vsssteam05@gmail.com account.
After claims are updated, sign out and sign in again to refresh the ID token.

LOCAL TESTING
-------------
From maxmarket_frontend:
  py -m http.server 8000
Open http://localhost:8000/ for the customer storefront.
Open http://localhost:8000/admin.html for the admin panel.
Geolocation requires localhost or HTTPS and browser permission.

SECURITY NOTES
--------------
- The Firebase web apiKey and Supabase publishable key are public client configuration, not server secrets.
- Never put Firebase service-account JSON, Supabase secret/service_role keys, or private Google API keys in frontend code.
- Admin authorization is based on the server-assigned Firebase custom claim app_role=admin, not a client-side email check.
- The SQL migration preserves existing UUID owner columns and records; it makes those columns nullable so Firebase-admin-created records can be inserted without an auth.users UUID.
- Current admin management of products/vendors is restricted to Firebase admins. Self-service vendor accounts are not enabled by this change.

IMPORTANT LIMITATION
--------------------
This package does not automatically configure the Firebase provider in the Supabase dashboard. Add the Third-Party Auth integration manually using the dashboard link above. Do not expect database requests to work until that integration and custom claims are active.
