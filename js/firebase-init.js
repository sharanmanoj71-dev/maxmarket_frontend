/* Firebase Auth + MAXMARKET Backend API Bridge */
(function () {
  if (typeof firebase !== 'undefined' && !firebase.apps.length && window.FIREBASE_CONFIG) {
    firebase.initializeApp(window.FIREBASE_CONFIG);
  }
  if (typeof firebase !== 'undefined') {
    window.mmFirebaseAuth = firebase.auth();
    window.mmGoogleProvider = new firebase.auth.GoogleAuthProvider();
  }

  // Supabase fallback client if supabase is present
  if (typeof supabase !== 'undefined' && window.SUPABASE_URL && window.SUPABASE_KEY) {
    window.mmDb = supabase.createClient(window.SUPABASE_URL, window.SUPABASE_KEY, {
      accessToken: async () => {
        const current = window.mmFirebaseAuth?.currentUser;
        return current ? await current.getIdToken(false) : null;
      }
    });
  }

  window.mmGetIdToken = async function () {
    const isAdminPortal = /\/admin(\.html)?$/i.test(window.location.pathname || '');
    if (isAdminPortal && window.sessionStorage.getItem('mm_admin_token')) {
      return window.sessionStorage.getItem('mm_admin_token');
    }
    const current = window.mmFirebaseAuth?.currentUser;
    if (!current) return null;
    try {
      return await current.getIdToken();
    } catch {
      return null;
    }
  };

  window.mmApiFetch = async function (endpoint, options = {}) {
    const token = await window.mmGetIdToken();
    options.headers = options.headers || {};
    if (token) {
      options.headers['Authorization'] = 'Bearer ' + token;
    }
    if (options.body && typeof options.body === 'object' && !(options.body instanceof FormData)) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(options.body);
    }
    const base = window.MAXMARKET_API_URL || (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1' ? 'http://localhost:5000/api' : '/api');
    const url = endpoint.startsWith('http') ? endpoint : (base + endpoint);
    const res = await fetch(url, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Request failed with status ' + res.status);
    }
    return data;
  };

  window.mmRequireClaims = async function (user, expectedRole) {
    const isAdminPortal = /\/admin(\.html)?$/i.test(window.location.pathname || '');
    if (isAdminPortal && window.sessionStorage.getItem('mm_admin_token')) {
      const storedRole = window.sessionStorage.getItem('mm_user_role') || 'admin';
      return { role: 'authenticated', app_role: storedRole };
    }
    const token = await user.getIdToken();
    const result = await window.mmApiFetch('/auth/verify-token', {
      method: 'POST',
      body: { id_token: token }
    });

    const userRole = result.claims?.app_role || result.user?.role || 'customer';

    // Allow both admin and vendor to access store/admin management portal
    if (expectedRole === 'admin') {
      if (userRole === 'admin' || userRole === 'vendor') {
        return result.claims || { role: 'authenticated', app_role: userRole };
      }
      throw new Error('This account (' + (user.email || 'user') + ') is not registered as an Admin or Approved Vendor. Please submit a vendor request or sign in with admin email.');
    }

    if (expectedRole && userRole !== expectedRole) {
      throw new Error('This account (' + (user.email || 'user') + ') is not authorized for the ' + expectedRole + ' area.');
    }
    return result.claims || { role: 'authenticated', app_role: userRole };
  };
})();
