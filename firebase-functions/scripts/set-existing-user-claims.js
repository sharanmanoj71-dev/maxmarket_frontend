const admin = require('firebase-admin');
admin.initializeApp();

(async () => {
  const email = (process.argv[2] || '').trim().toLowerCase();
  if (!email) throw new Error('Usage: node scripts/set-existing-user-claims.js user@example.com');

  const user = await admin.auth().getUserByEmail(email);
  const claims = { ...(user.customClaims || {}), role: 'authenticated' };

  if (email === 'vsssteam05@gmail.com') {
    if (!user.emailVerified) throw new Error('Verify the admin email address in Firebase before assigning admin access.');
    claims.app_role = 'admin';
  } else {
    delete claims.app_role;
  }

  await admin.auth().setCustomUserClaims(user.uid, claims);
  console.log(`Updated MAXMARKET claims for ${email}. Sign out and sign in again to refresh the token.`);
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
