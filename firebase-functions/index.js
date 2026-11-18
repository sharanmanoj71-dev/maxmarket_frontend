const functions = require('firebase-functions/v1');
const admin = require('firebase-admin');

admin.initializeApp();

// New Firebase users receive the Supabase Postgres role claim.
// Only the approved MAXMARKET admin email receives app_role=admin.
exports.assignMaxmarketClaims = functions.auth.user().onCreate(async (user) => {
  const email = String(user.email || '').trim().toLowerCase();
  const claims = { ...(user.customClaims || {}), role: 'authenticated' };

  if (email === 'vsssteam05@gmail.com' && user.emailVerified === true) {
    claims.app_role = 'admin';
  } else {
    delete claims.app_role;
  }

  await admin.auth().setCustomUserClaims(user.uid, claims);
  console.log(`MAXMARKET claims assigned for ${user.uid}`);
});
