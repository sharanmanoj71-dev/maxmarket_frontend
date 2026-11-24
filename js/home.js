(() => {
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];

  const toast = message => {
    const t = $('#toast');
    if (!t) return;
    t.textContent = message;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), 3500);
  };

  const openModal = id => { const el = $(id); if (el && typeof el.showModal === 'function') el.showModal(); };
  const closeModal = id => { const el = $(id); if (el && typeof el.close === 'function') el.close(); };

  let firebaseUser = null;
  let currentUserProfile = null;
  let vendorStatusData = null;
  let area = localStorage.getItem('mm-area') || 'Your neighbourhood';
  let liked = [];
  let cart = JSON.parse(localStorage.getItem('mm-cart') || '[]');
  let savedLocation = { latitude: null, longitude: null, source: null };
  let products = [], categories = [], activeCategory = 'All', query = '';

  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  const money = n => new Intl.NumberFormat('en-IN', {
    style: 'currency', currency: 'INR', maximumFractionDigits: 2
  }).format(Number(n || 0));

  // --- Cart Management ---
  function updateCartUI() {
    const totalCount = cart.reduce((sum, item) => sum + (item.quantity || 1), 0);
    const badge = $('#cartBadge');
    if (badge) badge.textContent = totalCount;
    localStorage.setItem('mm-cart', JSON.stringify(cart));
  }

  function addToCart(product, quantity = 1, showToast = true) {
    const existing = cart.find(item => item.id === product.id);
    if (existing) {
      existing.quantity = (existing.quantity || 1) + quantity;
    } else {
      cart.push({
        id: product.id,
        name: product.name,
        price: Number(product.price || 0),
        unit: product.unit || 'piece',
        image_url: product.image_url || '',
        vendor_name: product.vendors?.name || product.vendor_name || 'Local Shop',
        quantity: quantity
      });
    }
    updateCartUI();
    if (showToast) toast(`Added "${product.name}" to cart (Cash on Delivery)`);
  }

  function renderCartModal() {
    const container = $('#cartItemsContainer');
    if (!container) return;

    if (!cart.length) {
      container.innerHTML = `
        <div style="padding:28px 16px;text-align:center;color:var(--muted);">
          <div style="font-size:32px;margin-bottom:6px;">🛒</div>
          <p style="margin:0;font-size:13px;">Your cart is empty.</p>
          <small>Explore products and order with Cash on Delivery.</small>
        </div>
      `;
      $('#cartSubtotalText').textContent = money(0);
      $('#cartGrandTotalText').textContent = money(0);
      $('#placeOrderBtn').disabled = true;
      return;
    }

    $('#placeOrderBtn').disabled = false;
    let subtotal = 0;

    container.innerHTML = cart.map((item, idx) => {
      const lineTotal = item.price * (item.quantity || 1);
      subtotal += lineTotal;
      return `
        <div class="cart-item">
          <img class="cart-item-img" src="${escapeHtml(item.image_url || 'assets/hero-poster.svg')}" alt="${escapeHtml(item.name)}">
          <div class="cart-item-info">
            <div class="cart-item-title">${escapeHtml(item.name)}</div>
            <div class="cart-item-sub">${escapeHtml(item.vendor_name)} · ${money(item.price)}/${escapeHtml(item.unit)}</div>
          </div>
          <div class="cart-item-qty">
            <button type="button" class="qty-btn" data-qty-dec="${idx}">−</button>
            <span class="qty-num">${item.quantity || 1}</span>
            <button type="button" class="qty-btn" data-qty-inc="${idx}">+</button>
          </div>
          <button type="button" class="cart-item-remove" data-cart-remove="${idx}" title="Remove item">×</button>
        </div>
      `;
    }).join('');

    $('#cartSubtotalText').textContent = money(subtotal);
    $('#cartGrandTotalText').textContent = money(subtotal);

    container.querySelectorAll('[data-qty-dec]').forEach(btn => {
      btn.onclick = () => {
        const i = Number(btn.dataset.qtyDec);
        if (cart[i].quantity > 1) {
          cart[i].quantity--;
        } else {
          cart.splice(i, 1);
        }
        updateCartUI();
        renderCartModal();
      };
    });

    container.querySelectorAll('[data-qty-inc]').forEach(btn => {
      btn.onclick = () => {
        const i = Number(btn.dataset.qtyInc);
        cart[i].quantity = (cart[i].quantity || 1) + 1;
        updateCartUI();
        renderCartModal();
      };
    });

    container.querySelectorAll('[data-cart-remove]').forEach(btn => {
      btn.onclick = () => {
        const i = Number(btn.dataset.cartRemove);
        cart.splice(i, 1);
        updateCartUI();
        renderCartModal();
      };
    });

    if (currentUserProfile) {
      if (!$('#codCustomerName').value) $('#codCustomerName').value = currentUserProfile.full_name || '';
      if (!$('#codCustomerPhone').value) $('#codCustomerPhone').value = currentUserProfile.phone || '';
      if (!$('#codCustomerArea').value) $('#codCustomerArea').value = currentUserProfile.area || area;
    }
  }

  // --- Vendor Status & Store Dashboard Integration ---
  async function checkVendorStatus() {
    let email = currentUserProfile?.email || firebaseUser?.email || localStorage.getItem('mm-vendor-email') || '';
    if (!email) return;

    try {
      const res = await window.mmApiFetch(`/vendor-requests/status?email=${encodeURIComponent(email)}`);
      vendorStatusData = res;
      updateVendorUI();
    } catch (err) {
      console.warn('Vendor status check:', err.message);
    }
  }

  function updateVendorUI() {
    const isVendor = (currentUserProfile?.role === 'vendor' || currentUserProfile?.has_approved_shop || vendorStatusData?.status === 'approved');
    const isPending = (!isVendor && vendorStatusData?.status === 'pending');
    const isAdmin = (currentUserProfile?.role === 'admin' || firebaseUser?.email === 'vsssteam05@gmail.com');

    const shopName = currentUserProfile?.vendor?.name || vendorStatusData?.shop_name || 'My Local Shop';

    // Top navigation My Store pill
    const myStoreNav = $('#myStoreNav');
    if (myStoreNav) {
      if (isVendor) {
        myStoreNav.classList.remove('hidden');
        myStoreNav.querySelector('span').textContent = 'My Store (' + shopName + ')';
        myStoreNav.onclick = () => location.href = 'admin.html';
      } else if (isAdmin) {
        myStoreNav.classList.remove('hidden');
        myStoreNav.querySelector('span').textContent = 'Admin Portal';
        myStoreNav.onclick = () => location.href = 'admin.html';
      } else {
        myStoreNav.classList.add('hidden');
      }
    }

    // Bottom CTA section
    const reqBtn = $('#vendorRequestBtn');
    const openBtn = $('#openStoreBtn');
    const eyebrow = $('#vendorCtaEyebrow');
    const heading = $('#vendorCtaHeading');
    const sub = $('#vendorCtaSub');

    if (isVendor) {
      if (eyebrow) eyebrow.textContent = 'YOUR STORE IS LIVE!';
      if (heading) heading.innerHTML = `Welcome back, <em>${escapeHtml(shopName)}</em>`;
      if (sub) sub.innerHTML = `Your shop is enabled on MAXMARKET. Access your Store Dashboard to manage products, adjust stock, and fulfill <b>Cash on Delivery</b> orders.`;
      if (reqBtn) reqBtn.classList.add('hidden');
      if (openBtn) {
        openBtn.classList.remove('hidden');
        openBtn.onclick = () => location.href = 'admin.html';
      }
    } else if (isPending) {
      if (eyebrow) eyebrow.textContent = 'SHOP REQUEST UNDER REVIEW';
      if (heading) heading.innerHTML = `Your shop application is being reviewed`;
      if (sub) sub.innerHTML = `Your request for <b>${escapeHtml(shopName)}</b> has been received. Once the administrator approves it, your <b>Open Store</b> dashboard will unlock here immediately.`;
      if (reqBtn) {
        reqBtn.classList.remove('hidden');
        reqBtn.textContent = '⏳ Shop Request Pending Approval';
        reqBtn.disabled = true;
      }
      if (openBtn) openBtn.classList.add('hidden');
    } else if (isAdmin) {
      if (eyebrow) eyebrow.textContent = 'MARKETPLACE ADMINISTRATOR';
      if (heading) heading.innerHTML = `Administrator Control Center`;
      if (sub) sub.innerHTML = `Review incoming vendor shop requests, manage product catalog, and monitor customer Cash on Delivery orders.`;
      if (reqBtn) reqBtn.classList.add('hidden');
      if (openBtn) {
        openBtn.classList.remove('hidden');
        openBtn.innerHTML = '⚙️ Open Admin Control Center <span>→</span>';
        openBtn.onclick = () => location.href = 'admin.html';
      }
    } else {
      if (eyebrow) eyebrow.textContent = 'HAVE A SHOP OF YOUR OWN?';
      if (heading) heading.innerHTML = 'Enable your shop on MAXMARKET.';
      if (sub) sub.innerHTML = 'Bring your products to neighbourhood customers. Submit a vendor request and start receiving <b>Cash on Delivery</b> orders once approved by admin.';
      if (reqBtn) {
        reqBtn.classList.remove('hidden');
        reqBtn.innerHTML = 'Request to enable shop <span>→</span>';
        reqBtn.disabled = false;
      }
      if (openBtn) openBtn.classList.add('hidden');
    }

    // Profile Dialog Badges
    const profileShopBadge = $('#vendorShopProfileBadge');
    const profilePendingBadge = $('#vendorPendingProfileBadge');
    const profileOpenBtn = $('#profileOpenStoreBtn');
    if (profileShopBadge) profileShopBadge.classList.toggle('hidden', !isVendor);
    if (profilePendingBadge) profilePendingBadge.classList.toggle('hidden', !isPending);
    if (profileOpenBtn) {
      profileOpenBtn.classList.toggle('hidden', !isVendor);
      profileOpenBtn.onclick = () => location.href = 'admin.html';
    }
  }

  // --- Auth & Profile ---
  const updateProfileHeader = () => {
    let roleText = 'Sign in';
    if (firebaseUser) {
      if (currentUserProfile?.role === 'admin' || firebaseUser.email === 'vsssteam05@gmail.com') roleText = 'Admin';
      else if (currentUserProfile?.role === 'vendor' || currentUserProfile?.has_approved_shop) roleText = 'Vendor';
      else roleText = 'Customer';
    }
    $('#roleLabel').textContent = roleText;
    $('#pickupText').textContent = area;
    updateVendorUI();
  };

  function authMessage(message, isError = false) {
    const el = $('#customerAuthMsg');
    if (!el) return;
    el.textContent = message;
    el.style.color = isError ? '#b42318' : '';
  }

  async function syncBackendSession(user) {
    if (!user) {
      currentUserProfile = null;
      updateProfileHeader();
      return;
    }
    try {
      const idToken = await user.getIdToken();
      const res = await window.mmApiFetch('/auth/verify-token', {
        method: 'POST',
        body: { id_token: idToken }
      });
      currentUserProfile = res.user || {};
      $('#customerWelcome').textContent = 'Signed in as ' + (currentUserProfile.email || user.email || 'User');
      $('#customerNameInput').value = currentUserProfile.full_name || user.displayName || '';
      $('#customerPhoneInput').value = currentUserProfile.phone || '';
      if (currentUserProfile.area) {
        area = currentUserProfile.area;
        localStorage.setItem('mm-area', area);
      }
      updateProfileHeader();
      await checkVendorStatus();
    } catch (err) {
      console.warn('Backend session sync note:', err.message);
    }
  }

  async function loadSavedProducts() {
    if (!firebaseUser) {
      liked = [];
      renderProducts();
      return;
    }
    try {
      const data = await window.mmApiFetch('/customer/saved');
      liked = (data.product_ids || []).map(String);
      renderProducts();
    } catch (err) {
      console.warn('Could not load saved products:', err.message);
    }
  }

  async function handleCustomerLogin(promise) {
    try {
      authMessage('Signing in with Firebase…');
      const credential = await promise;
      firebaseUser = credential.user;
      await syncBackendSession(firebaseUser);
      await loadSavedProducts();
      $('#signedOutPanel').classList.add('hidden');
      $('#signedInPanel').classList.remove('hidden');
      $('#profileHeading').textContent = 'Your Account Profile';
      authMessage('');
      toast('Signed in successfully with Firebase.');
    } catch (e) {
      authMessage(e.message || String(e), true);
    }
  }

  // Auth Button Handlers
  $('#profileBtn').addEventListener('click', () => {
    updateVendorUI();
    openModal('#profileDialog');
  });
  $('#customerGoogleBtn').onclick = () => handleCustomerLogin(window.mmFirebaseAuth.signInWithPopup(window.mmGoogleProvider));
  $('#customerLoginBtn').onclick = () => handleCustomerLogin(window.mmFirebaseAuth.signInWithEmailAndPassword($('#customerEmail').value.trim(), $('#customerPassword').value));
  $('#customerSignupBtn').onclick = () => handleCustomerLogin(window.mmFirebaseAuth.createUserWithEmailAndPassword($('#customerEmail').value.trim(), $('#customerPassword').value));

  $('#customerLogoutBtn').onclick = async () => {
    await window.mmFirebaseAuth.signOut();
    firebaseUser = null;
    currentUserProfile = null;
    vendorStatusData = null;
    liked = [];
    $('#signedInPanel').classList.add('hidden');
    $('#signedOutPanel').classList.remove('hidden');
    $('#profileHeading').textContent = 'Welcome to MAXMARKET';
    updateProfileHeader();
    renderProducts();
    closeModal('#profileDialog');
    toast('Signed out.');
  };

  $('#saveCustomerProfileBtn').onclick = async () => {
    if (!firebaseUser) return;
    try {
      const name = $('#customerNameInput').value.trim();
      const phone = $('#customerPhoneInput').value.trim();
      await window.mmApiFetch('/customer/profile', {
        method: 'PUT',
        body: { full_name: name, phone: phone }
      });
      if (currentUserProfile) {
        currentUserProfile.full_name = name;
        currentUserProfile.phone = phone;
      }
      $('#customerProfileMsg').textContent = 'Profile saved successfully.';
      toast('Profile updated.');
    } catch (err) {
      $('#customerProfileMsg').textContent = err.message;
    }
  };

  window.mmFirebaseAuth.onAuthStateChanged(async user => {
    firebaseUser = user || null;
    updateProfileHeader();
    if (!user) {
      liked = [];
      renderProducts();
      $('#signedOutPanel').classList.remove('hidden');
      $('#signedInPanel').classList.add('hidden');
      await checkVendorStatus();
      return;
    }
    try {
      await syncBackendSession(user);
      await loadSavedProducts();
      $('#signedOutPanel').classList.add('hidden');
      $('#signedInPanel').classList.remove('hidden');
      $('#profileHeading').textContent = 'Your Account Profile';
    } catch (e) {
      authMessage(e.message, true);
    }
  });

  // --- Location / Area Handling ---
  $('#changeArea').addEventListener('click', () => {
    $('#areaInput').value = area === 'Your neighbourhood' ? '' : area;
    openModal('#areaDialog');
  });
  $('#closeArea').addEventListener('click', () => closeModal('#areaDialog'));

  $('#areaForm').addEventListener('submit', async e => {
    e.preventDefault();
    area = $('#areaInput').value.trim() || 'Your neighbourhood';
    localStorage.setItem('mm-area', area);
    updateProfileHeader();
    if (firebaseUser) {
      try {
        await window.mmApiFetch('/customer/profile', {
          method: 'PUT',
          body: { area, latitude: savedLocation.latitude, longitude: savedLocation.longitude, location_source: savedLocation.source || 'manual' }
        });
      } catch (err) {}
    }
    closeModal('#areaDialog');
    toast('Delivery area updated to ' + area);
  });

  $('#detectLocationBtn').onclick = () => {
    const m = $('#locationMsg');
    if (!navigator.geolocation) {
      m.textContent = 'Geolocation is not supported by this browser.';
      return;
    }
    m.textContent = 'Detecting current location…';
    navigator.geolocation.getCurrentPosition(
      async pos => {
        savedLocation = { latitude: pos.coords.latitude, longitude: pos.coords.longitude, source: 'gps' };
        area = 'Current Location';
        $('#areaInput').value = area;
        localStorage.setItem('mm-area', area);
        updateProfileHeader();
        m.textContent = `Location detected (${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)}).`;
        if (firebaseUser) {
          try {
            await window.mmApiFetch('/customer/profile', {
              method: 'PUT',
              body: { area, latitude: savedLocation.latitude, longitude: savedLocation.longitude, location_source: 'gps' }
            });
          } catch (err) {}
        }
      },
      err => { m.textContent = 'Could not detect location: ' + err.message; },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  };

  // --- Vendor Shop Enablement Request ---
  $('#vendorRequestBtn').addEventListener('click', () => {
    if (firebaseUser?.email && $('#reqEmailInput')) {
      $('#reqEmailInput').value = firebaseUser.email;
    }
    openModal('#requestDialog');
  });
  $('#closeRequest').addEventListener('click', () => closeModal('#requestDialog'));

  const reqFormEl = $('#requestForm');
  reqFormEl.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#submitRequestBtn');
    btn.disabled = true;
    btn.textContent = 'Submitting request…';

    const formData = new FormData(reqFormEl);
    const payload = Object.fromEntries(formData.entries());

    try {
      const res = await window.mmApiFetch('/vendor-requests', {
        method: 'POST',
        body: payload
      });

      if (payload.email) {
        localStorage.setItem('mm-vendor-email', payload.email);
      }

      reqFormEl.reset();
      closeModal('#requestDialog');
      toast(res.message || 'Shop request submitted for admin approval!');
      await checkVendorStatus();
    } catch (err) {
      alert('Could not submit request: ' + err.message);
    } finally {
      btn.disabled = false;
      btn.innerHTML = 'Submit Shop Request <span>→</span>';
    }
  });

  // --- Cart & Checkout (Cash on Delivery) Dialog Wiring ---
  $('#cartNav').addEventListener('click', () => {
    renderCartModal();
    openModal('#cartDialog');
  });
  $('#closeCart').addEventListener('click', () => closeModal('#cartDialog'));

  $('#checkoutForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!cart.length) {
      toast('Your cart is empty. Add items first.');
      return;
    }

    const placeBtn = $('#placeOrderBtn');
    placeBtn.disabled = true;
    placeBtn.textContent = 'Placing Cash on Delivery Order…';

    const orderPayload = {
      customer_name: $('#codCustomerName').value.trim(),
      customer_phone: $('#codCustomerPhone').value.trim(),
      delivery_address: $('#codCustomerAddress').value.trim(),
      delivery_area: $('#codCustomerArea').value.trim(),
      delivery_city: $('#codCustomerCity').value.trim(),
      notes: $('#codNotes').value.trim(),
      items: cart
    };

    try {
      const res = await window.mmApiFetch('/orders', {
        method: 'POST',
        body: orderPayload
      });

      cart = [];
      updateCartUI();
      closeModal('#cartDialog');

      $('#successOrderId').textContent = res.order_id || 'COD-ORDER';
      $('#successOrderAmount').textContent = money(res.total_amount);
      openModal('#orderSuccessDialog');
      toast('Order confirmed! Please keep cash ready upon arrival.');

      await loadCatalog();
    } catch (err) {
      alert('Order placement failed: ' + err.message);
    } finally {
      placeBtn.disabled = false;
      placeBtn.innerHTML = 'Confirm Order — Pay Cash on Delivery <span>→</span>';
    }
  });

  $('#successContinueBtn').onclick = () => closeModal('#orderSuccessDialog');
  $('#successViewOrdersBtn').onclick = () => {
    closeModal('#orderSuccessDialog');
    openMyOrdersModal();
  };

  // --- Customer Orders History ---
  async function loadCustomerOrders(phone = '') {
    const list = $('#ordersListContainer');
    list.innerHTML = '<p class="muted">Loading orders…</p>';

    try {
      let endpoint = '/orders/my';
      if (phone) endpoint += `?phone=${encodeURIComponent(phone)}`;
      const orders = await window.mmApiFetch(endpoint);

      if (!orders.length) {
        list.innerHTML = `
          <div style="padding:24px;text-align:center;color:var(--muted);">
            <div style="font-size:28px;margin-bottom:6px;">📦</div>
            <p style="margin:0;">No orders found yet.</p>
            <small>Orders placed with Cash on Delivery will appear here.</small>
          </div>
        `;
        return;
      }

      list.innerHTML = orders.map(o => {
        const statusClass = 'order-status-' + (o.order_status || 'pending').toLowerCase().replace(/\s+/g, '_');
        const itemsList = (o.items || []).map(i => `${i.quantity}x ${escapeHtml(i.name)} (${money(i.price)})`).join(', ') || 'Marketplace items';
        return `
          <div class="order-card">
            <div class="order-head">
              <b>${escapeHtml(o.id)}</b>
              <span class="order-status-badge ${statusClass}">${escapeHtml(o.order_status || 'Pending')}</span>
            </div>
            <div class="order-items-snippet">
              <b>Items:</b> ${itemsList}
            </div>
            <div style="font-size:12px;margin:4px 0;">
              <b>Delivery to:</b> ${escapeHtml(o.customer_name)} · ${escapeHtml(o.delivery_address)}, ${escapeHtml(o.delivery_area || '')}
            </div>
            <div class="order-foot">
              <span><b>Payment:</b> Cash on Delivery</span>
              <span style="font-weight:800;color:var(--dark);font-size:13px;">${money(o.total_amount)}</span>
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      list.innerHTML = `<p style="color:#b42318;padding:12px;">Could not load orders: ${escapeHtml(err.message)}</p>`;
    }
  }

  function openMyOrdersModal() {
    if (currentUserProfile?.phone) {
      $('#orderLookupPhone').value = currentUserProfile.phone;
    }
    openModal('#myOrdersDialog');
    loadCustomerOrders($('#orderLookupPhone').value.trim());
  }

  $('#myOrdersNav').addEventListener('click', openMyOrdersModal);
  if ($('#viewMyOrdersBtn')) $('#viewMyOrdersBtn').addEventListener('click', openMyOrdersModal);
  $('#lookupOrdersBtn').addEventListener('click', () => loadCustomerOrders($('#orderLookupPhone').value.trim()));

  // --- Product Preview Modal ---
  function previewProduct(id) {
    const p = products.find(x => String(x.id) === String(id));
    if (!p) return;

    // Record in Recently Viewed
    recordProductView(p);

    const dlg = document.createElement('dialog');
    dlg.className = 'modal product-detail-modal';
    const isOut = p.status === 'out_of_stock' || Number(p.stock_quantity || 0) <= 0;

    const similarItems = products.filter(x => String(x.id) !== String(p.id) && (x.category_id === p.category_id || x.subcategory === p.subcategory)).slice(0, 3);

    dlg.innerHTML = `
      <button class="close" aria-label="Close">×</button>
      ${p.image_url ? `<img class="detail-product-image" src="${escapeHtml(p.image_url)}" alt="${escapeHtml(p.name)}">` : ''}
      <span class="eyebrow dark">${escapeHtml(p.categories?.name || 'LOCAL FIND')}</span>
      <h2>${escapeHtml(p.name)}</h2>
      <p class="detail-vendor">Sold by <b>${escapeHtml(p.vendors?.name || 'Local Shop')}</b>${p.vendors?.city ? ' · ' + escapeHtml(p.vendors.city) : ''}</p>
      <div class="detail-price">${money(p.price)} <small style="font-size:13px;font-weight:normal;color:var(--muted);">/ ${escapeHtml(p.unit || 'piece')}</small></div>
      <p>${escapeHtml(p.description || 'Quality product sourced directly from local neighbourhood sellers.')}</p>
      
      <div class="cod-banner" style="margin:10px 0;">
        <span class="cod-icon">💵</span>
        <div>
          <b>Cash on Delivery Eligible</b>
          <p>Pay cash when this item is delivered to your doorstep.</p>
        </div>
      </div>

      <p class="detail-stock">
        ${!isOut ? `In stock · ${Number(p.stock_quantity)} ${escapeHtml(p.unit || 'piece')}s available` : '<span style="color:#b42318;font-weight:bold;">Currently out of stock</span>'}
      </p>

      <div style="display:flex;align-items:center;gap:12px;margin:14px 0;">
        <label style="font-size:13px;font-weight:700;">Quantity:</label>
        <div class="cart-item-qty">
          <button type="button" class="qty-btn" id="modalQtyDec">−</button>
          <span class="qty-num" id="modalQtyNum" style="font-size:14px;min-width:24px;">1</span>
          <button type="button" class="qty-btn" id="modalQtyInc">+</button>
        </div>
      </div>

      <div class="product-action-row" style="margin-top:14px;">
        <button type="button" class="add-cart-btn" id="modalAddCart" ${isOut ? 'disabled' : ''}>
          🛒 Add to Cart
        </button>
        <button type="button" class="order-cod-btn" id="modalBuyCod" ${isOut ? 'disabled' : ''}>
          ⚡ Order Now (COD)
        </button>
      </div>

      <button class="secondary full detail-like" style="margin-top:10px;">
        ${liked.includes(String(p.id)) ? '♥ Saved in Likes' : '♡ Save item'}
      </button>

      ${similarItems.length ? `
        <div style="margin-top:20px;border-top:1px solid var(--line);padding-top:14px;">
          <span class="eyebrow dark" style="margin-bottom:8px;display:block;">✨ SIMILAR & RECOMMENDED</span>
          <div style="display:flex;gap:10px;overflow-x:auto;padding-bottom:6px;">
            ${similarItems.map(sim => `
              <div style="flex:0 0 135px;border:1px solid var(--line);border-radius:8px;padding:8px;background:#f8fafc;text-align:left;">
                <img src="${escapeHtml(sim.image_url || 'assets/hero-poster.svg')}" style="width:100%;height:70px;object-fit:cover;border-radius:4px;margin-bottom:4px;">
                <b style="font-size:11px;display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(sim.name)}</b>
                <span style="font-size:11px;color:#087c3c;font-weight:700;">${money(sim.price)}</span>
                <button type="button" class="add-cart-btn" data-similar-add="${escapeHtml(sim.id)}" style="padding:4px 6px;font-size:10px;margin-top:6px;width:100%;">+ Cart</button>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}
    `;

    document.body.appendChild(dlg);

    dlg.querySelectorAll('[data-similar-add]').forEach(btn => {
      btn.onclick = () => {
        const sim = products.find(x => String(x.id) === String(btn.dataset.similarAdd));
        if (sim) addToCart(sim, 1);
      };
    });

    let modalQty = 1;
    dlg.querySelector('#modalQtyDec').onclick = () => {
      if (modalQty > 1) { modalQty--; dlg.querySelector('#modalQtyNum').textContent = modalQty; }
    };
    dlg.querySelector('#modalQtyInc').onclick = () => {
      if (modalQty < Number(p.stock_quantity || 99)) {
        modalQty++;
        dlg.querySelector('#modalQtyNum').textContent = modalQty;
      }
    };

    dlg.querySelector('#modalAddCart').onclick = () => {
      addToCart(p, modalQty);
      dlg.close();
      dlg.remove();
    };

    dlg.querySelector('#modalBuyCod').onclick = () => {
      addToCart(p, modalQty, false);
      dlg.close();
      dlg.remove();
      renderCartModal();
      openModal('#cartDialog');
    };

    dlg.querySelector('.close').onclick = () => { dlg.close(); dlg.remove(); };

    dlg.querySelector('.detail-like').onclick = async () => {
      if (!firebaseUser) { openModal('#profileDialog'); return; }
      const exists = liked.includes(String(p.id));
      try {
        if (exists) {
          await window.mmApiFetch(`/customer/saved/${p.id}`, { method: 'DELETE' });
          liked = liked.filter(x => x !== String(p.id));
        } else {
          await window.mmApiFetch('/customer/saved', { method: 'POST', body: { product_id: p.id } });
          liked.push(String(p.id));
        }
        dlg.querySelector('.detail-like').textContent = liked.includes(String(p.id)) ? '♥ Saved in Likes' : '♡ Save item';
        renderProducts();
      } catch (err) {
        toast(err.message);
      }
    };

    dlg.addEventListener('click', e => { if (e.target === dlg) { dlg.close(); dlg.remove(); } });
    dlg.showModal();
  }

  // --- Catalog Rendering & Filtering ---
  function renderCategoryOptions() {
    const filter = $('#filterCategory');
    if (!filter) return;
    const current = filter.value;
    filter.innerHTML = '<option value="All">All Categories</option>' +
      categories.map(c => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`).join('');
    filter.value = current || 'All';
  }

  function renderProducts() {
    const grid = $('#productGrid');
    if (!grid) return;

    let list = [...products];

    if (activeCategory && activeCategory !== 'All') {
      list = list.filter(p => (p.categories?.name || '').toLowerCase() === activeCategory.toLowerCase());
    }

    if (query) {
      const q = query.toLowerCase();
      list = list.filter(p =>
        (p.name || '').toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q) ||
        (p.vendors?.name || '').toLowerCase().includes(q) ||
        (p.subcategory || '').toLowerCase().includes(q)
      );
    }

    const sort = $('#sortProducts')?.value || 'newest';
    if (sort === 'price-low') list.sort((a, b) => Number(a.price) - Number(b.price));
    else if (sort === 'price-high') list.sort((a, b) => Number(b.price) - Number(a.price));
    else list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    const limit = $('#showCount')?.value || 'all';
    if (limit !== 'all') {
      list = list.slice(0, Number(limit));
    }

    if (!list.length) {
      grid.innerHTML = `
        <div class="catalog-empty" style="grid-column:1/-1;">
          <div style="font-size:36px;margin-bottom:8px;">⌕</div>
          <h3>No products found</h3>
          <p>Try another search or category. Cash on Delivery is available for all catalog items.</p>
          <button class="primary" id="clearFilters">Clear filters</button>
        </div>
      `;
      $('#clearFilters').onclick = () => {
        query = '';
        $('#searchInput').value = '';
        if ($('#catalogSearchInput')) $('#catalogSearchInput').value = '';
        setCategory('All');
      };
      return;
    }

    grid.innerHTML = list.map(p => {
      const cat = p.categories?.name || 'Local find';
      const vendor = p.vendors?.name || 'Local shop';
      const isLiked = liked.includes(String(p.id));
      const unavailable = p.status === 'out_of_stock' || Number(p.stock_quantity || 0) <= 0;

      return `
        <article class="live-product-card">
          <button class="live-product-image" data-preview="${escapeHtml(p.id)}" aria-label="Preview ${escapeHtml(p.name)}">
            ${p.image_url ? `<img loading="lazy" src="${escapeHtml(p.image_url)}" alt="${escapeHtml(p.name)}">` : '<span class="no-product-image">📦</span>'}
            <span class="product-category-badge">${escapeHtml(cat)}</span>
          </button>
          <button class="product-like ${isLiked ? 'liked' : ''}" data-like="${escapeHtml(p.id)}" aria-label="${isLiked ? 'Unlike' : 'Like'} ${escapeHtml(p.name)}">
            ${isLiked ? '♥' : '♡'}
          </button>
          <div class="live-product-body">
            <button class="live-product-name" data-preview="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button>
            <p class="live-product-vendor">⌂ ${escapeHtml(vendor)}${p.vendors?.city ? ' · ' + escapeHtml(p.vendors.city) : ''}</p>
            <div class="live-product-bottom">
              <strong>${money(p.price)}</strong>
              <span class="stock-tag ${unavailable ? 'out' : ''}">${unavailable ? 'Out of stock' : 'In stock (COD)'}</span>
            </div>
            <p class="live-product-description">${escapeHtml(p.description || 'Fresh local product.')}</p>
            
            <div class="product-action-row">
              <button class="add-cart-btn" data-add-cart="${escapeHtml(p.id)}" ${unavailable ? 'disabled' : ''}>
                🛒 Cart
              </button>
              <button class="order-cod-btn" data-buy-cod="${escapeHtml(p.id)}" ${unavailable ? 'disabled' : ''}>
                ⚡ Order (COD)
              </button>
            </div>
          </div>
        </article>
      `;
    }).join('');

    grid.querySelectorAll('[data-preview]').forEach(btn => {
      btn.onclick = () => previewProduct(btn.dataset.preview);
    });

    grid.querySelectorAll('[data-add-cart]').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        const p = products.find(x => String(x.id) === String(btn.dataset.addCart));
        if (p) addToCart(p, 1);
      };
    });

    grid.querySelectorAll('[data-buy-cod]').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        const p = products.find(x => String(x.id) === String(btn.dataset.buyCod));
        if (p) {
          addToCart(p, 1, false);
          renderCartModal();
          openModal('#cartDialog');
        }
      };
    });

    grid.querySelectorAll('[data-like]').forEach(btn => {
      btn.onclick = async e => {
        e.stopPropagation();
        const id = String(btn.dataset.like);
        if (!firebaseUser) {
          openModal('#profileDialog');
          toast('Sign in with Firebase to save products to your account.');
          return;
        }
        const exists = liked.includes(id);
        try {
          if (exists) {
            await window.mmApiFetch(`/customer/saved/${id}`, { method: 'DELETE' });
            liked = liked.filter(x => x !== id);
            toast('Removed from saved items.');
          } else {
            await window.mmApiFetch('/customer/saved', { method: 'POST', body: { product_id: id } });
            liked.push(id);
            toast('Saved to your likes.');
          }
          renderProducts();
        } catch (err) {
          toast(err.message);
        }
      };
    });
  }

  async function loadCatalog() {
    const grid = $('#productGrid');
    try {
      $('#resultsMessage').textContent = 'Loading live product catalog…';
      const [prodsRes, catsRes] = await Promise.all([
        window.mmApiFetch('/products'),
        window.mmApiFetch('/categories')
      ]);

      products = prodsRes || [];
      categories = catsRes || [];

      renderCategoryOptions();
      renderProducts();
      renderRecentlyViewedShelf();
      loadRecommendations();
      $('#resultsMessage').textContent = `Showing ${products.length} live products available for Cash on Delivery.`;
    } catch (err) {
      console.error('Catalog load failed:', err);
      grid.innerHTML = `
        <div class="catalog-empty" style="grid-column:1/-1;">
          <div>!</div>
          <h3>Catalog couldn't connect</h3>
          <p>${escapeHtml(err.message || 'Could not connect to backend.')}</p>
          <button class="primary" id="retryCatalog">Try again</button>
        </div>
      `;
      $('#retryCatalog').onclick = loadCatalog;
      $('#resultsMessage').textContent = 'Unable to connect to product catalog.';
    }
  }

  function setCategory(cat) {
    activeCategory = cat || 'All';
    $$('.category-card').forEach(b => {
      const match = (b.dataset.category || 'All').toLowerCase() === activeCategory.toLowerCase();
      b.classList.toggle('active', match);
    });
    const filter = $('#filterCategory');
    if (filter) filter.value = activeCategory;
    renderProducts();
  }

  // --- Category Track & Event Listeners ---
  $$('.category-card').forEach(b => {
    b.addEventListener('click', () => {
      setCategory(b.dataset.category);
      $('#discover').scrollIntoView({ behavior: 'smooth' });
    });
  });

  const search = () => {
    query = $('#searchInput').value.trim();
    if ($('#catalogSearchInput')) $('#catalogSearchInput').value = query;
    renderProducts();
    $('#discover').scrollIntoView({ behavior: 'smooth' });
  };
  $('#searchBtn').addEventListener('click', search);
  $('#searchInput').addEventListener('keydown', e => { if (e.key === 'Enter') search(); });

  const catalogSearch = () => {
    query = $('#catalogSearchInput')?.value.trim() || '';
    $('#searchInput').value = query;
    renderProducts();
  };
  if ($('#catalogSearchBtn')) $('#catalogSearchBtn').addEventListener('click', catalogSearch);
  if ($('#catalogSearchInput')) $('#catalogSearchInput').addEventListener('keydown', e => { if (e.key === 'Enter') catalogSearch(); });

  if ($('#filterCategory')) $('#filterCategory').addEventListener('change', e => setCategory(e.target.value));
  if ($('#sortProducts')) $('#sortProducts').addEventListener('change', renderProducts);
  if ($('#showCount')) $('#showCount').addEventListener('change', renderProducts);

  $('#likeNav').addEventListener('click', () => {
    if (!firebaseUser) {
      openModal('#profileDialog');
      toast('Sign in to view your saved products.');
      return;
    }
    if (!liked.length) return toast('No saved items yet. Tap ♡ on any product to save it.');
    query = '';
    activeCategory = 'All';
    renderProducts();
    const grid = $('#productGrid');
    grid.querySelectorAll('.live-product-card').forEach(card => {
      const b = card.querySelector('[data-like]');
      if (b && !liked.includes(b.dataset.like)) card.remove();
    });
    $('#resultsMessage').textContent = `Showing your ${liked.length} saved item(s).`;
    $('#discover').scrollIntoView({ behavior: 'smooth' });
  });

  $('#exploreBtn').addEventListener('click', () => $('#discover').scrollIntoView({ behavior: 'smooth' }));
  $('#allShopsBtn').addEventListener('click', () => {
    $('#searchInput').focus();
    $('#discover').scrollIntoView({ behavior: 'smooth' });
  });
  $('#adminLink').addEventListener('click', () => location.href = 'admin.html');

  $('#howBtn').addEventListener('click', () => openModal('#howDialog'));
  $('#howDone').addEventListener('click', () => {
    closeModal('#howDialog');
    $('#discover').scrollIntoView({ behavior: 'smooth' });
  });

  $('#catPrev').addEventListener('click', () => $('#categoryTrack').scrollBy({ left: -360, behavior: 'smooth' }));
  $('#catNext').addEventListener('click', () => $('#categoryTrack').scrollBy({ left: 360, behavior: 'smooth' }));

  const video = $('#heroVideo');
  $('#pauseBtn').addEventListener('click', () => {
    if (video.paused) { video.play().catch(() => {}); $('#pauseBtn').textContent = 'Ⅱ Pause video'; }
    else { video.pause(); $('#pauseBtn').textContent = '▶ Play video'; }
  });
  $('#muteBtn').addEventListener('click', () => {
    video.muted = !video.muted;
    $('#muteBtn').textContent = video.muted ? '♫ Sound off' : '♫ Sound on';
    if (!video.muted) video.play().catch(() => toast('Click video to enable sound.'));
  });

  // =========================================================================
  // 1. RECENTLY VIEWED PRODUCTS
  // =========================================================================
  function getRecentlyViewed() {
    try {
      return JSON.parse(localStorage.getItem('mm_recently_viewed') || '[]');
    } catch {
      return [];
    }
  }

  function recordProductView(product) {
    if (!product || !product.id) return;
    let list = getRecentlyViewed();
    list = list.filter(item => String(item.id) !== String(product.id));
    list.unshift({
      id: product.id,
      name: product.name,
      price: product.price,
      unit: product.unit || 'piece',
      image_url: product.image_url || '',
      category_name: product.categories?.name || product.category_name || 'General',
      vendor_name: product.vendors?.name || product.vendor_name || 'Local Shop',
      viewed_at: Date.now()
    });
    if (list.length > 20) list = list.slice(0, 20);
    localStorage.setItem('mm_recently_viewed', JSON.stringify(list));
    renderRecentlyViewedShelf();
    loadRecommendations();
  }

  function renderRecentlyViewedShelf() {
    const section = $('#recentlyViewedSection');
    const track = $('#recentlyViewedTrack');
    if (!section || !track) return;

    const list = getRecentlyViewed();
    if (!list.length) {
      section.classList.add('hidden');
      return;
    }

    section.classList.remove('hidden');
    track.innerHTML = list.map(item => `
      <div class="shelf-card">
        <img class="shelf-card-img" src="${escapeHtml(item.image_url || 'assets/hero-poster.svg')}" alt="${escapeHtml(item.name)}" data-preview="${escapeHtml(item.id)}" loading="lazy">
        <div class="shelf-card-body">
          <span class="product-category-badge" style="position:static;display:inline-block;margin-bottom:6px;width:fit-content;">${escapeHtml(item.category_name)}</span>
          <button type="button" class="shelf-card-title" data-preview="${escapeHtml(item.id)}">${escapeHtml(item.name)}</button>
          <div class="shelf-card-vendor">⌂ ${escapeHtml(item.vendor_name)}</div>
          <div class="shelf-card-price">${money(item.price)}</div>
          <div class="shelf-card-actions">
            <button type="button" class="add-cart-btn" data-recent-cart="${escapeHtml(item.id)}">🛒 Cart</button>
            <button type="button" class="order-cod-btn" data-recent-cod="${escapeHtml(item.id)}">⚡ COD</button>
          </div>
        </div>
      </div>
    `).join('');

    track.querySelectorAll('[data-preview]').forEach(el => {
      el.onclick = () => previewProduct(el.dataset.preview);
    });
    track.querySelectorAll('[data-recent-cart]').forEach(el => {
      el.onclick = () => {
        const pid = el.dataset.recentCart;
        const p = products.find(x => String(x.id) === String(pid)) || list.find(x => String(x.id) === String(pid));
        if (p) addToCart(p, 1);
      };
    });
    track.querySelectorAll('[data-recent-cod]').forEach(el => {
      el.onclick = () => {
        const pid = el.dataset.recentCod;
        const p = products.find(x => String(x.id) === String(pid)) || list.find(x => String(x.id) === String(pid));
        if (p) {
          addToCart(p, 1, false);
          renderCartModal();
          openModal('#cartDialog');
        }
      };
    });
  }

  $('#clearRecentBtn')?.addEventListener('click', () => {
    localStorage.removeItem('mm_recently_viewed');
    renderRecentlyViewedShelf();
    loadRecommendations();
    toast('Browsing history cleared.');
  });
  $('#recentPrev')?.addEventListener('click', () => $('#recentlyViewedTrack')?.scrollBy({ left: -320, behavior: 'smooth' }));
  $('#recentNext')?.addEventListener('click', () => $('#recentlyViewedTrack')?.scrollBy({ left: 320, behavior: 'smooth' }));

  // =========================================================================
  // 2. AUTO RECOMMENDATIONS (RECENTLY VIEWED AFFINITY)
  // =========================================================================
  async function loadRecommendations() {
    const track = $('#recommendationsTrack');
    if (!track) return;

    const recent = getRecentlyViewed();
    const viewedIds = recent.map(x => x.id);

    try {
      const res = await window.mmApiFetch('/ai/recommendations', {
        method: 'POST',
        body: { viewed_ids: viewedIds, limit: 8 }
      });
      const recs = res.recommendations || [];
      if (!recs.length) {
        track.innerHTML = '<p class="results-message" style="margin:12px 6px;">Browse products to see personalized AI recommendations here.</p>';
        return;
      }

      track.innerHTML = recs.map(item => {
        const cat = item.categories?.name || item.category_name || 'Local find';
        const vendor = item.vendors?.name || item.vendor_name || 'Local shop';
        const reason = item.recommendation_reason || 'Recommended based on your interest';

        return `
          <div class="shelf-card">
            <img class="shelf-card-img" src="${escapeHtml(item.image_url || 'assets/hero-poster.svg')}" alt="${escapeHtml(item.name)}" data-preview="${escapeHtml(item.id)}" loading="lazy">
            <div class="shelf-card-body">
              <span class="ai-reason-pill" title="${escapeHtml(reason)}">✨ ${escapeHtml(reason)}</span>
              <button type="button" class="shelf-card-title" data-preview="${escapeHtml(item.id)}">${escapeHtml(item.name)}</button>
              <div class="shelf-card-vendor">⌂ ${escapeHtml(vendor)}</div>
              <div class="shelf-card-price">${money(item.price)}</div>
              <div class="shelf-card-actions">
                <button type="button" class="add-cart-btn" data-rec-cart="${escapeHtml(item.id)}">🛒 Cart</button>
                <button type="button" class="order-cod-btn" data-rec-cod="${escapeHtml(item.id)}">⚡ COD</button>
              </div>
            </div>
          </div>
        `;
      }).join('');

      track.querySelectorAll('[data-preview]').forEach(el => {
        el.onclick = () => previewProduct(el.dataset.preview);
      });
      track.querySelectorAll('[data-rec-cart]').forEach(el => {
        el.onclick = () => {
          const p = products.find(x => String(x.id) === String(el.dataset.recCart));
          if (p) addToCart(p, 1);
        };
      });
      track.querySelectorAll('[data-rec-cod]').forEach(el => {
        el.onclick = () => {
          const p = products.find(x => String(x.id) === String(el.dataset.recCod));
          if (p) {
            addToCart(p, 1, false);
            renderCartModal();
            openModal('#cartDialog');
          }
        };
      });
    } catch (err) {
      console.warn('AI Recommendations load note:', err);
    }
  }

  $('#recsPrev')?.addEventListener('click', () => $('#recommendationsTrack')?.scrollBy({ left: -320, behavior: 'smooth' }));
  $('#recsNext')?.addEventListener('click', () => $('#recommendationsTrack')?.scrollBy({ left: 320, behavior: 'smooth' }));

  // =========================================================================
  // 3. AI IMAGE SEARCH (VISUAL RECOGNITION)
  // =========================================================================
  function initImageSearch() {
    const openBtn1 = $('#imageSearchBtn');
    const openBtn2 = $('#catalogImageSearchBtn');
    const dropzone = $('#imageDropzone');
    const fileInput = $('#imageFileInput');
    const statusBox = $('#imageSearchStatus');
    const previewThumb = $('#imageSearchPreviewThumb');
    const statusTitle = $('#imageSearchStatusTitle');
    const statusSub = $('#imageSearchStatusSub');
    const applyBtn = $('#applyImageSearchBtn');

    const openDialog = () => {
      statusBox.classList.add('hidden');
      applyBtn.classList.add('hidden');
      openModal('#imageSearchDialog');
    };

    if (openBtn1) openBtn1.onclick = openDialog;
    if (openBtn2) openBtn2.onclick = openDialog;

    if (dropzone && fileInput) {
      dropzone.onclick = () => fileInput.click();
      dropzone.ondragover = e => { e.preventDefault(); dropzone.classList.add('dragover'); };
      dropzone.ondragleave = () => dropzone.classList.remove('dragover');
      dropzone.ondrop = e => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
        if (e.dataTransfer.files && e.dataTransfer.files[0]) {
          processImageFile(e.dataTransfer.files[0]);
        }
      };
      fileInput.onchange = () => {
        if (fileInput.files && fileInput.files[0]) {
          processImageFile(fileInput.files[0]);
        }
      };
    }

    async function processImageFile(file) {
      statusBox.classList.remove('hidden');
      applyBtn.classList.add('hidden');
      statusTitle.textContent = 'Analyzing image with AI…';
      statusSub.textContent = 'Detecting category, visual features & matching catalog items';

      const reader = new FileReader();
      reader.onload = async e => {
        const dataUrl = e.target.result;
        previewThumb.src = dataUrl;
        previewThumb.style.display = 'block';

        try {
          const res = await window.mmApiFetch('/ai/image-search', {
            method: 'POST',
            body: { image: dataUrl, filename: file.name }
          });
          handleVisualSearchResults(res, dataUrl);
        } catch (err) {
          statusTitle.textContent = 'Image search failed';
          statusSub.textContent = err.message || 'Please try another photo';
        }
      };
      reader.readAsDataURL(file);
    }

    $$('.image-sample-chip').forEach(btn => {
      btn.onclick = async () => {
        const q = btn.dataset.sampleQuery;
        const imgUrl = btn.dataset.sampleImg;
        statusBox.classList.remove('hidden');
        previewThumb.src = imgUrl;
        previewThumb.style.display = 'block';
        statusTitle.textContent = `Analyzing ${btn.textContent.trim()}…`;
        statusSub.textContent = 'Matching with visual catalogue…';

        try {
          const res = await window.mmApiFetch('/ai/image-search', {
            method: 'POST',
            body: { image: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP...', filename: `${q}.jpg` }
          });
          handleVisualSearchResults(res, imgUrl);
        } catch (err) {
          statusTitle.textContent = 'Match complete';
          statusSub.textContent = `Found catalog items for ${q}`;
          applyBtn.classList.remove('hidden');
          applyBtn.textContent = 'View Matches →';
          applyBtn.onclick = () => {
            closeModal('#imageSearchDialog');
            query = q;
            $('#searchInput').value = q;
            renderProducts();
            $('#discover').scrollIntoView({ behavior: 'smooth' });
          };
        }
      };
    });

    function handleVisualSearchResults(res, thumbUrl) {
      const detected = res.detected || {};
      const matches = res.matches || [];

      statusTitle.textContent = `✨ Identified: ${detected.detected_item || 'Product'} (${detected.category || 'General'})`;
      statusSub.textContent = `Found ${matches.length} matching products with visual similarity!`;
      applyBtn.classList.remove('hidden');
      applyBtn.textContent = `View ${matches.length} Visual Matches in Catalog →`;

      applyBtn.onclick = () => {
        closeModal('#imageSearchDialog');
        applyVisualSearchMatches(matches, detected);
      };
    }

    function applyVisualSearchMatches(matches, detected) {
      if (!matches.length) {
        toast('No direct matches found. Try another photo or keyword.');
        return;
      }
      query = '';
      $('#searchInput').value = detected.detected_item || '';
      if ($('#catalogSearchInput')) $('#catalogSearchInput').value = detected.detected_item || '';
      
      const grid = $('#productGrid');
      if (grid) {
        grid.innerHTML = matches.map(p => {
          const cat = p.categories?.name || 'Local find';
          const vendor = p.vendors?.name || 'Local shop';
          const matchPercent = p.match_percentage || 85;
          const matchReason = p.visual_reason || 'Visual similarity match';
          const unavailable = p.status === 'out_of_stock' || Number(p.stock_quantity || 0) <= 0;

          return `
            <article class="live-product-card">
              <button class="live-product-image" data-preview="${escapeHtml(p.id)}" aria-label="Preview ${escapeHtml(p.name)}">
                ${p.image_url ? `<img loading="lazy" src="${escapeHtml(p.image_url)}" alt="${escapeHtml(p.name)}">` : '<span class="no-product-image">📦</span>'}
                <span class="product-category-badge">${escapeHtml(cat)}</span>
                <span class="visual-match-pill">📷 ${matchPercent}% Visual Match</span>
              </button>
              <div class="live-product-body">
                <span class="ai-reason-pill" style="margin-bottom:6px;">✨ ${escapeHtml(matchReason)}</span>
                <button class="live-product-name" data-preview="${escapeHtml(p.id)}">${escapeHtml(p.name)}</button>
                <p class="live-product-vendor">⌂ ${escapeHtml(vendor)}</p>
                <div class="live-product-bottom">
                  <strong>${money(p.price)}</strong>
                  <span class="stock-tag ${unavailable ? 'out' : ''}">${unavailable ? 'Out of stock' : 'In stock (COD)'}</span>
                </div>
                <div class="product-action-row">
                  <button class="add-cart-btn" data-add-cart="${escapeHtml(p.id)}" ${unavailable ? 'disabled' : ''}>
                    🛒 Cart
                  </button>
                  <button class="order-cod-btn" data-buy-cod="${escapeHtml(p.id)}" ${unavailable ? 'disabled' : ''}>
                    ⚡ Order (COD)
                  </button>
                </div>
              </div>
            </article>
          `;
        }).join('');

        grid.querySelectorAll('[data-preview]').forEach(btn => btn.onclick = () => previewProduct(btn.dataset.preview));
        grid.querySelectorAll('[data-add-cart]').forEach(btn => {
          btn.onclick = e => {
            e.stopPropagation();
            const p = matches.find(x => String(x.id) === String(btn.dataset.addCart));
            if (p) addToCart(p, 1);
          };
        });
        grid.querySelectorAll('[data-buy-cod]').forEach(btn => {
          btn.onclick = e => {
            e.stopPropagation();
            const p = matches.find(x => String(x.id) === String(btn.dataset.buyCod));
            if (p) {
              addToCart(p, 1, false);
              renderCartModal();
              openModal('#cartDialog');
            }
          };
        });
      }

      $('#resultsMessage').textContent = `Showing ${matches.length} visual matches for "${detected.detected_item || 'uploaded image'}".`;
      $('#discover').scrollIntoView({ behavior: 'smooth' });
      toast(`📷 AI Image Search: found ${matches.length} matches!`);
    }
  }

  // =========================================================================
  // 4. AI VOICE SEARCH (SPEECH RECOGNITION + INTENT PARSER)
  // =========================================================================
  let voiceRecognition = null;

  function initVoiceSearch() {
    const openBtn1 = $('#voiceSearchBtn');
    const openBtn2 = $('#catalogVoiceSearchBtn');
    const transcriptBox = $('#voiceTranscriptBox');
    const stopBtn = $('#stopVoiceSearchBtn');

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

    const startListening = () => {
      openModal('#voiceSearchDialog');
      transcriptBox.textContent = 'Listening… speak now';

      if (!SpeechRec) {
        transcriptBox.textContent = 'Speech Recognition is not supported by your browser. Please type your search.';
        return;
      }

      try {
        if (voiceRecognition) voiceRecognition.abort();
        voiceRecognition = new SpeechRec();
        voiceRecognition.continuous = false;
        voiceRecognition.interimResults = true;
        voiceRecognition.lang = 'en-IN';

        voiceRecognition.onresult = e => {
          const transcript = Array.from(e.results)
            .map(r => r[0].transcript)
            .join('');
          transcriptBox.textContent = `"${transcript}"`;
        };

        voiceRecognition.onerror = e => {
          console.warn('Speech recognition error:', e.error);
          transcriptBox.textContent = `Voice status: ${e.error}. Click Done to search.`;
        };

        voiceRecognition.onend = async () => {
          const finalTranscript = transcriptBox.textContent.replace(/^"|"$/g, '').trim();
          if (finalTranscript && !finalTranscript.startsWith('Listening') && !finalTranscript.startsWith('Say:')) {
            await handleVoiceTranscript(finalTranscript);
          }
        };

        voiceRecognition.start();
      } catch (err) {
        console.warn('Voice start note:', err);
      }
    };

    if (openBtn1) openBtn1.onclick = startListening;
    if (openBtn2) openBtn2.onclick = startListening;

    if (stopBtn) {
      stopBtn.onclick = () => {
        if (voiceRecognition) voiceRecognition.stop();
        closeModal('#voiceSearchDialog');
      };
    }

    async function handleVoiceTranscript(transcript) {
      closeModal('#voiceSearchDialog');
      toast(`🎙️ Heard: "${transcript}"`);

      try {
        const res = await window.mmApiFetch('/ai/voice-parse', {
          method: 'POST',
          body: { transcript }
        });

        const intent = res || {};
        query = intent.clean_query || transcript;
        $('#searchInput').value = query;
        if ($('#catalogSearchInput')) $('#catalogSearchInput').value = query;

        if (intent.detected_category && intent.detected_category !== 'All') {
          activeCategory = intent.detected_category;
          setCategory(activeCategory);
        }

        if (intent.sort_by && $('#sortProducts')) {
          $('#sortProducts').value = intent.sort_by;
        }

        renderProducts();

        if (intent.max_price) {
          const grid = $('#productGrid');
          grid.querySelectorAll('.live-product-card').forEach(card => {
            const pid = card.querySelector('[data-add-cart]')?.dataset.addCart;
            const p = products.find(x => String(x.id) === String(pid));
            if (p && Number(p.price) > intent.max_price) {
              card.remove();
            }
          });
          toast(`🎙️ Filtered items under ₹${intent.max_price}`);
        }

        $('#discover').scrollIntoView({ behavior: 'smooth' });
      } catch (err) {
        query = transcript;
        $('#searchInput').value = query;
        renderProducts();
        $('#discover').scrollIntoView({ behavior: 'smooth' });
      }
    }
  }

  // =========================================================================
  // 5. AI CHATBOT (SHOPPING COPILOT)
  // =========================================================================
  function initAiChatbot() {
    const launcher = $('#aiChatLauncher');
    const drawer = $('#aiChatDrawer');
    const closeBtn = $('#closeChatBtn');
    const minBtn = $('#minimizeChatBtn');
    const form = $('#aiChatForm');
    const input = $('#aiChatInput');
    const messagesContainer = $('#aiChatMessages');
    const chatVoiceBtn = $('#chatVoiceBtn');

    if (!launcher || !drawer) return;

    let chatHistory = [];

    const closeDrawer = (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      drawer.classList.add('hidden');
      drawer.style.display = 'none';
    };

    const openDrawer = () => {
      drawer.classList.remove('hidden');
      drawer.style.display = 'flex';
      input.focus();
      updateAiEngineStatus();
    };

    launcher.onclick = (e) => {
      e.stopPropagation();
      if (drawer.classList.contains('hidden') || drawer.style.display === 'none') {
        openDrawer();
      } else {
        closeDrawer();
      }
    };

    if (closeBtn) closeBtn.onclick = closeDrawer;
    if (minBtn) minBtn.onclick = closeDrawer;

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && (!drawer.classList.contains('hidden') || drawer.style.display === 'flex')) {
        closeDrawer();
      }
    });

    document.addEventListener('click', (e) => {
      if (!drawer.classList.contains('hidden') && drawer.style.display !== 'none') {
        if (!drawer.contains(e.target) && !launcher.contains(e.target)) {
          closeDrawer();
        }
      }
    });

    async function updateAiEngineStatus() {
      try {
        const st = await window.mmApiFetch('/ai/status');
        const badge = $('#aiEngineStatusBadge');
        if (badge) {
          badge.textContent = st.gemini_configured ? '● Online · Powered by Gemini Flash' : '● Online · Hyperlocal AI Copilot';
        }
      } catch {}
    }

    const appendMessage = (sender, htmlContent) => {
      const div = document.createElement('div');
      div.className = `ai-bubble ${sender === 'user' ? 'ai-bubble-user' : 'ai-bubble-bot'}`;
      div.innerHTML = htmlContent;
      messagesContainer.appendChild(div);
      messagesContainer.scrollTop = messagesContainer.scrollHeight;
      return div;
    };

    const showTypingIndicator = () => {
      const ind = document.createElement('div');
      ind.className = 'ai-bubble ai-bubble-bot typing-indicator';
      ind.id = 'aiTypingDots';
      ind.innerHTML = 'Thinking<span style="animation: pulse 1s infinite">…</span>';
      messagesContainer.appendChild(ind);
      messagesContainer.scrollTop = messagesContainer.scrollHeight;
    };

    const hideTypingIndicator = () => {
      const ind = $('#aiTypingDots');
      if (ind) ind.remove();
    };

    const sendChatMessage = async text => {
      const msg = (text || input.value || '').trim();
      if (!msg) return;

      appendMessage('user', escapeHtml(msg));
      input.value = '';
      showTypingIndicator();

      chatHistory.push({ role: 'user', text: msg });

      try {
        const res = await window.mmApiFetch('/ai/chat', {
          method: 'POST',
          body: { message: msg, history: chatHistory }
        });

        hideTypingIndicator();

        let botReply = res.reply || 'Here is what I found for you.';
        botReply = escapeHtml(botReply)
          .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
          .replace(/\n/g, '<br>');

        const botMsgDiv = appendMessage('bot', botReply);

        chatHistory.push({ role: 'model', text: res.reply || '' });

        if (res.suggested_products && res.suggested_products.length) {
          const cardsHtml = res.suggested_products.map(p => `
            <div class="ai-chat-product-card">
              <img class="ai-chat-product-img" src="${escapeHtml(p.image_url || 'assets/hero-poster.svg')}" alt="${escapeHtml(p.name)}">
              <div class="ai-chat-product-info">
                <b>${escapeHtml(p.name)}</b>
                <span>${money(p.price)}</span> · <small style="color:var(--muted);">${escapeHtml(p.vendors?.name || p.vendor_name || 'Local Shop')}</small>
              </div>
              <button type="button" class="add-cart-btn" data-chat-add="${escapeHtml(p.id)}" style="padding:6px 10px;font-size:11px;">
                🛒 Add
              </button>
            </div>
          `).join('');

          const prodWrap = document.createElement('div');
          prodWrap.innerHTML = cardsHtml;
          prodWrap.querySelectorAll('[data-chat-add]').forEach(btn => {
            btn.onclick = () => {
              const pid = btn.dataset.chatAdd;
              const p = res.suggested_products.find(x => String(x.id) === String(pid)) || products.find(x => String(x.id) === String(pid));
              if (p) addToCart(p, 1);
            };
          });
          botMsgDiv.appendChild(prodWrap);
          messagesContainer.scrollTop = messagesContainer.scrollHeight;
        }

        if (res.suggested_actions && res.suggested_actions.length) {
          const chipsWrap = document.createElement('div');
          chipsWrap.className = 'ai-chat-chip-row';
          chipsWrap.innerHTML = res.suggested_actions.map(act => `
            <button type="button" class="ai-chip" data-chat-prompt="${escapeHtml(act)}">${escapeHtml(act)}</button>
          `).join('');
          chipsWrap.querySelectorAll('[data-chat-prompt]').forEach(btn => {
            btn.onclick = () => sendChatMessage(btn.dataset.chatPrompt);
          });
          messagesContainer.appendChild(chipsWrap);
          messagesContainer.scrollTop = messagesContainer.scrollHeight;
        }
      } catch (err) {
        hideTypingIndicator();
        appendMessage('bot', `Sorry, I encountered an issue: ${escapeHtml(err.message)}`);
      }
    };

    if (form) {
      form.onsubmit = e => {
        e.preventDefault();
        sendChatMessage();
      };
    }

    $$('.ai-chip').forEach(btn => {
      btn.onclick = () => sendChatMessage(btn.dataset.chatPrompt);
    });

    if (chatVoiceBtn) {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      chatVoiceBtn.onclick = () => {
        if (!SpeechRec) {
          toast('Speech Recognition not supported in this browser.');
          return;
        }
        chatVoiceBtn.classList.add('recording');
        toast('🎙️ Listening for chatbot query…');
        const rec = new SpeechRec();
        rec.lang = 'en-IN';
        rec.onresult = e => {
          const t = e.results[0][0].transcript;
          input.value = t;
          chatVoiceBtn.classList.remove('recording');
          sendChatMessage(t);
        };
        rec.onerror = () => chatVoiceBtn.classList.remove('recording');
        rec.onend = () => chatVoiceBtn.classList.remove('recording');
        rec.start();
      };
    }
  }

  // Initialize
  updateCartUI();
  updateProfileHeader();
  loadCatalog();
  checkVendorStatus();

  // Initialize AI Integrations
  renderRecentlyViewedShelf();
  loadRecommendations();
  initImageSearch();
  initVoiceSearch();
  initAiChatbot();
})();
