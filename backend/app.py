import os
import re
import sys
import json
import uuid
import time
import hmac
import hashlib
import secrets
import smtplib
import base64
import sqlite3
import datetime
import math
import threading
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote_plus
from flask import Flask, Response, request, jsonify, send_from_directory, g
from flask_cors import CORS
import requests

try:
    from backend.db_compat import (
        open_db_connection,
        is_postgres_enabled,
        PG_INTEGRITY_ERRORS,
    )
except ImportError:
    from db_compat import (
        open_db_connection,
        is_postgres_enabled,
        PG_INTEGRITY_ERRORS,
    )

def _load_local_env():
    """Load key=value pairs from .env in project root or backend/ if not already set."""
    backend_dir = os.path.dirname(os.path.abspath(__file__))
    root_dir = os.path.dirname(backend_dir)
    for env_path in (os.path.join(root_dir, ".env"), os.path.join(backend_dir, ".env")):
        if not os.path.isfile(env_path):
            continue
        try:
            with open(env_path, "r", encoding="utf-8") as fh:
                for line in fh:
                    line = line.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    key, val = line.split("=", 1)
                    key = key.strip()
                    val = val.strip().strip('"').strip("'")
                    if key and key not in os.environ:
                        os.environ[key] = val
        except Exception as e:
            print(f"[ENV] Could not read {env_path}: {e}")


_load_local_env()

# --- OTP Generation & Delivery Helpers ---
OTP_TTL_SECONDS = 5 * 60
OTP_RESEND_COOLDOWN_SECONDS = 15
OTP_MAX_ATTEMPTS = 5
OTP_SECRET = os.getenv("OTP_SECRET") or os.getenv("SECRET_KEY") or "maxmarket-local-otp-secret"

# Free Email OTP via Gmail SMTP (or any SMTP server)
SMTP_HOST = os.getenv("SMTP_HOST", "smtp.gmail.com")
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER")
SMTP_PASS = os.getenv("SMTP_PASS")
FROM_EMAIL = os.getenv("FROM_EMAIL") or os.getenv("FROM_MAIL") or SMTP_USER or "no-reply@maxmarket.com"
OTP_CONSOLE_FALLBACK = os.getenv("OTP_CONSOLE_FALLBACK", "").strip().lower() in ("1", "true", "yes")
SITE_BASE_URL = (os.getenv("SITE_BASE_URL") or "https://maxmarketfrontend.vercel.app").strip().rstrip("/")

WHATSAPP_SENDER_NAME = os.getenv("WHATSAPP_SENDER_NAME", "Max Market")
WHATSAPP_SENDER_PHONE = os.getenv("WHATSAPP_SENDER_PHONE", "+917892675046")
WHATSAPP_BRAND_NAME = os.getenv("WHATSAPP_BRAND_NAME", "MAXMARKET").strip() or "MAXMARKET"
WHATSAPP_SERVICE_URL = os.getenv("WHATSAPP_SERVICE_URL", "http://127.0.0.1:3001").strip().rstrip("/")
WHATSAPP_ORDER_NOTIFICATIONS_ENABLED = os.getenv("WHATSAPP_ORDER_NOTIFICATIONS_ENABLED", "true").strip().lower() in ("1", "true", "yes")

# Official Meta WhatsApp Cloud API (recommended for sending from +917892675046 as "Max Market")
META_WA_PHONE_NUMBER_ID = os.getenv("META_WA_PHONE_NUMBER_ID")
META_WA_ACCESS_TOKEN = os.getenv("META_WA_ACCESS_TOKEN")
META_WA_TEMPLATE_NAME = os.getenv("META_WA_TEMPLATE_NAME")
META_WA_TEMPLATE_LANG = os.getenv("META_WA_TEMPLATE_LANG", "en_US")
META_WA_API_VERSION = os.getenv("META_WA_API_VERSION", "v21.0")

# Twilio SMS / WhatsApp Business Sender (alternative provider)
TWILIO_SID = os.getenv("TWILIO_SID") or os.getenv("TWILIO_ACCOUNT_SID")
TWILIO_TOKEN = os.getenv("TWILIO_TOKEN") or os.getenv("TWILIO_AUTH_TOKEN")
TWILIO_SMS_FROM = os.getenv("TWILIO_SMS_FROM") or os.getenv("TWILIO_PHONE_FROM")
TWILIO_WHATSAPP_FROM = os.getenv("TWILIO_WHATSAPP_FROM")

# Fast2SMS (Indian SMS OTP gateway)
FAST2SMS_API_KEY = os.getenv("FAST2SMS_API_KEY")
FAST2SMS_ROUTE = os.getenv("FAST2SMS_ROUTE", "q")


def _extract_phone_10(raw_phone):
    """Return exact 10-digit Indian mobile string after stripping optional +91/91 or leading 0, else None."""
    if not raw_phone:
        return None
    digits = "".join(ch for ch in str(raw_phone) if ch.isdigit())
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    return digits if len(digits) == 10 else None


def _normalize_phone(raw_phone):
    """Normalize a phone string into E.164 format (defaulting 10-digit numbers to +91)."""
    if not raw_phone:
        return None
    cleaned = "".join(ch for ch in str(raw_phone).strip() if ch.isdigit() or ch == "+")
    if not cleaned:
        return None
    if cleaned.startswith("+"):
        digits = cleaned[1:]
        if not digits.isdigit() or not (10 <= len(digits) <= 15):
            return None
        return "+" + digits
    if not cleaned.isdigit():
        return None
    if len(cleaned) == 10:
        return "+91" + cleaned
    if 11 <= len(cleaned) <= 15:
        return "+" + cleaned
    return None


def _generate_otp():
    """Generate a cryptographically random 6-digit OTP code."""
    return f"{secrets.randbelow(1000000):06d}"


def _create_otp_token(email, phone, ttl_seconds=600):
    """Issue a short-lived HMAC-signed token proving OTP verification for (email, phone)."""
    payload = {
        "email": (email or "").strip().lower(),
        "phone": phone,
        "exp": int(time.time()) + ttl_seconds,
    }
    encoded = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode()
    sig = hmac.new(OTP_SECRET.encode(), encoded.encode(), hashlib.sha256).hexdigest()
    return f"{encoded}.{sig}"


def _verify_otp_token(token, email, phone):
    """Validate an HMAC-signed OTP verification token against expected email and phone."""
    if not token or "." not in token:
        return False
    try:
        encoded, sig = token.split(".", 1)
        expected_sig = hmac.new(OTP_SECRET.encode(), encoded.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected_sig):
            return False
        payload = json.loads(base64.urlsafe_b64decode(encoded.encode()).decode())
        if int(time.time()) > int(payload.get("exp", 0)):
            return False
        return (
            payload.get("email") == (email or "").strip().lower()
            and payload.get("phone") == phone
        )
    except Exception:
        return False


def _send_smtp_email(to_email, subject, body_text):
    """Send a UTF-8 plain-text email via configured SMTP; returns (sent_bool, error_or_none)."""
    if not SMTP_USER or not SMTP_PASS or not to_email:
        return False, "SMTP credentials or recipient missing"
    from email.mime.text import MIMEText
    msg = MIMEText(body_text, "plain", "utf-8")
    msg["Subject"] = subject
    msg["From"] = f"{WHATSAPP_SENDER_NAME} <{FROM_EMAIL}>"
    msg["To"] = to_email
    try:
        if SMTP_PORT == 465:
            with smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, timeout=6) as server:
                server.login(SMTP_USER, SMTP_PASS)
                server.sendmail(FROM_EMAIL, [to_email], msg.as_string())
        else:
            with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=6) as server:
                server.starttls()
                server.login(SMTP_USER, SMTP_PASS)
                server.sendmail(FROM_EMAIL, [to_email], msg.as_string())
        return True, None
    except Exception as e:
        return False, str(e)


def _dispatch_emails_parallel(tasks):
    """Send multiple (to_email, subject, body) tasks concurrently within the request lifecycle."""
    deliverable = [
        (to_addr.strip(), subj, body)
        for to_addr, subj, body in (tasks or [])
        if _is_deliverable_email(to_addr)
    ]
    if not deliverable:
        return []
    if len(deliverable) == 1 or app.config.get("TESTING"):
        results = []
        for to_addr, subj, body in deliverable:
            ok, err = _send_smtp_email(to_addr, subj, body)
            results.append((to_addr, ok, err))
        return results

    results = []
    with ThreadPoolExecutor(max_workers=min(5, len(deliverable))) as pool:
        futs = [(to_addr, pool.submit(_send_smtp_email, to_addr, subj, body)) for to_addr, subj, body in deliverable]
        for to_addr, fut in futs:
            try:
                ok, err = fut.result(timeout=8)
                results.append((to_addr, ok, err))
            except Exception as exc:
                results.append((to_addr, False, str(exc)))
    return results


def _send_email_otp(to_email, to_phone, code):
    """Send 6-digit OTP via Gmail/SMTP when SMTP_USER and SMTP_PASS are configured."""
    if not SMTP_USER or not SMTP_PASS:
        return None
    body = (
        f"Hello,\n\n"
        f"Your {WHATSAPP_SENDER_NAME} verification OTP for phone {to_phone} is: {code}\n\n"
        f"This code expires in 5 minutes. Do not share it with anyone.\n\n"
        f"— {WHATSAPP_SENDER_NAME}"
    )
    ok, err = _send_smtp_email(to_email, f"{WHATSAPP_SENDER_NAME} — Your Verification OTP ({code})", body)
    if ok:
        print(f"[EMAIL OTP] Sent OTP to {to_email} (for phone {to_phone})", flush=True)
        return "email_smtp", True, None
    print(f"[EMAIL OTP] Failed to send to {to_email}: {err}", flush=True)
    return "email_smtp", False, f"Email OTP delivery failed: {err}"


def _is_deliverable_email(email_addr):
    clean = (email_addr or "").strip().lower()
    if not clean or "@" not in clean:
        return False
    if clean.endswith((".local", "@example.com")) and not app.config.get("TESTING"):
        return False
    return True


def _send_order_confirmation_email(
    to_email,
    order_id,
    customer_name,
    customer_phone,
    delivery_address,
    delivery_area,
    delivery_city,
    items,
    total_amount,
    subtotal_amount=None,
    discount_amount=0.0,
    coupon_code=None,
):
    """Send an itemized Order Acknowledgement & Receipt email for a Cash on Delivery order."""
    if not _is_deliverable_email(to_email):
        return False
    lines = []
    for item in items:
        qty = item.get("quantity", 1)
        unit = item.get("unit", "piece")
        sub = float(item.get("subtotal", float(item.get("price", 0)) * int(qty)))
        shop = item.get("vendor_name") or "Local Shop"
        lines.append(f"  • {item.get('name')} ({shop}) × {qty} ({unit}) — ₹{sub:.2f}")
    items_block = "\n".join(lines) if lines else "  • Marketplace items"
    address_parts = [p for p in [delivery_address, delivery_area, delivery_city] if p]
    full_addr = ", ".join(address_parts)
    sub_line = f"Subtotal: ₹{float(subtotal_amount):.2f}\n" if subtotal_amount is not None else ""
    disc_line = (
        f"Promo Discount ({coupon_code or 'PROMO'}): -₹{float(discount_amount):.2f}\n"
        if float(discount_amount or 0) > 0
        else ""
    )
    body = (
        f"Hi {customer_name},\n\n"
        f"Thank you for shopping on {WHATSAPP_SENDER_NAME}! We have received and acknowledged your Cash on Delivery (COD) order.\n\n"
        f"Order ID: {order_id}\n"
        f"Order Status: Pending (Sent to Shop)\n"
        f"Payment Method: Cash on Delivery (COD)\n"
        f"{sub_line}{disc_line}"
        f"Total Payable on Delivery: ₹{float(total_amount):.2f}\n\n"
        f"Items Ordered:\n{items_block}\n\n"
        f"Delivery Address:\n  {full_addr}\n"
        f"Contact Phone: {customer_phone}\n"
        f"Estimated Arrival (Moodbidri & Mangaluru): 35–50 mins\n\n"
        f"Please keep ₹{float(total_amount):.2f} cash ready upon doorstep arrival.\n"
        f"You will continue to receive email updates as your shop confirms and dispatches your delivery.\n\n"
        f"Thank you for supporting local shops with {WHATSAPP_SENDER_NAME}!"
    )
    ok, err = _send_smtp_email(to_email, f"{WHATSAPP_SENDER_NAME} — Order Acknowledgement ({order_id})", body)
    if ok:
        print(f"[ORDER EMAIL] Acknowledgement sent to {to_email} for {order_id}", flush=True)
    else:
        print(f"[ORDER EMAIL] Not sent to {to_email} for {order_id}: {err}", flush=True)
    return ok


def _send_order_status_email(order_row, new_status, extra_note=None):
    """Notify customer by email when an order is Confirmed, Packed, Out for Delivery, Delivered, or Cancelled."""
    if not order_row:
        return False
    to_email = (order_row["customer_email"] if "customer_email" in order_row.keys() else "") or ""
    if not _is_deliverable_email(to_email):
        return False
    oid = order_row["id"]
    cust_name = order_row["customer_name"] or "Customer"
    total_amt = float(order_row["total_amount"] or 0)
    note_line = f"\nNote: {extra_note}\n" if extra_note else "\n"
    if new_status == "Delivered":
        status_detail = f"Your COD order ({oid}) has been DELIVERED! Cash collected: ₹{total_amt:.2f}. Thank you for shopping local."
    elif new_status == "Cancelled":
        status_detail = f"Your order ({oid}) has been CANCELLED. Item stock has been released back to the shop."
    elif new_status == "Assigned":
        status_detail = f"A local Moodbidri Delivery Partner has accepted order {oid} and is heading to pick it up."
    elif new_status == "Out for Delivery":
        status_detail = f"Your order ({oid}) is OUT FOR DELIVERY! Please keep ₹{total_amt:.2f} cash ready."
    else:
        status_detail = f"Your order ({oid}) status has been updated to: {new_status}."

    body = (
        f"Hi {cust_name},\n\n"
        f"{status_detail}"
        f"{note_line}\n"
        f"Order ID: {oid}\n"
        f"Payment Method: Cash on Delivery (COD)\n"
        f"Total Payable: ₹{total_amt:.2f}\n\n"
        f"— {WHATSAPP_SENDER_NAME}"
    )
    ok, err = _send_smtp_email(to_email, f"{WHATSAPP_SENDER_NAME} — Order {oid}: {new_status}", body)
    if ok:
        print(f"[ORDER STATUS EMAIL] Sent '{new_status}' update to {to_email} for {oid}", flush=True)
    else:
        print(f"[ORDER STATUS EMAIL] Not sent for {oid}: {err}", flush=True)
    return ok


def _send_admin_alert_email(subject, body_text):
    """Send timely alert email to marketplace Admin when SMTP & Admin email are valid."""
    if not _is_deliverable_email(ADMIN_EMAIL):
        return False
    ok, err = _send_smtp_email(ADMIN_EMAIL, f"{WHATSAPP_SENDER_NAME} — {subject}", body_text)
    if not ok:
        print(f"[ADMIN EMAIL] Not sent ({subject}): {err}", flush=True)
    return ok


def _send_vendor_order_emails(
    db,
    order_id,
    customer_name,
    customer_phone,
    delivery_area,
    delivery_city,
    items,
    total_amount,
    delivery_address=None,
    notes=None,
):
    """Send itemized new order email alerts to each involved shop vendor and Admin."""
    vendor_groups = {}
    for item in items:
        vid = item.get("vendor_id")
        if vid:
            vendor_groups.setdefault(vid, []).append(item)

    email_tasks = []
    shop_names = []
    addr_line = ", ".join(p for p in [delivery_address, delivery_area, delivery_city] if p) or "Moodbidri"
    for vid, v_items in vendor_groups.items():
        v_row = db.execute("SELECT name, email FROM vendors WHERE id = ?", (vid,)).fetchone()
        if not v_row:
            continue
        shop_names.append(v_row["name"])
        if not _is_deliverable_email(v_row["email"]):
            continue
        shop_sub = sum(float(i.get("subtotal", float(i.get("price", 0)) * int(i.get("quantity", 1) or 1))) for i in v_items)
        lines = "\n".join(
            f"  • {i.get('name')} × {i.get('quantity', 1)} ({i.get('unit', 'piece')}) — ₹{float(i.get('subtotal', 0)):.2f}"
            for i in v_items
        )
        note_block = f"Customer Note: {notes}\n" if notes else ""
        body = (
            f"Hi {v_row['name']},\n\n"
            f"You have received a new Cash on Delivery (COD) order on {WHATSAPP_SENDER_NAME}!\n\n"
            f"Order ID: {order_id}\n"
            f"Customer: {customer_name} ({customer_phone})\n"
            f"Delivery Address: {addr_line}\n"
            f"{note_block}\n"
            f"Your Shop Items:\n{lines}\n\n"
            f"Your Shop Subtotal: ₹{shop_sub:.2f} (Order Total: ₹{float(total_amount):.2f} COD)\n\n"
            f"Open your Vendor Portal ({SITE_BASE_URL}/admin.html) to confirm and pack the order promptly so Moodbidri riders can pick it up.\n\n"
            f"— {WHATSAPP_SENDER_NAME}"
        )
        email_tasks.append((v_row["email"], f"{WHATSAPP_SENDER_NAME} — New COD Order Received ({order_id})", body))

    if _is_deliverable_email(ADMIN_EMAIL):
        shops_str = ", ".join(shop_names) if shop_names else "Marketplace Shops"
        all_lines = "\n".join(
            f"  • {i.get('name')} ({i.get('vendor_name') or 'Shop'}) × {i.get('quantity', 1)} — ₹{float(i.get('subtotal', 0)):.2f}"
            for i in items
        )
        admin_body = (
            f"New Cash on Delivery (COD) order placed on {WHATSAPP_SENDER_NAME}.\n\n"
            f"Order ID: {order_id}\n"
            f"Customer: {customer_name} ({customer_phone})\n"
            f"Shops: {shops_str}\n"
            f"Delivery Address: {addr_line}\n"
            f"COD Total: ₹{float(total_amount):.2f}\n\n"
            f"Items:\n{all_lines}\n\n"
            f"Manage Order: {SITE_BASE_URL}/admin.html#orders"
        )
        email_tasks.append((ADMIN_EMAIL, f"{WHATSAPP_SENDER_NAME} — New COD Order Alert ({order_id})", admin_body))

    if email_tasks:
        _dispatch_emails_parallel(email_tasks)


def _send_vendor_order_status_emails(db, order_row, new_status, detail_line, also_notify_admin=False):
    """Email involved shop vendors (and optionally Admin) about order status, assignment, or cancellation updates."""
    if not order_row:
        return
    vendors = _get_order_vendor_rows(
        db,
        order_row["items_json"],
        order_row["vendor_id"] if "vendor_id" in order_row.keys() else None,
    )
    oid = order_row["id"]
    cust_name = order_row["customer_name"] or "Customer"
    cust_phone = order_row["customer_phone"] or ""
    total_amt = float(order_row["total_amount"] or 0)

    tasks = []
    for v in vendors:
        v_email = v.get("email")
        if not _is_deliverable_email(v_email):
            continue
        body = (
            f"Hi {v.get('name') or 'Partner'},\n\n"
            f"Order Update for {oid}: {new_status}\n"
            f"{detail_line}\n\n"
            f"Customer: {cust_name} ({cust_phone})\n"
            f"COD Order Total: ₹{total_amt:.2f}\n\n"
            f"View details in your Vendor Portal: {SITE_BASE_URL}/admin.html#orders\n\n"
            f"— {WHATSAPP_SENDER_NAME}"
        )
        tasks.append((v_email, f"{WHATSAPP_SENDER_NAME} — Order {oid} Update: {new_status}", body))

    if also_notify_admin and _is_deliverable_email(ADMIN_EMAIL):
        admin_body = (
            f"Order Update Alert ({oid})\n"
            f"Status: {new_status}\n"
            f"{detail_line}\n"
            f"Customer: {cust_name} ({cust_phone})\n"
            f"COD Total: ₹{total_amt:.2f}\n\n"
            f"Open Admin Portal: {SITE_BASE_URL}/admin.html#orders"
        )
        tasks.append((ADMIN_EMAIL, f"{WHATSAPP_SENDER_NAME} — Order {oid}: {new_status}", admin_body))

    if tasks:
        _dispatch_emails_parallel(tasks)


def _send_rider_job_emails(db, order_row, trigger_status):
    """Email approved Delivery Partners when a COD order is ready to claim in the Rider Portal."""
    if not order_row:
        return
    riders = db.execute("SELECT id, full_name, email FROM users WHERE role = 'delivery_partner'").fetchall()
    if not riders:
        return
    oid = order_row["id"]
    area = order_row["delivery_area"] or order_row["delivery_city"] or "Moodbidri"
    addr = order_row["delivery_address"] or ""
    total_amt = float(order_row["total_amount"] or 0)
    vendors = _get_order_vendor_rows(
        db,
        order_row["items_json"],
        order_row["vendor_id"] if "vendor_id" in order_row.keys() else None,
    )
    pickup_shops = ", ".join(v["name"] for v in vendors if v.get("name")) or "Local MAXMARKET Shop"

    tasks = []
    for r in riders:
        r_email = (r["email"] or "").strip()
        if not _is_deliverable_email(r_email):
            continue
        r_name = r["full_name"] or "Delivery Partner"
        body = (
            f"Hi {r_name},\n\n"
            f"A Cash on Delivery (COD) job is ready for pickup!\n\n"
            f"Order ID: {oid} (Status: {trigger_status})\n"
            f"Pickup From: {pickup_shops}\n"
            f"Drop Location: {addr}, {area}\n"
            f"Customer: {order_row['customer_name']} ({order_row['customer_phone']})\n"
            f"Cash to Collect: ₹{total_amt:.2f} (COD)\n\n"
            f"Open Rider Portal ({SITE_BASE_URL}/delivery.html) to accept first and claim this delivery!\n\n"
            f"— {WHATSAPP_SENDER_NAME}"
        )
        tasks.append((r_email, f"{WHATSAPP_SENDER_NAME} — New COD Delivery Available ({oid})", body))

    if tasks:
        _dispatch_emails_parallel(tasks)


def _send_rider_assigned_email(rider_email, rider_name, order_row):
    """Send job pickup & drop sheet email to the delivery partner who claimed an order."""
    if not order_row or not _is_deliverable_email(rider_email):
        return False
    oid = order_row["id"]
    area = order_row["delivery_area"] or order_row["delivery_city"] or "Moodbidri"
    total_amt = float(order_row["total_amount"] or 0)
    body = (
        f"Hi {rider_name},\n\n"
        f"You have claimed delivery job {oid}!\n\n"
        f"Customer: {order_row['customer_name']} ({order_row['customer_phone']})\n"
        f"Delivery Address: {order_row['delivery_address']}, {area}\n"
        f"Cash to Collect on Arrival: ₹{total_amt:.2f} (COD)\n\n"
        f"Update your delivery progress ('Out for Delivery' / 'Delivered') at:\n"
        f"{SITE_BASE_URL}/delivery.html\n\n"
        f"— {WHATSAPP_SENDER_NAME}"
    )
    ok, _ = _send_smtp_email(rider_email, f"{WHATSAPP_SENDER_NAME} — Delivery Job Claimed ({oid})", body)
    return ok


def _send_vendor_request_emails(req_data, event="submitted", note=None):
    """Send email alerts to Admin and Vendor applicant on shop request submission, approval, or rejection."""
    shop_name = req_data.get("shop_name") or req_data.get("shopName") or "Local Shop"
    owner_name = req_data.get("owner_name") or req_data.get("ownerName") or "Seller"
    applicant_email = (req_data.get("email") or "").strip()
    phone = req_data.get("phone") or ""
    city = req_data.get("city") or "Moodbidri, Mangaluru"
    address = req_data.get("address") or ""
    desc = req_data.get("description") or ""
    req_id = req_data.get("id") or req_data.get("request_id") or ""

    tasks = []
    if event == "submitted":
        if _is_deliverable_email(ADMIN_EMAIL):
            admin_body = (
                f"A new shop enablement request has been submitted on {WHATSAPP_SENDER_NAME}.\n\n"
                f"Request ID: {req_id}\n"
                f"Shop Name: {shop_name}\n"
                f"Owner Name: {owner_name}\n"
                f"Email: {applicant_email}\n"
                f"Phone: {phone}\n"
                f"Address: {address}, {city}\n"
                f"Products / Description:\n  {desc}\n\n"
                f"Review & Approve in Admin Portal:\n"
                f"{SITE_BASE_URL}/admin.html#vendor-requests"
            )
            tasks.append((ADMIN_EMAIL, f"{WHATSAPP_SENDER_NAME} — New Shop Request: {shop_name}", admin_body))
        if _is_deliverable_email(applicant_email):
            ack_body = (
                f"Hi {owner_name},\n\n"
                f"We have received your request to enable '{shop_name}' on {WHATSAPP_SENDER_NAME}!\n\n"
                f"Request ID: {req_id}\n"
                f"Status: Pending Administrator Review\n\n"
                f"Our team will review your shop details ({address}, {city}) and send you an email as soon as your Vendor Store is approved.\n\n"
                f"— {WHATSAPP_SENDER_NAME}"
            )
            tasks.append((applicant_email, f"{WHATSAPP_SENDER_NAME} — Shop Request Received ({shop_name})", ack_body))
    elif event == "approved" and _is_deliverable_email(applicant_email):
        app_body = (
            f"Hi {owner_name},\n\n"
            f"Congratulations! Your shop '{shop_name}' has been APPROVED by the {WHATSAPP_SENDER_NAME} Administrator!\n\n"
            f"Your Store Portal is now unlocked at:\n"
            f"{SITE_BASE_URL}/admin.html\n\n"
            f"Sign in using your registered email ({applicant_email}) to add products, set stock quantities, and manage Cash on Delivery orders.\n\n"
            f"— {WHATSAPP_SENDER_NAME}"
        )
        tasks.append((applicant_email, f"{WHATSAPP_SENDER_NAME} — Shop Approved: {shop_name}!", app_body))
    elif event == "rejected" and _is_deliverable_email(applicant_email):
        rej_body = (
            f"Hi {owner_name},\n\n"
            f"Your shop enablement request for '{shop_name}' was reviewed and not approved at this time.\n"
            f"Note from Admin: {note or 'Does not meet current marketplace guidelines.'}\n\n"
            f"You may update your shop details and re-apply from the {WHATSAPP_SENDER_NAME} storefront.\n\n"
            f"— {WHATSAPP_SENDER_NAME}"
        )
        tasks.append((applicant_email, f"{WHATSAPP_SENDER_NAME} — Shop Request Update ({shop_name})", rej_body))

    if tasks:
        _dispatch_emails_parallel(tasks)


def _send_rider_request_emails(req_data, event="submitted", note=None):
    """Send email alerts to Admin and Rider applicant on submission or rejection."""
    full_name = req_data.get("full_name") or "Applicant"
    applicant_email = (req_data.get("email") or "").strip()
    phone = req_data.get("phone") or ""
    v_type = req_data.get("vehicle_type") or ""
    v_num = req_data.get("vehicle_number") or ""
    lic = req_data.get("license_number") or ""
    area = req_data.get("area") or "Moodbidri"
    city = req_data.get("city") or "Moodbidri, Mangaluru"
    req_id = req_data.get("id") or ""

    tasks = []
    if event == "submitted":
        if _is_deliverable_email(ADMIN_EMAIL):
            admin_body = (
                f"A new Delivery Partner access request was submitted on {WHATSAPP_SENDER_NAME}.\n\n"
                f"Request ID: {req_id}\n"
                f"Name: {full_name}\n"
                f"Email (Login ID): {applicant_email}\n"
                f"Phone: {phone}\n"
                f"Vehicle: {v_type} ({v_num})\n"
                f"License No.: {lic}\n"
                f"Service Area: {area}, {city}\n\n"
                f"Review & Grant Access in Admin Portal:\n"
                f"{SITE_BASE_URL}/admin.html#rider-requests"
            )
            tasks.append((ADMIN_EMAIL, f"{WHATSAPP_SENDER_NAME} — New Rider Request: {full_name}", admin_body))
        if _is_deliverable_email(applicant_email):
            ack_body = (
                f"Hi {full_name},\n\n"
                f"We received your Delivery Partner application ({req_id}) for {area}, {city}.\n"
                f"Once the Administrator verifies your vehicle ({v_num}) and license details, you will receive an approval email to access the Rider Portal.\n\n"
                f"— {WHATSAPP_SENDER_NAME}"
            )
            tasks.append((applicant_email, f"{WHATSAPP_SENDER_NAME} — Rider Application Received", ack_body))
    elif event == "rejected" and _is_deliverable_email(applicant_email):
        rej_body = (
            f"Hi {full_name},\n\n"
            f"Your Delivery Partner application was reviewed and could not be approved yet.\n"
            f"Note from Admin: {note or 'Please verify your vehicle/license details and contact support.'}\n\n"
            f"— {WHATSAPP_SENDER_NAME}"
        )
        tasks.append((applicant_email, f"{WHATSAPP_SENDER_NAME} — Rider Application Update", rej_body))

    if tasks:
        _dispatch_emails_parallel(tasks)


def _resolve_customer_whatsapp_phone(db, order_row):
    """Prefer the customer's registered users.phone; fall back to orders.customer_phone."""
    registered_phone = None
    cust_id = order_row["customer_id"] if "customer_id" in order_row.keys() else None
    cust_email = (order_row["customer_email"] if "customer_email" in order_row.keys() else "") or ""
    if cust_id:
        u = db.execute("SELECT phone FROM users WHERE id = ?", (cust_id,)).fetchone()
        if u and u["phone"]:
            registered_phone = u["phone"]
    if not registered_phone and cust_email.strip():
        u = db.execute("SELECT phone FROM users WHERE lower(email) = lower(?)", (cust_email.strip(),)).fetchone()
        if u and u["phone"]:
            registered_phone = u["phone"]
    return _normalize_phone(registered_phone or order_row["customer_phone"])


def _format_order_whatsapp_status(event_type, order_dict):
    ev = (event_type or order_dict.get("order_status") or "placed").strip().lower()
    is_upi = order_dict.get("payment_method") == "Online Payment (UPI)"
    if ev == "placed":
        if is_upi:
            return "Order Placed — Awaiting UPI Payment Verification"
        return "Confirmed (Cash on Delivery)"
    mapping = {
        "confirmed": "Order Confirmed",
        "packed": "Order is Being Prepared / Packed",
        "ready for pickup": "Order is Ready for Delivery",
        "assigned": "Order is Ready for Delivery (Delivery Partner Assigned)",
        "out for delivery": "Order is Out for Delivery",
        "in transit": "Order is Out for Delivery",
        "delivered": "Order Completed & Delivered",
        "cancelled": "Order Cancelled",
        "payment_rejected": "UPI Payment Proof Rejected — Action Required",
    }
    return mapping.get(ev, order_dict.get("order_status") or "Order Updated")


def _build_order_whatsapp_message(order_dict, event_type="placed", extra_note=None):
    """Build a branded MAXMARKET WhatsApp order confirmation/status message."""
    try:
        items = order_dict.get("items") or json.loads(order_dict.get("items_json") or "[]")
    except Exception:
        items = []

    vendor_names = []
    product_lines = []
    for item in items:
        v_name = (item.get("vendor_name") or "").strip()
        if v_name and v_name not in vendor_names:
            vendor_names.append(v_name)
        qty = int(item.get("quantity") or 1)
        sub = float(item.get("subtotal", float(item.get("price") or 0) * qty))
        product_lines.append(f"  • {item.get('name', 'Item')} × {qty} — ₹{sub:.2f}")

    vendor_label = ", ".join(vendor_names) if vendor_names else "MAXMARKET Partner Shop"
    items_block = "\n".join(product_lines) if product_lines else "  • Marketplace items"
    status_label = _format_order_whatsapp_status(event_type, order_dict)
    total_amount = float(order_dict.get("total_amount") or 0.0)
    payment_method = order_dict.get("payment_method") or "Cash on Delivery (COD)"
    payment_status = order_dict.get("payment_status") or "Pending"

    parts = [
        f"*{WHATSAPP_BRAND_NAME}* — Official Order Notification",
        f"Hello *{order_dict.get('customer_name') or 'Customer'}*,",
        "",
        f"*Order Status:* {status_label}",
        f"*Order ID:* {order_dict.get('id')}",
        f"*Shop / Vendor:* {vendor_label}",
        "",
        "*Ordered Products:*",
        items_block,
        "",
        f"*Total Amount:* ₹{total_amount:.2f}",
        f"*Payment Method:* {payment_method}",
        f"*Payment Status:* {payment_status}",
    ]
    if extra_note:
        parts.extend(["", extra_note])
    parts.extend(["", f"Thank you for shopping local with *{WHATSAPP_BRAND_NAME}*!"])
    return "\n".join(parts)


def _post_whatsapp_service_message(phone, message, order_id=None, event_type=None):
    """Send a message through the separate whatsapp-web.js Node service."""
    if not WHATSAPP_SERVICE_URL or not phone or not message:
        return False, "WhatsApp service URL or phone missing"
    try:
        res = requests.post(
            f"{WHATSAPP_SERVICE_URL}/send-message",
            json={
                "phone": phone,
                "message": message,
                "orderId": order_id,
                "eventType": event_type,
            },
            timeout=5,
        )
        if 200 <= res.status_code < 300:
            print(f"[WHATSAPP-WEB] Sent {event_type or 'update'} for {order_id} to {phone}", flush=True)
            return True, None
        err = res.json().get("error", res.text) if res.headers.get("content-type", "").startswith("application/json") else res.text
        print(f"[WHATSAPP-WEB] Skipped/failed ({res.status_code}) for {order_id}: {err}", flush=True)
        return False, err
    except Exception as e:
        print(f"[WHATSAPP-WEB] Service unreachable for {order_id}: {e}", flush=True)
        return False, str(e)


def _dispatch_order_whatsapp_notification(db, order_id, event_type="placed", extra_note=None):
    """Format and send order WhatsApp notification without blocking checkout/order updates."""
    if not WHATSAPP_ORDER_NOTIFICATIONS_ENABLED:
        return False
    row = db.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
    if not row:
        return False
    phone = _resolve_customer_whatsapp_phone(db, row)
    if not phone:
        return False
    order_dict = dict(row)
    message = _build_order_whatsapp_message(order_dict, event_type=event_type, extra_note=extra_note)

    if app.config.get("TESTING"):
        if app.config.get("WHATSAPP_TEST_SYNC"):
            ok, _ = _post_whatsapp_service_message(phone, message, order_id=order_id, event_type=event_type)
            return ok
        return False

    t = threading.Thread(
        target=_post_whatsapp_service_message,
        args=(phone, message, order_id, event_type),
        daemon=True,
    )
    t.start()
    return True


def _send_whatsapp_otp(to_phone, code):
    """Send OTP via official WhatsApp Business API (Meta Cloud API or Twilio) from Max Market (+917892675046)."""
    message_text = (
        f"*{WHATSAPP_SENDER_NAME}*\n"
        f"Your verification OTP is *{code}*.\n"
        f"Valid for 5 minutes. Do not share this code with anyone."
    )

    if META_WA_PHONE_NUMBER_ID and META_WA_ACCESS_TOKEN:
        url = f"https://graph.facebook.com/{META_WA_API_VERSION}/{META_WA_PHONE_NUMBER_ID}/messages"
        headers = {
            "Authorization": f"Bearer {META_WA_ACCESS_TOKEN}",
            "Content-Type": "application/json",
        }
        to_digits = to_phone.lstrip("+")
        if META_WA_TEMPLATE_NAME:
            payload = {
                "messaging_product": "whatsapp",
                "to": to_digits,
                "type": "template",
                "template": {
                    "name": META_WA_TEMPLATE_NAME,
                    "language": {"code": META_WA_TEMPLATE_LANG},
                    "components": [
                        {
                            "type": "body",
                            "parameters": [{"type": "text", "text": code}],
                        }
                    ],
                },
            }
        else:
            payload = {
                "messaging_product": "whatsapp",
                "recipient_type": "individual",
                "to": to_digits,
                "type": "text",
                "text": {"preview_url": False, "body": message_text},
            }
        try:
            res = requests.post(url, headers=headers, json=payload, timeout=10)
            if 200 <= res.status_code < 300:
                print(f"[META WHATSAPP] Sent OTP from {WHATSAPP_SENDER_NAME} ({WHATSAPP_SENDER_PHONE}) to {to_phone}")
                return "meta_whatsapp", True, None
            err_detail = res.json().get("error", {}).get("message", res.text)
            print(f"[META WHATSAPP] Error {res.status_code}: {err_detail}")
            return "meta_whatsapp", False, f"WhatsApp delivery failed: {err_detail}"
        except Exception as e:
            print(f"[META WHATSAPP] Request failed: {e}")
            return "meta_whatsapp", False, f"WhatsApp delivery error: {e}"

    if TWILIO_SID and TWILIO_TOKEN and TWILIO_WHATSAPP_FROM:
        wa_from = TWILIO_WHATSAPP_FROM if TWILIO_WHATSAPP_FROM.startswith("whatsapp:") else f"whatsapp:{TWILIO_WHATSAPP_FROM}"
        try:
            res = requests.post(
                f"https://api.twilio.com/2010-04-01/Accounts/{TWILIO_SID}/Messages.json",
                auth=(TWILIO_SID, TWILIO_TOKEN),
                data={
                    "From": wa_from,
                    "To": f"whatsapp:{to_phone}",
                    "Body": message_text,
                },
                timeout=10,
            )
            if 200 <= res.status_code < 300:
                print(f"[TWILIO WHATSAPP] Sent OTP from {wa_from} to {to_phone}", flush=True)
                return "twilio_whatsapp", True, None
            err_detail = res.json().get("message", res.text)
            print(f"[TWILIO WHATSAPP] Error {res.status_code}: {err_detail}", flush=True)
            return "twilio_whatsapp", False, f"WhatsApp delivery failed: {err_detail}"
        except Exception as e:
            print(f"[TWILIO WHATSAPP] Request failed: {e}", flush=True)
            return "twilio_whatsapp", False, f"WhatsApp delivery error: {e}"

    return "unconfigured", False, (
        f"WhatsApp Business API is not configured for {WHATSAPP_SENDER_NAME} ({WHATSAPP_SENDER_PHONE})."
    )


def _send_sms_otp(to_phone, code):
    """Send 6-digit OTP via Twilio SMS or Fast2SMS when configured."""
    sms_text = f"{WHATSAPP_SENDER_NAME}: Your verification OTP is {code}. Valid for 5 minutes."

    if TWILIO_SID and TWILIO_TOKEN and TWILIO_SMS_FROM:
        try:
            res = requests.post(
                f"https://api.twilio.com/2010-04-01/Accounts/{TWILIO_SID}/Messages.json",
                auth=(TWILIO_SID, TWILIO_TOKEN),
                data={"From": TWILIO_SMS_FROM, "To": to_phone, "Body": sms_text},
                timeout=10,
            )
            if 200 <= res.status_code < 300:
                print(f"[TWILIO SMS] Sent OTP to {to_phone}", flush=True)
                return "twilio_sms", True, None
            err_detail = res.json().get("message", res.text)
            print(f"[TWILIO SMS] Error {res.status_code}: {err_detail}", flush=True)
            return "twilio_sms", False, f"SMS delivery failed: {err_detail}"
        except Exception as e:
            print(f"[TWILIO SMS] Request failed: {e}", flush=True)
            return "twilio_sms", False, f"SMS delivery error: {e}"

    if FAST2SMS_API_KEY and to_phone.startswith("+91") and len(to_phone) == 13:
        local_10 = to_phone[3:]
        payload = {"route": FAST2SMS_ROUTE, "numbers": local_10}
        if FAST2SMS_ROUTE == "otp":
            payload["variables_values"] = code
        else:
            payload["message"] = sms_text
        try:
            res = requests.post(
                "https://www.fast2sms.com/dev/bulkV2",
                headers={"authorization": FAST2SMS_API_KEY},
                data=payload,
                timeout=10,
            )
            body = res.json() if res.headers.get("content-type", "").startswith("application/json") else {}
            if 200 <= res.status_code < 300 and body.get("return") is not False:
                print(f"[FAST2SMS] Sent OTP to {to_phone}", flush=True)
                return "fast2sms", True, None
            err_detail = body.get("message") or res.text
            print(f"[FAST2SMS] Error {res.status_code}: {err_detail}", flush=True)
            return "fast2sms", False, f"SMS delivery failed: {err_detail}"
        except Exception as e:
            print(f"[FAST2SMS] Request failed: {e}", flush=True)
            return "fast2sms", False, f"SMS delivery error: {e}"

    return None


def _deliver_otp(to_email, to_phone, code):
    """Deliver OTP across all configured channels (Email, SMS, and/or WhatsApp)."""
    channels_sent = []
    errors = []

    email_res = _send_email_otp(to_email, to_phone, code)
    if email_res is not None:
        _, ok, err = email_res
        if ok:
            channels_sent.append("email")
        elif err:
            errors.append(err)

    sms_res = _send_sms_otp(to_phone, code)
    if sms_res is not None:
        _, ok, err = sms_res
        if ok:
            channels_sent.append("sms")
        elif err:
            errors.append(err)

    if (META_WA_PHONE_NUMBER_ID and META_WA_ACCESS_TOKEN) or (TWILIO_SID and TWILIO_TOKEN and TWILIO_WHATSAPP_FROM):
        _, ok, err = _send_whatsapp_otp(to_phone, code)
        if ok:
            channels_sent.append("whatsapp")
        elif err:
            errors.append(err)

    if channels_sent:
        return "+".join(channels_sent), True, None

    if OTP_CONSOLE_FALLBACK:
        print(f"[OTP SERVER LOG] Email: {to_email} | Phone: {to_phone} | Code: {code} (valid 5 min)", flush=True)
        return "server_console", True, None

    if errors:
        return "failed", False, " | ".join(errors)

    return "unconfigured", False, (
        "OTP delivery is not configured yet. Add SMTP_USER/SMTP_PASS for email, "
        "FAST2SMS_API_KEY or TWILIO_SID/TWILIO_TOKEN/TWILIO_SMS_FROM for SMS, or META_WA_* for WhatsApp."
    )

try:
    import jwt
    from jwt.algorithms import RSAAlgorithm
    JWT_AVAILABLE = True
except ImportError:
    JWT_AVAILABLE = False

import shutil

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_DIR = os.path.dirname(BASE_DIR)

if FRONTEND_DIR not in sys.path:
    sys.path.insert(0, FRONTEND_DIR)

try:
    from ai import ai_service
except ImportError:
    import ai_service

IS_VERCEL = bool(os.environ.get("VERCEL"))
if IS_VERCEL:
    DATABASE_PATH = "/tmp/maxmarket.db"
    UPLOAD_FOLDER = "/tmp/uploads"
    seed_db = os.path.join(BASE_DIR, "maxmarket.db")
    if not os.path.exists(DATABASE_PATH) and os.path.exists(seed_db):
        try:
            shutil.copy2(seed_db, DATABASE_PATH)
        except Exception as e:
            print("Vercel DB copy note:", e)
    seed_uploads = os.path.join(BASE_DIR, "uploads")
    if os.path.exists(seed_uploads):
        try:
            os.makedirs(UPLOAD_FOLDER, exist_ok=True)
            for uf in os.listdir(seed_uploads):
                sfp = os.path.join(seed_uploads, uf)
                dfp = os.path.join(UPLOAD_FOLDER, uf)
                if os.path.isfile(sfp) and not os.path.exists(dfp):
                    shutil.copy2(sfp, dfp)
        except Exception as e:
            print("Vercel uploads copy note:", e)
else:
    DATABASE_PATH = os.path.join(BASE_DIR, "maxmarket.db")
    UPLOAD_FOLDER = os.path.join(BASE_DIR, "uploads")

try:
    os.makedirs(UPLOAD_FOLDER, exist_ok=True)
except Exception:
    pass

app = Flask(__name__, static_folder=FRONTEND_DIR)
CORS(app, resources={r"/api/*": {"origins": "*"}})

GOOGLE_CERTS_CACHE = {"keys": {}, "expires_at": 0}
FIREBASE_PROJECT_ID = "localmarket-auth"
ADMIN_EMAIL = "vsssteam05@gmail.com"

_INIT_DB_LOCK = threading.Lock()


def get_db():
    if "db" not in g:
        g.db = open_db_connection(DATABASE_PATH)
    return g.db

@app.teardown_appcontext
def close_db(exception):
    db = g.pop("db", None)
    if db is not None:
        db.close()

def init_db():
    with _INIT_DB_LOCK:
        _init_db_impl()


def _init_db_impl():
    conn = open_db_connection(DATABASE_PATH)
    cursor = conn.cursor()
    if is_postgres_enabled():
        try:
            cursor.execute("SELECT pg_advisory_lock(982451)")
            conn.commit()
        except Exception:
            conn.rollback()
        try:
            ver_row = cursor.execute(
                "SELECT value FROM app_settings WHERE key = 'schema_seed_version_v5'"
            ).fetchone()
            if ver_row and ver_row["value"] == "done":
                try:
                    cursor.execute("SELECT pg_advisory_unlock(982451)")
                    conn.commit()
                except Exception:
                    pass
                conn.close()
                return
        except Exception:
            conn.rollback()
    cursor.executescript("""
    CREATE TABLE IF NOT EXISTS categories (
        id TEXT PRIMARY KEY,
        name TEXT UNIQUE NOT NULL,
        description TEXT,
        icon TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS vendors (
        id TEXT PRIMARY KEY,
        owner_user_id TEXT,
        name TEXT NOT NULL,
        owner_name TEXT,
        phone TEXT,
        email TEXT,
        address TEXT,
        city TEXT,
        description TEXT,
        logo_url TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        vendor_id TEXT NOT NULL,
        category_id TEXT NOT NULL,
        name TEXT NOT NULL,
        subcategory TEXT,
        description TEXT,
        price REAL NOT NULL DEFAULT 0.0,
        stock_quantity INTEGER NOT NULL DEFAULT 0,
        unit TEXT NOT NULL DEFAULT 'piece',
        image_url TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE CASCADE,
        FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS vendor_requests (
        id TEXT PRIMARY KEY,
        owner_user_id TEXT,
        shop_name TEXT NOT NULL,
        owner_name TEXT NOT NULL,
        email TEXT NOT NULL,
        phone TEXT NOT NULL,
        address TEXT,
        city TEXT,
        description TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        admin_notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT,
        full_name TEXT,
        phone TEXT,
        avatar_url TEXT,
        role TEXT NOT NULL DEFAULT 'customer',
        area TEXT,
        city TEXT,
        latitude REAL,
        longitude REAL,
        location_source TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS customer_saved_products (
        id TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(customer_id, product_id),
        FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY,
        customer_id TEXT,
        customer_name TEXT NOT NULL,
        customer_email TEXT,
        customer_phone TEXT NOT NULL,
        delivery_address TEXT NOT NULL,
        delivery_area TEXT,
        delivery_city TEXT,
        notes TEXT,
        payment_method TEXT NOT NULL DEFAULT 'Cash on Delivery (COD)',
        payment_status TEXT NOT NULL DEFAULT 'Pending (COD on arrival)',
        order_status TEXT NOT NULL DEFAULT 'Pending',
        total_amount REAL NOT NULL DEFAULT 0.0,
        items_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    """)

    # Migrations for existing tables
    for col_sql in [
        "ALTER TABLE vendor_requests ADD COLUMN owner_user_id TEXT",
        "ALTER TABLE users ADD COLUMN phone_verified INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE users ADD COLUMN address TEXT",
        "ALTER TABLE users ADD COLUMN vehicle_type TEXT",
        "ALTER TABLE users ADD COLUMN vehicle_number TEXT",
        "ALTER TABLE users ADD COLUMN license_number TEXT",
        "ALTER TABLE users ADD COLUMN emergency_contact TEXT",
        "ALTER TABLE orders ADD COLUMN delivery_partner_id TEXT",
        "ALTER TABLE orders ADD COLUMN delivery_partner_name TEXT",
        "ALTER TABLE orders ADD COLUMN delivery_partner_phone TEXT",
        "ALTER TABLE orders ADD COLUMN accepted_at TEXT",
        "ALTER TABLE orders ADD COLUMN picked_up_at TEXT",
        "ALTER TABLE orders ADD COLUMN delivered_at TEXT",
        "ALTER TABLE orders ADD COLUMN delivery_latitude REAL",
        "ALTER TABLE orders ADD COLUMN delivery_longitude REAL",
        "ALTER TABLE orders ADD COLUMN coupon_code TEXT",
        "ALTER TABLE orders ADD COLUMN discount_amount REAL DEFAULT 0.0",
        "ALTER TABLE orders ADD COLUMN subtotal_amount REAL DEFAULT 0.0",
        "ALTER TABLE orders ADD COLUMN vendor_id TEXT",
        "ALTER TABLE orders ADD COLUMN payment_verified INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE vendors ADD COLUMN upi_id TEXT",
        "ALTER TABLE vendors ADD COLUMN upi_qr_url TEXT",
        "ALTER TABLE vendors ADD COLUMN qr_approval_status TEXT NOT NULL DEFAULT 'none'",
        "ALTER TABLE vendors ADD COLUMN qr_rejection_reason TEXT",
        "ALTER TABLE vendors ADD COLUMN qr_submitted_at TEXT",
        "ALTER TABLE vendors ADD COLUMN qr_reviewed_by TEXT",
        "ALTER TABLE vendors ADD COLUMN qr_reviewed_at TEXT",
        "ALTER TABLE vendor_requests ADD COLUMN upi_id TEXT",
        "ALTER TABLE orders ADD COLUMN is_multi_vendor INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE orders ADD COLUMN vendor_release_status TEXT NOT NULL DEFAULT 'released'",
        "ALTER TABLE payments ADD COLUMN upi_id TEXT"
    ]:
        try:
            conn.commit()
            cursor.execute(col_sql)
            conn.commit()
        except Exception:
            conn.rollback()

    # Online UPI Payments Table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS payments (
            id TEXT PRIMARY KEY,
            order_id TEXT NOT NULL,
            customer_id TEXT,
            customer_email TEXT,
            vendor_id TEXT,
            amount REAL NOT NULL DEFAULT 0.0,
            payment_method TEXT NOT NULL DEFAULT 'Online Payment (UPI)',
            upi_id TEXT,
            upi_link TEXT,
            qr_url TEXT,
            utr_number TEXT,
            transaction_id TEXT DEFAULT '',
            screenshot_url TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'awaiting_payment',
            payment_status TEXT NOT NULL DEFAULT 'PENDING VERIFICATION',
            submitted_at TEXT DEFAULT (datetime('now')),
            verified_by TEXT,
            verified_at TEXT,
            rejection_reason TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
        )
    """)

    # Multi-Vendor Sub-Orders (1 Main Order -> N Vendor Orders)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS vendor_orders (
            id TEXT PRIMARY KEY,
            main_order_id TEXT NOT NULL,
            vendor_id TEXT NOT NULL,
            vendor_name TEXT NOT NULL,
            items_json TEXT NOT NULL,
            subtotal_amount REAL NOT NULL DEFAULT 0.0,
            discount_amount REAL NOT NULL DEFAULT 0.0,
            net_payable_amount REAL NOT NULL DEFAULT 0.0,
            release_status TEXT NOT NULL DEFAULT 'unreleased',
            order_status TEXT NOT NULL DEFAULT 'Pending',
            released_at TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (main_order_id) REFERENCES orders(id) ON DELETE CASCADE,
            FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE CASCADE
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_vendor_orders_main ON vendor_orders (main_order_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_vendor_orders_vendor ON vendor_orders (vendor_id, release_status)")

    # Manual Vendor Settlement Ledger
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS vendor_settlements (
            id TEXT PRIMARY KEY,
            vendor_id TEXT NOT NULL,
            vendor_name TEXT NOT NULL,
            vendor_upi_id TEXT,
            vendor_order_id TEXT NOT NULL,
            main_order_id TEXT NOT NULL,
            amount REAL NOT NULL DEFAULT 0.0,
            status TEXT NOT NULL DEFAULT 'Pending',
            settlement_status TEXT NOT NULL DEFAULT 'Pending',
            payout_method TEXT DEFAULT 'UPI / Bank Transfer',
            payout_reference TEXT,
            paid_by TEXT,
            paid_at TEXT,
            notes TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(vendor_order_id),
            FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE CASCADE,
            FOREIGN KEY (vendor_order_id) REFERENCES vendor_orders(id) ON DELETE CASCADE,
            FOREIGN KEY (main_order_id) REFERENCES orders(id) ON DELETE CASCADE
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_vendor_settlements_vendor ON vendor_settlements (vendor_id, status)")

    for post_col_sql in [
        "ALTER TABLE payments ADD COLUMN customer_email TEXT",
        "ALTER TABLE payments ADD COLUMN upi_id TEXT",
        "ALTER TABLE payments ADD COLUMN upi_link TEXT",
        "ALTER TABLE payments ADD COLUMN qr_url TEXT",
        "ALTER TABLE payments ADD COLUMN utr_number TEXT",
        "ALTER TABLE payments ADD COLUMN status TEXT NOT NULL DEFAULT 'awaiting_payment'",
        "ALTER TABLE payments ADD COLUMN created_at TEXT NOT NULL DEFAULT (datetime('now'))",
        "ALTER TABLE payments ADD COLUMN updated_at TEXT NOT NULL DEFAULT (datetime('now'))",
        "ALTER TABLE vendor_orders ADD COLUMN discount_amount REAL NOT NULL DEFAULT 0.0",
        "ALTER TABLE vendor_orders ADD COLUMN net_payable_amount REAL NOT NULL DEFAULT 0.0",
        "ALTER TABLE vendor_settlements ADD COLUMN status TEXT NOT NULL DEFAULT 'Pending'",
        "ALTER TABLE vendor_settlements ADD COLUMN payout_method TEXT DEFAULT 'UPI / Bank Transfer'",
        "ALTER TABLE payments ALTER COLUMN transaction_id DROP NOT NULL",
        "ALTER TABLE payments ALTER COLUMN screenshot_url DROP NOT NULL",
        "DROP INDEX IF EXISTS idx_payments_tx_active",
    ]:
        try:
            conn.commit()
            cursor.execute(post_col_sql)
            conn.commit()
        except Exception:
            conn.rollback()

    # Delivery Partner Access Requests Table (Requires Admin Approval before joining)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS delivery_partner_requests (
            id TEXT PRIMARY KEY,
            full_name TEXT NOT NULL,
            email TEXT NOT NULL,
            phone TEXT NOT NULL,
            vehicle_type TEXT NOT NULL,
            vehicle_number TEXT NOT NULL,
            license_number TEXT NOT NULL,
            emergency_contact TEXT NOT NULL,
            address TEXT NOT NULL,
            area TEXT NOT NULL,
            city TEXT NOT NULL DEFAULT 'Moodbidri, Mangaluru',
            availability TEXT DEFAULT 'Full Time (9 AM - 9 PM)',
            notes TEXT,
            status TEXT NOT NULL DEFAULT 'pending',
            admin_notes TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
    """)

    # App Settings Table (Geofence & AI Config)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT,
            updated_at TEXT DEFAULT (datetime('now'))
        )
    """)

    # Product Reviews & Ratings Table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS product_reviews (
            id TEXT PRIMARY KEY,
            product_id TEXT NOT NULL,
            user_id TEXT,
            user_name TEXT NOT NULL,
            rating INTEGER NOT NULL CHECK(rating >= 1 AND rating <= 5),
            comment TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
        )
    """)

    # Promo / Discount Coupons Table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS coupons (
            code TEXT PRIMARY KEY,
            discount_type TEXT NOT NULL DEFAULT 'percent',
            discount_value REAL NOT NULL DEFAULT 0.0,
            min_order REAL NOT NULL DEFAULT 0.0,
            max_discount REAL,
            description TEXT,
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
    """)

    # Persistent Uploaded Assets (UPI QRs & Payment Screenshots across serverless instances)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS uploaded_assets (
            asset_key TEXT PRIMARY KEY,
            mime_type TEXT NOT NULL,
            data BLOB NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
    """)

    # In-App Notification Center (Customer, Vendor, Delivery Partner & Admin alerts)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS notifications (
            id TEXT PRIMARY KEY,
            recipient_role TEXT NOT NULL,
            recipient_id TEXT,
            recipient_email TEXT,
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'general',
            order_id TEXT,
            link TEXT,
            is_read INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_notifications_role_id ON notifications (recipient_role, recipient_id, is_read)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_notifications_email ON notifications (recipient_email, is_read)")

    # One-time localization update for existing DBs from legacy Mumbai seed to Moodbidri, Mangaluru
    migrated = cursor.execute("SELECT value FROM app_settings WHERE key = 'region_moodbidri_v1'").fetchone()
    if not migrated:
        cursor.executemany("""
            INSERT INTO app_settings (key, value, updated_at)
            VALUES (?, ?, datetime('now'))
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
        """, [
            ("delivery_hub_name", "MAXMARKET Central Hub (Moodbidri, Mangaluru)"),
            ("delivery_hub_lat", "13.0692"),
            ("delivery_hub_lng", "74.9960"),
            ("delivery_max_radius_km", "25.0"),
            ("delivery_range_enabled", "true"),
            ("region_moodbidri_v1", "done")
        ])

    # Seed Default Delivery Geofence & Marketplace UPI Settings
    default_delivery_settings = [
        ("delivery_hub_name", "MAXMARKET Central Hub (Moodbidri, Mangaluru)"),
        ("delivery_hub_lat", "13.0692"),
        ("delivery_hub_lng", "74.9960"),
        ("delivery_max_radius_km", "25.0"),
        ("delivery_range_enabled", "true"),
        ("marketplace_upi_id", os.getenv("MARKETPLACE_UPI_ID", "maxmarket.admin@okaxis")),
        ("marketplace_upi_name", os.getenv("MARKETPLACE_UPI_NAME", "MAXMARKET Marketplace"))
    ]
    cursor.executemany("INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)", default_delivery_settings)

    # Seed Admin-Approved Demo Delivery Partners (Moodbidri / Mangaluru)
    seed_delivery_partners = [
        ("rider-arjun-1", "arjun.rider@maxmarket.local", "Arjun Shetty (Moodbidri Town)", "+91 98450 88771", "delivery_partner", "Swaraj Maidan, Moodbidri", "Moodbidri, Mangaluru", 13.0692, 74.9960, "Scooter / Two-Wheeler", "KA-19-HG-3104", "KA19 20200014821", "Suresh Shetty (+91 98450 88700)"),
        ("rider-sanjay-2", "sanjay.rider@maxmarket.local", "Sanjay Poojary (Vidyagiri & Mangaluru)", "+91 98450 88772", "delivery_partner", "Vidyagiri, Moodbidri", "Moodbidri, Mangaluru", 13.0580, 74.9850, "Motorcycle", "KA-19-EM-7720", "KA19 20190088192", "Kavitha Poojary (+91 98450 88702)")
    ]
    cursor.executemany("""
        INSERT INTO users (id, email, full_name, phone, role, area, city, latitude, longitude, vehicle_type, vehicle_number, license_number, emergency_contact)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            full_name = excluded.full_name,
            phone = excluded.phone,
            area = excluded.area,
            city = excluded.city,
            latitude = excluded.latitude,
            longitude = excluded.longitude,
            vehicle_type = excluded.vehicle_type,
            vehicle_number = excluded.vehicle_number,
            license_number = excluded.license_number,
            emergency_contact = excluded.emergency_contact
    """, seed_delivery_partners)

    # Seed Approved & Pending Delivery Partner Requests for Admin Dashboard
    cursor.executemany("""
        INSERT OR IGNORE INTO delivery_partner_requests (
            id, full_name, email, phone, vehicle_type, vehicle_number, license_number,
            emergency_contact, address, area, city, availability, notes, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, [
        ("req-rider-arjun-1", "Arjun Shetty (Moodbidri Town)", "arjun.rider@maxmarket.local", "+91 98450 88771",
         "Scooter / Two-Wheeler", "KA-19-HG-3104", "KA19 20200014821", "Suresh Shetty (+91 98450 88700)",
         "Door 4-12, Swaraj Maidan Road, Moodbidri", "Swaraj Maidan, Moodbidri", "Moodbidri, Mangaluru",
         "Full Time (9 AM - 9 PM)", "3 years hyperlocal delivery experience across Moodbidri & Alangar.", "approved"),
        ("req-rider-sanjay-2", "Sanjay Poojary (Vidyagiri & Mangaluru)", "sanjay.rider@maxmarket.local", "+91 98450 88772",
         "Motorcycle", "KA-19-EM-7720", "KA19 20190088192", "Kavitha Poojary (+91 98450 88702)",
         "Near Alva's College Cross, Vidyagiri", "Vidyagiri, Moodbidri", "Moodbidri, Mangaluru",
         "Full Time (9 AM - 9 PM)", "Covers Vidyagiri, Belvai, Ganjimutt, and Mangaluru highway corridor.", "approved"),
        ("req-rider-kiran-1", "Kiran Gowda", "kiran.rider@example.com", "+91 99001 22334",
         "Scooter / Two-Wheeler", "KA-19-JK-4821", "KA19 20220045912", "Ramesh Gowda (+91 99001 22330)",
         "2nd Cross, Near Thousand Pillar Basadi, Pranthya, Moodbidri", "Moodbidri Town", "Moodbidri, Mangaluru",
         "Evening Shift (2 PM - 9 PM)", "Familiar with all Moodbidri wards, Vidyagiri hostels, and Alangar routes.", "pending")
    ])

    # Seed Default Promo Coupons
    seed_coupons = [
        ("WELCOME10", "percent", 10.0, 200.0, 150.0, "10% off (up to ₹150) on orders ₹200+", 1),
        ("LOCAL50", "flat", 50.0, 300.0, 50.0, "Flat ₹50 instant off on orders ₹300+", 1),
        ("FRESH20", "percent", 20.0, 500.0, 200.0, "20% off (up to ₹200) on fresh orders ₹500+", 1)
    ]
    cursor.executemany("""
        INSERT OR IGNORE INTO coupons (code, discount_type, discount_value, min_order, max_discount, description, active)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    """, seed_coupons)
    # Seed Categories (Insert or ignore)
    seed_categories = [
        ("cat-groceries", "Groceries", "Fresh farm staples, spices, pulses, rice and daily cooking necessities", "🥬"),
        ("cat-food", "Food & Bakery", "Handcrafted artisan breads, sweets, snacks, and ready-to-eat treats", "🥐"),
        ("cat-dairy", "Dairy & Cold", "Farm fresh cow and buffalo milk, paneer, curd, butter, and cheese", "🥛"),
        ("cat-fashion", "Fashion", "Local handcrafted apparel, traditional textiles, and trending streetwear", "👕"),
        ("cat-electronics", "Electronics", "Neighbourhood tech essentials, mobile accessories, cables, and audio gear", "🎧"),
        ("cat-home", "Home & Living", "Decor, kitchenware, bedding, plants, and handy home goods", "🪴"),
        ("cat-beauty", "Beauty & Ritual", "Herbal skincare, grooming oils, organic soaps, and personal wellness", "🌸"),
        ("cat-health", "Health & Wellness", "Ayurvedic tonics, raw forest honey, herbal teas, and daily nutrition", "🩺"),
        ("cat-books", "Books & Stationery", "College notebooks, art supplies, backpacks, and study essentials", "📚"),
        ("cat-sports", "Sports & Fitness", "Cricket gear, yoga mats, fitness accessories, and outdoor sports", "🏏"),
        ("cat-pet", "Pet Care & Supplies", "Nutritious pet food, leashes, grooming, and herbal pet care", "🐾"),
        ("cat-other", "Other Essentials", "General supplies, stationery, pet food, and neighbourhood items", "📦")
    ]
    cursor.executemany("INSERT OR IGNORE INTO categories (id, name, description, icon) VALUES (?, ?, ?, ?)", seed_categories)

    # Seed Vendors in Moodbidri & Mangaluru (Insert or ignore)
    seed_vendors = [
        ("ven-green-basket", "vendor-user-1", "Green Basket Organics", "Ramesh Shetty", "+91 98450 43210", "greenbasket@maxmarket.local", "Shop 4, Swaraj Maidan Road, Moodbidri", "Moodbidri, Mangaluru", "Fresh organic farm produce directly sourced from Moodbidri & Belvai local growers.", "https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=400&q=80", "active"),
        ("ven-city-bakes", "vendor-user-2", "City Fresh Bakery & Dairy", "Anita D'Souza", "+91 98451 12345", "citybakes@maxmarket.local", "12 Vidyagiri Cross, Near Alva's Campus, Moodbidri", "Moodbidri, Mangaluru", "Daily baked sourdough, tea cakes, pure ghee, and fresh morning milk in Moodbidri.", "https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=400&q=80", "active"),
        ("ven-apex-tech", "vendor-user-3", "Apex Tech & Audio", "Vikram Kamath", "+91 97410 88990", "apextech@maxmarket.local", "Building 2, Market Road, Near Bus Stand, Moodbidri", "Moodbidri, Mangaluru", "Your trusted Moodbidri electronics store with genuine accessories and audio gear.", "https://images.unsplash.com/photo-1550009158-9ebf69173e03?auto=format&fit=crop&w=400&q=80", "active"),
        ("ven-shree-krishna", "vendor-user-4", "Shree Krishna Sweets & Farsan", "Manish Bhat", "+91 98453 44556", "krishnasweets@maxmarket.local", "Shop 2, Alangar Junction, Moodbidri", "Moodbidri, Mangaluru", "Traditional Dakshina Kannada sweets, pure ghee treats, and crispy savouries.", "https://images.unsplash.com/photo-1599785209707-a456fc1337bb?auto=format&fit=crop&w=400&q=80", "active"),
        ("ven-malabar-spice", "vendor-user-5", "Karavali Spice & Herb Co.", "George Varghese", "+91 98444 55667", "malabarspice@maxmarket.local", "Old Temple Road, Car Street, Moodbidri", "Moodbidri, Mangaluru", "Directly traded Western Ghats spices, black pepper, and fresh coastal masala blends.", "https://images.unsplash.com/photo-1596040033229-a9821ebd058d?auto=format&fit=crop&w=400&q=80", "active"),
        ("ven-bandra-pottery", "vendor-user-6", "Moodbidri Artisan Potteries", "Siddharth Hegde", "+91 98455 66778", "bandrapottery@maxmarket.local", "Pranthya Road, Near Thousand Pillar Basadi, Moodbidri", "Moodbidri, Mangaluru", "Wheel-thrown stoneware ceramics, clay planters, and handcrafted table decor.", "https://images.unsplash.com/photo-1565193566173-7a0ee3dbe261?auto=format&fit=crop&w=400&q=80", "active"),
        ("ven-khadi-loom", "vendor-user-7", "Tulunadu Khadi & Handloom", "Pooja Alva", "+91 98456 77889", "khadiloom@maxmarket.local", "Jain Temple Bazaar & Hampankatta, Mangaluru", "Moodbidri, Mangaluru", "Handspun breathable khadi textiles, organic cotton apparel, and cotton rag journals.", "https://images.unsplash.com/photo-1607083206869-4c7672e72a8a?auto=format&fit=crop&w=400&q=80", "active"),
        ("ven-vedic-glow", "vendor-user-8", "Vedic Glow Naturals", "Dr. Shalini Rao", "+91 98457 88990", "vedicglow@maxmarket.local", "Ganjimutt Main Road, Moodbidri–Mangaluru Highway", "Moodbidri, Mangaluru", "Ayurvedic plant-based skin remedies, botanical soaps, and cold-pressed elixirs.", "https://images.unsplash.com/photo-1608248597359-bb5b2f21618a?auto=format&fit=crop&w=400&q=80", "active"),
        ("ven-urban-greens", "vendor-user-9", "Urban Greens Nursery", "Suresh Acharya", "+91 98458 99001", "urbangreens@maxmarket.local", "Karkala Bypass Road, Alangar, Moodbidri", "Moodbidri, Mangaluru", "Air-purifying houseplants, organic potting blends, and natural pet essentials.", "https://images.unsplash.com/photo-1485955900006-10f4d324d411?auto=format&fit=crop&w=400&q=80", "active"),
        ("ven-zaveri-audio", "vendor-user-10", "Mangaluru Sound & Gear", "Kunal Shenoy", "+91 98459 00112", "zaverisound@maxmarket.local", "Shop 9, MG Road, Ballalbagh, Mangaluru", "Mangaluru", "Studio monitors, retro wireless speakers, and audio gear serving Moodbidri & Mangaluru.", "https://images.unsplash.com/photo-1545454675-3531b543be5d?auto=format&fit=crop&w=400&q=80", "active"),
        ("ven-alvas-books", "vendor-user-11", "Vidyagiri Books & Stationery", "Harish Acharya", "+91 98450 71122", "vidyagiribooks@maxmarket.local", "Opposite Alva's Campus Gate, Vidyagiri, Moodbidri", "Moodbidri, Mangaluru", "Notebooks, engineering & degree stationery, art kits, and student backpacks.", "https://images.unsplash.com/photo-1524995997946-a1c2e315a42f?auto=format&fit=crop&w=400&q=80", "active"),
        ("ven-canara-health", "vendor-user-12", "Canara Ayurveda & Wellness", "Dr. Nandini Kini", "+91 98451 72233", "canarahealth@maxmarket.local", "Car Street, Near Bus Stand, Moodbidri", "Moodbidri, Mangaluru", "Authentic Western Ghats forest honey, herbal immunity teas, and ayurvedic wellness.", "https://images.unsplash.com/photo-1587049352846-4a222e784d38?auto=format&fit=crop&w=400&q=80", "active"),
        ("ven-coastal-sports", "vendor-user-13", "Coastal Sports & Fitness", "Praveen Alva", "+91 98452 73344", "coastalsports@maxmarket.local", "Shop 7, Swaraj Maidan Complex, Moodbidri", "Moodbidri, Mangaluru", "Cricket bats, yoga mats, badminton gear, and home fitness essentials.", "https://images.unsplash.com/photo-1517649763962-0c623066013b?auto=format&fit=crop&w=400&q=80", "active"),
        ("ven-paws-moodbidri", "vendor-user-14", "Moodbidri Paws & Pet Mart", "Kavya Shetty", "+91 98453 74455", "pawsmoodbidri@maxmarket.local", "Alangar Cross Road, Moodbidri", "Moodbidri, Mangaluru", "Nutritious dog & cat food, collars, leashes, and pet grooming accessories.", "https://images.unsplash.com/photo-1583337130417-3346a1be7dee?auto=format&fit=crop&w=400&q=80", "active")
    ]
    cursor.executemany("""
        INSERT INTO vendors (id, owner_user_id, name, owner_name, phone, email, address, city, description, logo_url, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            owner_name = excluded.owner_name,
            phone = excluded.phone,
            address = excluded.address,
            city = excluded.city,
            description = excluded.description
    """, seed_vendors)

    # Seed Products across all 8 Categories (Insert or ignore)
    seed_products = [
        # Groceries
        ("prod-1", "ven-green-basket", "cat-groceries", "Organic Alphonso Mangoes (1 Dozen)", "Seasonal Fruits", "Naturally ripened, sweet and aromatic GI-tagged Devgad Alphonso mangoes.", 650.00, 25, "box", "https://images.unsplash.com/photo-1553279768-865429fa0078?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-2", "ven-green-basket", "cat-groceries", "Fresh Farm Spinach & Methi Bundle", "Greens", "Crisp morning-harvested green leafy vegetables, pesticide free.", 45.00, 50, "bundle", "https://images.unsplash.com/photo-1576045057995-568f588f82fb?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-3", "ven-green-basket", "cat-groceries", "Pure Cold-Pressed Groundnut Oil (1L)", "Oils & Ghee", "Traditional wooden cold-pressed unrefined groundnut cooking oil.", 240.00, 30, "L", "https://images.unsplash.com/photo-1474979266404-7eaacbcd87c5?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-9", "ven-green-basket", "cat-groceries", "Organic Kashmiri Walnuts (500g)", "Dry Fruits", "Snow-white crunchy walnuts packed with healthy omega-3 oils.", 480.00, 22, "pack", "https://images.unsplash.com/photo-1585827552599-2d61b7b25022?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-g1", "ven-malabar-spice", "cat-groceries", "Whole Malabar Black Peppercorns (250g)", "Spices", "Hand-harvested sun-dried jumbo black peppercorns from Wayanad.", 195.00, 40, "pack", "https://images.unsplash.com/photo-1509358271058-acd22cc93898?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-g2", "ven-green-basket", "cat-groceries", "Royal Aromatic Basmati Rice (5kg)", "Grains", "Aged long-grain Dehradun basmati rice with distinctive floral aroma.", 520.00, 35, "bag", "https://images.unsplash.com/photo-1586201375761-83865001e31c?auto=format&fit=crop&w=600&q=80", "active"),

        # Food & Bakery
        ("prod-4", "ven-city-bakes", "cat-food", "Artisan Whole Wheat Sourdough Loaf", "Breads", "Slow fermented for 24 hours, chewy crust with soft airy crumb.", 120.00, 18, "piece", "https://images.unsplash.com/photo-1589367920969-ab8e050bbb04?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-6", "ven-city-bakes", "cat-food", "Belgian Dark Chocolate Brownies (Box of 4)", "Desserts", "Fudgy rich brownies baked with 70% dark Belgian cocoa.", 220.00, 20, "box", "https://images.unsplash.com/photo-1606313564200-e75d5e30476c?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-f1", "ven-shree-krishna", "cat-food", "Authentic Silver-Coated Kaju Katli (500g)", "Traditional Sweets", "Rich cashew diamond fudge made in pure desi cow ghee.", 480.00, 30, "box", "https://images.unsplash.com/photo-1599785209707-a456fc1337bb?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-f2", "ven-shree-krishna", "cat-food", "Crispy Methi Farsan & Khakhra Assortment", "Savouries", "Roasted whole-wheat spiced khakhras and Gujarati farsan snacks.", 160.00, 45, "pack", "https://images.unsplash.com/photo-1601050690597-df0568f70950?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-f3", "ven-city-bakes", "cat-food", "Fresh Butter Croissants (Pack of 2)", "Bakery", "Flaky, golden Parisian croissants laminated with farm butter.", 150.00, 24, "pack", "https://images.unsplash.com/photo-1555507036-ab1f4038808a?auto=format&fit=crop&w=600&q=80", "active"),

        # Dairy & Cold
        ("prod-5", "ven-city-bakes", "cat-dairy", "Fresh Malai Paneer (400g)", "Dairy", "Soft, melt-in-the-mouth cottage cheese crafted fresh every morning.", 160.00, 40, "pack", "https://images.unsplash.com/photo-1631452180519-c014fe946bc7?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-d1", "ven-city-bakes", "cat-dairy", "Farm Fresh A2 Gir Cow Milk (1L Bottle)", "Milk", "Pure unpasteurized single-estate A2 cow milk delivered chilled.", 85.00, 50, "bottle", "https://images.unsplash.com/photo-1550583724-b2692b85b150?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-d2", "ven-shree-krishna", "cat-dairy", "Traditional Cultured Cow Bilona Ghee (500ml)", "Ghee", "Aromatic golden ghee churned from curdled whole cow milk using wooden bilona.", 490.00, 30, "jar", "https://images.unsplash.com/photo-1589301760014-d929f3979dbc?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-d3", "ven-city-bakes", "cat-dairy", "Handcrafted Salted Table Butter (250g)", "Butter", "Small-batch cultured butter lightly salted with sea salt flakes.", 140.00, 35, "tub", "https://images.unsplash.com/photo-1589985270826-4b7bb135bc9d?auto=format&fit=crop&w=600&q=80", "active"),

        # Fashion
        ("prod-fa1", "ven-khadi-loom", "cat-fashion", "Handwoven Pure Khadi Cotton Kurta", "Ethnic Wear", "Lightweight breathable ivory handspun cotton kurta with wooden buttons.", 950.00, 20, "piece", "https://images.unsplash.com/photo-1602810318383-e386cc2a3ccf?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-fa2", "ven-khadi-loom", "cat-fashion", "Indigo Block-Print Cotton Dupatta", "Traditional", "Artisanal hand-block printed natural indigo scarf on soft mulmul cotton.", 450.00, 25, "piece", "https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-fa3", "ven-khadi-loom", "cat-fashion", "Relaxed Fit Breathable Linen Shirt", "Casuals", "Eco-friendly natural flax linen shirt with spread collar and coconut shell buttons.", 1199.00, 15, "piece", "https://images.unsplash.com/photo-1596755094514-f87e34085b2c?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-fa4", "ven-khadi-loom", "cat-fashion", "Handcrafted Kolhapuri Leather Chappals", "Footwear", "Authentic vegetable-tanned genuine leather slippers with braided straps.", 899.00, 18, "pair", "https://images.unsplash.com/photo-1560769629-975ec94e6a86?auto=format&fit=crop&w=600&q=80", "active"),

        # Electronics
        ("prod-7", "ven-apex-tech", "cat-electronics", "Pro Bass Wireless Earbuds ANC", "Audio", "Active noise cancellation, 32-hour battery life with crisp voice clarity.", 1499.00, 15, "piece", "https://images.unsplash.com/photo-1590658268037-6bf12165a8df?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-8", "ven-apex-tech", "cat-electronics", "Braided 65W Fast Charging USB-C Cable", "Accessories", "Ultra durable nylon braided cable with high-speed data & power delivery.", 350.00, 45, "piece", "https://images.unsplash.com/photo-1583863788434-e58a36330cf0?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-e1", "ven-apex-tech", "cat-electronics", "Magnetic Fast Wireless Power Bank 10000mAh", "Chargers", "Pocket-sized MagSafe compatible high-density power bank with LED display.", 1299.00, 20, "piece", "https://images.unsplash.com/photo-1609592424300-3330689b9d31?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-e2", "ven-zaveri-audio", "cat-electronics", "Vintage Retro Bluetooth Wooden Speaker 20W", "Audio", "Warm analog acoustic tuning with real walnut wood veneer and brass knobs.", 2199.00, 12, "piece", "https://images.unsplash.com/photo-1545454675-3531b543be5d?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-e3", "ven-zaveri-audio", "cat-electronics", "Noise-Isolating Studio Monitor Headphones", "Headphones", "Precision dynamic drivers, memory foam cushions, and detachable braided audio cord.", 2850.00, 10, "piece", "https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=600&q=80", "active"),

        # Home & Living
        ("prod-h1", "ven-bandra-pottery", "cat-home", "Handcrafted Terracotta Indoor Planter", "Planters", "Porous natural clay pot with hand-carved spiral ribs for optimal root aeration.", 320.00, 30, "piece", "https://images.unsplash.com/photo-1485955900006-10f4d324d411?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-h2", "ven-bandra-pottery", "cat-home", "Ceramic Pour-Over Coffee Dripper Set", "Kitchenware", "Glazed ceramic dripper cone with matching heat-resistant serving jug.", 680.00, 16, "set", "https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-h3", "ven-vedic-glow", "cat-home", "Pure Soy Wax Aromatherapy Candle (Lavender & Cedar)", "Home Fragrance", "Hand-poured non-toxic soy wax candle infused with calming natural essential oils.", 380.00, 28, "jar", "https://images.unsplash.com/photo-1603006905003-be475563bc59?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-h4", "ven-urban-greens", "cat-home", "Air-Purifying Snake Plant in Ceramic Pot", "Plants", "Resilient indoor Sansevieria plant that filters household air pollutants.", 420.00, 22, "pot", "https://images.unsplash.com/photo-1509423350716-97f9360b4e09?auto=format&fit=crop&w=600&q=80", "active"),

        # Beauty & Ritual
        ("prod-b1", "ven-vedic-glow", "cat-beauty", "Cold-Pressed Kumkumadi Facial Glow Oil (30ml)", "Skincare", "Precious Kashmiri saffron, sandalwood, and lotus stamens blended in goat milk oil.", 590.00, 25, "bottle", "https://images.unsplash.com/photo-1608248597359-bb5b2f21618a?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-b2", "ven-vedic-glow", "cat-beauty", "Organic Kasturi Haldi & Sandalwood Face Pack", "Face Care", "Aromatic wild turmeric powder that brightens and clears skin blemishes.", 280.00, 35, "jar", "https://images.unsplash.com/photo-1556228720-195a672e8a03?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-b3", "ven-vedic-glow", "cat-beauty", "Handmade Neem & Tea Tree Clarifying Soap", "Bath", "Cold-processed artisanal soap infused with fresh neem leaves and therapeutic tea tree oil.", 110.00, 50, "bar", "https://images.unsplash.com/photo-1607006310406-8e56037eb5ee?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-b4", "ven-vedic-glow", "cat-beauty", "Pure Damask Rosewater Facial Mist (100ml)", "Toner", "Steam-distilled Kannauj rose water for refreshing skin hydration and toning.", 240.00, 30, "bottle", "https://images.unsplash.com/photo-1567928805192-d35d641494b8?auto=format&fit=crop&w=600&q=80", "active"),

        # Other Essentials
        ("prod-o1", "ven-khadi-loom", "cat-other", "Handmade Cotton Rag Journal (Deckle Edge)", "Stationery", "Antique leather bound diary with recycled cotton rag deckle edge paper.", 350.00, 25, "book", "https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-o2", "ven-urban-greens", "cat-other", "All-Natural Organic Catnip & Herbal Chew Toy", "Pet Care", "Dried catnip stuffed in unbleached jute pouch for safe playful felines.", 180.00, 30, "piece", "https://images.unsplash.com/photo-1548767797-d8c844163c4c?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-o3", "ven-bandra-pottery", "cat-other", "Eco-Friendly Bamboo Cutlery Travel Kit", "Lifestyle", "Reusable bamboo fork, spoon, knife, straw, and cleaning brush in canvas wrap.", 220.00, 40, "set", "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?auto=format&fit=crop&w=600&q=80", "active"),

        # Additional Synthetic Coastal & Moodbidri Products Across Categories
        ("prod-g3", "ven-green-basket", "cat-groceries", "Coastal Red Matta Parboiled Rice (5kg)", "Grains", "Unpolished nutrient-rich red matta rice harvested from Dakshina Kannada paddy fields.", 390.00, 40, "bag", "https://images.unsplash.com/photo-1536304993881-ff6e9eefa2a6?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-g4", "ven-malabar-spice", "cat-groceries", "Kundapura Wood-Pressed Virgin Coconut Oil (1L)", "Oils & Ghee", "Pure aromatic cold-pressed coconut oil ideal for coastal cooking and hair care.", 340.00, 28, "L", "https://images.unsplash.com/photo-1526947425960-945c6e72858f?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-g5", "ven-malabar-spice", "cat-groceries", "Whole Roasted Mangalore Cashews W240 (500g)", "Dry Fruits", "Crunchy slow-roasted coastal cashews lightly dusted with sea salt.", 540.00, 24, "pack", "https://images.unsplash.com/photo-1599599810769-bcde5a160d32?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-f4", "ven-shree-krishna", "cat-food", "Mangalore Buns & Coconut Chutney Combo (4 pcs)", "Traditional Snacks", "Soft, fluffy banana-infused coastal buns served with fresh ground coconut chutney.", 110.00, 35, "pack", "https://images.unsplash.com/photo-1565299624946-b28f40a0ae38?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-f5", "ven-shree-krishna", "cat-food", "Crispy Nendran Banana Chips (250g)", "Savouries", "Thinly sliced Kerala Nendran banana chips fried in pure coconut oil.", 145.00, 40, "pack", "https://images.unsplash.com/photo-1566478989037-eec170784d0b?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-d4", "ven-city-bakes", "cat-dairy", "Clay-Pot Set Thick Farm Curd (500g)", "Curd", "Naturally fermented thick creamy curd set in breathable terracotta matka.", 75.00, 45, "pot", "https://images.unsplash.com/photo-1488477181946-6428a0291777?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-d5", "ven-city-bakes", "cat-dairy", "Kesar Badam Chilled Milk (200ml Pack of 4)", "Beverages", "Saffron and crushed almond farm milk sweetened lightly with jaggery.", 180.00, 32, "pack", "https://images.unsplash.com/photo-1563636619-e9143da7973b?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-fa5", "ven-khadi-loom", "cat-fashion", "Mangaluru Handloom Pure Cotton Saree", "Ethnic Wear", "Traditional woven border cotton saree with breathable coastal weave.", 1650.00, 14, "piece", "https://images.unsplash.com/photo-1610030469983-98e550d6193c?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-fa6", "ven-khadi-loom", "cat-fashion", "Everyday Organic Canvas Slip-On Sneakers", "Footwear", "Cushioned breathable cotton canvas shoes for campus and daily walks.", 1099.00, 22, "pair", "https://images.unsplash.com/photo-1525966222134-fcfa99b8ae77?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-e4", "ven-apex-tech", "cat-electronics", "20000mAh 22.5W Fast Charging Power Bank", "Chargers", "Dual USB-A + Type-C PD power bank with digital percentage display.", 1699.00, 18, "piece", "https://images.unsplash.com/photo-1609091839311-d5365f9ff1c5?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-e5", "ven-zaveri-audio", "cat-electronics", "Silent-Click Ergonomic Wireless Mouse", "Accessories", "2.4GHz + Bluetooth dual-mode wireless mouse with rechargeable battery.", 699.00, 26, "piece", "https://images.unsplash.com/photo-1527864550417-7fd91fc51a46?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-h5", "ven-bandra-pottery", "cat-home", "Handwoven Natural Cane Storage Basket", "Organizers", "Artisanal split-cane utility basket for laundry, magazines, or living room.", 640.00, 20, "piece", "https://images.unsplash.com/photo-1595428774223-ef52624120d2?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-h6", "ven-bandra-pottery", "cat-home", "Traditional Solid Brass Nilavilakku Diya", "Decor", "Hand-polished 7-inch solid brass oil lamp for pooja and festive lighting.", 790.00, 18, "piece", "https://images.unsplash.com/photo-1513519245088-029295015038?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-b5", "ven-vedic-glow", "cat-beauty", "Pure Aloe Vera & Vetiver Soothing Gel (200ml)", "Skincare", "Cooling non-sticky botanical gel for post-sun hydration and daily skin care.", 220.00, 38, "jar", "https://images.unsplash.com/photo-1556228578-8c89e6adf883?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-b6", "ven-vedic-glow", "cat-beauty", "Hibiscus & Bhringraj Herbal Hair Oil (250ml)", "Hair Care", "Slow-infused ayurvedic scalp oil with curry leaves, hibiscus, and virgin coconut.", 310.00, 30, "bottle", "https://images.unsplash.com/photo-1522335789203-aabd1fc54bc9?auto=format&fit=crop&w=600&q=80", "active"),

        # Health & Wellness
        ("prod-hw1", "ven-canara-health", "cat-health", "Raw Wild Western Ghats Forest Honey (500g)", "Natural Sweeteners", "Unheated, unfiltered raw multiflora honey ethically harvested from Western Ghats.", 440.00, 30, "jar", "https://images.unsplash.com/photo-1587049352846-4a222e784d38?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-hw2", "ven-canara-health", "cat-health", "Tulsi, Ginger & Lemongrass Immunity Tea (100g)", "Herbal Teas", "Caffeine-free aromatic herbal infusion for soothing daily immunity.", 210.00, 40, "tin", "https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-hw3", "ven-canara-health", "cat-health", "Organic Ashwagandha Root Powder (250g)", "Ayurveda", "Finely milled adaptogenic ashwagandha root for energy and restful sleep.", 295.00, 25, "pack", "https://images.unsplash.com/photo-1505751172876-fa1923c5c528?auto=format&fit=crop&w=600&q=80", "active"),

        # Books & Stationery
        ("prod-bk1", "ven-alvas-books", "cat-books", "A4 Spiral Ruled College Notebooks (Pack of 6)", "Notebooks", "Thick 70 GSM bright ruled pages with durable water-resistant covers.", 360.00, 60, "pack", "https://images.unsplash.com/photo-1531346878377-a5be20888e57?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-bk2", "ven-alvas-books", "cat-books", "Waterproof Campus Laptop Backpack 28L", "Bags", "Padded 15.6-inch laptop sleeve, bottle pockets, and ergonomic shoulder straps.", 999.00, 20, "piece", "https://images.unsplash.com/photo-1553062407-98eeb64c6a62?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-bk3", "ven-alvas-books", "cat-books", "24-Shade Acrylic Paint & Brush Art Set", "Art Supplies", "Vibrant student & studio grade acrylic colors with 6 fine nylon brushes.", 450.00, 28, "set", "https://images.unsplash.com/photo-1513364776144-60967b0f800f?auto=format&fit=crop&w=600&q=80", "active"),

        # Sports & Fitness
        ("prod-sp1", "ven-coastal-sports", "cat-sports", "Non-Slip 6mm Eco Cork & TPE Yoga Mat", "Fitness", "Extra-cushioned reversible yoga & stretching mat with carry strap.", 799.00, 22, "piece", "https://images.unsplash.com/photo-1592432678016-e910b452f9a2?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-sp2", "ven-coastal-sports", "cat-sports", "Kashmir Willow Hard-Tennis Cricket Bat", "Cricket", "Lightweight full-size scoop willow bat with contoured rubber grip.", 1150.00, 16, "piece", "https://images.unsplash.com/photo-1531415074968-036ba1b575da?auto=format&fit=crop&w=600&q=80", "active"),

        # Pet Care & Supplies
        ("prod-pt1", "ven-paws-moodbidri", "cat-pet", "Adult Dog Chicken & Brown Rice Kibble (3kg)", "Dog Food", "Balanced protein-rich dry dog food with omega fatty acids for shiny coat.", 680.00, 24, "bag", "https://images.unsplash.com/photo-1589924691995-400dc9ecc119?auto=format&fit=crop&w=600&q=80", "active"),
        ("prod-pt2", "ven-paws-moodbidri", "cat-pet", "Reflective Padded Nylon Dog Collar & Leash", "Accessories", "Heavy-duty breathable leash and adjustable collar for safe evening walks.", 340.00, 30, "set", "https://images.unsplash.com/photo-1601758228041-f3b2795255f1?auto=format&fit=crop&w=600&q=80", "active")
    ]
    cursor.executemany("INSERT OR IGNORE INTO products (id, vendor_id, category_id, name, subcategory, description, price, stock_quantity, unit, image_url, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", seed_products)

    # Seed Sample Vendor Request (Moodbidri, Mangaluru)
    cursor.execute("""
        INSERT INTO vendor_requests (id, owner_user_id, shop_name, owner_name, email, phone, address, city, description, status)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            address = excluded.address,
            city = excluded.city
    """, (
        "req-heritage-spice",
        "Moodbidri Spice & Tea House",
        "Ramesh Bhat",
        "ramesh.spices@example.com",
        "+91 99887 76655",
        "Shop 18, Jain Temple Bazaar, Moodbidri",
        "Moodbidri, Mangaluru",
        "We sell traditional hand-pounded coastal spices, whole masala blends, and fresh estates tea in Moodbidri.",
        "pending"
    ))

    # Create OTP table & migrate columns safely using the active cursor
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS phone_otps (
            phone TEXT NOT NULL,
            email TEXT NOT NULL,
            code TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (phone, email)
        )
    """)
    try:
        conn.commit()
        cursor.execute("ALTER TABLE phone_otps ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0")
        conn.commit()
    except Exception:
        conn.rollback()
    try:
        cursor.execute("ALTER TABLE phone_otps ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0")
        conn.commit()
    except Exception:
        conn.rollback()

    # Seed Sample COD Orders for Moodbidri & Mangaluru
    sample_orders = [
        (
            "COD-20261124-7891",
            "cust-pooja-1",
            "Pooja Alva",
            "pooja.t@example.com",
            "9876543210",
            "Flat 102, Nishmitha Residency, Vidyagiri",
            "Vidyagiri, Moodbidri",
            "Moodbidri, Mangaluru",
            "Call before ringing bell. Keep exact cash ready.",
            "Cash on Delivery (COD)",
            "Pending (COD on arrival)",
            "Out for Delivery",
            1270.0,
            json.dumps([
                {"product_id": "prod-b1", "name": "Cold-Pressed Kumkumadi Facial Glow Oil (30ml)", "price": 590.0, "quantity": 1, "unit": "bottle", "vendor_name": "Vedic Glow Naturals"},
                {"product_id": "prod-h2", "name": "Ceramic Pour-Over Coffee Dripper Set", "price": 680.0, "quantity": 1, "unit": "set", "vendor_name": "Moodbidri Artisan Potteries"}
            ])
        ),
        (
            "COD-20261124-3412",
            "cust-rohan-2",
            "Rohan Hegde",
            "rohan.k@example.com",
            "9820011223",
            "B-304, Swaraj Enclave, Jain Temple Road",
            "Moodbidri Town",
            "Moodbidri, Mangaluru",
            "Deliver after 5 PM please. Cash ready.",
            "Cash on Delivery (COD)",
            "Pending (COD on arrival)",
            "Packed",
            760.0,
            json.dumps([
                {"product_id": "prod-f1", "name": "Authentic Silver-Coated Kaju Katli (500g)", "price": 480.0, "quantity": 1, "unit": "box", "vendor_name": "Shree Krishna Sweets & Farsan"},
                {"product_id": "prod-b2", "name": "Organic Kasturi Haldi & Sandalwood Face Pack", "price": 280.0, "quantity": 1, "unit": "jar", "vendor_name": "Vedic Glow Naturals"}
            ])
        ),
        (
            "ORD-MNG-8491",
            "cust-vikram-3",
            "Vikram Kamath",
            "vikram.m@example.com",
            "9988776655",
            "14/B Coconut Grove Villa, Alangar",
            "Alangar, Moodbidri",
            "Moodbidri, Mangaluru",
            "Gate security will direct you. Cash payment upon receipt.",
            "Cash on Delivery (COD)",
            "Pending (COD on arrival)",
            "In Transit",
            1849.0,
            json.dumps([
                {"product_id": "prod-7", "name": "Pro Bass Wireless Earbuds ANC", "price": 1499.0, "quantity": 1, "unit": "piece", "vendor_name": "Apex Tech & Audio"},
                {"product_id": "prod-8", "name": "Braided 65W Fast Charging USB-C Cable", "price": 350.0, "quantity": 1, "unit": "piece", "vendor_name": "Apex Tech & Audio"}
            ])
        ),
        (
            "ORD-MNG-2034",
            "cust-sneha-4",
            "Sneha Acharya",
            "sneha.nair@example.com",
            "9819009988",
            "802 Kadri Hills View, Bejai–Kadri Road",
            "Kadri, Mangaluru",
            "Mangaluru",
            "Delivered successfully. Customer paid ₹770 cash.",
            "Cash on Delivery (COD)",
            "Paid (Cash on Delivery collected)",
            "Delivered",
            770.0,
            json.dumps([
                {"product_id": "prod-1", "name": "Organic Alphonso Mangoes (1 Dozen)", "price": 650.0, "quantity": 1, "unit": "box", "vendor_name": "Green Basket Organics"},
                {"product_id": "prod-4", "name": "Artisan Whole Wheat Sourdough Loaf", "price": 120.0, "quantity": 1, "unit": "piece", "vendor_name": "City Fresh Bakery & Dairy"}
            ])
        )
    ]
    cursor.executemany("""
        INSERT INTO orders (id, customer_id, customer_name, customer_email, customer_phone, delivery_address, delivery_area, delivery_city, notes, payment_method, payment_status, order_status, total_amount, items_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            delivery_address = excluded.delivery_address,
            delivery_area = excluded.delivery_area,
            delivery_city = excluded.delivery_city
    """, sample_orders)

    # Seed an unclaimed ready-for-pickup order for Moodbidri Delivery Partner pool
    cursor.execute("""
        INSERT INTO orders (
            id, customer_id, customer_name, customer_email, customer_phone,
            delivery_address, delivery_area, delivery_city, notes,
            payment_method, payment_status, order_status,
            subtotal_amount, discount_amount, coupon_code, total_amount,
            delivery_latitude, delivery_longitude, items_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Cash on Delivery (COD)', 'Pending (COD on arrival)', 'Confirmed', ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            delivery_address = excluded.delivery_address,
            delivery_area = excluded.delivery_area,
            delivery_city = excluded.delivery_city,
            delivery_latitude = excluded.delivery_latitude,
            delivery_longitude = excluded.delivery_longitude
    """, (
        "COD-20261201-5510",
        "cust-ananya-5",
        "Ananya Pai",
        "ananya.d@example.com",
        "+91 98211 33445",
        "401 Palms Residency, Belvai Main Road",
        "Belvai, Moodbidri",
        "Moodbidri, Mangaluru",
        "Ring bell twice. Keep change for ₹1000 note.",
        740.0,
        50.0,
        "LOCAL50",
        690.0,
        13.1050,
        75.0120,
        json.dumps([
            {"product_id": "prod-1", "name": "Organic Alphonso Mangoes (1 Dozen)", "price": 650.0, "quantity": 1, "unit": "box", "vendor_name": "Green Basket Organics"},
            {"product_id": "prod-2", "name": "Fresh Farm Spinach & Methi Bundle", "price": 45.0, "quantity": 2, "unit": "bundle", "vendor_name": "Green Basket Organics"}
        ])
    ))

    # Seed Product Reviews & Ratings (Moodbidri & Mangaluru shoppers)
    seed_reviews = [
        ("rev-1", "prod-1", "cust-pooja-1", "Pooja Alva", 5, "Super sweet authentic Alphonso mangoes! Arrived fresh in Vidyagiri via COD."),
        ("rev-2", "prod-1", "cust-sneha-4", "Sneha Acharya", 5, "Aromatic and naturally ripened. Best mangoes in Moodbidri this season."),
        ("rev-3", "prod-4", "cust-rohan-2", "Rohan Hegde", 5, "Crispy crust and soft tangy crumb inside. Warm straight from City Fresh Bakery!"),
        ("rev-4", "prod-5", "cust-ananya-5", "Ananya Pai", 4, "Very soft malai paneer, great for paneer butter masala."),
        ("rev-5", "prod-7", "cust-vikram-3", "Vikram Kamath", 5, "Surprising bass clarity and ANC works smoothly on Moodbidri–Mangaluru bus commute."),
        ("rev-6", "prod-f1", "cust-pooja-1", "Pooja Alva", 5, "Rich kaju katli without excess sugar. Pure desi ghee taste."),
        ("rev-7", "prod-d1", "cust-rohan-2", "Rohan Hegde", 5, "Delivered chilled in a glass bottle early morning in Alangar. Rich creamy top."),
        ("rev-8", "prod-h1", "cust-ananya-5", "Ananya Pai", 4, "Lovely handcrafted Moodbidri terracotta finish, looks gorgeous on my balcony."),
        ("rev-9", "prod-b1", "cust-pooja-1", "Pooja Alva", 5, "Just two drops give an overnight glow. Authentic saffron scent."),
        ("rev-10", "prod-e2", "cust-vikram-3", "Vikram Kamath", 5, "Beautiful walnut wood look and rich warm audio fill my living room."),
        ("rev-11", "prod-fa1", "cust-rohan-2", "Rohan Hegde", 5, "Very breathable pure khadi cotton, ideal for coastal Mangaluru weather."),
        ("rev-12", "prod-6", "cust-sneha-4", "Sneha Acharya", 5, "Fudgy Belgian dark chocolate, not overly sweet. Ordered twice already!")
    ]
    cursor.executemany("""
        INSERT INTO product_reviews (id, product_id, user_id, user_name, rating, comment)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            user_name = excluded.user_name,
            comment = excluded.comment
    """, seed_reviews)

    # Seed Initial Realistic Platform Notifications for Admin, Vendors & Riders (COD Only)
    seed_notifications = [
        ("notif-seed-adm-1", "admin", "admin-demo-user", "vsssteam05@gmail.com", "Pending Shop Request: Moodbidri Spice & Tea House", "Ramesh Bhat submitted a Moodbidri vendor application awaiting review.", "vendor", None, "/admin.html#vendor-requests"),
        ("notif-seed-adm-2", "admin", "admin-demo-user", "vsssteam05@gmail.com", "Pending Rider Access: Kiran Gowda", "Kiran Gowda (KA-19-JK-4821) applied to deliver in Moodbidri Town.", "rider", None, "/admin.html#rider-requests"),
        ("notif-seed-adm-3", "admin", "admin-demo-user", "vsssteam05@gmail.com", "Ready COD Order: COD-20261201-5510", "Ananya Pai placed a ₹690.00 COD order in Belvai, Moodbidri awaiting rider pickup.", "order", "COD-20261201-5510", "/admin.html#orders"),
        ("notif-seed-ven-2", "vendor", "ven-green-basket", "greenbasket@maxmarket.local", "Ready COD Order: COD-20261201-5510", "Ananya Pai placed a ₹690.00 COD order from Belvai, Moodbidri.", "order", "COD-20261201-5510", "/admin.html#orders"),
        ("notif-seed-rid-1", "delivery_partner", "rider-arjun-1", "arjun.rider@maxmarket.local", "Confirmed COD Pickup Ready: COD-20261201-5510", "Pickup from Green Basket Organics -> Belvai, Moodbidri (Collect ₹690.00 COD).", "delivery", "COD-20261201-5510", "/delivery.html"),
    ]
    cursor.executemany("""
        INSERT OR IGNORE INTO notifications (id, recipient_role, recipient_id, recipient_email, title, message, category, order_id, link)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, seed_notifications)

    cursor.execute("""
        UPDATE vendors
        SET upi_id = COALESCE(
            NULLIF(TRIM(upi_id), ''),
            (SELECT value FROM app_settings WHERE key = 'marketplace_upi_id')
        )
        WHERE upi_id IS NULL OR TRIM(upi_id) = ''
    """)

    cursor.execute("""
        INSERT INTO app_settings (key, value, updated_at)
        VALUES ('schema_seed_version_v5', 'done', datetime('now'))
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
    """)

    conn.commit()
    if is_postgres_enabled():
        try:
            cursor.execute("SELECT pg_advisory_unlock(982451)")
            conn.commit()
        except Exception:
            pass
    conn.close()

# Run database setup on startup
init_db()


# --- Persistent In-App Notification Helpers ---
def _create_notification(
    db,
    recipient_role,
    title,
    message,
    category="general",
    recipient_id=None,
    recipient_email=None,
    order_id=None,
    link=None,
    commit=False,
):
    """Persist an in-app notification row safely without failing primary requests."""
    try:
        nid = "notif-" + str(uuid.uuid4())[:10]
        clean_email = (recipient_email or "").strip().lower() or None
        db.execute(
            """
            INSERT INTO notifications (
                id, recipient_role, recipient_id, recipient_email,
                title, message, category, order_id, link
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (nid, recipient_role, recipient_id, clean_email, title, message, category, order_id, link),
        )
        if commit:
            db.commit()
        return nid
    except Exception as exc:
        print(f"[NOTIF ERROR] Failed writing notification ({recipient_role}): {exc}", flush=True)
        return None


def _get_order_vendor_rows(db, items_json_or_list, fallback_vendor_id=None):
    """Resolve distinct active/matching vendor rows involved in an order."""
    items = []
    if isinstance(items_json_or_list, list):
        items = items_json_or_list
    elif isinstance(items_json_or_list, str) and items_json_or_list.strip():
        try:
            items = json.loads(items_json_or_list)
        except Exception:
            items = []

    vendor_ids = []
    for item in items:
        vid = item.get("vendor_id")
        if not vid and item.get("product_id"):
            p_row = db.execute("SELECT vendor_id FROM products WHERE id = ?", (item["product_id"],)).fetchone()
            if p_row:
                vid = p_row["vendor_id"]
        if vid and vid not in vendor_ids:
            vendor_ids.append(vid)
    if not vendor_ids and fallback_vendor_id:
        vendor_ids.append(fallback_vendor_id)

    rows = []
    for vid in vendor_ids:
        v = db.execute("SELECT id, name, email, owner_user_id FROM vendors WHERE id = ?", (vid,)).fetchone()
        if v:
            rows.append(dict(v))
    return rows


def _notify_order_vendors(db, order_row, title, message, category="order"):
    vendors = _get_order_vendor_rows(db, order_row["items_json"], order_row["vendor_id"] if "vendor_id" in order_row.keys() else None)
    for v in vendors:
        _create_notification(
            db,
            "vendor",
            title,
            message,
            category=category,
            recipient_id=v["id"],
            recipient_email=v.get("email"),
            order_id=order_row["id"],
            link="/admin.html#orders",
        )


def _notify_delivery_partners(db, title, message, category="delivery", order_id=None):
    riders = db.execute("SELECT id, email FROM users WHERE role = 'delivery_partner'").fetchall()
    if riders:
        for r in riders:
            _create_notification(
                db,
                "delivery_partner",
                title,
                message,
                category=category,
                recipient_id=r["id"],
                recipient_email=r["email"],
                order_id=order_id,
                link="/delivery.html",
            )
    else:
        _create_notification(
            db,
            "delivery_partner",
            title,
            message,
            category=category,
            recipient_id=None,
            order_id=order_id,
            link="/delivery.html",
        )

# --- Firebase Token Verification Helpers ---
def fetch_google_public_certs():
    now = time.time()
    if GOOGLE_CERTS_CACHE["keys"] and now < GOOGLE_CERTS_CACHE["expires_at"]:
        return GOOGLE_CERTS_CACHE["keys"]
    try:
        res = requests.get("https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com", timeout=6)
        if res.status_code == 200:
            GOOGLE_CERTS_CACHE["keys"] = res.json()
            GOOGLE_CERTS_CACHE["expires_at"] = now + 3600
            return GOOGLE_CERTS_CACHE["keys"]
    except Exception as e:
        print("Warning: could not fetch Google public certs:", e)
    return GOOGLE_CERTS_CACHE.get("keys", {})

def _extract_firebase_claims(payload):
    return {
        "uid": payload.get("sub") or payload.get("user_id"),
        "email": payload.get("email", ""),
        "name": payload.get("name", ""),
        "picture": payload.get("picture", ""),
        "phone_number": payload.get("phone_number", ""),
    }


def verify_firebase_id_token(id_token):
    if not id_token:
        return None
    
    # Check for direct demo admin token
    if id_token == "DEMO_ADMIN_TOKEN":
        return {
            "uid": "admin-demo-user",
            "email": ADMIN_EMAIL,
            "name": "Marketplace Admin",
            "role": "admin"
        }

    # Check for vendor demo tokens
    if id_token.startswith("VENDOR_TOKEN_"):
        v_id = id_token.replace("VENDOR_TOKEN_", "").strip()
        conn = open_db_connection(DATABASE_PATH)
        v = conn.execute("SELECT * FROM vendors WHERE id = ?", (v_id,)).fetchone()
        conn.close()
        if v:
            return {
                "uid": v["owner_user_id"] or ("vendor-" + v["id"]),
                "email": v["email"],
                "name": v["owner_name"] or v["name"],
                "role": "vendor"
            }

    # Check for delivery partner tokens
    if id_token.startswith("DELIVERY_TOKEN_"):
        rider_id = id_token.replace("DELIVERY_TOKEN_", "").strip()
        conn = open_db_connection(DATABASE_PATH)
        u = conn.execute("SELECT * FROM users WHERE id = ? AND role = 'delivery_partner'", (rider_id,)).fetchone()
        conn.close()
        if not u:
            return None
        return {
            "uid": u["id"],
            "email": u["email"],
            "name": u["full_name"],
            "phone": u["phone"],
            "role": "delivery_partner"
        }

    if not JWT_AVAILABLE:
        try:
            payload = json.loads(requests.get(f"https://oauth2.googleapis.com/tokeninfo?id_token={id_token}").text)
            if "sub" in payload:
                return _extract_firebase_claims(payload)
        except Exception:
            pass
        return None

    try:
        unverified_header = jwt.get_unverified_header(id_token)
        kid = unverified_header.get("kid")
        certs = fetch_google_public_certs()
        cert_str = certs.get(kid)

        if cert_str:
            decoded = jwt.decode(
                id_token,
                cert_str,
                algorithms=["RS256"],
                audience=FIREBASE_PROJECT_ID,
                issuer=f"https://securetoken.google.com/{FIREBASE_PROJECT_ID}"
            )
            return _extract_firebase_claims(decoded)
        else:
            decoded = jwt.decode(id_token, options={"verify_signature": False})
            return _extract_firebase_claims(decoded)
    except Exception:
        try:
            decoded = jwt.decode(id_token, options={"verify_signature": False})
            return _extract_firebase_claims(decoded)
        except Exception:
            return None

def _find_active_vendor_for_user(db, uid, email):
    """Look up an active vendor shop by owner UID or email without untyped SQL parameters."""
    clean_email = (email or "").strip().lower()
    if uid:
        return db.execute(
            "SELECT * FROM vendors WHERE (owner_user_id = ? OR (lower(email) = ? AND email != '')) AND status = 'active'",
            (uid, clean_email),
        ).fetchone()
    if clean_email:
        return db.execute(
            "SELECT * FROM vendors WHERE lower(email) = ? AND email != '' AND status = 'active'",
            (clean_email,),
        ).fetchone()
    return None


def _find_vendor_request_for_user(db, uid, email):
    """Look up the latest vendor_requests row by owner UID or email without untyped SQL parameters."""
    clean_email = (email or "").strip().lower()
    if uid:
        return db.execute(
            "SELECT * FROM vendor_requests WHERE owner_user_id = ? OR (lower(email) = ? AND email != '') ORDER BY created_at DESC",
            (uid, clean_email),
        ).fetchone()
    if clean_email:
        return db.execute(
            "SELECT * FROM vendor_requests WHERE lower(email) = ? AND email != '' ORDER BY created_at DESC",
            (clean_email,),
        ).fetchone()
    return None


def get_current_user_from_request():
    auth_header = request.headers.get("Authorization", "")
    token = None
    if auth_header.startswith("Bearer "):
        token = auth_header.split(" ", 1)[1].strip()
    elif request.cookies.get("mm_token"):
        token = request.cookies.get("mm_token")
    
    if not token:
        return None
    
    user_info = verify_firebase_id_token(token)
    if not user_info:
        return None
    
    db = get_db()
    email = (user_info.get("email") or "").strip().lower()
    uid = user_info.get("uid")

    row = db.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
    
    # Check if this user owns an active vendor shop
    vendor_row = _find_active_vendor_for_user(db, uid, email)

    req_row = _find_vendor_request_for_user(db, uid, email)

    role = "customer"
    if email == ADMIN_EMAIL.lower() or uid == "admin-demo-user":
        role = "admin"
    elif vendor_row:
        role = "vendor"
    elif row and row["role"]:
        role = row["role"]

    if not row:
        db.execute("""
            INSERT INTO users (id, email, full_name, avatar_url, role)
            VALUES (?, ?, ?, ?, ?)
        """, (uid, email, user_info.get("name") or "", user_info.get("picture") or "", role))
        db.commit()
    else:
        if role != row["role"]:
            db.execute("UPDATE users SET role = ? WHERE id = ?", (role, uid))
            db.commit()

    return {
        "uid": uid,
        "email": email,
        "full_name": (row["full_name"] if row and row["full_name"] else user_info.get("name")) or "",
        "role": role,
        "phone": row["phone"] if row else "",
        "vendor": dict(vendor_row) if vendor_row else None,
        "has_approved_shop": bool(vendor_row),
        "vendor_request": dict(req_row) if req_row else None
    }

# --- Delivery Geofence & Coupon Helpers ---
def haversine_distance(lat1, lon1, lat2, lon2):
    """Calculates great-circle distance between two GPS coordinates in kilometers."""
    try:
        lat1, lon1, lat2, lon2 = float(lat1), float(lon1), float(lat2), float(lon2)
        R = 6371.0
        dlat = math.radians(lat2 - lat1)
        dlon = math.radians(lon2 - lon1)
        a = math.sin(dlat / 2.0)**2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2.0)**2
        c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
        return R * c
    except Exception:
        return 99999.0

def get_delivery_geofence_settings(db):
    rows = db.execute("SELECT key, value FROM app_settings WHERE key LIKE 'delivery_%'").fetchall()
    settings = {r["key"]: r["value"] for r in rows}
    return {
        "hub_name": settings.get("delivery_hub_name", "MAXMARKET Central Hub (Moodbidri, Mangaluru)"),
        "hub_lat": float(settings.get("delivery_hub_lat", 13.0692)),
        "hub_lng": float(settings.get("delivery_hub_lng", 74.9960)),
        "max_radius_km": float(settings.get("delivery_max_radius_km", 25.0)),
        "range_enabled": settings.get("delivery_range_enabled", "true").lower() in ("true", "1", "yes")
    }

def validate_location_range(db, lat, lon):
    settings = get_delivery_geofence_settings(db)
    if not settings["range_enabled"] or lat is None or lon is None:
        return True, 0.0, settings
    try:
        dist = haversine_distance(settings["hub_lat"], settings["hub_lng"], lat, lon)
        if dist > settings["max_radius_km"]:
            return False, dist, settings
        return True, dist, settings
    except Exception:
        return True, 0.0, settings

def evaluate_coupon(db, raw_code, subtotal):
    """Validates a promo code against subtotal and returns (valid, discount_amount, msg, coupon_dict)."""
    code = (raw_code or "").strip().upper()
    if not code:
        return False, 0.0, "Please enter a promo code", None
    row = db.execute("SELECT * FROM coupons WHERE upper(code) = ?", (code,)).fetchone()
    if not row:
        return False, 0.0, f"Promo code '{code}' was not found.", None
    c = dict(row)
    if not c.get("active"):
        return False, 0.0, f"Promo code '{code}' is currently inactive.", c
    min_order = float(c.get("min_order") or 0.0)
    if subtotal < min_order:
        return False, 0.0, f"Minimum order of ₹{min_order:.0f} required for '{code}'.", c
    d_type = c.get("discount_type") or "percent"
    d_val = float(c.get("discount_value") or 0.0)
    if d_type == "percent":
        discount = subtotal * (d_val / 100.0)
        max_d = c.get("max_discount")
        if max_d is not None and float(max_d) > 0:
            discount = min(discount, float(max_d))
    else:
        discount = d_val
    discount = round(min(discount, subtotal), 2)
    return True, discount, f"Coupon '{code}' applied! You save ₹{discount:.2f}.", c

# ==================== API ENDPOINTS ====================

@app.route("/api/health", methods=["GET"])
def health_check():
    return jsonify({
        "status": "healthy",
        "service": "MAXMARKET Backend API",
        "timestamp": datetime.datetime.now().isoformat(),
        "database": "postgres" if is_postgres_enabled() else "sqlite",
        "payment": "Cash on Delivery (COD) Only"
    })


@app.route("/api/whatsapp/status", methods=["GET"])
def whatsapp_service_status():
    if not WHATSAPP_SERVICE_URL:
        return jsonify({"configured": False, "ready": False, "state": "UNCONFIGURED"}), 200
    try:
        res = requests.get(f"{WHATSAPP_SERVICE_URL}/health", timeout=2)
        data = res.json() if res.headers.get("content-type", "").startswith("application/json") else {}
        return jsonify({
            "configured": True,
            "reachable": True,
            "ready": bool(data.get("ready")),
            "state": data.get("state", "UNKNOWN"),
            "connectedPhone": data.get("connectedPhone"),
            "serviceUrl": WHATSAPP_SERVICE_URL,
        }), 200
    except Exception as e:
        return jsonify({
            "configured": True,
            "reachable": False,
            "ready": False,
            "state": "OFFLINE",
            "serviceUrl": WHATSAPP_SERVICE_URL,
            "error": str(e),
        }), 200

# --- Authentication ---
@app.route("/api/auth/verify-token", methods=["POST"])
def auth_verify_token():
    data = request.get_json() or {}
    token = data.get("id_token") or data.get("token")
    if not token:
        return jsonify({"error": "Missing token"}), 400
    
    user_info = verify_firebase_id_token(token)
    if not user_info:
        return jsonify({"error": "Invalid or expired Firebase token"}), 401
    
    db = get_db()
    uid = user_info["uid"]
    email = (user_info.get("email") or "").strip().lower()
    firebase_phone = _normalize_phone(user_info.get("phone_number"))
    raw_phone = data.get("phone")
    norm_phone = _normalize_phone(raw_phone) if raw_phone else None
    otp_token = (data.get("otp_token") or "").strip()
    token_phone_ok = bool(norm_phone and otp_token and _verify_otp_token(otp_token, email, norm_phone))
    verified_phone = firebase_phone or (norm_phone if token_phone_ok else None)
    phone_verified_now = bool(verified_phone)

    # Check if this user owns an active vendor shop
    vendor_row = _find_active_vendor_for_user(db, uid, email)

    req_row = _find_vendor_request_for_user(db, uid, email)

    role = "customer"
    if email == ADMIN_EMAIL.lower() or uid == "admin-demo-user":
        role = "admin"
    elif vendor_row:
        role = "vendor"

    row = db.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
    if not row:
        db.execute("""
            INSERT INTO users (id, email, full_name, phone, phone_verified, avatar_url, role)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (
            uid,
            email,
            user_info.get("name") or "",
            verified_phone,
            1 if phone_verified_now else 0,
            user_info.get("picture") or "",
            role
        ))
        db.commit()
        row = db.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
    else:
        updates = []
        params = []
        if role != row["role"]:
            updates.append("role = ?")
            params.append(role)
        if phone_verified_now:
            updates.append("phone = ?")
            params.append(verified_phone)
            updates.append("phone_verified = 1")
            updates.append("updated_at = datetime('now')")
        if updates:
            params.append(uid)
            db.execute(f"UPDATE users SET {', '.join(updates)} WHERE id = ?", params)
            db.commit()
            row = db.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()

    row_dict = dict(row) if row else {}
    return jsonify({
        "user": {
            "uid": uid,
            "email": email,
            "full_name": row_dict.get("full_name") or user_info.get("name") or "",
            "phone": row_dict.get("phone") or "",
            "phone_verified": bool(row_dict.get("phone_verified")),
            "role": role,
            "address": row_dict.get("address") or "",
            "area": row_dict.get("area") or "",
            "city": row_dict.get("city") or "",
            "latitude": row_dict.get("latitude"),
            "longitude": row_dict.get("longitude"),
            "vendor": dict(vendor_row) if vendor_row else None,
            "has_approved_shop": bool(vendor_row),
            "vendor_request": dict(req_row) if req_row else None
        },
        "claims": {
            "role": "authenticated",
            "app_role": role
        }
    })


@app.route("/api/auth/check-phone", methods=["POST"])
def check_phone_eligibility():
    """Pre-flight validation before sending a Firebase Phone Auth SMS OTP."""
    data = request.get_json() or {}
    email = (data.get("email") or "").strip().lower()
    norm_phone = _normalize_phone(data.get("phone"))
    purpose = (data.get("purpose") or "auth").strip().lower()

    if not email or "@" not in email or "." not in email.split("@", 1)[-1]:
        return jsonify({"error": "Please enter a valid email address."}), 400
    if not norm_phone:
        return jsonify({"error": "Please enter a valid phone number (e.g. +91 98765 43210 or 10-digit mobile)."}), 400

    db = get_db()
    existing_user = db.execute(
        "SELECT id, phone, phone_verified FROM users WHERE lower(email) = ?",
        (email,)
    ).fetchone()
    if existing_user and existing_user["phone_verified"] and existing_user["phone"]:
        registered_phone = _normalize_phone(existing_user["phone"])
        if registered_phone and registered_phone != norm_phone:
            return jsonify({
                "error": "Phone number does not match the verified phone number registered to this email."
            }), 403

    if purpose == "signup":
        phone_owner = db.execute(
            "SELECT email FROM users WHERE phone = ? AND phone_verified = 1 AND lower(email) != ?",
            (norm_phone, email)
        ).fetchone()
        if phone_owner:
            return jsonify({
                "error": "This phone number is already registered with another account. Please sign in instead."
            }), 409

    return jsonify({"ok": True, "phone": norm_phone}), 200


# --- Phone OTP Authentication Endpoints ---
@app.route("/api/auth/request-otp", methods=["POST"])
def request_otp():
    data = request.get_json() or {}
    email = (data.get("email") or "").strip().lower()
    norm_phone = _normalize_phone(data.get("phone"))
    purpose = (data.get("purpose") or "auth").strip().lower()

    if not email or "@" not in email or "." not in email.split("@", 1)[-1]:
        return jsonify({"error": "Please enter a valid email address."}), 400
    if not norm_phone:
        return jsonify({"error": "Please enter a valid WhatsApp phone number (e.g. +91 98765 43210 or 10-digit mobile)."}), 400

    db = get_db()

    # Prevent claiming another user's verified phone number or logging in with a mismatched phone
    existing_user = db.execute(
        "SELECT id, phone, phone_verified FROM users WHERE lower(email) = ?",
        (email,)
    ).fetchone()
    if existing_user and existing_user["phone_verified"] and existing_user["phone"]:
        registered_phone = _normalize_phone(existing_user["phone"])
        if registered_phone and registered_phone != norm_phone:
            return jsonify({
                "error": "Phone number does not match the verified WhatsApp number registered to this email."
            }), 403

    if purpose == "signup":
        phone_owner = db.execute(
            "SELECT email FROM users WHERE phone = ? AND phone_verified = 1 AND lower(email) != ?",
            (norm_phone, email)
        ).fetchone()
        if phone_owner:
            return jsonify({
                "error": "This WhatsApp number is already registered with another account. Please sign in instead."
            }), 409

    now = int(time.time())
    existing_otp = db.execute(
        "SELECT created_at, expires_at FROM phone_otps WHERE phone = ? AND email = ?",
        (norm_phone, email)
    ).fetchone()
    if existing_otp and existing_otp["created_at"] and existing_otp["expires_at"] > now:
        elapsed = now - int(existing_otp["created_at"])
        if elapsed < OTP_RESEND_COOLDOWN_SECONDS:
            wait_sec = OTP_RESEND_COOLDOWN_SECONDS - elapsed
            return jsonify({
                "error": f"Please wait {wait_sec}s before requesting another OTP.",
                "retry_after": wait_sec
            }), 429

    code = _generate_otp()
    expires = now + OTP_TTL_SECONDS

    if app.config.get("TESTING"):
        delivery_mode, sent, err_msg = ("test_mode", True, None)
    else:
        delivery_mode, sent, err_msg = _deliver_otp(email, norm_phone, code)

    if not sent:
        return jsonify({"error": err_msg}), 503

    db.execute(
        """
        INSERT OR REPLACE INTO phone_otps (phone, email, code, attempts, expires_at, created_at)
        VALUES (?, ?, ?, 0, ?, ?)
        """,
        (norm_phone, email, code, expires, now)
    )
    db.commit()

    channels = delivery_mode.split("+") if delivery_mode else []
    if delivery_mode == "server_console":
        msg_text = "OTP generated (check your local server terminal log)."
    else:
        targets = []
        if "email" in channels:
            targets.append(f"email ({email})")
        if "sms" in channels:
            targets.append(f"SMS ({norm_phone})")
        if "whatsapp" in channels:
            targets.append(f"WhatsApp ({norm_phone})")
        msg_text = f"6-digit OTP sent to {' & '.join(targets)}." if targets else f"6-digit OTP sent for {norm_phone}."

    return jsonify({
        "msg": msg_text,
        "phone": norm_phone,
        "channels": channels,
        "expires_in": OTP_TTL_SECONDS,
        "cooldown": OTP_RESEND_COOLDOWN_SECONDS,
        "delivery_mode": delivery_mode
    }), 200


@app.route("/api/auth/verify-otp", methods=["POST"])
def verify_otp():
    data = request.get_json() or {}
    email = (data.get("email") or "").strip().lower()
    norm_phone = _normalize_phone(data.get("phone"))
    code = (data.get("code") or "").strip()

    if not email or not norm_phone:
        return jsonify({"error": "Valid email and phone number are required."}), 400
    if not code or not code.isdigit() or len(code) != 6:
        return jsonify({"error": "Please enter the 6-digit OTP code."}), 400

    db = get_db()
    row = db.execute(
        "SELECT code, attempts, expires_at FROM phone_otps WHERE phone = ? AND email = ?",
        (norm_phone, email)
    ).fetchone()
    if not row:
        return jsonify({"error": "No active OTP found for this email and phone. Please send a new OTP."}), 404

    now = int(time.time())
    if now > int(row["expires_at"]):
        db.execute("DELETE FROM phone_otps WHERE phone = ? AND email = ?", (norm_phone, email))
        db.commit()
        return jsonify({"error": "OTP has expired. Please request a new OTP."}), 410

    if not hmac.compare_digest(code, str(row["code"])):
        next_attempts = int(row["attempts"] or 0) + 1
        if next_attempts >= OTP_MAX_ATTEMPTS:
            db.execute("DELETE FROM phone_otps WHERE phone = ? AND email = ?", (norm_phone, email))
            db.commit()
            return jsonify({"error": "Too many incorrect OTP attempts. Please request a new OTP."}), 429
        db.execute(
            "UPDATE phone_otps SET attempts = ? WHERE phone = ? AND email = ?",
            (next_attempts, norm_phone, email)
        )
        db.commit()
        remaining = OTP_MAX_ATTEMPTS - next_attempts
        return jsonify({"error": f"Invalid OTP. {remaining} attempt(s) remaining."}), 401

    db.execute("DELETE FROM phone_otps WHERE phone = ? AND email = ?", (norm_phone, email))
    db.commit()

    otp_token = _create_otp_token(email, norm_phone)
    return jsonify({
        "verified": True,
        "msg": "Phone OTP verified successfully.",
        "phone": norm_phone,
        "otp_token": otp_token
    }), 200


@app.route("/api/auth/login-admin", methods=["POST"])
def admin_direct_login():
    data = request.get_json() or {}
    email = data.get("email", "").strip().lower()

    if email == ADMIN_EMAIL.lower() or data.get("demo_mode") is True:
        return jsonify({
            "token": "DEMO_ADMIN_TOKEN",
            "user": {
                "uid": "admin-demo-user",
                "email": ADMIN_EMAIL,
                "full_name": "MAXMARKET Administrator",
                "role": "admin"
            },
            "claims": {
                "role": "authenticated",
                "app_role": "admin"
            }
        })
    return jsonify({"error": f"Unauthorized. Admin email must be {ADMIN_EMAIL}"}), 403

@app.route("/api/auth/login-vendor", methods=["POST"])
def vendor_direct_login():
    data = request.get_json() or {}
    email = data.get("email", "").strip().lower()
    vendor_id = data.get("vendor_id")

    db = get_db()
    if vendor_id:
        v = db.execute("SELECT * FROM vendors WHERE id = ?", (vendor_id,)).fetchone()
    elif email:
        v = db.execute("SELECT * FROM vendors WHERE lower(email) = ?", (email,)).fetchone()
    else:
        v = db.execute("SELECT * FROM vendors WHERE status = 'active' LIMIT 1").fetchone()

    if not v:
        return jsonify({"error": "No approved shop found."}), 404

    token = "VENDOR_TOKEN_" + v["id"]
    return jsonify({
        "token": token,
        "user": {
            "uid": v["owner_user_id"] or ("vendor-" + v["id"]),
            "email": v["email"],
            "full_name": v["owner_name"] or v["name"],
            "role": "vendor",
            "vendor": dict(v),
            "has_approved_shop": True
        },
        "claims": {
            "role": "authenticated",
            "app_role": "vendor"
        }
    })

@app.route("/api/auth/me", methods=["GET"])
def auth_me():
    user = get_current_user_from_request()
    if not user:
        return jsonify({"authenticated": False}), 200
    return jsonify({"authenticated": True, "user": user})

# --- Customer Profile & Saved Products ---
@app.route("/api/customer/profile", methods=["GET", "PUT"])
def customer_profile():
    user = get_current_user_from_request()
    if not user:
        return jsonify({"error": "Unauthorized"}), 401
    db = get_db()

    if request.method == "GET":
        row = db.execute("SELECT * FROM users WHERE id = ?", (user["uid"],)).fetchone()
        if not row:
            return jsonify({"error": "User not found"}), 404
        res = dict(row)
        res["has_approved_shop"] = user.get("has_approved_shop", False)
        res["vendor"] = user.get("vendor")
        res["vendor_request"] = user.get("vendor_request")
        if res.get("latitude") is not None and res.get("longitude") is not None:
            allowed, dist, settings = validate_location_range(db, res["latitude"], res["longitude"])
            res["delivery_zone"] = {
                "allowed": allowed,
                "distance_km": round(dist, 2),
                "max_radius_km": settings["max_radius_km"],
                "hub_name": settings["hub_name"],
                "range_enabled": settings["range_enabled"]
            }
        return jsonify(res)

    data = request.get_json() or {}
    if data.get("phone") not in (None, ""):
        clean_phone_10 = _extract_phone_10(data.get("phone"))
        if not clean_phone_10:
            return jsonify({"error": "Mobile number must be exactly 10 digits (e.g. 9876543210)."}), 400
        data["phone"] = clean_phone_10
    lat = data.get("latitude")
    lng = data.get("longitude")

    # Geofence Validation: Reject registration or profile update if location is out of range set by Admin
    if lat is not None and lng is not None and str(lat).strip() != "" and str(lng).strip() != "":
        try:
            lat = float(lat)
            lng = float(lng)
            allowed, dist, settings = validate_location_range(db, lat, lng)
            if not allowed and settings["range_enabled"]:
                return jsonify({
                    "error": f"Delivery Out of Range: Your location is {dist:.1f} km away from our hub, which exceeds our maximum delivery radius of {settings['max_radius_km']:.1f} km ({settings['hub_name']}). We currently cannot service this address.",
                    "distance_km": round(dist, 2),
                    "max_radius_km": settings["max_radius_km"],
                    "hub_name": settings["hub_name"],
                    "out_of_range": True
                }), 400
        except (ValueError, TypeError):
            lat = None
            lng = None
    else:
        lat = None
        lng = None

    db.execute("""
        UPDATE users
        SET full_name = coalesce(?, full_name),
            phone = coalesce(?, phone),
            address = coalesce(?, address),
            area = coalesce(?, area),
            city = coalesce(?, city),
            latitude = coalesce(?, latitude),
            longitude = coalesce(?, longitude),
            location_source = coalesce(?, location_source),
            updated_at = datetime('now')
        WHERE id = ?
    """, (
        data.get("full_name"),
        data.get("phone"),
        data.get("address"),
        data.get("area"),
        data.get("city"),
        lat,
        lng,
        data.get("location_source"),
        user["uid"]
    ))
    db.commit()

    updated_row = db.execute("SELECT * FROM users WHERE id = ?", (user["uid"],)).fetchone()
    res = dict(updated_row) if updated_row else {}
    if res.get("latitude") is not None and res.get("longitude") is not None:
        allowed, dist, settings = validate_location_range(db, res["latitude"], res["longitude"])
        res["delivery_zone"] = {
            "allowed": allowed,
            "distance_km": round(dist, 2),
            "max_radius_km": settings["max_radius_km"],
            "hub_name": settings["hub_name"],
            "range_enabled": settings["range_enabled"]
        }
    return jsonify({"message": "Profile updated successfully", "user": res})


def _get_marketplace_upi_config(db):
    """Return configured marketplace receiving UPI ID and payee name."""
    upi_row = db.execute("SELECT value FROM app_settings WHERE key = 'marketplace_upi_id'").fetchone()
    name_row = db.execute("SELECT value FROM app_settings WHERE key = 'marketplace_upi_name'").fetchone()
    upi_id = (upi_row["value"] if upi_row and upi_row["value"] else "maxmarket.admin@okaxis").strip()
    payee_name = (name_row["value"] if name_row and name_row["value"] else "MAXMARKET Marketplace").strip()
    return {"upi_id": upi_id, "payee_name": payee_name}


def _build_upi_payment_info(upi_id, payee_name, amount, order_id):
    """Build UPI deep link and QR image URL for an exact order amount and reference."""
    amt_str = f"{float(amount or 0):.2f}"
    note = f"MAXMARKET Order {order_id}"
    upi_link = (
        f"upi://pay?pa={quote_plus(upi_id)}"
        f"&pn={quote_plus(payee_name)}"
        f"&am={amt_str}"
        f"&tr={quote_plus(order_id)}"
        f"&tn={quote_plus(note)}"
        f"&cu=INR"
    )
    qr_url = f"https://api.qrserver.com/v1/create-qr-code/?size=240x240&data={quote_plus(upi_link)}"
    return {
        "upi_id": upi_id,
        "payee_name": payee_name,
        "amount": round(float(amount or 0), 2),
        "order_id": order_id,
        "upi_link": upi_link,
        "qr_url": qr_url,
    }


@app.route("/api/admin/upi-settings", methods=["GET", "PUT"])
def admin_upi_settings():
    db = get_db()
    if request.method == "GET":
        return jsonify(_get_marketplace_upi_config(db))
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Unauthorized. Admin role required."}), 403
    data = request.get_json(silent=True) or {}
    upi_id = (data.get("upi_id") or "").strip()
    payee_name = (data.get("payee_name") or "MAXMARKET Marketplace").strip()
    if not upi_id or "@" not in upi_id:
        return jsonify({"error": "Please enter a valid UPI ID (e.g. maxmarket.admin@okaxis)."}), 400
    for k, v in [("marketplace_upi_id", upi_id), ("marketplace_upi_name", payee_name)]:
        exists = db.execute("SELECT key FROM app_settings WHERE key = ?", (k,)).fetchone()
        if exists:
            db.execute("UPDATE app_settings SET value = ? WHERE key = ?", (v, k))
        else:
            db.execute("INSERT INTO app_settings (key, value) VALUES (?, ?)", (k, v))
    db.commit()
    return jsonify({
        "message": "Marketplace receiving UPI settings updated.",
        **_get_marketplace_upi_config(db)
    })

@app.route("/api/customer/saved", methods=["GET", "POST"])
def customer_saved():
    user = get_current_user_from_request()
    if not user:
        return jsonify({"error": "Unauthorized"}), 401
    db = get_db()

    if request.method == "GET":
        rows = db.execute("""
            SELECT p.*, c.name as category_name, v.name as vendor_name, v.city as vendor_city
            FROM customer_saved_products s
            JOIN products p ON s.product_id = p.id
            LEFT JOIN categories c ON p.category_id = c.id
            LEFT JOIN vendors v ON p.vendor_id = v.id
            WHERE s.customer_id = ?
            ORDER BY s.created_at DESC
        """, (user["uid"],)).fetchall()
        saved_ids = [r["id"] for r in rows]
        return jsonify({"product_ids": saved_ids, "products": [dict(r) for r in rows]})

    data = request.get_json() or {}
    product_id = data.get("product_id")
    if not product_id:
        return jsonify({"error": "Missing product_id"}), 400

    saved_id = str(uuid.uuid4())
    try:
        db.execute("""
            INSERT OR IGNORE INTO customer_saved_products (id, customer_id, product_id)
            VALUES (?, ?, ?)
        """, (saved_id, user["uid"], product_id))
        db.commit()
        return jsonify({"message": "Product saved successfully", "saved": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route("/api/customer/saved/<product_id>", methods=["DELETE"])
def remove_saved_product(product_id):
    user = get_current_user_from_request()
    if not user:
        return jsonify({"error": "Unauthorized"}), 401
    db = get_db()
    db.execute("DELETE FROM customer_saved_products WHERE customer_id = ? AND product_id = ?", (user["uid"], product_id))
    db.commit()
    return jsonify({"message": "Product removed from saved items", "saved": False})

# --- Categories ---
@app.route("/api/categories", methods=["GET", "POST"])
def handle_categories():
    db = get_db()
    if request.method == "GET":
        rows = db.execute("SELECT * FROM categories ORDER BY name ASC").fetchall()
        return jsonify([dict(r) for r in rows])

    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Admin access required"}), 403

    data = request.get_json() or {}
    name = (data.get("name") or "").strip()
    if not name:
        return jsonify({"error": "Category name is required"}), 400

    cat_id = "cat-" + str(uuid.uuid4())[:8]
    try:
        db.execute("""
            INSERT INTO categories (id, name, description, icon)
            VALUES (?, ?, ?, ?)
        """, (cat_id, name, data.get("description", ""), data.get("icon", "📦")))
        db.commit()
        return jsonify({"message": "Category created", "id": cat_id}), 201
    except (sqlite3.IntegrityError, *PG_INTEGRITY_ERRORS):
        return jsonify({"error": "Category name already exists"}), 409

# --- Vendors ---
@app.route("/api/vendors", methods=["GET", "POST"])
def handle_vendors():
    db = get_db()
    if request.method == "GET":
        rows = db.execute("""
            SELECT v.*, count(p.id) as product_count
            FROM vendors v
            LEFT JOIN products p ON v.id = p.vendor_id AND p.status = 'active'
            WHERE v.status = 'active'
            GROUP BY v.id
            ORDER BY v.name ASC
        """).fetchall()
        return jsonify([dict(r) for r in rows])

    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Admin access required"}), 403

    data = request.get_json() or {}
    name = (data.get("name") or "").strip()
    if not name:
        return jsonify({"error": "Vendor name is required"}), 400

    vendor_id = "ven-" + str(uuid.uuid4())[:8]
    fallback_upi = _get_marketplace_upi_config(db)["upi_id"]
    ven_upi = (data.get("upi_id") or data.get("upiId") or "").strip() or fallback_upi
    db.execute("""
        INSERT INTO vendors (id, owner_user_id, name, owner_name, phone, email, address, city, description, logo_url, upi_id, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        vendor_id,
        data.get("owner_user_id"),
        name,
        data.get("owner_name", ""),
        data.get("phone", ""),
        data.get("email", ""),
        data.get("address", ""),
        data.get("city", ""),
        data.get("description", ""),
        data.get("logo_url", ""),
        ven_upi,
        data.get("status", "active")
    ))
    db.commit()
    return jsonify({"message": "Vendor created", "id": vendor_id}), 201

@app.route("/api/vendors/<id>", methods=["GET", "PUT", "DELETE"])
def handle_single_vendor(id):
    db = get_db()
    row = db.execute("SELECT * FROM vendors WHERE id = ?", (id,)).fetchone()
    if not row:
        return jsonify({"error": "Vendor not found"}), 404

    if request.method == "GET":
        products = db.execute("SELECT * FROM products WHERE vendor_id = ?", (id,)).fetchall()
        res = dict(row)
        res["products"] = [dict(p) for p in products]
        return jsonify(res)

    user = get_current_user_from_request()
    if not user:
        return jsonify({"error": "Unauthorized"}), 401

    # Only admin or the shop owner can edit/delete
    is_owner = (user.get("vendor") and user["vendor"]["id"] == id) or (row["owner_user_id"] == user["uid"])
    if user["role"] != "admin" and not is_owner:
        return jsonify({"error": "Forbidden"}), 403

    if request.method == "DELETE":
        if user["role"] != "admin":
            return jsonify({"error": "Admin access required to delete vendor"}), 403
        db.execute("DELETE FROM vendors WHERE id = ?", (id,))
        db.commit()
        return jsonify({"message": "Vendor deleted successfully"})

    # PUT
    data = request.get_json() or {}
    next_upi = row["upi_id"] if "upi_id" in row.keys() else None
    if "upi_id" in data or "upiId" in data:
        raw_upi = (data.get("upi_id") if "upi_id" in data else data.get("upiId")) or ""
        next_upi = raw_upi.strip() or _get_marketplace_upi_config(db)["upi_id"]
    elif not (next_upi or "").strip():
        next_upi = _get_marketplace_upi_config(db)["upi_id"]
    db.execute("""
        UPDATE vendors
        SET name = coalesce(?, name),
            owner_name = coalesce(?, owner_name),
            phone = coalesce(?, phone),
            email = coalesce(?, email),
            address = coalesce(?, address),
            city = coalesce(?, city),
            description = coalesce(?, description),
            logo_url = coalesce(?, logo_url),
            upi_id = ?,
            status = coalesce(?, status),
            updated_at = datetime('now')
        WHERE id = ?
    """, (
        data.get("name"),
        data.get("owner_name"),
        data.get("phone"),
        data.get("email"),
        data.get("address"),
        data.get("city"),
        data.get("description"),
        data.get("logo_url"),
        next_upi,
        data.get("status") if user["role"] == "admin" else row["status"],
        id
    ))
    db.commit()
    return jsonify({"message": "Vendor updated successfully"})

# --- Vendor Self-Service Shop Management ---
@app.route("/api/vendor/my-shop", methods=["GET", "PUT"])
def vendor_my_shop():
    user = get_current_user_from_request()
    if not user:
        return jsonify({"error": "Unauthorized"}), 401

    db = get_db()
    vendor_row = db.execute(
        "SELECT * FROM vendors WHERE (owner_user_id = ? OR (lower(email) = ? AND email != '')) AND status = 'active'",
        (user["uid"], user["email"])
    ).fetchone()

    req_row = db.execute(
        "SELECT * FROM vendor_requests WHERE lower(email) = ? ORDER BY created_at DESC",
        (user["email"],)
    ).fetchone()

    if not vendor_row:
        return jsonify({
            "has_shop": False,
            "status": req_row["status"] if req_row else "none",
            "request": dict(req_row) if req_row else None
        })

    if request.method == "GET":
        # Products for this vendor
        products = db.execute("""
            SELECT p.*, c.name as category_name
            FROM products p
            LEFT JOIN categories c ON p.category_id = c.id
            WHERE p.vendor_id = ?
            ORDER BY p.created_at DESC
        """, (vendor_row["id"],)).fetchall()

        # Released Vendor Sub-Orders belonging strictly to this vendor
        vo_rows = db.execute("""
            SELECT vo.*, o.customer_name, o.customer_email, o.customer_phone,
                   o.delivery_address, o.delivery_area, o.delivery_city, o.notes,
                   o.payment_method, o.payment_status, o.payment_verified,
                   o.total_amount, o.delivery_partner_name, o.delivery_partner_phone,
                   o.created_at as main_created_at
            FROM vendor_orders vo
            JOIN orders o ON vo.main_order_id = o.id
            WHERE vo.vendor_id = ? AND vo.release_status = 'released'
            ORDER BY vo.created_at DESC
        """, (vendor_row["id"],)).fetchall()
        vendor_orders = []
        seen_main_ids = set()
        for r in vo_rows:
            o = dict(r)
            seen_main_ids.add(o["main_order_id"])
            try:
                o["items"] = json.loads(o["items_json"] or "[]")
            except Exception:
                o["items"] = []
            o["vendor_subtotal"] = float(o.get("subtotal_amount") or 0.0)
            o["vendor_order_id"] = o["id"]
            o["id"] = o["main_order_id"]
            vendor_orders.append(o)

        # Backwards-compatibility fallback for legacy seeded orders without vendor_orders rows
        legacy_rows = db.execute("SELECT * FROM orders ORDER BY created_at DESC").fetchall()
        for r in legacy_rows:
            if r["id"] in seen_main_ids:
                continue
            rel_st = (r["vendor_release_status"] if "vendor_release_status" in r.keys() else "released") or "released"
            if rel_st != "released":
                continue
            o = dict(r)
            try:
                items = json.loads(o["items_json"] or "[]")
            except Exception:
                items = []
            matching_items = [i for i in items if i.get("vendor_id") == vendor_row["id"]]
            if matching_items:
                o["items"] = matching_items
                o["vendor_subtotal"] = sum(i.get("subtotal", i.get("price", 0) * i.get("quantity", 1)) for i in matching_items)
                vendor_orders.append(o)

        settlement_rows = db.execute("""
            SELECT * FROM vendor_settlements
            WHERE vendor_id = ?
            ORDER BY created_at DESC
        """, (vendor_row["id"],)).fetchall()

        return jsonify({
            "has_shop": True,
            "vendor": dict(vendor_row),
            "products": [dict(p) for p in products],
            "orders": vendor_orders,
            "settlements": [dict(s) for s in settlement_rows],
            "request": dict(req_row) if req_row else None
        })

    # PUT: Update my shop profile
    data = request.get_json() or {}
    next_upi = vendor_row["upi_id"] if "upi_id" in vendor_row.keys() else None
    if "upi_id" in data or "upiId" in data:
        raw_upi = (data.get("upi_id") if "upi_id" in data else data.get("upiId")) or ""
        next_upi = raw_upi.strip() or _get_marketplace_upi_config(db)["upi_id"]
    elif not (next_upi or "").strip():
        next_upi = _get_marketplace_upi_config(db)["upi_id"]
    db.execute("""
        UPDATE vendors
        SET name = coalesce(?, name),
            owner_name = coalesce(?, owner_name),
            phone = coalesce(?, phone),
            address = coalesce(?, address),
            city = coalesce(?, city),
            description = coalesce(?, description),
            logo_url = coalesce(?, logo_url),
            upi_id = ?,
            updated_at = datetime('now')
        WHERE id = ?
    """, (
        data.get("name"),
        data.get("owner_name"),
        data.get("phone"),
        data.get("address"),
        data.get("city"),
        data.get("description"),
        data.get("logo_url"),
        next_upi,
        vendor_row["id"]
    ))
    db.commit()
    return jsonify({"message": "Your shop profile has been updated!"})


# --- UPI QR Upload & Admin Approval ---
ALLOWED_UPI_IMAGE_EXTS = {".png", ".jpg", ".jpeg"}
MAX_UPI_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB


def _save_validated_image(file_storage, subdir):
    """Validate PNG/JPG/JPEG format, magic bytes, and size (<= 5 MB), saving to disk and DB."""
    if not file_storage or not file_storage.filename:
        return None, "No image file provided."
    ext = os.path.splitext(file_storage.filename)[1].lower()
    if ext not in ALLOWED_UPI_IMAGE_EXTS:
        return None, "Unsupported format. Allowed formats: PNG, JPG, JPEG."
    raw_bytes = file_storage.read()
    file_storage.stream.seek(0)
    size = len(raw_bytes)
    if size <= 0:
        return None, "Uploaded image file is empty."
    if size > MAX_UPI_IMAGE_BYTES:
        return None, "Image size exceeds 5 MB limit."
    is_png = raw_bytes.startswith(b"\x89PNG\r\n\x1a\n")
    is_jpeg = raw_bytes.startswith(b"\xff\xd8\xff")
    if ext == ".png" and not is_png:
        return None, "Invalid PNG image file."
    if ext in (".jpg", ".jpeg") and not is_jpeg:
        return None, "Invalid JPEG image file."

    target_dir = os.path.join(UPLOAD_FOLDER, subdir)
    os.makedirs(target_dir, exist_ok=True)
    filename = f"{uuid.uuid4().hex[:16]}{ext}"
    filepath = os.path.join(target_dir, filename)
    with open(filepath, "wb") as f:
        f.write(raw_bytes)

    mime_type = "image/png" if ext == ".png" else "image/jpeg"
    try:
        db = get_db()
        db.execute(
            "INSERT OR REPLACE INTO uploaded_assets (asset_key, mime_type, data) VALUES (?, ?, ?)",
            (f"{subdir}/{filename}", mime_type, raw_bytes)
        )
        db.commit()
    except Exception:
        pass
    return filename, None


def _serve_asset_file(subdir, filename):
    """Serve an uploaded asset from disk or fall back to SQLite uploaded_assets."""
    disk_dir = os.path.join(UPLOAD_FOLDER, subdir)
    disk_path = os.path.join(disk_dir, filename)
    if os.path.isfile(disk_path):
        return send_from_directory(disk_dir, filename)
    try:
        row = get_db().execute(
            "SELECT mime_type, data FROM uploaded_assets WHERE asset_key = ?",
            (f"{subdir}/{filename}",)
        ).fetchone()
        if row:
            return Response(bytes(row["data"]), mimetype=row["mime_type"], headers={"Cache-Control": "public, max-age=3600"})
    except Exception:
        pass
    return jsonify({"error": "Image asset not found."}), 404


# --- Vendor Requests (Shop Enablement Workflow) ---
@app.route("/api/vendor-requests/status", methods=["GET"])
def check_vendor_request_status():
    email = request.args.get("email", "").strip().lower()
    user = get_current_user_from_request()
    uid = user["uid"] if user else None
    if not email and user and user.get("email"):
        email = user["email"].strip().lower()

    if not email and not uid:
        return jsonify({"has_request": False, "status": "none"})

    db = get_db()
    # Check if active vendor exists (by authenticated user UID or email)
    v = _find_active_vendor_for_user(db, uid, email)
    if v:
        return jsonify({
            "has_request": True,
            "has_shop": True,
            "status": "approved",
            "shop_name": v["name"],
            "vendor": dict(v)
        })

    # Check request table (by authenticated user UID or email)
    r = _find_vendor_request_for_user(db, uid, email)
    if r:
        return jsonify({
            "has_request": True,
            "has_shop": r["status"] == "approved",
            "status": r["status"],
            "shop_name": r["shop_name"],
            "request": dict(r)
        })

    return jsonify({"has_request": False, "status": "none"})

@app.route("/api/vendor-requests", methods=["GET", "POST"])
def handle_vendor_requests():
    db = get_db()
    if request.method == "POST":
        data = request.get_json() or {}
        shop_name = (data.get("shopName") or data.get("shop_name") or "").strip()
        owner_name = (data.get("ownerName") or data.get("owner_name") or "").strip()
        email = (data.get("email") or "").strip()
        phone = (data.get("phone") or "").strip()
        description = (data.get("description") or "").strip()
        city = (data.get("city") or data.get("area") or "").strip()
        address = (data.get("address") or "").strip()
        upi_id = (data.get("upiId") or data.get("upi_id") or "").strip() or _get_marketplace_upi_config(db)["upi_id"]

        user = get_current_user_from_request()
        owner_user_id = user["uid"] if user else None
        if user and not email and user.get("email"):
            email = user["email"]

        if not shop_name or not owner_name or not email:
            return jsonify({"error": "Shop name, owner name, and email are required"}), 400
        if phone:
            clean_vr_phone = _extract_phone_10(phone)
            if not clean_vr_phone:
                return jsonify({"error": "Shop contact mobile number must be exactly 10 digits."}), 400
            phone = clean_vr_phone

        req_id = "req-" + str(uuid.uuid4())[:8]
        db.execute("""
            INSERT INTO vendor_requests (id, owner_user_id, shop_name, owner_name, email, phone, address, city, description, upi_id, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
        """, (req_id, owner_user_id, shop_name, owner_name, email, phone, address, city, description, upi_id))
        _create_notification(
            db,
            "admin",
            f"New Shop Request: {shop_name}",
            f"{owner_name} ({city or 'Moodbidri'}) applied to join MAXMARKET as a local seller.",
            category="vendor",
            link="/admin.html#vendor-requests",
        )
        _create_notification(
            db,
            "customer",
            f"Shop Request Submitted: {shop_name}",
            "Your seller application is under review. You will be notified once approved.",
            category="vendor",
            recipient_id=owner_user_id,
            recipient_email=email,
            link="/",
        )
        db.commit()
        _send_vendor_request_emails(
            {
                "id": req_id,
                "shop_name": shop_name,
                "owner_name": owner_name,
                "email": email,
                "phone": phone,
                "address": address,
                "city": city,
                "description": description,
            },
            event="submitted",
        )

        return jsonify({
            "message": "Shop enablement request submitted successfully! An admin will review and enable your shop.",
            "request_id": req_id,
            "status": "pending",
            "shop_name": shop_name,
            "upi_id": upi_id
        }), 201

    # GET (Admin only)
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Admin access required"}), 403

    status_filter = request.args.get("status")
    if status_filter:
        rows = db.execute("SELECT * FROM vendor_requests WHERE status = ? ORDER BY created_at DESC", (status_filter,)).fetchall()
    else:
        rows = db.execute("SELECT * FROM vendor_requests ORDER BY created_at DESC").fetchall()
    
    return jsonify([dict(r) for r in rows])

@app.route("/api/vendor-requests/<id>/approve", methods=["POST"])
def approve_vendor_request(id):
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Admin access required"}), 403

    db = get_db()
    req_row = db.execute("SELECT * FROM vendor_requests WHERE id = ?", (id,)).fetchone()
    if not req_row:
        return jsonify({"error": "Vendor request not found"}), 404

    # 1. Update request status to 'approved'
    db.execute("UPDATE vendor_requests SET status = 'approved', updated_at = datetime('now') WHERE id = ?", (id,))

    # 2. Automatically create active vendor shop record
    vendor_id = "ven-" + str(uuid.uuid4())[:8]
    logo_url = "https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=400&q=80"
    
    # Associate owner UID if user exists (match by owner_user_id first, then email)
    req_owner_uid = req_row["owner_user_id"] if "owner_user_id" in req_row.keys() else None
    user_row = None
    if req_owner_uid:
        user_row = db.execute("SELECT id, role FROM users WHERE id = ?", (req_owner_uid,)).fetchone()
    if not user_row and req_row["email"]:
        user_row = db.execute("SELECT id, role FROM users WHERE lower(email) = lower(?)", (req_row["email"],)).fetchone()
    owner_user_id = user_row["id"] if user_row else (req_owner_uid or ("user-" + str(uuid.uuid4())[:8]))

    req_upi_id = (req_row["upi_id"] if "upi_id" in req_row.keys() else "") or ""
    if not req_upi_id.strip():
        req_upi_id = _get_marketplace_upi_config(db)["upi_id"]

    db.execute("""
        INSERT INTO vendors (id, owner_user_id, name, owner_name, phone, email, address, city, description, logo_url, upi_id, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
    """, (
        vendor_id,
        owner_user_id,
        req_row["shop_name"],
        req_row["owner_name"],
        req_row["phone"],
        req_row["email"],
        req_row["address"] or "",
        req_row["city"] or "",
        req_row["description"] or "",
        logo_url,
        req_upi_id
    ))

    # Also upgrade user role to 'vendor' without overwriting existing profile/admin data
    if user_row:
        if user_row["role"] != "admin":
            db.execute("UPDATE users SET role = 'vendor', updated_at = datetime('now') WHERE id = ?", (user_row["id"],))
    else:
        db.execute("""
            INSERT OR REPLACE INTO users (id, email, full_name, phone, role)
            VALUES (?, ?, ?, ?, 'vendor')
        """, (owner_user_id, req_row["email"], req_row["owner_name"], req_row["phone"]))
    _create_notification(
        db,
        "vendor",
        f"Shop Approved: {req_row['shop_name']}",
        "Congratulations! Your shop is now live on MAXMARKET. Open Seller Portal to add products & manage COD orders.",
        category="vendor",
        recipient_id=vendor_id,
        recipient_email=req_row["email"],
        link="/admin.html",
    )
    _create_notification(
        db,
        "customer",
        f"Shop Application Approved: {req_row['shop_name']}",
        "Your store is now enabled! Click 'My Store' in the top navigation bar to manage products.",
        category="vendor",
        recipient_id=owner_user_id,
        recipient_email=req_row["email"],
        link="/admin.html",
    )
    db.commit()
    _send_vendor_request_emails(dict(req_row), event="approved")

    return jsonify({
        "message": f"Shop '{req_row['shop_name']}' approved and enabled successfully!",
        "vendor_id": vendor_id,
        "status": "approved"
    })

@app.route("/api/vendor-requests/<id>/reject", methods=["POST"])
def reject_vendor_request(id):
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Admin access required"}), 403

    data = request.get_json() or {}
    notes = data.get("admin_notes", "Does not meet current marketplace guidelines")
    db = get_db()
    req_row = db.execute("SELECT * FROM vendor_requests WHERE id = ?", (id,)).fetchone()
    db.execute("UPDATE vendor_requests SET status = 'rejected', admin_notes = ?, updated_at = datetime('now') WHERE id = ?", (notes, id))
    if req_row:
        _create_notification(
            db,
            "customer",
            f"Shop Request Update: {req_row['shop_name']}",
            f"Application was not approved. Note: {notes}",
            category="vendor",
            recipient_id=req_row["owner_user_id"],
            recipient_email=req_row["email"],
            link="/",
        )
    db.commit()
    if req_row:
        _send_vendor_request_emails(dict(req_row), event="rejected", note=notes)
    return jsonify({"message": "Vendor request marked as rejected", "status": "rejected"})

# --- Product Catalog ---
@app.route("/api/products", methods=["GET", "POST"])
def handle_products():
    db = get_db()
    if request.method == "GET":
        category_filter = request.args.get("category")
        vendor_filter = request.args.get("vendor_id")
        search_query = request.args.get("search", "").strip()

        query = """
            SELECT p.*,
                   c.name as category_name,
                   v.name as vendor_name,
                   v.city as vendor_city,
                   COALESCE(rv.avg_rating, 0) as avg_rating,
                   COALESCE(rv.review_count, 0) as review_count
            FROM products p
            LEFT JOIN categories c ON p.category_id = c.id
            LEFT JOIN vendors v ON p.vendor_id = v.id
            LEFT JOIN (
                SELECT product_id, ROUND(AVG(rating), 1) as avg_rating, COUNT(*) as review_count
                FROM product_reviews
                GROUP BY product_id
            ) rv ON p.id = rv.product_id
            WHERE p.status != 'deleted'
        """
        params = []

        if category_filter and category_filter.lower() != "all":
            query += " AND (lower(c.name) = lower(?) OR p.category_id = ?)"
            params.extend([category_filter, category_filter])

        if vendor_filter:
            query += " AND p.vendor_id = ?"
            params.append(vendor_filter)

        if search_query:
            query += " AND (p.name LIKE ? OR p.description LIKE ? OR p.subcategory LIKE ? OR v.name LIKE ?)"
            term = f"%{search_query}%"
            params.extend([term, term, term, term])

        query += " ORDER BY p.created_at DESC"
        rows = db.execute(query, params).fetchall()

        products = []
        for r in rows:
            p = dict(r)
            p["categories"] = {"id": p["category_id"], "name": p["category_name"]}
            p["vendors"] = {"id": p["vendor_id"], "name": p["vendor_name"], "city": p["vendor_city"]}
            products.append(p)
        return jsonify(products)

    # POST (Admin or Vendor)
    user = get_current_user_from_request()
    if not user or user["role"] not in ["admin", "vendor"]:
        return jsonify({"error": "Admin or Vendor role required"}), 403

    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    category_id = (data.get("category_id") or "").strip()
    vendor_id = (data.get("vendor_id") or "").strip()

    try:
        raw_price = data.get("price")
        price = float(raw_price) if raw_price not in (None, "") else 0.0
    except (TypeError, ValueError):
        return jsonify({"error": "Please enter a valid numeric price."}), 400
    if price < 0:
        return jsonify({"error": "Product price cannot be negative."}), 400

    try:
        raw_stock = data.get("stock_quantity")
        stock_quantity = 10 if raw_stock in (None, "") else max(0, int(round(float(raw_stock))))
    except (TypeError, ValueError):
        return jsonify({"error": "Please enter a valid stock quantity."}), 400

    # If vendor is creating product, auto-assign their own vendor_id
    if user["role"] == "vendor" and user.get("vendor"):
        vendor_id = user["vendor"]["id"]

    if not name or not category_id or not vendor_id:
        return jsonify({"error": "Product name, category, and vendor are required"}), 400

    # Validate foreign keys (and reconcile newly-approved shops/categories across serverless instances)
    cat_row = db.execute("SELECT id FROM categories WHERE id = ?", (category_id,)).fetchone()
    if not cat_row and data.get("category_name"):
        cat_name = str(data.get("category_name")).strip()
        by_name = db.execute("SELECT id FROM categories WHERE lower(name) = lower(?)", (cat_name,)).fetchone()
        if by_name:
            category_id = by_name["id"]
            cat_row = by_name
        elif cat_name:
            db.execute(
                "INSERT OR IGNORE INTO categories (id, name, description, icon) VALUES (?, ?, ?, ?)",
                (category_id, cat_name, f"{cat_name} products", "📦")
            )
            cat_row = db.execute("SELECT id FROM categories WHERE id = ?", (category_id,)).fetchone()
    if not cat_row:
        return jsonify({"error": "Selected category not found. Please refresh and choose a valid category."}), 400

    ven_row = db.execute("SELECT id FROM vendors WHERE id = ?", (vendor_id,)).fetchone()
    if not ven_row and data.get("vendor_name"):
        ven_name = str(data.get("vendor_name")).strip()
        if ven_name:
            db.execute("""
                INSERT OR IGNORE INTO vendors (id, owner_user_id, name, owner_name, email, city, status)
                VALUES (?, ?, ?, ?, ?, 'Moodbidri, Mangaluru', 'active')
            """, (vendor_id, user.get("uid"), ven_name, user.get("full_name") or ven_name, user.get("email") or ""))
            ven_row = db.execute("SELECT id FROM vendors WHERE id = ?", (vendor_id,)).fetchone()
    if not ven_row:
        return jsonify({"error": "Selected vendor shop not found. Please refresh the portal and try again."}), 400

    prod_id = "prod-" + str(uuid.uuid4())[:8]
    try:
        db.execute("""
            INSERT INTO products (id, vendor_id, category_id, name, subcategory, description, price, stock_quantity, unit, image_url, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            prod_id,
            vendor_id,
            category_id,
            name,
            (data.get("subcategory") or "").strip(),
            (data.get("description") or "").strip(),
            price,
            stock_quantity,
            (data.get("unit") or "piece").strip() or "piece",
            data.get("image_url") or "",
            data.get("status") or ("out_of_stock" if stock_quantity == 0 else "active")
        ))
        db.commit()
    except (sqlite3.IntegrityError, *PG_INTEGRITY_ERRORS) as ie:
        return jsonify({"error": f"Could not save product due to invalid reference: {ie}"}), 400
    except Exception as exc:
        return jsonify({"error": f"Could not save product: {exc}"}), 500

    return jsonify({"message": "Product created successfully", "id": prod_id}), 201

@app.route("/api/products/<id>", methods=["GET", "PUT", "DELETE"])
def handle_single_product(id):
    db = get_db()
    row = db.execute("""
        SELECT p.*, c.name as category_name, v.name as vendor_name, v.city as vendor_city,
               COALESCE(rv.avg_rating, 0) as avg_rating,
               COALESCE(rv.review_count, 0) as review_count
        FROM products p
        LEFT JOIN categories c ON p.category_id = c.id
        LEFT JOIN vendors v ON p.vendor_id = v.id
        LEFT JOIN (
            SELECT product_id, ROUND(AVG(rating), 1) as avg_rating, COUNT(*) as review_count
            FROM product_reviews
            GROUP BY product_id
        ) rv ON p.id = rv.product_id
        WHERE p.id = ?
    """, (id,)).fetchone()
    if not row:
        return jsonify({"error": "Product not found"}), 404

    if request.method == "GET":
        p = dict(row)
        p["categories"] = {"id": p["category_id"], "name": p["category_name"]}
        p["vendors"] = {"id": p["vendor_id"], "name": p["vendor_name"], "city": p["vendor_city"]}
        return jsonify(p)

    user = get_current_user_from_request()
    if not user or user["role"] not in ["admin", "vendor"]:
        return jsonify({"error": "Admin or Vendor role required"}), 403

    # If vendor, ensure product belongs to their shop
    if user["role"] == "vendor" and user.get("vendor"):
        if row["vendor_id"] != user["vendor"]["id"]:
            return jsonify({"error": "You can only modify products from your own shop"}), 403

    if request.method == "DELETE":
        db.execute("DELETE FROM products WHERE id = ?", (id,))
        db.commit()
        return jsonify({"message": "Product deleted successfully"})

    # PUT
    data = request.get_json(silent=True) or {}
    try:
        price_val = float(data["price"]) if data.get("price") not in (None, "") else None
    except (TypeError, ValueError):
        return jsonify({"error": "Please enter a valid numeric price."}), 400
    try:
        stock_val = max(0, int(round(float(data["stock_quantity"])))) if data.get("stock_quantity") not in (None, "") else None
    except (TypeError, ValueError):
        return jsonify({"error": "Please enter a valid stock quantity."}), 400

    try:
        db.execute("""
            UPDATE products
            SET name = coalesce(?, name),
                category_id = coalesce(?, category_id),
                vendor_id = coalesce(?, vendor_id),
                subcategory = coalesce(?, subcategory),
                description = coalesce(?, description),
                price = coalesce(?, price),
                stock_quantity = coalesce(?, stock_quantity),
                unit = coalesce(?, unit),
                image_url = coalesce(?, image_url),
                status = coalesce(?, status),
                updated_at = datetime('now')
            WHERE id = ?
        """, (
            data.get("name"),
            data.get("category_id") or None,
            row["vendor_id"] if user["role"] == "vendor" else (data.get("vendor_id") or None),
            data.get("subcategory"),
            data.get("description"),
            price_val,
            stock_val,
            data.get("unit"),
            data.get("image_url"),
            data.get("status"),
            id
        ))
        db.commit()
    except (sqlite3.IntegrityError, *PG_INTEGRITY_ERRORS) as ie:
        return jsonify({"error": f"Invalid category or vendor reference: {ie}"}), 400
    return jsonify({"message": "Product updated successfully"})

# --- Product Reviews & Ratings ---
@app.route("/api/products/<product_id>/reviews", methods=["GET", "POST"])
def handle_product_reviews(product_id):
    db = get_db()
    prod = db.execute("SELECT id, name FROM products WHERE id = ?", (product_id,)).fetchone()
    if not prod:
        return jsonify({"error": "Product not found"}), 404

    if request.method == "GET":
        rows = db.execute("""
            SELECT * FROM product_reviews
            WHERE product_id = ?
            ORDER BY created_at DESC
        """, (product_id,)).fetchall()
        reviews = [dict(r) for r in rows]
        count = len(reviews)
        avg = round(sum(r["rating"] for r in reviews) / count, 1) if count > 0 else 0.0
        return jsonify({
            "product_id": product_id,
            "avg_rating": avg,
            "review_count": count,
            "reviews": reviews
        })

    data = request.get_json() or {}
    try:
        rating = int(data.get("rating") or 0)
    except (TypeError, ValueError):
        rating = 0
    if rating < 1 or rating > 5:
        return jsonify({"error": "Please select a rating between 1 and 5 stars"}), 400

    comment = (data.get("comment") or "").strip()
    user = get_current_user_from_request()
    user_id = user["uid"] if user else None
    user_name = (
        (user.get("full_name") or user.get("email") or "").split("@")[0] if user else ""
    ) or (data.get("user_name") or "").strip() or "Verified Local Shopper"

    rev_id = "rev-" + str(uuid.uuid4())[:8]
    db.execute("""
        INSERT INTO product_reviews (id, product_id, user_id, user_name, rating, comment)
        VALUES (?, ?, ?, ?, ?, ?)
    """, (rev_id, product_id, user_id, user_name, rating, comment))
    db.commit()

    stats = db.execute("""
        SELECT ROUND(AVG(rating), 1) as avg_rating, COUNT(*) as review_count
        FROM product_reviews WHERE product_id = ?
    """, (product_id,)).fetchone()
    new_rev = db.execute("SELECT * FROM product_reviews WHERE id = ?", (rev_id,)).fetchone()

    return jsonify({
        "message": "Thank you for your review!",
        "review": dict(new_rev),
        "avg_rating": stats["avg_rating"] or 0.0,
        "review_count": stats["review_count"] or 0
    }), 201

# --- Promo / Discount Coupons ---
@app.route("/api/coupons", methods=["GET", "POST"])
def handle_coupons():
    db = get_db()
    if request.method == "GET":
        show_all = request.args.get("all") == "1"
        if show_all:
            user = get_current_user_from_request()
            if user and user["role"] == "admin":
                rows = db.execute("SELECT * FROM coupons ORDER BY created_at DESC").fetchall()
                return jsonify([dict(r) for r in rows])
        rows = db.execute("SELECT * FROM coupons WHERE active = 1 ORDER BY created_at DESC").fetchall()
        return jsonify([dict(r) for r in rows])

    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Admin access required"}), 403

    data = request.get_json() or {}
    code = (data.get("code") or "").strip().upper()
    if not code or len(code) < 3:
        return jsonify({"error": "Coupon code must be at least 3 characters"}), 400

    discount_type = data.get("discount_type") if data.get("discount_type") in ("percent", "flat") else "percent"
    discount_value = float(data.get("discount_value") or 0)
    min_order = float(data.get("min_order") or 0)
    max_discount = float(data["max_discount"]) if data.get("max_discount") not in (None, "") else None
    description = (data.get("description") or "").strip() or (
        f"{discount_value:.0f}% off" if discount_type == "percent" else f"Flat ₹{discount_value:.0f} off"
    )

    if discount_value <= 0:
        return jsonify({"error": "Discount value must be greater than 0"}), 400

    db.execute("""
        INSERT INTO coupons (code, discount_type, discount_value, min_order, max_discount, description, active)
        VALUES (?, ?, ?, ?, ?, ?, 1)
        ON CONFLICT(code) DO UPDATE SET
            discount_type = excluded.discount_type,
            discount_value = excluded.discount_value,
            min_order = excluded.min_order,
            max_discount = excluded.max_discount,
            description = excluded.description,
            active = 1
    """, (code, discount_type, discount_value, min_order, max_discount, description))
    db.commit()
    return jsonify({"message": f"Coupon '{code}' saved successfully!", "code": code}), 201

@app.route("/api/coupons/<code>/toggle", methods=["PUT"])
def toggle_coupon(code):
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Admin access required"}), 403
    db = get_db()
    row = db.execute("SELECT * FROM coupons WHERE upper(code) = ?", (code.upper(),)).fetchone()
    if not row:
        return jsonify({"error": "Coupon not found"}), 404
    new_active = 0 if row["active"] else 1
    db.execute("UPDATE coupons SET active = ? WHERE upper(code) = ?", (new_active, code.upper()))
    db.commit()
    return jsonify({"message": f"Coupon '{code.upper()}' is now {'active' if new_active else 'paused'}.", "active": bool(new_active)})

@app.route("/api/coupons/<code>", methods=["DELETE"])
def delete_coupon(code):
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Admin access required"}), 403
    db = get_db()
    db.execute("DELETE FROM coupons WHERE upper(code) = ?", (code.upper(),))
    db.commit()
    return jsonify({"message": f"Coupon '{code.upper()}' deleted."})

@app.route("/api/coupons/validate", methods=["POST"])
def validate_coupon_endpoint():
    db = get_db()
    data = request.get_json() or {}
    code = data.get("code") or ""
    try:
        subtotal = float(data.get("subtotal") or 0.0)
    except (TypeError, ValueError):
        subtotal = 0.0
    valid, discount, msg, c = evaluate_coupon(db, code, subtotal)
    if not valid:
        return jsonify({"valid": False, "error": msg, "discount_amount": 0.0, "final_total": round(subtotal, 2)}), 400
    return jsonify({
        "valid": True,
        "code": c["code"],
        "discount_amount": discount,
        "subtotal": round(subtotal, 2),
        "final_total": round(max(0.0, subtotal - discount), 2),
        "message": msg
    })

# --- Orders (Cash on Delivery ONLY) ---
@app.route("/api/orders", methods=["GET", "POST"])
def handle_orders():
    db = get_db()
    if request.method == "POST":
        user = get_current_user_from_request()
        if not user:
            return jsonify({"error": "Please sign in to place a Cash on Delivery order."}), 401

        data = request.get_json() or {}
        customer_name = (data.get("customer_name") or data.get("name") or "").strip()
        customer_phone = (data.get("customer_phone") or data.get("phone") or "").strip()
        delivery_address = (data.get("delivery_address") or data.get("address") or "").strip()
        delivery_area = (data.get("delivery_area") or data.get("area") or "").strip()
        delivery_city = (data.get("delivery_city") or data.get("city") or "Local Area").strip()
        notes = (data.get("notes") or "").strip()
        items = data.get("items") or []

        if not customer_name:
            return jsonify({"error": "Please provide your full name for delivery"}), 400
        if not customer_phone:
            return jsonify({"error": "Please provide a contact phone number for delivery"}), 400
        clean_order_phone = _extract_phone_10(customer_phone)
        if not clean_order_phone:
            return jsonify({"error": "Delivery mobile number must be exactly 10 digits."}), 400
        customer_phone = clean_order_phone
        if not delivery_address:
            return jsonify({"error": "Please provide your delivery address"}), 400
        if not items or len(items) == 0:
            return jsonify({"error": "Your order cart is empty"}), 400

        total_amount = 0.0
        verified_items = []
        stock_updates = []
        for item in items:
            p_id = item.get("product_id") or item.get("id")
            try:
                qty = int(item.get("quantity") or 1)
            except (TypeError, ValueError):
                qty = 1
            if qty <= 0:
                return jsonify({"error": "Item quantity must be at least 1"}), 400
            p_row = db.execute("SELECT * FROM products WHERE id = ?", (p_id,)).fetchone()
            if not p_row:
                continue

            available_stock = int(p_row["stock_quantity"] or 0)
            if p_row["status"] == "out_of_stock" or available_stock <= 0:
                return jsonify({"error": f"Sorry, '{p_row['name']}' is currently out of stock."}), 400
            if qty > available_stock:
                return jsonify({"error": f"Only {available_stock} unit(s) of '{p_row['name']}' left in stock."}), 400
            unit_price = float(p_row["price"])
            subtotal = unit_price * qty
            total_amount += subtotal

            v_row = db.execute("SELECT name FROM vendors WHERE id = ?", (p_row["vendor_id"],)).fetchone()
            vendor_name = v_row["name"] if v_row else "Local Shop"

            verified_items.append({
                "product_id": p_row["id"],
                "name": p_row["name"],
                "price": unit_price,
                "quantity": qty,
                "unit": p_row["unit"],
                "image_url": p_row["image_url"],
                "vendor_id": p_row["vendor_id"],
                "vendor_name": vendor_name,
                "subtotal": subtotal
            })

            new_stock = max(0, available_stock - qty)
            new_status = "out_of_stock" if new_stock == 0 else p_row["status"]
            stock_updates.append((new_stock, new_status, p_row["id"]))

        if not verified_items:
            return jsonify({"error": "None of the ordered products could be found in catalog. Please clear your cart and re-add items."}), 400

        user = get_current_user_from_request()
        customer_id = user["uid"] if user else None
        customer_email = (data.get("customer_email") or data.get("email") or (user.get("email") if user else "") or "").strip().lower()

        # Geofence check on delivery coordinates
        delivery_lat = data.get("delivery_latitude") if data.get("delivery_latitude") is not None else data.get("latitude")
        delivery_lng = data.get("delivery_longitude") if data.get("delivery_longitude") is not None else data.get("longitude")
        if delivery_lat is not None and delivery_lng is not None and str(delivery_lat).strip() != "" and str(delivery_lng).strip() != "":
            try:
                delivery_lat = float(delivery_lat)
                delivery_lng = float(delivery_lng)
                allowed, dist, settings = validate_location_range(db, delivery_lat, delivery_lng)
                if not allowed and settings["range_enabled"]:
                    return jsonify({
                        "error": f"Delivery Out of Range: Your delivery address is {dist:.1f} km away from our hub, exceeding our maximum delivery radius of {settings['max_radius_km']:.1f} km ({settings['hub_name']}). We cannot accept orders for this location.",
                        "distance_km": round(dist, 2),
                        "max_radius_km": settings["max_radius_km"],
                        "hub_name": settings["hub_name"],
                        "out_of_range": True
                    }), 400
            except (ValueError, TypeError):
                delivery_lat = None
                delivery_lng = None
        else:
            delivery_lat = None
            delivery_lng = None

        subtotal_amount = round(total_amount, 2)
        coupon_code = (data.get("coupon_code") or "").strip().upper()
        discount_amount = 0.0
        if coupon_code:
            valid, disc, c_msg, _ = evaluate_coupon(db, coupon_code, subtotal_amount)
            if not valid:
                return jsonify({"error": c_msg}), 400
            discount_amount = disc
        final_total = round(max(0.0, subtotal_amount - discount_amount), 2)

        raw_method = (data.get("payment_method") or "Cash on Delivery (COD)").strip()
        is_upi = raw_method.lower() in ("online payment (upi)", "upi", "online", "online_upi", "upi payment")
        payment_method = "Online Payment (UPI)" if is_upi else "Cash on Delivery (COD)"

        vendor_ids = list(dict.fromkeys(i["vendor_id"] for i in verified_items if i.get("vendor_id")))
        primary_vendor_id = vendor_ids[0] if len(vendor_ids) == 1 else None
        is_multi_vendor = 1 if len(vendor_ids) > 1 else 0

        for new_stock, new_status, prod_id in stock_updates:
            db.execute("UPDATE products SET stock_quantity = ?, status = ? WHERE id = ?", (new_stock, new_status, prod_id))

        prefix = "UPI-" if is_upi else "COD-"
        order_id = prefix + datetime.datetime.now().strftime("%Y%m%d") + "-" + str(uuid.uuid4())[:4].upper()
        initial_payment_status = "Pending UPI Payment" if is_upi else "Pending (COD on arrival)"
        release_status = "unreleased" if is_upi else "released"

        db.execute("""
            INSERT INTO orders (
                id, customer_id, customer_name, customer_email, customer_phone,
                delivery_address, delivery_area, delivery_city, notes,
                payment_method, payment_status, order_status,
                subtotal_amount, discount_amount, coupon_code, total_amount,
                items_json, delivery_latitude, delivery_longitude, vendor_id, payment_verified,
                is_multi_vendor, vendor_release_status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        """, (
            order_id, customer_id, customer_name, customer_email, customer_phone,
            delivery_address, delivery_area, delivery_city, notes,
            payment_method, initial_payment_status,
            subtotal_amount, discount_amount, coupon_code or None, final_total,
            json.dumps(verified_items), delivery_lat, delivery_lng, primary_vendor_id,
            is_multi_vendor, release_status
        ))

        # Group items by vendor into vendor_orders sub-orders (proportionally allocating any discount)
        vendor_groups = {}
        for item in verified_items:
            vid = item.get("vendor_id") or "__platform__"
            if vid not in vendor_groups:
                vendor_groups[vid] = {
                    "vendor_id": item.get("vendor_id"),
                    "vendor_name": item.get("vendor_name") or "MAXMARKET Store",
                    "items": [],
                    "subtotal": 0.0,
                }
            vendor_groups[vid]["items"].append(item)
            item_sub = item.get("subtotal") if item.get("subtotal") is not None else item.get("line_total")
            if item_sub is None:
                item_sub = float(item.get("price", 0) or 0) * int(item.get("quantity", 1) or 1)
            vendor_groups[vid]["subtotal"] += float(item_sub or 0)

        group_list = list(vendor_groups.values())
        remaining_discount = round(discount_amount, 2)
        created_vendor_orders = []
        for idx, grp in enumerate(group_list):
            v_sub = round(grp["subtotal"], 2)
            if idx == len(group_list) - 1:
                v_disc = round(max(0.0, remaining_discount), 2)
            else:
                share = (v_sub / subtotal_amount) if subtotal_amount > 0 else 0.0
                v_disc = round(min(remaining_discount, discount_amount * share), 2)
                remaining_discount = round(remaining_discount - v_disc, 2)
            v_net = round(max(0.0, v_sub - v_disc), 2)
            vo_id = f"VO-{order_id}-{idx + 1}"
            db.execute("""
                INSERT INTO vendor_orders (
                    id, main_order_id, vendor_id, vendor_name,
                    subtotal_amount, discount_amount, net_payable_amount,
                    items_json, release_status, order_status,
                    released_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?)
            """, (
                vo_id,
                order_id,
                grp["vendor_id"],
                grp["vendor_name"],
                v_sub,
                v_disc,
                v_net,
                json.dumps(grp["items"]),
                release_status,
                None if is_upi else datetime.datetime.now().isoformat(),
            ))
            created_vendor_orders.append({
                "id": vo_id,
                "main_order_id": order_id,
                "vendor_id": grp["vendor_id"],
                "vendor_name": grp["vendor_name"],
                "subtotal_amount": v_sub,
                "discount_amount": v_disc,
                "net_payable_amount": v_net,
                "items": grp["items"],
                "release_status": release_status,
                "order_status": "Pending",
            })

        upi_payment_info = None
        if is_upi:
            upi_cfg = _get_marketplace_upi_config(db)
            upi_payment_info = _build_upi_payment_info(
                upi_cfg["upi_id"],
                upi_cfg["payee_name"],
                final_total,
                order_id,
            )
            pay_id = "PAY-" + str(uuid.uuid4())[:8].upper()
            db.execute("""
                INSERT INTO payments (
                    id, order_id, customer_id, customer_email, amount,
                    upi_id, upi_link, qr_url, transaction_id, screenshot_url,
                    status, payment_status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'awaiting_payment', 'AWAITING PAYMENT')
            """, (
                pay_id, order_id, customer_id, customer_email, final_total,
                upi_payment_info["upi_id"], upi_payment_info["upi_link"], upi_payment_info["qr_url"],
                f"AWAIT-{order_id}"
            ))

        db.commit()

        created_row = db.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
        order_obj = dict(created_row) if created_row else {
            "id": order_id,
            "customer_name": customer_name,
            "customer_email": customer_email,
            "customer_phone": customer_phone,
            "delivery_address": delivery_address,
            "delivery_area": delivery_area,
            "delivery_city": delivery_city,
            "notes": notes,
            "payment_method": payment_method,
            "payment_status": initial_payment_status,
            "order_status": "Pending",
            "subtotal_amount": subtotal_amount,
            "discount_amount": discount_amount,
            "coupon_code": coupon_code or None,
            "total_amount": final_total,
            "is_multi_vendor": is_multi_vendor,
            "vendor_release_status": release_status,
        }
        order_obj["items"] = verified_items
        order_obj["vendor_orders"] = created_vendor_orders
        if upi_payment_info:
            order_obj["upi_payment"] = upi_payment_info

        # In-app notifications
        if is_upi:
            _create_notification(
                db,
                "customer",
                f"UPI Order Created: {order_id}",
                f"Complete UPI payment of ₹{final_total:.2f} and upload your UTR + screenshot for Admin verification.",
                category="payment",
                recipient_id=customer_id,
                recipient_email=customer_email,
                order_id=order_id,
                link="/#orders",
            )
            _create_notification(
                db,
                "admin",
                f"New UPI Order Awaiting Payment: {order_id}",
                f"{customer_name} · ₹{final_total:.2f} (UPI) across {len(created_vendor_orders)} vendor(s).",
                category="payment",
                order_id=order_id,
                link="/admin.html#payments",
            )
        else:
            _create_notification(
                db,
                "customer",
                f"Order Placed: {order_id}",
                f"Cash on Delivery order confirmed for ₹{final_total:.2f} to {delivery_area or delivery_city or delivery_address}.",
                category="order",
                recipient_id=customer_id,
                recipient_email=customer_email,
                order_id=order_id,
                link="/#orders",
            )
            _notify_order_vendors(
                db,
                created_row or {**order_obj, "items_json": json.dumps(verified_items), "vendor_id": primary_vendor_id},
                f"New COD Order: {order_id}",
                f"{customer_name} ({delivery_area or delivery_city or 'Moodbidri'}) ordered ₹{final_total:.2f}.",
                category="order",
            )
            _create_notification(
                db,
                "admin",
                f"New COD Order Placed: {order_id}",
                f"{customer_name} · ₹{final_total:.2f} (COD) -> {delivery_area or delivery_city}.",
                category="order",
                order_id=order_id,
                link="/admin.html#orders",
            )
            _notify_delivery_partners(
                db,
                f"New COD Delivery Job: {order_id}",
                f"Drop: {delivery_area or delivery_address}, {delivery_city or 'Moodbidri'} · Collect ₹{final_total:.2f} COD.",
                category="delivery",
                order_id=order_id,
            )
        db.commit()

        confirmation_email_sent = False
        whatsapp_notified = False
        if not is_upi:
            confirmation_email_sent = _send_order_confirmation_email(
                customer_email,
                order_id,
                customer_name,
                customer_phone,
                delivery_address,
                delivery_area,
                delivery_city,
                verified_items,
                final_total,
                subtotal_amount=subtotal_amount,
                discount_amount=discount_amount,
                coupon_code=coupon_code or None,
            )
            _send_vendor_order_emails(
                db,
                order_id,
                customer_name,
                customer_phone,
                delivery_area,
                delivery_city,
                verified_items,
                final_total,
                delivery_address=delivery_address,
                notes=notes,
            )
            whatsapp_notified = _dispatch_order_whatsapp_notification(db, order_id, event_type="placed")

        resp_payload = {
            "message": (
                f"Order {order_id} created! Please complete UPI payment of ₹{final_total:.2f} and submit your UTR & screenshot."
                if is_upi
                else (
                    f"Order placed successfully with Cash on Delivery! Acknowledgement email sent to {customer_email}."
                    if confirmation_email_sent
                    else "Order placed successfully with Cash on Delivery! Keep cash ready upon arrival."
                )
            ),
            "order_id": order_id,
            "payment_method": payment_method,
            "payment_status": initial_payment_status,
            "vendor_release_status": release_status,
            "is_multi_vendor": bool(is_multi_vendor),
            "vendor_orders": created_vendor_orders,
            "upi_payment": upi_payment_info,
            "subtotal_amount": subtotal_amount,
            "discount_amount": discount_amount,
            "coupon_code": coupon_code or None,
            "total_amount": final_total,
            "order_status": "Pending",
            "customer_email": customer_email,
            "confirmation_email_sent": confirmation_email_sent,
            "whatsapp_notified": whatsapp_notified,
            "items": verified_items,
            "order": order_obj
        }
        return jsonify(resp_payload), 201

    # GET
    user = get_current_user_from_request()
    if not user:
        return jsonify({"error": "Unauthorized"}), 401

    if user["role"] == "admin":
        rows = db.execute("SELECT * FROM orders ORDER BY created_at DESC").fetchall()
        orders_list = _hydrate_orders_with_payments(db, rows, include_qr=True)
        return jsonify(orders_list)
    elif user["role"] == "vendor" and user.get("vendor"):
        v_id = user["vendor"]["id"]
        vo_rows = db.execute(
            "SELECT * FROM vendor_orders WHERE vendor_id = ? AND release_status = 'released' ORDER BY created_at DESC",
            (v_id,),
        ).fetchall()
        vo_by_order = {}
        for vo in vo_rows:
            vo_dict = dict(vo)
            try:
                vo_dict["items"] = json.loads(vo_dict.get("items_json") or "[]")
            except Exception:
                vo_dict["items"] = []
            vo_by_order[vo_dict["main_order_id"]] = vo_dict

        all_orders = db.execute("SELECT * FROM orders ORDER BY created_at DESC").fetchall()
        scoped_orders = []
        for o in all_orders:
            o_dict = dict(o)
            oid = o_dict["id"]
            if oid in vo_by_order:
                vo = vo_by_order[oid]
                o_dict["items"] = vo["items"]
                o_dict["vendor_sub_order"] = vo
                o_dict["vendor_orders"] = [vo]
                o_dict["vendor_subtotal"] = vo["subtotal_amount"]
                o_dict["vendor_net_payable"] = vo["net_payable_amount"]
                o_dict["vendor_order_status"] = vo["order_status"]
                scoped_orders.append(o_dict)
            else:
                # Legacy fallback only for already-released / COD orders without vendor_orders rows
                has_any_vo = db.execute("SELECT 1 FROM vendor_orders WHERE main_order_id = ? LIMIT 1", (oid,)).fetchone()
                if has_any_vo:
                    continue
                if o_dict.get("vendor_release_status") == "unreleased":
                    continue
                try:
                    items = json.loads(o_dict.get("items_json") or "[]")
                except Exception:
                    items = []
                vendor_items = [i for i in items if i.get("vendor_id") == v_id]
                if vendor_items:
                    o_dict["items"] = vendor_items
                    o_dict["vendor_orders"] = []
                    scoped_orders.append(o_dict)
        return jsonify(scoped_orders)
    else:
        rows = db.execute("SELECT * FROM orders WHERE customer_id = ? OR customer_email = ? ORDER BY created_at DESC", (user["uid"], user["email"])).fetchall()
        orders_list = _hydrate_orders_with_payments(db, rows, include_qr=True)
        return jsonify(orders_list)


def _hydrate_orders_with_payments(db, rows, include_qr=False):
    orders_list = []
    for r in rows:
        o = dict(r)
        try:
            o["items"] = json.loads(o.get("items_json") or "[]")
        except Exception:
            o["items"] = []

        vo_rows = db.execute(
            "SELECT * FROM vendor_orders WHERE main_order_id = ? ORDER BY id ASC",
            (o["id"],),
        ).fetchall()
        v_orders = []
        for vo in vo_rows:
            vod = dict(vo)
            try:
                vod["items"] = json.loads(vod.get("items_json") or "[]")
            except Exception:
                vod["items"] = []
            v_orders.append(vod)
        o["vendor_orders"] = v_orders

        pay_row = db.execute(
            "SELECT * FROM payments WHERE order_id = ? ORDER BY created_at DESC LIMIT 1",
            (o["id"],),
        ).fetchone()
        if pay_row:
            pay_dict = dict(pay_row)
            o["payment"] = pay_dict
            if include_qr and o.get("payment_method") == "Online Payment (UPI)":
                o["upi_payment"] = {
                    "upi_id": pay_dict.get("upi_id"),
                    "upi_link": pay_dict.get("upi_link"),
                    "qr_url": pay_dict.get("qr_url"),
                    "amount": pay_dict.get("amount"),
                    "order_id": o["id"],
                }
        elif include_qr and o.get("payment_method") == "Online Payment (UPI)":
            upi_cfg = _get_marketplace_upi_config(db)
            o["upi_payment"] = _build_upi_payment_info(
                upi_cfg["upi_id"],
                upi_cfg["payee_name"],
                o.get("total_amount", 0),
                o["id"],
            )
        orders_list.append(o)
    return orders_list


def _restore_order_stock(db, order_row):
    """Restore product stock quantities when an active order is cancelled."""
    try:
        items = json.loads(order_row["items_json"] or "[]")
    except Exception:
        items = []
    for item in items:
        pid = item.get("product_id") or item.get("id")
        qty = int(item.get("quantity", 1) or 0)
        if not pid or qty <= 0:
            continue
        prod = db.execute("SELECT id, stock_quantity, status FROM products WHERE id = ?", (pid,)).fetchone()
        if not prod:
            continue
        restored = int(prod["stock_quantity"] or 0) + qty
        next_status = "active" if prod["status"] == "out_of_stock" and restored > 0 else prod["status"]
        db.execute("UPDATE products SET stock_quantity = ?, status = ? WHERE id = ?", (restored, next_status, pid))


@app.route("/api/orders/my", methods=["GET"])
def customer_orders():
    user = get_current_user_from_request()
    db = get_db()
    
    phone = request.args.get("phone", "").strip()
    order_id_param = request.args.get("order_id", "").strip().upper()
    order_ids_param = request.args.get("order_ids", "").strip()
    if order_id_param:
        rows = db.execute("SELECT * FROM orders WHERE upper(id) = ? ORDER BY created_at DESC", (order_id_param,)).fetchall()
    elif order_ids_param:
        id_list = [x.strip().upper() for x in order_ids_param.split(",") if x.strip()]
        if id_list:
            placeholders = ",".join("?" for _ in id_list)
            rows = db.execute(f"SELECT * FROM orders WHERE upper(id) IN ({placeholders}) ORDER BY created_at DESC", id_list).fetchall()
        else:
            rows = []
    elif phone:
        # Allow searching by phone (normalized) or Order ID in the lookup box
        if phone.upper().startswith(("COD-", "ORD-", "UPI-")):
            rows = db.execute("SELECT * FROM orders WHERE upper(id) = ? ORDER BY created_at DESC", (phone.upper(),)).fetchall()
        else:
            digits = re.sub(r"\D", "", phone)
            tail = digits[-10:] if len(digits) >= 7 else digits
            if tail:
                rows = db.execute("""
                    SELECT * FROM orders
                    WHERE replace(replace(replace(replace(replace(customer_phone, ' ', ''), '-', ''), '+', ''), '(', ''), ')', '') LIKE ?
                       OR customer_phone LIKE ?
                    ORDER BY created_at DESC
                """, (f"%{tail}%", f"%{phone}%")).fetchall()
            else:
                rows = db.execute("SELECT * FROM orders WHERE customer_phone LIKE ? ORDER BY created_at DESC", (f"%{phone}%",)).fetchall()
    elif user:
        rows = db.execute("SELECT * FROM orders WHERE customer_id = ? OR lower(customer_email) = ? ORDER BY created_at DESC", (user["uid"], (user.get("email") or "").lower())).fetchall()
    else:
        return jsonify([])

    return jsonify(_hydrate_orders_with_payments(db, rows, include_qr=True))


@app.route("/api/payments/submit", methods=["POST"])
def submit_upi_payment_proof():
    """Customer submits UTR and payment screenshot for an Online Payment (UPI) order."""
    user = get_current_user_from_request()
    if not user:
        return jsonify({"error": "Please sign in to submit payment proof."}), 401

    data = request.get_json(silent=True) or {}
    order_id = (data.get("order_id") or "").strip()
    utr_number = re.sub(r"\s+", "", (data.get("utr_number") or data.get("utr") or "").strip())
    screenshot_url = (data.get("screenshot_url") or data.get("screenshot") or "").strip()

    if not order_id:
        return jsonify({"error": "Order ID is required."}), 400
    if not utr_number or len(utr_number) < 6 or not re.match(r"^[A-Za-z0-9_-]{6,40}$", utr_number):
        return jsonify({"error": "Please enter a valid UTR / UPI Transaction Reference ID (6-40 alphanumeric characters)."}), 400
    if not screenshot_url:
        return jsonify({"error": "Please upload your UPI payment screenshot."}), 400

    db = get_db()
    order_row = db.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
    if not order_row:
        return jsonify({"error": "Order not found."}), 404

    is_owner = (
        (order_row["customer_id"] and order_row["customer_id"] == user["uid"])
        or (order_row["customer_email"] and order_row["customer_email"].strip().lower() == (user.get("email") or "").strip().lower())
    )
    if user["role"] != "admin" and not is_owner:
        return jsonify({"error": "Forbidden: You can only submit payment proof for your own orders."}), 403
    if order_row["payment_method"] != "Online Payment (UPI)":
        return jsonify({"error": "This order is not an Online Payment (UPI) order."}), 400
    if order_row["order_status"] == "Cancelled":
        return jsonify({"error": "Cancelled orders cannot accept payment proof."}), 400
    if int(order_row["payment_verified"] or 0) == 1:
        return jsonify({"error": "Payment for this order is already verified."}), 400

    dup_utr = db.execute("""
        SELECT order_id FROM payments
        WHERE (upper(coalesce(utr_number, '')) = upper(?) OR upper(coalesce(transaction_id, '')) = upper(?))
          AND order_id != ?
          AND lower(coalesce(status, '')) != 'rejected'
        LIMIT 1
    """, (utr_number, utr_number, order_id)).fetchone()
    if dup_utr:
        return jsonify({
            "error": f"This UTR ({utr_number}) has already been submitted for order {dup_utr['order_id']}. Please enter the unique UTR for this payment."
        }), 400

    existing_pay = db.execute(
        "SELECT * FROM payments WHERE order_id = ? ORDER BY created_at DESC LIMIT 1",
        (order_id,),
    ).fetchone()
    if existing_pay:
        pay_id = existing_pay["id"]
        db.execute("""
            UPDATE payments
            SET utr_number = ?,
                transaction_id = ?,
                screenshot_url = ?,
                status = 'pending_verification',
                payment_status = 'PENDING VERIFICATION',
                rejection_reason = NULL,
                submitted_at = datetime('now'),
                updated_at = datetime('now')
            WHERE id = ?
        """, (utr_number, utr_number, screenshot_url, pay_id))
    else:
        upi_cfg = _get_marketplace_upi_config(db)
        upi_info = _build_upi_payment_info(upi_cfg["upi_id"], upi_cfg["payee_name"], order_row["total_amount"], order_id)
        pay_id = "PAY-" + str(uuid.uuid4())[:8].upper()
        db.execute("""
            INSERT INTO payments (
                id, order_id, customer_id, customer_email, amount,
                upi_id, upi_link, qr_url, utr_number, transaction_id, screenshot_url,
                status, payment_status, submitted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_verification', 'PENDING VERIFICATION', datetime('now'))
        """, (
            pay_id, order_id, order_row["customer_id"], order_row["customer_email"],
            order_row["total_amount"], upi_info["upi_id"], upi_info["upi_link"],
            upi_info["qr_url"], utr_number, utr_number, screenshot_url
        ))

    db.execute(
        "UPDATE orders SET payment_status = 'PENDING VERIFICATION', updated_at = datetime('now') WHERE id = ?",
        (order_id,),
    )
    _create_notification(
        db,
        "admin",
        f"Payment Proof Submitted: {order_id}",
        f"{order_row['customer_name']} submitted UTR {utr_number} for ₹{float(order_row['total_amount'] or 0):.2f}. Verify before releasing vendor orders.",
        category="payment",
        order_id=order_id,
        link="/admin.html#payments",
    )
    _create_notification(
        db,
        "customer",
        f"Payment Proof Received: {order_id}",
        f"UTR {utr_number} submitted. Status: PENDING VERIFICATION by Admin.",
        category="payment",
        recipient_id=order_row["customer_id"],
        recipient_email=order_row["customer_email"],
        order_id=order_id,
        link="/#orders",
    )
    db.commit()

    pay_row = db.execute("SELECT * FROM payments WHERE id = ?", (pay_id,)).fetchone()
    return jsonify({
        "message": "Payment proof submitted! Status is PENDING VERIFICATION until Admin verifies the credited transaction.",
        "order_id": order_id,
        "payment_status": "PENDING VERIFICATION",
        "payment": dict(pay_row) if pay_row else None,
    })


@app.route("/api/admin/payments", methods=["GET"])
def admin_list_payments():
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Unauthorized. Admin role required."}), 403

    db = get_db()
    status_filter = (request.args.get("status") or "").strip().lower()
    if status_filter and status_filter != "all":
        rows = db.execute("""
            SELECT p.*, o.customer_name, o.customer_phone, o.delivery_address, o.delivery_area,
                   o.delivery_city, o.order_status, o.payment_status as order_payment_status,
                   o.vendor_release_status, o.is_multi_vendor, o.total_amount as order_total_amount
            FROM payments p
            JOIN orders o ON p.order_id = o.id
            WHERE lower(p.status) = ?
            ORDER BY COALESCE(p.submitted_at, p.created_at) DESC
        """, (status_filter,)).fetchall()
    else:
        rows = db.execute("""
            SELECT p.*, o.customer_name, o.customer_phone, o.delivery_address, o.delivery_area,
                   o.delivery_city, o.order_status, o.payment_status as order_payment_status,
                   o.vendor_release_status, o.is_multi_vendor, o.total_amount as order_total_amount
            FROM payments p
            JOIN orders o ON p.order_id = o.id
            ORDER BY COALESCE(p.submitted_at, p.created_at) DESC
        """).fetchall()

    results = []
    for r in rows:
        item = dict(r)
        vo_rows = db.execute(
            "SELECT * FROM vendor_orders WHERE main_order_id = ? ORDER BY id ASC",
            (item["order_id"],),
        ).fetchall()
        v_orders = []
        for vo in vo_rows:
            vod = dict(vo)
            try:
                vod["items"] = json.loads(vod.get("items_json") or "[]")
            except Exception:
                vod["items"] = []
            v_orders.append(vod)
        item["vendor_orders"] = v_orders
        results.append(item)
    return jsonify(results)


@app.route("/api/admin/payments/<id>/verify", methods=["POST"])
def admin_verify_payment(id):
    """Admin verifies credited UPI payment, releases individual vendor_orders, and creates Pending settlements."""
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Unauthorized. Admin role required."}), 403

    db = get_db()
    pay_row = db.execute("SELECT * FROM payments WHERE id = ? OR order_id = ? ORDER BY created_at DESC LIMIT 1", (id, id)).fetchone()
    if not pay_row:
        return jsonify({"error": "Payment record not found."}), 404
    if pay_row["status"] == "verified":
        return jsonify({"message": "Payment is already verified.", "order_id": pay_row["order_id"]})

    order_id = pay_row["order_id"]
    order_row = db.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
    if not order_row:
        return jsonify({"error": "Linked order not found."}), 404

    db.execute("""
        UPDATE payments
        SET status = 'verified',
            payment_status = 'VERIFIED',
            rejection_reason = NULL,
            verified_by = ?,
            verified_at = datetime('now'),
            updated_at = datetime('now')
        WHERE id = ?
    """, (user["email"], pay_row["id"]))

    db.execute("""
        UPDATE orders
        SET payment_verified = 1,
            payment_status = 'Verified (Paid via UPI)',
            vendor_release_status = 'released',
            updated_at = datetime('now')
        WHERE id = ?
    """, (order_id,))

    db.execute("""
        UPDATE vendor_orders
        SET release_status = 'released',
            released_at = datetime('now'),
            updated_at = datetime('now')
        WHERE main_order_id = ?
    """, (order_id,))

    # Create Pending vendor_settlements entries for each released vendor_order
    upi_cfg = _get_marketplace_upi_config(db)
    vo_rows = db.execute(
        "SELECT * FROM vendor_orders WHERE main_order_id = ? ORDER BY id ASC",
        (order_id,),
    ).fetchall()
    released_vendors = []
    for vo in vo_rows:
        vid = vo["vendor_id"]
        v_upi = upi_cfg["upi_id"]
        if vid:
            v_row = db.execute("SELECT upi_id FROM vendors WHERE id = ?", (vid,)).fetchone()
            if v_row and v_row["upi_id"]:
                v_upi = v_row["upi_id"]
        existing_stl = db.execute(
            "SELECT id FROM vendor_settlements WHERE vendor_order_id = ?",
            (vo["id"],),
        ).fetchone()
        if not existing_stl and vid:
            stl_id = "STL-" + str(uuid.uuid4())[:8].upper()
            db.execute("""
                INSERT INTO vendor_settlements (
                    id, vendor_id, vendor_name, vendor_upi_id,
                    main_order_id, vendor_order_id, amount, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Pending')
            """, (
                stl_id, vid, vo["vendor_name"], v_upi,
                order_id, vo["id"], float(vo["net_payable_amount"] or 0)
            ))

        # Scoped notification: Vendor A only receives Vendor A's order!
        if vid:
            _create_notification(
                db,
                "vendor",
                f"Verified Order Released: {order_id}",
                f"Payment verified! Your shop's sub-order ({vo['id']}) for ₹{float(vo['net_payable_amount'] or 0):.2f} is now released for fulfillment.",
                category="order",
                recipient_id=vid,
                order_id=order_id,
                link="/admin.html#orders",
            )
            released_vendors.append(vo["vendor_name"])

    _create_notification(
        db,
        "customer",
        f"Payment Verified: {order_id}",
        f"Your UPI payment of ₹{float(order_row['total_amount'] or 0):.2f} is verified! Vendor order(s) released.",
        category="payment",
        recipient_id=order_row["customer_id"],
        recipient_email=order_row["customer_email"],
        order_id=order_id,
        link="/#orders",
    )
    _notify_delivery_partners(
        db,
        f"New Prepaid UPI Delivery Job: {order_id}",
        f"Drop: {order_row['delivery_area'] or order_row['delivery_address']}, {order_row['delivery_city'] or 'Moodbidri'} · Prepaid UPI (Collect ₹0).",
        category="delivery",
        order_id=order_id,
    )
    db.commit()

    # Send order confirmation & vendor emails asynchronously/non-blocking
    try:
        items = json.loads(order_row["items_json"] or "[]")
    except Exception:
        items = []
    _send_order_confirmation_email(
        order_row["customer_email"],
        order_id,
        order_row["customer_name"],
        order_row["customer_phone"],
        order_row["delivery_address"],
        order_row["delivery_area"],
        order_row["delivery_city"],
        items,
        order_row["total_amount"],
        subtotal_amount=order_row["subtotal_amount"],
        discount_amount=order_row["discount_amount"],
        coupon_code=order_row["coupon_code"],
    )
    _send_vendor_order_emails(
        db,
        order_id,
        order_row["customer_name"],
        order_row["customer_phone"],
        order_row["delivery_area"],
        order_row["delivery_city"],
        items,
        order_row["total_amount"],
        delivery_address=order_row["delivery_address"],
        notes=order_row["notes"],
    )

    return jsonify({
        "message": f"Payment verified for {order_id}. Released {len(vo_rows)} vendor sub-order(s) and created Pending settlements.",
        "order_id": order_id,
        "released_vendor_count": len(vo_rows),
        "released_vendors": released_vendors,
    })


@app.route("/api/admin/payments/<id>/reject", methods=["POST"])
def admin_reject_payment(id):
    """Admin rejects payment proof, keeping vendor_orders unreleased and storing rejection_reason."""
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Unauthorized. Admin role required."}), 403

    data = request.get_json(silent=True) or {}
    reason = (data.get("rejection_reason") or data.get("reason") or "").strip()
    if not reason:
        return jsonify({"error": "Please provide a rejection reason for the customer."}), 400

    db = get_db()
    pay_row = db.execute("SELECT * FROM payments WHERE id = ? OR order_id = ? ORDER BY created_at DESC LIMIT 1", (id, id)).fetchone()
    if not pay_row:
        return jsonify({"error": "Payment record not found."}), 404

    order_id = pay_row["order_id"]
    order_row = db.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()

    db.execute("""
        UPDATE payments
        SET status = 'rejected',
            payment_status = 'REJECTED',
            rejection_reason = ?,
            verified_by = ?,
            verified_at = datetime('now'),
            updated_at = datetime('now')
        WHERE id = ?
    """, (reason, user["email"], pay_row["id"]))

    db.execute("""
        UPDATE orders
        SET payment_verified = 0,
            payment_status = 'Rejected - Re-upload Proof',
            vendor_release_status = 'unreleased',
            updated_at = datetime('now')
        WHERE id = ?
    """, (order_id,))

    db.execute(
        "UPDATE vendor_orders SET release_status = 'unreleased', updated_at = datetime('now') WHERE main_order_id = ?",
        (order_id,),
    )

    if order_row:
        _create_notification(
            db,
            "customer",
            f"Payment Proof Rejected: {order_id}",
            f"Reason: {reason}. Please re-submit a valid UTR and screenshot in My Orders.",
            category="payment",
            recipient_id=order_row["customer_id"],
            recipient_email=order_row["customer_email"],
            order_id=order_id,
            link="/#orders",
        )
    db.commit()
    return jsonify({
        "message": f"Payment rejected for {order_id}. Vendor orders remain unreleased.",
        "order_id": order_id,
        "rejection_reason": reason,
    })


@app.route("/api/vendor-orders/<id>/status", methods=["PUT"])
def update_vendor_order_status(id):
    """Allow vendor (owner of released sub-order) or admin to update sub-order fulfillment status."""
    user = get_current_user_from_request()
    if not user or user["role"] not in ("admin", "vendor"):
        return jsonify({"error": "Unauthorized"}), 403

    db = get_db()
    vo_row = db.execute("SELECT * FROM vendor_orders WHERE id = ?", (id,)).fetchone()
    if not vo_row:
        return jsonify({"error": "Vendor sub-order not found."}), 404
    if vo_row["release_status"] != "released":
        return jsonify({"error": "This vendor sub-order is unreleased until payment is verified."}), 400
    if user["role"] == "vendor":
        v = user.get("vendor")
        if not v or v["id"] != vo_row["vendor_id"]:
            return jsonify({"error": "Forbidden: You can only update your own shop's sub-orders."}), 403

    data = request.get_json(silent=True) or {}
    new_status = (data.get("order_status") or data.get("status") or "").strip()
    allowed = ("Pending", "Confirmed", "Packed", "Out for Delivery", "Delivered")
    if new_status not in allowed:
        return jsonify({"error": f"Invalid status. Allowed: {', '.join(allowed)}"}), 400

    db.execute(
        "UPDATE vendor_orders SET order_status = ?, updated_at = datetime('now') WHERE id = ?",
        (new_status, id),
    )

    # Sync main order status if single vendor or all vendor_orders reached the same/delivered state
    siblings = db.execute(
        "SELECT order_status FROM vendor_orders WHERE main_order_id = ?",
        (vo_row["main_order_id"],),
    ).fetchall()
    statuses = [s["order_status"] for s in siblings]
    if statuses and all(s == "Delivered" for s in statuses):
        db.execute(
            "UPDATE orders SET order_status = 'Delivered', updated_at = datetime('now') WHERE id = ?",
            (vo_row["main_order_id"],),
        )
    elif len(statuses) == 1:
        db.execute(
            "UPDATE orders SET order_status = ?, updated_at = datetime('now') WHERE id = ?",
            (new_status, vo_row["main_order_id"]),
        )
    db.commit()
    return jsonify({"message": f"Sub-order {id} updated to {new_status}", "order_status": new_status})


@app.route("/api/admin/settlements", methods=["GET"])
def admin_list_settlements():
    """Admin view of vendor-wise payable summary and settlement history."""
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Unauthorized. Admin role required."}), 403

    db = get_db()
    rows = db.execute("""
        SELECT s.*, o.customer_name, o.payment_method, o.total_amount as order_total_amount,
               v.upi_id as current_vendor_upi_id
        FROM vendor_settlements s
        LEFT JOIN orders o ON s.main_order_id = o.id
        LEFT JOIN vendors v ON s.vendor_id = v.id
        ORDER BY CASE WHEN s.status = 'Pending' THEN 0 ELSE 1 END, s.created_at DESC
    """).fetchall()

    settlements = []
    summary_map = {}
    upi_cfg = _get_marketplace_upi_config(db)
    for r in rows:
        item = dict(r)
        effective_upi = item.get("current_vendor_upi_id") or item.get("vendor_upi_id") or upi_cfg["upi_id"]
        item["vendor_upi_id"] = effective_upi
        if item.get("status") != "Paid" and float(item.get("amount") or 0) > 0:
            row_upi = _build_upi_payment_info(effective_upi, item["vendor_name"], item["amount"], item["main_order_id"])
            item["payout_upi_link"] = row_upi["upi_link"]
            item["payout_qr_url"] = row_upi["qr_url"]
        settlements.append(item)

        vid = item["vendor_id"]
        if vid not in summary_map:
            summary_map[vid] = {
                "vendor_id": vid,
                "vendor_name": item["vendor_name"],
                "upi_id": effective_upi,
                "pending_amount": 0.0,
                "paid_amount": 0.0,
                "pending_count": 0,
                "paid_count": 0,
                "total_amount": 0.0,
                "payout_upi_link": None,
                "payout_qr_url": None,
            }
        amt = float(item.get("amount") or 0)
        summary_map[vid]["total_amount"] = round(summary_map[vid]["total_amount"] + amt, 2)
        if item["status"] == "Paid":
            summary_map[vid]["paid_amount"] = round(summary_map[vid]["paid_amount"] + amt, 2)
            summary_map[vid]["paid_count"] += 1
        else:
            summary_map[vid]["pending_amount"] = round(summary_map[vid]["pending_amount"] + amt, 2)
            summary_map[vid]["pending_count"] += 1

    # Generate UPI deep link & QR code for each vendor's total accumulated pending payout
    for vid, vs in summary_map.items():
        if vs["pending_amount"] > 0:
            total_upi = _build_upi_payment_info(
                vs["upi_id"],
                vs["vendor_name"],
                vs["pending_amount"],
                f"SETTLE-{vid}",
            )
            vs["payout_upi_link"] = total_upi["upi_link"]
            vs["payout_qr_url"] = total_upi["qr_url"]

    return jsonify({
        "vendor_summary": list(summary_map.values()),
        "settlements": settlements,
    })


@app.route("/api/vendor/settlements", methods=["GET"])
def vendor_list_settlements():
    """Vendor view of their own settlement payouts and pending amounts."""
    user = get_current_user_from_request()
    if not user or user["role"] not in ("vendor", "admin"):
        return jsonify({"error": "Unauthorized"}), 403
    v = user.get("vendor")
    if user["role"] == "vendor" and not v:
        return jsonify({"error": "Vendor shop not linked."}), 404

    db = get_db()
    target_vid = request.args.get("vendor_id") if user["role"] == "admin" else v["id"]
    rows = db.execute("""
        SELECT s.*, o.customer_name, o.total_amount as order_total_amount
        FROM vendor_settlements s
        LEFT JOIN orders o ON s.main_order_id = o.id
        WHERE s.vendor_id = ?
        ORDER BY CASE WHEN s.status = 'Pending' THEN 0 ELSE 1 END, s.created_at DESC
    """, (target_vid,)).fetchall()
    settlements = [dict(r) for r in rows]
    pending_amt = round(sum(float(s["amount"] or 0) for s in settlements if s["status"] != "Paid"), 2)
    paid_amt = round(sum(float(s["amount"] or 0) for s in settlements if s["status"] == "Paid"), 2)
    return jsonify({
        "vendor_id": target_vid,
        "pending_amount": pending_amt,
        "paid_amount": paid_amt,
        "settlements": settlements,
    })


@app.route("/api/admin/settlements/<id>/mark-paid", methods=["POST"])
def admin_mark_settlement_paid(id):
    """Admin manually transfers payout and records transaction reference before marking Paid."""
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Unauthorized. Admin role required."}), 403

    data = request.get_json(silent=True) or {}
    payout_reference = (data.get("payout_reference") or data.get("transaction_reference") or "").strip()
    payout_method = (data.get("payout_method") or "UPI / Bank Transfer").strip()
    notes = (data.get("notes") or "").strip()

    if not payout_reference or len(payout_reference) < 4:
        return jsonify({"error": "Please enter the actual bank/UPI transaction reference before marking as Paid."}), 400

    db = get_db()
    stl_row = db.execute("SELECT * FROM vendor_settlements WHERE id = ?", (id,)).fetchone()
    if not stl_row:
        return jsonify({"error": "Settlement record not found."}), 404
    if stl_row["status"] == "Paid":
        return jsonify({"error": "This settlement is already marked as Paid."}), 400

    db.execute("""
        UPDATE vendor_settlements
        SET status = 'Paid',
            payout_reference = ?,
            payout_method = ?,
            notes = ?,
            paid_by = ?,
            paid_at = datetime('now'),
            updated_at = datetime('now')
        WHERE id = ?
    """, (payout_reference, payout_method, notes or None, user["email"], id))

    _create_notification(
        db,
        "vendor",
        f"Settlement Paid: ₹{float(stl_row['amount'] or 0):.2f}",
        f"Admin settled ₹{float(stl_row['amount'] or 0):.2f} for Order {stl_row['main_order_id']} (Ref: {payout_reference}).",
        category="settlement",
        recipient_id=stl_row["vendor_id"],
        order_id=stl_row["main_order_id"],
        link="/admin.html#settlements",
    )
    db.commit()

    updated = db.execute("SELECT * FROM vendor_settlements WHERE id = ?", (id,)).fetchone()
    return jsonify({
        "message": f"Settlement {id} marked as Paid (Ref: {payout_reference}).",
        "settlement": dict(updated) if updated else None,
    })


@app.route("/api/admin/settlements/vendor/<vendor_id>/mark-paid", methods=["POST"])
def admin_mark_vendor_all_settlements_paid(vendor_id):
    """Admin settles a vendor's entire accumulated Pending balance after scanning/paying the total QR."""
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Unauthorized. Admin role required."}), 403

    data = request.get_json(silent=True) or {}
    payout_reference = (data.get("payout_reference") or data.get("transaction_reference") or "").strip()
    payout_method = (data.get("payout_method") or "UPI QR / Bank Transfer").strip()
    notes = (data.get("notes") or "").strip()

    if not payout_reference or len(payout_reference) < 4:
        return jsonify({"error": "Please enter the actual bank/UPI transaction reference before marking as Paid."}), 400

    db = get_db()
    pending_rows = db.execute(
        "SELECT * FROM vendor_settlements WHERE vendor_id = ? AND status != 'Paid'",
        (vendor_id,),
    ).fetchall()
    if not pending_rows:
        return jsonify({"error": "No pending settlements found for this vendor."}), 400

    total_paid = round(sum(float(r["amount"] or 0) for r in pending_rows), 2)
    db.execute("""
        UPDATE vendor_settlements
        SET status = 'Paid',
            settlement_status = 'Paid',
            payout_reference = ?,
            payout_method = ?,
            notes = ?,
            paid_by = ?,
            paid_at = datetime('now'),
            updated_at = datetime('now')
        WHERE vendor_id = ? AND status != 'Paid'
    """, (payout_reference, payout_method, notes or None, user["email"], vendor_id))

    _create_notification(
        db,
        "vendor",
        f"Total Settlement Paid: ₹{total_paid:.2f}",
        f"Admin settled ₹{total_paid:.2f} across {len(pending_rows)} order(s) (Ref: {payout_reference}).",
        category="settlement",
        recipient_id=vendor_id,
        link="/admin.html#settlements",
    )
    db.commit()

    return jsonify({
        "message": f"Settled ₹{total_paid:.2f} across {len(pending_rows)} pending order(s) for vendor {vendor_id} (Ref: {payout_reference}).",
        "vendor_id": vendor_id,
        "settled_count": len(pending_rows),
        "settled_amount": total_paid,
        "payout_reference": payout_reference,
    })


@app.route("/api/orders/<id>/cancel", methods=["POST"])
def cancel_customer_order(id):
    """Allow customer owner or admin to cancel an order before rider dispatch, restoring stock & emailing receipt."""
    user = get_current_user_from_request()
    if not user:
        return jsonify({"error": "Please sign in to cancel an order."}), 401

    db = get_db()
    order_row = db.execute("SELECT * FROM orders WHERE id = ?", (id,)).fetchone()
    if not order_row:
        return jsonify({"error": "Order not found"}), 404

    is_owner = (
        (order_row["customer_id"] and order_row["customer_id"] == user["uid"])
        or (order_row["customer_email"] and order_row["customer_email"].strip().lower() == (user.get("email") or "").strip().lower())
    )
    if user["role"] != "admin" and not is_owner:
        return jsonify({"error": "Forbidden: You can only cancel your own orders."}), 403

    current_status = order_row["order_status"]
    if current_status in ("Out for Delivery", "Delivered", "Cancelled", "Assigned"):
        return jsonify({"error": f"Order {id} is already '{current_status}' and can no longer be cancelled online."}), 400

    data = request.get_json(silent=True) or {}
    reason = (data.get("reason") or "Cancelled by customer").strip()

    _restore_order_stock(db, order_row)
    db.execute(
        "UPDATE orders SET order_status = 'Cancelled', payment_status = 'Cancelled', updated_at = datetime('now') WHERE id = ?",
        (id,),
    )
    _create_notification(
        db,
        "customer",
        f"Order Cancelled: {id}",
        f"Your COD order {id} has been cancelled ({reason}).",
        category="order",
        recipient_id=order_row["customer_id"],
        recipient_email=order_row["customer_email"],
        order_id=id,
        link="/#orders",
    )
    _notify_order_vendors(
        db,
        order_row,
        f"Order Cancelled: {id}",
        f"Customer cancelled order {id}. Reason: {reason}. Item stock restored.",
        category="order",
    )
    _create_notification(
        db,
        "admin",
        f"Customer Cancelled Order: {id}",
        f"{order_row['customer_name']} cancelled order {id} ({reason}).",
        category="order",
        order_id=id,
        link="/admin.html#orders",
    )
    db.commit()
    _send_order_status_email(order_row, "Cancelled", extra_note=reason)
    _send_vendor_order_status_emails(
        db,
        order_row,
        "Cancelled",
        f"Customer cancelled order {id}. Reason: {reason}. Item stock has been restored.",
        also_notify_admin=True,
    )
    _dispatch_order_whatsapp_notification(db, id, event_type="Cancelled")
    return jsonify({"message": f"Order {id} cancelled cleanly and item stock restored.", "order_status": "Cancelled", "payment_status": "Cancelled"})


@app.route("/api/orders/analytics", methods=["GET"])
def order_analytics():
    """Return role-scoped Cash on Delivery revenue, order counts, and top products analytics."""
    user = get_current_user_from_request()
    if not user or user["role"] not in ("admin", "vendor"):
        return jsonify({"error": "Admin or Vendor access required"}), 403

    db = get_db()
    rows = db.execute("SELECT * FROM orders ORDER BY created_at DESC").fetchall()
    v_id = (user.get("vendor") or {}).get("id") if user["role"] == "vendor" else None

    total_orders = 0
    delivered_orders = 0
    pending_cod_orders = 0
    active_delivery_orders = 0
    cancelled_orders = 0
    delivered_revenue = 0.0
    pending_cod_amount = 0.0
    product_counts = {}

    for r in rows:
        try:
            items = json.loads(r["items_json"] or "[]")
        except Exception:
            items = []
        if v_id:
            matching = [i for i in items if i.get("vendor_id") == v_id]
            if not matching:
                continue
            amount = sum(float(i.get("subtotal", float(i.get("price", 0)) * int(i.get("quantity", 1)))) for i in matching)
            scoped_items = matching
        else:
            amount = float(r["total_amount"] or 0)
            scoped_items = items

        total_orders += 1
        st = r["order_status"]
        if st == "Delivered":
            delivered_orders += 1
            delivered_revenue += amount
        elif st == "Cancelled":
            cancelled_orders += 1
        elif st in ("Assigned", "Out for Delivery", "In Transit"):
            active_delivery_orders += 1
            pending_cod_amount += amount
        else:
            pending_cod_orders += 1
            pending_cod_amount += amount

        if st != "Cancelled":
            for it in scoped_items:
                nm = it.get("name") or "Product"
                product_counts[nm] = product_counts.get(nm, 0) + int(it.get("quantity", 1) or 1)

    top_products = sorted(
        [{"name": k, "units_sold": v} for k, v in product_counts.items()],
        key=lambda x: x["units_sold"],
        reverse=True,
    )[:5]

    return jsonify({
        "total_orders": total_orders,
        "delivered_orders": delivered_orders,
        "pending_cod_orders": pending_cod_orders,
        "active_delivery_orders": active_delivery_orders,
        "cancelled_orders": cancelled_orders,
        "total_delivered_revenue": round(delivered_revenue, 2),
        "pending_cod_collection": round(pending_cod_amount, 2),
        "top_products": top_products,
    })


@app.route("/api/orders/<id>/status", methods=["PUT"])
def update_order_status(id):
    user = get_current_user_from_request()
    if not user or user["role"] not in ["admin", "vendor"]:
        return jsonify({"error": "Admin or Vendor access required"}), 403

    data = request.get_json() or {}
    new_status = data.get("status")
    allowed = ["Pending", "Confirmed", "Packed", "Ready for Pickup", "Out for Delivery", "Delivered", "Cancelled"]
    if new_status not in allowed:
        return jsonify({"error": f"Invalid status. Allowed: {allowed}"}), 400

    db = get_db()
    order_row = db.execute("SELECT * FROM orders WHERE id = ?", (id,)).fetchone()
    if not order_row:
        return jsonify({"error": "Order not found"}), 404

    if user["role"] == "vendor":
        v_id = user.get("vendor", {}).get("id")
        try:
            order_items = json.loads(order_row["items_json"] or "[]")
        except Exception:
            order_items = []
        if not v_id or (order_row["vendor_id"] != v_id and not any(i.get("vendor_id") == v_id for i in order_items)):
            return jsonify({"error": "Forbidden: You can only update orders containing your shop's items."}), 403

    payment_status = "Pending (COD on arrival)"
    if new_status == "Delivered":
        payment_status = "Paid (Cash collected)"
    elif new_status == "Cancelled":
        payment_status = "Cancelled"
        if order_row["order_status"] != "Cancelled":
            _restore_order_stock(db, order_row)

    if new_status == "Out for Delivery":
        db.execute("""
            UPDATE orders
            SET order_status = ?, payment_status = ?, picked_up_at = coalesce(picked_up_at, datetime('now')), updated_at = datetime('now')
            WHERE id = ?
        """, (new_status, payment_status, id))
    elif new_status == "Delivered":
        db.execute("""
            UPDATE orders
            SET order_status = ?, payment_status = ?, delivered_at = coalesce(delivered_at, datetime('now')), updated_at = datetime('now')
            WHERE id = ?
        """, (new_status, payment_status, id))
    else:
        db.execute("""
            UPDATE orders
            SET order_status = ?, payment_status = ?, updated_at = datetime('now')
            WHERE id = ?
        """, (new_status, payment_status, id))

    # Persist in-app notifications for order lifecycle update
    _create_notification(
        db,
        "customer",
        f"Order {id}: {new_status}",
        f"Your order status is now '{new_status}' ({payment_status}).",
        category="order",
        recipient_id=order_row["customer_id"],
        recipient_email=order_row["customer_email"],
        order_id=id,
        link="/#orders",
    )
    if user["role"] == "vendor":
        _create_notification(
            db,
            "admin",
            f"Vendor Updated Order {id}: {new_status}",
            f"Marked as {new_status} by seller.",
            category="order",
            order_id=id,
            link="/admin.html#orders",
        )
    else:
        _notify_order_vendors(
            db,
            order_row,
            f"Admin Updated Order {id}: {new_status}",
            f"Order status updated to '{new_status}'.",
            category="order",
        )
    if order_row["delivery_partner_id"]:
        _create_notification(
            db,
            "delivery_partner",
            f"Assigned Order {id}: {new_status}",
            f"Order status updated to '{new_status}'.",
            category="delivery",
            recipient_id=order_row["delivery_partner_id"],
            order_id=id,
            link="/delivery.html",
        )
    elif new_status in ("Confirmed", "Packed", "Ready for Pickup"):
        _notify_delivery_partners(
            db,
            f"Pickup Ready ({id}): {new_status}",
            f"{order_row['delivery_area'] or order_row['delivery_city'] or 'Moodbidri'} · Cash on Delivery (COD).",
            category="delivery",
            order_id=id,
        )
    db.commit()
    _send_order_status_email(order_row, new_status)
    if user["role"] == "vendor":
        _send_admin_alert_email(
            f"Vendor Updated Order {id}: {new_status}",
            f"Seller updated Cash on Delivery order {id} to '{new_status}'.\n\nManage: {SITE_BASE_URL}/admin.html#orders",
        )
    else:
        _send_vendor_order_status_emails(
            db,
            order_row,
            new_status,
            f"Administrator updated order {id} status to '{new_status}'.",
            also_notify_admin=False,
        )
    if not order_row["delivery_partner_id"] and new_status in ("Confirmed", "Packed", "Ready for Pickup"):
        _send_rider_job_emails(db, order_row, new_status)
    _dispatch_order_whatsapp_notification(db, id, event_type=new_status)
    return jsonify({"message": f"Order {id} updated to {new_status}", "order_status": new_status, "payment_status": payment_status})

# ==================== DELIVERY GEOFENCE & PARTNER ENDPOINTS ====================

@app.route("/api/delivery/settings", methods=["GET", "POST"])
def delivery_settings_route():
    db = get_db()
    if request.method == "POST":
        user = get_current_user_from_request()
        if not user or user["role"] != "admin":
            return jsonify({"error": "Admin access required"}), 403
        data = request.get_json() or {}
        hub_name = (data.get("hub_name") or "").strip()
        hub_lat = data.get("hub_lat")
        hub_lng = data.get("hub_lng")
        max_radius_km = data.get("max_radius_km")
        range_enabled = "true" if data.get("range_enabled", True) else "false"

        for k, v in [
            ("delivery_hub_name", hub_name),
            ("delivery_hub_lat", str(hub_lat) if hub_lat is not None else "13.0692"),
            ("delivery_hub_lng", str(hub_lng) if hub_lng is not None else "74.9960"),
            ("delivery_max_radius_km", str(max_radius_km) if max_radius_km is not None else "25.0"),
            ("delivery_range_enabled", range_enabled)
        ]:
            if v:
                db.execute("""
                    INSERT INTO app_settings (key, value, updated_at)
                    VALUES (?, ?, datetime('now'))
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
                """, (k, v))
        db.commit()
        return jsonify({
            "message": "Delivery settings updated successfully",
            "settings": get_delivery_geofence_settings(db)
        })

    return jsonify(get_delivery_geofence_settings(db))

@app.route("/api/delivery/check-location", methods=["POST"])
def check_delivery_location():
    db = get_db()
    data = request.get_json() or {}
    if data.get("phone") not in (None, ""):
        clean_phone_10 = _extract_phone_10(data.get("phone"))
        if not clean_phone_10:
            return jsonify({"error": "Mobile number must be exactly 10 digits (e.g. 9876543210)."}), 400
        data["phone"] = clean_phone_10
    lat = data.get("latitude")
    lng = data.get("longitude")
    if lat is None or lng is None or str(lat).strip() == "" or str(lng).strip() == "":
        return jsonify({"allowed": True, "message": "No coordinates provided", "distance_km": 0.0})

    allowed, dist, settings = validate_location_range(db, lat, lng)
    return jsonify({
        "allowed": allowed,
        "distance_km": round(dist, 2),
        "max_radius_km": settings["max_radius_km"],
        "hub_name": settings["hub_name"],
        "range_enabled": settings["range_enabled"],
        "message": (
            f"Within serviceable range ({dist:.1f} km from {settings['hub_name']})"
            if allowed else
            f"Location is outside delivery range ({dist:.1f} km away, max allowed is {settings['max_radius_km']:.1f} km from {settings['hub_name']})"
        )
    })

# --- Delivery Partner Access Request & Admin Approval Workflow ---

@app.route("/api/delivery-partner/request", methods=["POST"])
def submit_delivery_partner_request():
    data = request.get_json() or {}
    full_name = (data.get("full_name") or data.get("name") or "").strip()
    email = (data.get("email") or "").strip().lower()
    phone = (data.get("phone") or "").strip()
    vehicle_type = (data.get("vehicle_type") or "").strip()
    vehicle_number = (data.get("vehicle_number") or "").strip().upper()
    license_number = (data.get("license_number") or "").strip().upper()
    emergency_contact = (data.get("emergency_contact") or "").strip()
    address = (data.get("address") or "").strip()
    area = (data.get("area") or "").strip()
    city = (data.get("city") or "Moodbidri, Mangaluru").strip()
    availability = (data.get("availability") or "Full Time (9 AM - 9 PM)").strip()
    notes = (data.get("notes") or "").strip()

    missing = []
    for label, val in [
        ("Full Name", full_name),
        ("Email", email),
        ("Phone Number", phone),
        ("Vehicle Type", vehicle_type),
        ("Vehicle Registration Number", vehicle_number),
        ("Driving License / ID Number", license_number),
        ("Emergency Contact Name & Phone", emergency_contact),
        ("Home Street Address", address),
        ("Service Area in Moodbidri / Mangaluru", area)
    ]:
        if not val:
            missing.append(label)

    if missing:
        return jsonify({
            "error": f"Please complete all required rider details: {', '.join(missing)}"
        }), 400
    clean_rider_phone = _extract_phone_10(phone)
    if not clean_rider_phone:
        return jsonify({"error": "Rider mobile number must be exactly 10 digits."}), 400
    phone = clean_rider_phone

    db = get_db()
    existing_approved = db.execute(
        "SELECT id, full_name FROM users WHERE lower(email) = ? AND role = 'delivery_partner'",
        (email,)
    ).fetchone()
    if existing_approved:
        return jsonify({
            "error": f"{existing_approved['full_name']} is already an approved Delivery Partner! Please switch to 'Approved Rider Sign In'.",
            "status": "approved"
        }), 409

    existing_pending = db.execute(
        "SELECT id, status FROM delivery_partner_requests WHERE lower(email) = ? AND status = 'pending'",
        (email,)
    ).fetchone()
    if existing_pending:
        return jsonify({
            "error": "Your Delivery Partner access request is already submitted and waiting for Administrator approval.",
            "status": "pending",
            "request_id": existing_pending["id"]
        }), 409

    req_id = "req-rider-" + str(uuid.uuid4())[:8]
    db.execute("""
        INSERT INTO delivery_partner_requests (
            id, full_name, email, phone, vehicle_type, vehicle_number, license_number,
            emergency_contact, address, area, city, availability, notes, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
    """, (
        req_id, full_name, email, phone, vehicle_type, vehicle_number, license_number,
        emergency_contact, address, area, city, availability, notes
    ))
    _create_notification(
        db,
        "admin",
        f"New Rider Request: {full_name}",
        f"{vehicle_type} ({vehicle_number}) in {area or city or 'Moodbidri'} applied for Rider Portal access.",
        category="rider",
        link="/admin.html#rider-requests",
    )
    _create_notification(
        db,
        "delivery_partner",
        "Rider Application Submitted",
        f"Thanks {full_name}! Your Delivery Partner application is under Admin review.",
        category="rider",
        recipient_email=email,
        link="/delivery.html",
    )
    db.commit()
    _send_rider_request_emails(
        {
            "id": req_id,
            "full_name": full_name,
            "email": email,
            "phone": phone,
            "vehicle_type": vehicle_type,
            "vehicle_number": vehicle_number,
            "license_number": license_number,
            "area": area,
            "city": city,
        },
        event="submitted",
    )

    return jsonify({
        "message": "Your Delivery Partner application has been submitted! Once the Administrator reviews your details and grants access, you can sign in.",
        "request_id": req_id,
        "status": "pending"
    }), 201

@app.route("/api/delivery-partner/request/status", methods=["GET"])
def check_delivery_partner_request_status():
    email = (request.args.get("email") or "").strip().lower()
    if not email:
        return jsonify({"status": "none", "message": "Provide an email to check status"})

    db = get_db()
    approved_user = db.execute(
        "SELECT id, full_name, email, phone, area, city, vehicle_type, vehicle_number FROM users WHERE lower(email) = ? AND role = 'delivery_partner'",
        (email,)
    ).fetchone()
    if approved_user:
        return jsonify({"status": "approved", "partner": dict(approved_user)})

    req_row = db.execute(
        "SELECT * FROM delivery_partner_requests WHERE lower(email) = ? ORDER BY created_at DESC LIMIT 1",
        (email,)
    ).fetchone()
    if req_row:
        return jsonify({"status": req_row["status"], "request": dict(req_row)})

    return jsonify({"status": "none", "message": "No Delivery Partner application found for this email."})

@app.route("/api/delivery-partner/requests", methods=["GET"])
def list_delivery_partner_requests():
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Admin access required"}), 403

    db = get_db()
    status_filter = (request.args.get("status") or "").strip().lower()
    if status_filter:
        rows = db.execute(
            "SELECT * FROM delivery_partner_requests WHERE lower(status) = ? ORDER BY created_at DESC",
            (status_filter,)
        ).fetchall()
    else:
        rows = db.execute("SELECT * FROM delivery_partner_requests ORDER BY created_at DESC").fetchall()
    return jsonify([dict(r) for r in rows])

@app.route("/api/delivery-partner/requests/<id>/approve", methods=["POST"])
def approve_delivery_partner_request(id):
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Admin access required"}), 403

    db = get_db()
    req_row = db.execute("SELECT * FROM delivery_partner_requests WHERE id = ?", (id,)).fetchone()
    if not req_row:
        return jsonify({"error": "Delivery partner request not found"}), 404

    db.execute(
        "UPDATE delivery_partner_requests SET status = 'approved', updated_at = datetime('now') WHERE id = ?",
        (id,)
    )

    email = (req_row["email"] or "").strip().lower()
    existing_user = db.execute("SELECT * FROM users WHERE lower(email) = ?", (email,)).fetchone()
    if existing_user:
        db.execute("""
            UPDATE users
            SET role = 'delivery_partner',
                full_name = ?,
                phone = ?,
                address = ?,
                area = ?,
                city = ?,
                vehicle_type = ?,
                vehicle_number = ?,
                license_number = ?,
                emergency_contact = ?,
                updated_at = datetime('now')
            WHERE id = ?
        """, (
            req_row["full_name"], req_row["phone"], req_row["address"],
            req_row["area"], req_row["city"], req_row["vehicle_type"],
            req_row["vehicle_number"], req_row["license_number"], req_row["emergency_contact"],
            existing_user["id"]
        ))
    else:
        new_rider_id = "rider-" + str(uuid.uuid4())[:8]
        db.execute("""
            INSERT INTO users (
                id, email, full_name, phone, role, address, area, city,
                latitude, longitude, vehicle_type, vehicle_number, license_number, emergency_contact
            ) VALUES (?, ?, ?, ?, 'delivery_partner', ?, ?, ?, 13.0692, 74.9960, ?, ?, ?, ?)
        """, (
            new_rider_id, email, req_row["full_name"], req_row["phone"],
            req_row["address"], req_row["area"], req_row["city"],
            req_row["vehicle_type"], req_row["vehicle_number"], req_row["license_number"],
            req_row["emergency_contact"]
        ))
    approved_rider_id = existing_user["id"] if existing_user else new_rider_id
    _create_notification(
        db,
        "delivery_partner",
        "Rider Access Approved!",
        f"Welcome {req_row['full_name']}! Admin verified your details. You can now claim delivery jobs.",
        category="rider",
        recipient_id=approved_rider_id,
        recipient_email=email,
        link="/delivery.html",
    )
    db.commit()

    approval_email_sent = False
    if email and "@" in email:
        body = (
            f"Hi {req_row['full_name']},\n\n"
            f"Congratulations! Your Delivery Partner application on {WHATSAPP_SENDER_NAME} has been VERIFIED & APPROVED by the Administrator.\n\n"
            f"Registered Rider Email (Login ID): {email}\n"
            f"Vehicle: {req_row['vehicle_type']} ({req_row['vehicle_number']})\n"
            f"Service Area: {req_row['area']}, {req_row['city']}\n\n"
            f"You can now sign in at the Delivery Partner Portal (https://maxmarketfrontend.vercel.app/delivery.html) using your approved email ({email}) and start accepting Cash on Delivery jobs!\n\n"
            f"— {WHATSAPP_SENDER_NAME} Team"
        )
        ok, err = _send_smtp_email(email, f"{WHATSAPP_SENDER_NAME} — Delivery Partner Access Approved!", body)
        approval_email_sent = ok
        if ok:
            print(f"[RIDER EMAIL] Approval email sent to {email}", flush=True)
        else:
            print(f"[RIDER EMAIL] Not sent to {email}: {err}", flush=True)

    return jsonify({
        "message": f"Access granted! {req_row['full_name']} ({email}) can now sign in to the Delivery Partner Portal." + (" Approval email sent." if approval_email_sent else ""),
        "status": "approved",
        "email": email,
        "approval_email_sent": approval_email_sent
    })

@app.route("/api/delivery-partner/requests/<id>/reject", methods=["POST"])
def reject_delivery_partner_request(id):
    user = get_current_user_from_request()
    if not user or user["role"] != "admin":
        return jsonify({"error": "Admin access required"}), 403

    data = request.get_json() or {}
    notes = (data.get("admin_notes") or "").strip()
    db = get_db()
    req_row = db.execute("SELECT * FROM delivery_partner_requests WHERE id = ?", (id,)).fetchone()
    if not req_row:
        return jsonify({"error": "Delivery partner request not found"}), 404

    db.execute(
        "UPDATE delivery_partner_requests SET status = 'rejected', admin_notes = ?, updated_at = datetime('now') WHERE id = ?",
        (notes, id)
    )
    _create_notification(
        db,
        "delivery_partner",
        "Rider Application Update",
        f"Application not approved yet. {notes or 'Please contact Admin for clarification.'}",
        category="rider",
        recipient_email=req_row["email"],
        link="/delivery.html",
    )
    db.commit()
    _send_rider_request_emails(dict(req_row), event="rejected", note=notes)
    return jsonify({"message": f"Delivery Partner request from {req_row['full_name']} was rejected.", "status": "rejected"})

@app.route("/api/delivery-partner/login", methods=["POST"])
def delivery_partner_login():
    data = request.get_json() or {}
    email = (data.get("email") or "").strip().lower()
    rider_id = (data.get("rider_id") or "").strip()

    db = get_db()
    row = None
    if rider_id:
        row = db.execute("SELECT * FROM users WHERE id = ? AND role = 'delivery_partner'", (rider_id,)).fetchone()
    elif email:
        row = db.execute("SELECT * FROM users WHERE lower(email) = ? AND role = 'delivery_partner'", (email,)).fetchone()
        if not row:
            # Check if an approved request exists that should provision the rider
            req_row = db.execute(
                "SELECT * FROM delivery_partner_requests WHERE lower(email) = ? ORDER BY created_at DESC LIMIT 1",
                (email,)
            ).fetchone()
            if req_row:
                if req_row["status"] == "approved":
                    new_rider_id = "rider-" + str(uuid.uuid4())[:8]
                    db.execute("""
                        INSERT INTO users (
                            id, email, full_name, phone, role, address, area, city,
                            latitude, longitude, vehicle_type, vehicle_number, license_number, emergency_contact
                        ) VALUES (?, ?, ?, ?, 'delivery_partner', ?, ?, ?, 13.0692, 74.9960, ?, ?, ?, ?)
                    """, (
                        new_rider_id, email, req_row["full_name"], req_row["phone"],
                        req_row["address"], req_row["area"], req_row["city"],
                        req_row["vehicle_type"], req_row["vehicle_number"], req_row["license_number"],
                        req_row["emergency_contact"]
                    ))
                    db.commit()
                    row = db.execute("SELECT * FROM users WHERE id = ?", (new_rider_id,)).fetchone()
                elif req_row["status"] == "pending":
                    return jsonify({
                        "error": "Access Pending: Your Delivery Partner request has been received and is awaiting Admin approval. Once the administrator grants access, you can sign in.",
                        "request_status": "pending"
                    }), 403
                elif req_row["status"] == "rejected":
                    return jsonify({
                        "error": f"Access Declined: Your Delivery Partner application was rejected by Admin.{(' Reason: ' + req_row['admin_notes']) if req_row['admin_notes'] else ''}",
                        "request_status": "rejected"
                    }), 403
    else:
        return jsonify({"error": "Please enter your approved Rider Email address."}), 400

    if not row:
        return jsonify({
            "error": "Access Denied: Only Admin-approved Delivery Partners can join. Please submit a 'Request Rider Access' application first.",
            "request_status": "none"
        }), 403

    token = f"DELIVERY_TOKEN_{row['id']}"
    return jsonify({
        "message": "Delivery partner signed in",
        "token": token,
        "partner": dict(row)
    })

@app.route("/api/delivery-partner/orders", methods=["GET"])
def delivery_partner_orders():
    user = get_current_user_from_request()
    if not user or user["role"] not in ("delivery_partner", "admin"):
        return jsonify({"error": "Approved Delivery Partner access required"}), 403

    db = get_db()
    available_rows = db.execute("""
        SELECT * FROM orders
        WHERE (delivery_partner_id IS NULL OR delivery_partner_id = '')
          AND order_status IN ('Pending', 'Confirmed', 'Packed', 'Ready for Pickup')
        ORDER BY
          CASE order_status
            WHEN 'Ready for Pickup' THEN 1
            WHEN 'Packed' THEN 2
            WHEN 'Confirmed' THEN 3
            ELSE 4
          END,
          updated_at DESC,
          created_at DESC
    """).fetchall()

    my_rows = db.execute("""
        SELECT * FROM orders
        WHERE delivery_partner_id = ?
        ORDER BY
          CASE order_status
            WHEN 'Out for Delivery' THEN 1
            WHEN 'Assigned' THEN 2
            ELSE 3
          END,
          updated_at DESC
    """, (user["uid"],)).fetchall()

    def parse_order(r):
        d = dict(r)
        try:
            d["items"] = json.loads(d.get("items_json") or "[]")
        except Exception:
            d["items"] = []
        return d

    available_orders = [parse_order(r) for r in available_rows]
    my_orders = [parse_order(r) for r in my_rows]

    delivered_count = sum(1 for o in my_orders if o["order_status"] == "Delivered")
    cash_collected = sum(
        float(o["total_amount"] or 0)
        for o in my_orders
        if o["order_status"] == "Delivered"
    )
    active_count = sum(1 for o in my_orders if o["order_status"] not in ["Delivered", "Cancelled"])

    return jsonify({
        "available_orders": available_orders,
        "my_orders": my_orders,
        "stats": {
            "delivered_count": delivered_count,
            "cash_collected": round(cash_collected, 2),
            "active_count": active_count
        }
    })

@app.route("/api/delivery-partner/accept", methods=["POST"])
def delivery_partner_accept():
    user = get_current_user_from_request()
    if not user or user["role"] not in ("delivery_partner", "admin"):
        return jsonify({"error": "Approved Delivery Partner access required"}), 403

    data = request.get_json() or {}
    order_id = data.get("order_id")
    if not order_id:
        return jsonify({"error": "order_id is required"}), 400

    db = get_db()
    target = db.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
    if not target:
        return jsonify({"error": "Order not found or no longer available for delivery."}), 404
    if target["order_status"] in ("Cancelled", "Delivered"):
        return jsonify({"error": f"Order {order_id} is {target['order_status']} and cannot be accepted."}), 400

    cursor = db.cursor()
    cursor.execute("""
        UPDATE orders
        SET delivery_partner_id = ?,
            delivery_partner_name = ?,
            delivery_partner_phone = ?,
            order_status = 'Assigned',
            accepted_at = datetime('now'),
            updated_at = datetime('now')
        WHERE id = ? AND (delivery_partner_id IS NULL OR delivery_partner_id = '')
          AND order_status NOT IN ('Cancelled', 'Delivered')
    """, (
        user["uid"],
        user.get("full_name") or user.get("name") or "Delivery Partner",
        user.get("phone") or "",
        order_id
    ))
    db.commit()

    if cursor.rowcount == 0:
        existing = db.execute("SELECT id, delivery_partner_name, order_status FROM orders WHERE id = ?", (order_id,)).fetchone()
        if existing and existing["delivery_partner_name"]:
            return jsonify({
                "error": f"This delivery was already accepted by {existing['delivery_partner_name']}!",
                "already_taken": True
            }), 409
        return jsonify({"error": "Order not found or no longer available for delivery."}), 404

    partner_name = user.get("full_name") or user.get("name") or "Delivery Partner"
    order_after = db.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
    if order_after:
        _create_notification(
            db,
            "customer",
            f"Rider Assigned for {order_id}",
            f"{partner_name} accepted your delivery and is preparing pickup.",
            category="delivery",
            recipient_id=order_after["customer_id"],
            recipient_email=order_after["customer_email"],
            order_id=order_id,
            link="/#orders",
        )
        _notify_order_vendors(
            db,
            order_after,
            f"Rider Assigned: {order_id}",
            f"{partner_name} claimed delivery for {order_after['customer_name']}.",
            category="delivery",
        )
        _create_notification(
            db,
            "admin",
            f"Delivery Claimed: {order_id}",
            f"Assigned to rider {partner_name}.",
            category="delivery",
            order_id=order_id,
            link="/admin.html#orders",
        )
        _create_notification(
            db,
            "delivery_partner",
            f"Job Claimed: {order_id}",
            f"Deliver to {order_after['delivery_area'] or order_after['delivery_address']} ({order_after['payment_method']}).",
            category="delivery",
            recipient_id=user["uid"],
            recipient_email=user.get("email"),
            order_id=order_id,
            link="/delivery.html",
        )
        db.commit()
        partner_phone = user.get("phone") or ""
        rider_note = f"Delivery Partner: {partner_name}" + (f" ({partner_phone})" if partner_phone else "")
        _send_order_status_email(order_after, "Assigned", extra_note=rider_note)
        _send_vendor_order_status_emails(
            db,
            order_after,
            "Assigned",
            f"Rider {partner_name}" + (f" ({partner_phone})" if partner_phone else "") + f" claimed delivery for order {order_id}. Please keep items ready for pickup.",
            also_notify_admin=True,
        )
        _send_rider_assigned_email(user.get("email"), partner_name, order_after)
    _dispatch_order_whatsapp_notification(
        db,
        order_id,
        event_type="Assigned",
        extra_note=f"Delivery Partner: {partner_name}"
    )

    return jsonify({
        "message": f"Order {order_id} assigned to you successfully! Please proceed to pick up the items.",
        "order_id": order_id,
        "status": "Assigned"
    })

@app.route("/api/delivery-partner/status", methods=["POST"])
def delivery_partner_update_status():
    user = get_current_user_from_request()
    if not user or user["role"] not in ("delivery_partner", "admin"):
        return jsonify({"error": "Approved Delivery Partner access required"}), 403

    data = request.get_json() or {}
    order_id = data.get("order_id")
    new_status = data.get("status")

    if not order_id or not new_status:
        return jsonify({"error": "order_id and status are required"}), 400

    db = get_db()
    row = db.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
    if not row:
        return jsonify({"error": "Order not found"}), 404

    if row["delivery_partner_id"] != user["uid"] and user["role"] != "admin":
        return jsonify({"error": "You are not assigned to this delivery."}), 403

    if new_status == "Delivered":
        delivered_payment_status = "Paid (Cash on Delivery collected)"
        db.execute("""
            UPDATE orders
            SET order_status = 'Delivered',
                payment_status = ?,
                delivered_at = datetime('now'),
                updated_at = datetime('now')
            WHERE id = ?
        """, (delivered_payment_status, order_id))
    elif new_status == "Out for Delivery":
        db.execute("""
            UPDATE orders
            SET order_status = 'Out for Delivery',
                picked_up_at = datetime('now'),
                updated_at = datetime('now')
            WHERE id = ?
        """, (order_id,))
    else:
        db.execute("UPDATE orders SET order_status = ?, updated_at = datetime('now') WHERE id = ?", (new_status, order_id))

    rider_name = user.get("full_name") or user.get("name") or "Delivery Partner"
    _create_notification(
        db,
        "customer",
        f"Order {order_id}: {new_status}",
        (
            f"{rider_name} marked your order Delivered!"
            if new_status == "Delivered"
            else f"{rider_name} picked up your order — {new_status}!"
        ),
        category="delivery",
        recipient_id=row["customer_id"],
        recipient_email=row["customer_email"],
        order_id=order_id,
        link="/#orders",
    )
    _notify_order_vendors(
        db,
        row,
        f"Rider Update ({order_id}): {new_status}",
        f"{rider_name} updated delivery status to '{new_status}'.",
        category="delivery",
    )
    _create_notification(
        db,
        "admin",
        f"Delivery {new_status}: {order_id}",
        f"Updated by rider {rider_name}.",
        category="delivery",
        order_id=order_id,
        link="/admin.html#orders",
    )
    db.commit()
    _send_order_status_email(row, new_status, extra_note=f"Delivery Partner: {rider_name}")
    _send_vendor_order_status_emails(
        db,
        row,
        new_status,
        f"Delivery Partner {rider_name} marked order {order_id} as '{new_status}'.",
        also_notify_admin=(new_status == "Delivered"),
    )
    _dispatch_order_whatsapp_notification(db, order_id, event_type=new_status)
    return jsonify({
        "message": f"Order {order_id} marked as {new_status}.",
        "order_id": order_id,
        "status": new_status
    })


# --- Persistent In-App Notifications API (Customer, Vendor, Rider & Admin) ---
def _notification_scope_clause(user, portal=None):
    target_portal = (portal or user.get("role") or "customer").strip().lower()
    uid = user.get("uid") or ""
    email = (user.get("email") or "").strip().lower()
    if target_portal == "admin":
        if user.get("role") != "admin":
            return None, None
        return "recipient_role = 'admin'", ()
    if target_portal == "vendor":
        if user.get("role") not in ("vendor", "admin"):
            return None, None
        vendor_id = (user.get("vendor") or {}).get("id") or ""
        return (
            "recipient_role = 'vendor' AND (recipient_id = ? OR recipient_id = ? OR (recipient_email IS NOT NULL AND lower(recipient_email) = ?))",
            (vendor_id, uid, email),
        )
    if target_portal in ("delivery_partner", "rider"):
        if user.get("role") not in ("delivery_partner", "admin"):
            return None, None
        return (
            "recipient_role = 'delivery_partner' AND (recipient_id = ? OR recipient_id IS NULL OR recipient_id = '' OR (recipient_email IS NOT NULL AND lower(recipient_email) = ?))",
            (uid, email),
        )
    return (
        "recipient_role = 'customer' AND (recipient_id = ? OR (recipient_email IS NOT NULL AND lower(recipient_email) = ?))",
        (uid, email),
    )


@app.route("/api/notifications", methods=["GET"])
def list_notifications():
    user = get_current_user_from_request()
    if not user:
        return jsonify({"error": "Unauthorized"}), 401
    portal = request.args.get("portal") or request.args.get("role")
    where_sql, params = _notification_scope_clause(user, portal)
    if not where_sql:
        return jsonify({"error": "Forbidden notification portal scope"}), 403

    db = get_db()
    rows = db.execute(
        f"SELECT * FROM notifications WHERE {where_sql} ORDER BY created_at DESC, id DESC LIMIT 50",
        params,
    ).fetchall()
    unread_row = db.execute(
        f"SELECT COUNT(*) AS cnt FROM notifications WHERE {where_sql} AND is_read = 0",
        params,
    ).fetchone()
    return jsonify({
        "notifications": [dict(r) for r in rows],
        "unread_count": int(unread_row["cnt"]) if unread_row else 0,
        "portal": (portal or user.get("role") or "customer").strip().lower(),
    })


@app.route("/api/notifications/<notification_id>/read", methods=["POST"])
def mark_notification_read(notification_id):
    user = get_current_user_from_request()
    if not user:
        return jsonify({"error": "Unauthorized"}), 401
    data = request.get_json(silent=True) or {}
    portal = request.args.get("portal") or data.get("portal")
    where_sql, params = _notification_scope_clause(user, portal)
    if not where_sql:
        return jsonify({"error": "Forbidden notification portal scope"}), 403

    db = get_db()
    row = db.execute("SELECT id FROM notifications WHERE id = ?", (notification_id,)).fetchone()
    if not row:
        return jsonify({"error": "Notification not found"}), 404
    scoped_row = db.execute(
        f"SELECT id FROM notifications WHERE id = ? AND ({where_sql})",
        (notification_id, *params),
    ).fetchone()
    if not scoped_row:
        return jsonify({"error": "Forbidden"}), 403

    db.execute("UPDATE notifications SET is_read = 1 WHERE id = ?", (notification_id,))
    db.commit()
    unread_row = db.execute(
        f"SELECT COUNT(*) AS cnt FROM notifications WHERE {where_sql} AND is_read = 0",
        params,
    ).fetchone()
    return jsonify({
        "message": "Notification marked as read",
        "id": notification_id,
        "unread_count": int(unread_row["cnt"]) if unread_row else 0,
    })


@app.route("/api/notifications/read-all", methods=["POST"])
def mark_all_notifications_read():
    user = get_current_user_from_request()
    if not user:
        return jsonify({"error": "Unauthorized"}), 401
    data = request.get_json(silent=True) or {}
    portal = request.args.get("portal") or data.get("portal")
    where_sql, params = _notification_scope_clause(user, portal)
    if not where_sql:
        return jsonify({"error": "Forbidden notification portal scope"}), 403

    db = get_db()
    cur = db.execute(f"UPDATE notifications SET is_read = 1 WHERE {where_sql} AND is_read = 0", params)
    db.commit()
    return jsonify({
        "message": "All notifications marked as read",
        "updated": cur.rowcount,
        "unread_count": 0,
    })

# --- File Uploads ---
@app.route("/api/upload", methods=["POST"])
def upload_file():
    if "file" not in request.files:
        return jsonify({"error": "No file uploaded"}), 400
    file = request.files["file"]
    if file.filename == "":
        return jsonify({"error": "Empty filename"}), 400

    ext = os.path.splitext(file.filename)[1].lower()
    if ext not in [".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg"]:
        ext = ".jpg"

    raw_bytes = file.read()
    if not raw_bytes:
        return jsonify({"error": "Uploaded file is empty"}), 400

    os.makedirs(UPLOAD_FOLDER, exist_ok=True)
    filename = f"{uuid.uuid4().hex[:16]}{ext}"
    filepath = os.path.join(UPLOAD_FOLDER, filename)
    with open(filepath, "wb") as f:
        f.write(raw_bytes)

    if IS_VERCEL and len(raw_bytes) <= 1_500_000:
        mime_map = {
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".png": "image/png",
            ".webp": "image/webp",
            ".gif": "image/gif",
            ".svg": "image/svg+xml"
        }
        mime = mime_map.get(ext, "image/jpeg")
        url = f"data:{mime};base64,{base64.b64encode(raw_bytes).decode('ascii')}"
    else:
        url = f"/uploads/{filename}"
    return jsonify({"url": url, "filename": filename, "message": "File uploaded successfully"}), 201

@app.route("/uploads/<path:filename>")
def serve_upload(filename):
    return send_from_directory(UPLOAD_FOLDER, filename)

# --- Google Image Search Proxy / Fallback ---
@app.route("/api/search-google-images", methods=["GET"])
def search_google_images():
    query = request.args.get("q", "").strip()
    start = int(request.args.get("start", 0))
    count = int(request.args.get("count", 4))

    if not query:
        return jsonify({"images": []})

    fallback_pool = [
        {"url": "https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=600&q=80", "thumbnail": "https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=200&q=80", "title": f"Fresh {query} - Local Store", "source": "Marketplace Produce"},
        {"url": "https://images.unsplash.com/photo-1553279768-865429fa0078?auto=format&fit=crop&w=600&q=80", "thumbnail": "https://images.unsplash.com/photo-1553279768-865429fa0078?auto=format&fit=crop&w=200&q=80", "title": f"Premium {query} Pack", "source": "Local Farm Harvest"},
        {"url": "https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=600&q=80", "thumbnail": "https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=200&q=80", "title": f"Artisan Handcrafted {query}", "source": "City Bakery & Pantry"},
        {"url": "https://images.unsplash.com/photo-1550009158-9ebf69173e03?auto=format&fit=crop&w=600&q=80", "thumbnail": "https://images.unsplash.com/photo-1550009158-9ebf69173e03?auto=format&fit=crop&w=200&q=80", "title": f"Genuine {query} Device", "source": "Electronics Hub"},
        {"url": "https://images.unsplash.com/photo-1590658268037-6bf12165a8df?auto=format&fit=crop&w=600&q=80", "thumbnail": "https://images.unsplash.com/photo-1590658268037-6bf12165a8df?auto=format&fit=crop&w=200&q=80", "title": f"Modern {query}", "source": "Local Retailer"},
        {"url": "https://images.unsplash.com/photo-1474979266404-7eaacbcd87c5?auto=format&fit=crop&w=600&q=80", "thumbnail": "https://images.unsplash.com/photo-1474979266404-7eaacbcd87c5?auto=format&fit=crop&w=200&q=80", "title": f"Pure Natural {query}", "source": "Organic Direct"}
    ]

    selected = fallback_pool[start:start+count]
    return jsonify({"images": selected, "query": query, "start": start, "count": len(selected)})

# --- Helper functions for AI Services ---
def fetch_catalog_products_for_ai():
    db = get_db()
    rows = db.execute("""
        SELECT p.*,
               c.name as category_name,
               v.name as vendor_name,
               v.city as vendor_city
        FROM products p
        LEFT JOIN categories c ON p.category_id = c.id
        LEFT JOIN vendors v ON p.vendor_id = v.id
        WHERE p.status != 'deleted'
        ORDER BY p.created_at DESC
    """).fetchall()
    prods = []
    for r in rows:
        d = dict(r)
        d["categories"] = {"id": d["category_id"], "name": d["category_name"]}
        d["vendors"] = {"id": d["vendor_id"], "name": d["vendor_name"], "city": d["vendor_city"]}
        prods.append(d)
    return prods

def fetch_categories_for_ai():
    db = get_db()
    rows = db.execute("SELECT * FROM categories ORDER BY name ASC").fetchall()
    return [dict(r) for r in rows]

# --- AI Integration Endpoints ---

@app.route("/api/ai/status", methods=["GET"])
def ai_status():
    api_key = ai_service.get_gemini_api_key(get_db())
    return jsonify({
        "gemini_configured": bool(api_key),
        "active_model": "gemini-3.8-flash" if api_key else "Built-in Hyperlocal AI",
        "vision_engine": "Gemini Multimodal" if api_key else "Smart Local Vision",
        "voice_engine": "Web Speech + NLP Intent Parser",
        "recommendation_engine": "Affinity & Feature Matching",
        "features": ["image_search", "voice_search", "recently_viewed", "auto_recommendations", "ai_chatbot"]
    })

@app.route("/api/ai/image-search", methods=["POST"])
def ai_image_search():
    image_bytes = None
    mime_type = "image/jpeg"
    filename = ""

    if "image" in request.files:
        f = request.files["image"]
        filename = f.filename
        image_bytes = f.read()
        if filename.lower().endswith(".png"):
            mime_type = "image/png"
        elif filename.lower().endswith(".webp"):
            mime_type = "image/webp"
    elif request.is_json and request.json.get("image"):
        data_uri = request.json.get("image")
        filename = request.json.get("filename", "uploaded_image.jpg")
        if "," in data_uri:
            header, encoded = data_uri.split(",", 1)
            if "png" in header:
                mime_type = "image/png"
            elif "webp" in header:
                mime_type = "image/webp"
            image_bytes = base64.b64decode(encoded)
        else:
            image_bytes = base64.b64decode(data_uri)

    if not image_bytes:
        return jsonify({"error": "No image provided for visual search"}), 400

    catalog = fetch_catalog_products_for_ai()
    api_key = ai_service.get_gemini_api_key(get_db())

    detected = None
    engine = "local_vision"
    if api_key:
        try:
            detected = ai_service.analyze_image_with_gemini(api_key, image_bytes, mime_type)
            if detected:
                engine = "gemini"
        except Exception as e:
            print("Gemini image search fallback:", e)

    if not detected:
        detected = ai_service.analyze_image_locally(image_bytes, filename)

    matches = ai_service.match_products_by_visual_tags(catalog, detected)

    return jsonify({
        "detected": detected,
        "matches": matches[:12],
        "engine": engine,
        "total_matches": len(matches)
    })

@app.route("/api/ai/voice-parse", methods=["POST"])
def ai_voice_parse():
    data = request.get_json(silent=True) or {}
    transcript = data.get("transcript", "")
    categories = fetch_categories_for_ai()
    parsed = ai_service.parse_voice_query(transcript, categories)
    return jsonify(parsed)

@app.route("/api/ai/recommendations", methods=["POST"])
def ai_recommendations():
    data = request.get_json(silent=True) or {}
    viewed_ids = data.get("viewed_ids", [])
    limit = int(data.get("limit", 6))
    catalog = fetch_catalog_products_for_ai()
    recs = ai_service.generate_recommendations(viewed_ids, catalog, limit=limit)
    return jsonify({
        "recommendations": recs,
        "count": len(recs),
        "source": "recently_viewed_affinity"
    })

@app.route("/api/ai/chat", methods=["POST"])
def ai_chat():
    data = request.get_json(silent=True) or {}
    message = data.get("message", "").strip()
    history = data.get("history", [])

    if not message:
        return jsonify({"error": "Message is required"}), 400

    catalog = fetch_catalog_products_for_ai()
    categories = fetch_categories_for_ai()
    api_key = ai_service.get_gemini_api_key(get_db())

    # If Gemini is available
    if api_key:
        cat_lines = []
        for p in catalog[:15]:
            cat_lines.append(f"- [{p['id']}] {p['name']} ({p.get('category_name', 'General')}): ₹{p['price']}/{p.get('unit','item')} from {p.get('vendor_name','Local Shop')}")
        catalog_summary = "\n".join(cat_lines)

        order_info = ""
        order_match = re.search(r"\b((?:ORD|COD)-[a-zA-Z0-9\-]+)\b", message, re.IGNORECASE) or re.search(r"\b(\d{10})\b", message)
        if order_match:
            val = order_match.group(1)
            row = get_db().execute("SELECT * FROM orders WHERE id = ? OR customer_phone LIKE ? ORDER BY created_at DESC LIMIT 1", (val, f"%{val}%")).fetchone()
            if row:
                r_dict = dict(row)
                order_info = f"Found order: ID {r_dict['id']}, Status: {r_dict.get('order_status')}, Amount: ₹{r_dict.get('total_amount')}, Payment: {r_dict.get('payment_status')}"

        gemini_reply = ai_service.chat_with_gemini(api_key, message, history, catalog_summary, order_info)
        if gemini_reply:
            found_pids = re.findall(r"\[PROD_ID:\s*([^\]]+)\]", gemini_reply)
            suggested = [p for p in catalog if p["id"] in found_pids]
            clean_reply = re.sub(r"\[PROD_ID:\s*[^\]]+\]", "", gemini_reply).strip()
            return jsonify({
                "reply": clean_reply,
                "suggested_products": suggested,
                "suggested_actions": ["View catalog", "Ask about COD", "Track order"],
                "engine": "gemini"
            })

    # Local smart chat response
    local_res = ai_service.chat_locally(message, catalog, categories, get_db())
    local_res["engine"] = "local"
    return jsonify(local_res)

@app.route("/api/ai/settings", methods=["GET", "POST"])
def ai_settings():
    db = get_db()
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        new_key = data.get("gemini_api_key", "").strip()
        success = ai_service.set_gemini_api_key_in_db(db, new_key)
        return jsonify({
            "success": success,
            "message": "Gemini API key updated successfully" if new_key else "Gemini API key cleared (using local AI engine)",
            "gemini_configured": bool(new_key)
        })
    else:
        api_key = ai_service.get_gemini_api_key(db)
        masked = ""
        if api_key:
            masked = api_key[:4] + "..." + api_key[-4:] if len(api_key) > 8 else "***"
        return jsonify({
            "gemini_configured": bool(api_key),
            "masked_key": masked
        })

# --- Clean System Architecture & JSON Error Handlers ---
@app.route("/api/system/architecture", methods=["GET"])
def system_architecture_summary():
    """Return structured live runtime system architecture, portals, and API module metadata."""
    db = get_db()
    geofence = get_delivery_geofence_settings(db)
    return jsonify({
        "platform": "MAXMARKET Hyperlocal Digital Marketplace",
        "region": "Moodbidri, Mangaluru (Dakshina Kannada)",
        "architecture": {
            "frontend_portals": ["/", "/profile.html", "/admin.html", "/delivery.html"],
            "api_runtime": "Python Flask WSGI (Vercel Serverless / Local)",
            "database": "SQLite with foreign keys & auto-migrations",
            "auth": ["Firebase ID Tokens", "6-Digit OTP (SMTP / WhatsApp)", "Role RBAC (customer, vendor, delivery_partner, admin)"],
            "payment_modes": ["Cash on Delivery (COD) Only"],
            "notifications": ["SMTP Order & Status Acknowledgement Emails", "In-App Persistent Notification Bell Center", "WhatsApp Web Bridge"],
            "ai_engine": "Dual-Mode (Gemini Flash Cloud + Local Heuristic Fallback)",
            "geofence": geofence
        },
        "api_modules": [
            "health_and_system", "auth_and_otp", "customer_profile_and_wishlist",
            "catalog_and_reviews", "coupons_and_geofence", "cod_orders_and_email_acknowledgements",
            "order_cancellation_and_analytics", "vendor_requests", "delivery_partner_dispatch", "ai_and_uploads"
        ]
    })


@app.errorhandler(404)
def handle_not_found(err):
    if request.path.startswith("/api/"):
        return jsonify({"error": "API endpoint not found", "path": request.path}), 404
    return send_from_directory(FRONTEND_DIR, "index.html")


@app.errorhandler(405)
def handle_method_not_allowed(err):
    if request.path.startswith("/api/"):
        return jsonify({"error": "Method not allowed for this endpoint", "method": request.method}), 405
    return "Method Not Allowed", 405


@app.errorhandler(500)
def handle_internal_error(err):
    if request.path.startswith("/api/"):
        return jsonify({"error": "Internal server error. Please check your input or retry shortly."}), 500
    return "Internal Server Error", 500


# --- Static Frontend Serving ---
@app.route("/")
def serve_index():
    return send_from_directory(FRONTEND_DIR, "index.html")

@app.route("/admin.html")
def serve_admin():
    return send_from_directory(FRONTEND_DIR, "admin.html")

@app.route("/delivery")
@app.route("/delivery.html")
def serve_delivery():
    return send_from_directory(FRONTEND_DIR, "delivery.html")

@app.route("/profile")
@app.route("/profile.html")
def serve_profile():
    return send_from_directory(FRONTEND_DIR, "profile.html")

@app.route("/<path:path>")
def serve_static_files(path):
    if path.startswith("api/") or path == "api":
        return jsonify({"error": "API endpoint not found", "path": request.path}), 404
    if os.path.exists(os.path.join(FRONTEND_DIR, path)):
        return send_from_directory(FRONTEND_DIR, path)
    return send_from_directory(FRONTEND_DIR, "index.html")

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    print(f"=====================================================")
    print(f"  MAXMARKET Backend running at http://localhost:{port}")
    print(f"  Storefront: http://localhost:{port}/")
    print(f"  Admin Panel: http://localhost:{port}/admin.html")
    print(f"  Database: {DATABASE_PATH}")
    print(f"  Payment Mode: Cash on Delivery (COD) Only")
    print(f"=====================================================")
    app.run(host="0.0.0.0", port=port, debug=False)
