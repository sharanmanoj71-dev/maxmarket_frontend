/* MAXMARKET Shared Conditional Formatting & Input Validation
 * - Enforces exact 10-digit mobile numbers on all phone/tel fields
 * - Applies live green/red conditional formatting & helper hints across all entry fields
 */
(function () {
  if (window.MMValidation) return;

  const SKIP_IDS = new Set([
    'search', 'catalogSearch', 'vendorSearch', 'orderLookupPhone',
    'aiChatInput', 'couponCodeInput', 'testLatInput', 'testLngInput'
  ]);

  function injectStyles() {
    if (document.getElementById('mm-validation-styles')) return;
    const style = document.createElement('style');
    style.id = 'mm-validation-styles';
    style.textContent = `
      input.mm-field-valid, textarea.mm-field-valid, select.mm-field-valid {
        border-color: #16a34a !important;
        background-color: #f0fdf4 !important;
        box-shadow: 0 0 0 3px rgba(22, 163, 74, 0.12) !important;
      }
      input.mm-field-invalid, textarea.mm-field-invalid, select.mm-field-invalid {
        border-color: #dc2626 !important;
        background-color: #fef2f2 !important;
        box-shadow: 0 0 0 3px rgba(220, 38, 38, 0.12) !important;
      }
      .mm-field-hint {
        display: block;
        margin-top: 4px;
        font-size: 11px;
        font-weight: 600;
        line-height: 1.3;
      }
      .mm-field-hint.valid { color: #15803d; }
      .mm-field-hint.invalid { color: #b91c1c; }
    `;
    document.head.appendChild(style);
  }

  function normalizePhone10(raw) {
    let digits = String(raw || '').replace(/\D+/g, '');
    if (digits.length === 12 && digits.startsWith('91')) {
      digits = digits.slice(2);
    } else if (digits.length === 11 && digits.startsWith('0')) {
      digits = digits.slice(1);
    }
    return digits.length === 10 ? digits : null;
  }

  function sanitizePhoneInput(el) {
    let digits = String(el.value || '').replace(/\D+/g, '');
    if (digits.length > 10) {
      if (digits.length >= 12 && digits.startsWith('91')) {
        digits = digits.slice(2, 12);
      } else if (digits.length === 11 && digits.startsWith('0')) {
        digits = digits.slice(1, 11);
      } else {
        digits = digits.slice(0, 10);
      }
    }
    if (el.value !== digits) {
      el.value = digits;
    }
  }

  function isPhoneField(el) {
    if (!el || el.tagName !== 'INPUT') return false;
    if (el.type === 'tel' || el.dataset.validate === 'phone') return true;
    const key = ((el.id || '') + ' ' + (el.name || '')).toLowerCase();
    return key.includes('phone') && !key.includes('lookup') && !key.includes('emergency');
  }

  function isEmailField(el) {
    if (!el || el.tagName !== 'INPUT') return false;
    if (el.type === 'email' || el.dataset.validate === 'email') return true;
    const key = ((el.id || '') + ' ' + (el.name || '')).toLowerCase();
    return key.includes('email');
  }

  function shouldSkip(el) {
    if (!el || el.disabled || el.readOnly) return true;
    if (el.type && ['hidden', 'checkbox', 'radio', 'file', 'submit', 'button', 'reset'].includes(el.type)) return true;
    if (SKIP_IDS.has(el.id)) return true;
    if (el.dataset.validate === 'none') return true;
    return false;
  }

  function setHint(el, state, message) {
    el.classList.remove('mm-field-valid', 'mm-field-invalid');
    if (state === 'valid') el.classList.add('mm-field-valid');
    if (state === 'invalid') el.classList.add('mm-field-invalid');

    const parent = el.parentElement;
    if (!parent) return;
    const hintKey = el.id || el.name || 'field';
    let hint = parent.querySelector(`small.mm-field-hint[data-for="${hintKey}"]`);
    if (!message || !state) {
      if (hint) hint.remove();
      return;
    }
    if (!hint) {
      hint = document.createElement('small');
      hint.className = 'mm-field-hint';
      hint.dataset.for = hintKey;
      el.insertAdjacentElement('afterend', hint);
    }
    hint.className = 'mm-field-hint ' + state;
    hint.textContent = message;
  }

  function isValidEmail(val) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(val || '').trim());
  }

  function validateField(el, opts = {}) {
    if (shouldSkip(el)) return { ok: true, message: '' };
    const force = Boolean(opts.force);
    const val = String(el.value || '').trim();
    const required = el.hasAttribute('required') || el.dataset.required === 'true';
    const key = ((el.id || '') + ' ' + (el.name || '') + ' ' + (el.placeholder || '')).toLowerCase();

    if (!val) {
      if (required && force) {
        const msg = isPhoneField(el)
          ? 'Enter a valid 10-digit mobile number.'
          : isEmailField(el)
            ? 'Email address is required.'
            : 'This field is required.';
        setHint(el, 'invalid', msg);
        return { ok: false, message: msg };
      }
      setHint(el, '', '');
      return { ok: !required, message: required ? 'This field is required.' : '' };
    }

    if (isPhoneField(el)) {
      const clean10 = normalizePhone10(val);
      if (clean10) {
        if (el.value !== clean10) el.value = clean10;
        setHint(el, 'valid', '✓ Valid 10-digit mobile number');
        return { ok: true, message: '' };
      }
      const digitsLen = val.replace(/\D+/g, '').length;
      const msg = `Mobile number must be 10 digits (${digitsLen}/10 entered).`;
      setHint(el, 'invalid', msg);
      return { ok: false, message: msg };
    }

    if (isEmailField(el)) {
      if (isValidEmail(val)) {
        setHint(el, 'valid', '✓ Valid email address');
        return { ok: true, message: '' };
      }
      const msg = 'Enter a valid email address (e.g. name@example.com).';
      setHint(el, 'invalid', msg);
      return { ok: false, message: msg };
    }

    if (el.type === 'password') {
      const isSignup = key.includes('reg') || key.includes('signup');
      if (isSignup && val.length < 6) {
        const msg = `Password must be at least 6 characters (${val.length}/6).`;
        setHint(el, 'invalid', msg);
        return { ok: false, message: msg };
      }
      setHint(el, 'valid', isSignup ? '✓ Password length valid' : '');
      return { ok: true, message: '' };
    }

    if (key.includes('lat') || key.includes('lng') || key.includes('longitude')) {
      const num = parseFloat(val);
      const isLat = key.includes('lat');
      const inRange = !isNaN(num) && (isLat ? (num >= -90 && num <= 90) : (num >= -180 && num <= 180));
      if (!inRange) {
        const msg = isLat ? 'Latitude must be between -90 and 90.' : 'Longitude must be between -180 and 180.';
        setHint(el, 'invalid', msg);
        return { ok: false, message: msg };
      }
      setHint(el, 'valid', '✓ Valid coordinate');
      return { ok: true, message: '' };
    }

    if (key.includes('vehiclenum') || key.includes('vehicle_num') || key.includes('vehicle registration')) {
      const upper = val.toUpperCase();
      if (el.value !== upper) el.value = upper;
      if (upper.length < 6 || !/[A-Z]/.test(upper) || !/\d/.test(upper)) {
        const msg = 'Enter valid vehicle reg. no. (e.g. KA-19-JK-4821).';
        setHint(el, 'invalid', msg);
        return { ok: false, message: msg };
      }
      setHint(el, 'valid', '✓ Valid vehicle number');
      return { ok: true, message: '' };
    }

    if (key.includes('license')) {
      const upper = val.toUpperCase();
      if (el.value !== upper) el.value = upper;
      if (upper.length < 6) {
        const msg = 'Enter valid driving license / ID (min 6 chars).';
        setHint(el, 'invalid', msg);
        return { ok: false, message: msg };
      }
      setHint(el, 'valid', '✓ Valid license / ID');
      return { ok: true, message: '' };
    }

    if (key.includes('emergency')) {
      const digits = val.replace(/\D+/g, '');
      if (digits.length < 10 && val.length < 6) {
        const msg = 'Include emergency contact name and 10-digit phone.';
        setHint(el, 'invalid', msg);
        return { ok: false, message: msg };
      }
      setHint(el, 'valid', '✓ Emergency contact valid');
      return { ok: true, message: '' };
    }

    if (el.type === 'number') {
      const num = parseFloat(val);
      const minAttr = el.hasAttribute('min') ? parseFloat(el.getAttribute('min')) : null;
      if (isNaN(num) || (minAttr !== null && !isNaN(minAttr) && num < minAttr)) {
        const msg = minAttr !== null ? `Enter a number >= ${minAttr}.` : 'Enter a valid number.';
        setHint(el, 'invalid', msg);
        return { ok: false, message: msg };
      }
      setHint(el, 'valid', '✓ Valid value');
      return { ok: true, message: '' };
    }

    if (el.tagName === 'SELECT') {
      setHint(el, 'valid', '');
      return { ok: true, message: '' };
    }

    if (required && val.length < 2) {
      const msg = 'Please enter at least 2 characters.';
      setHint(el, 'invalid', msg);
      return { ok: false, message: msg };
    }

    setHint(el, 'valid', '');
    return { ok: true, message: '' };
  }

  function bindElement(el) {
    if (!el || el.dataset.mmBound === '1' || shouldSkip(el)) return;
    el.dataset.mmBound = '1';

    if (isPhoneField(el)) {
      el.setAttribute('maxlength', '16');
      el.setAttribute('inputmode', 'numeric');
      el.setAttribute('pattern', '[0-9]{10}');
      el.addEventListener('input', () => {
        sanitizePhoneInput(el);
        validateField(el, { force: false });
      });
    } else {
      el.addEventListener('input', () => validateField(el, { force: false }));
    }
    el.addEventListener('change', () => validateField(el, { force: true }));
    el.addEventListener('blur', () => validateField(el, { force: true }));
  }

  function validateForm(containerOrSelector) {
    const root = typeof containerOrSelector === 'string'
      ? document.querySelector(containerOrSelector)
      : containerOrSelector;
    if (!root) return { ok: true, message: '' };

    const fields = root.querySelectorAll('input, textarea, select');
    let firstBad = null;
    let firstMsg = '';
    fields.forEach(el => {
      if (el.offsetParent === null && el.closest('.hidden')) return;
      const res = validateField(el, { force: true });
      if (!res.ok && !firstBad) {
        firstBad = el;
        firstMsg = res.message;
      }
    });
    if (firstBad) {
      try { firstBad.focus(); } catch {}
      return { ok: false, message: firstMsg || 'Please check highlighted fields.' };
    }
    return { ok: true, message: '' };
  }

  function bindAll(root = document) {
    injectStyles();
    root.querySelectorAll('input, textarea, select').forEach(bindElement);
    root.querySelectorAll('form').forEach(form => {
      if (form.dataset.mmFormBound === '1') return;
      form.dataset.mmFormBound = '1';
      form.addEventListener('submit', e => {
        const res = validateForm(form);
        if (!res.ok) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      }, true);
    });
  }

  window.MMValidation = {
    normalizePhone10,
    isValidPhone10: raw => Boolean(normalizePhone10(raw)),
    isValidEmail,
    validateField,
    validateForm,
    bindAll,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => bindAll(document));
  } else {
    bindAll(document);
  }
})();
