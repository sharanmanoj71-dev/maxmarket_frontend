import os
import sys
import json
import decimal
import shutil
import tempfile

os.environ.setdefault("MAXMARKET_FORCE_SQLITE", "1")

sys.path.append(os.path.dirname(os.path.abspath(__file__)))
import db_compat
import app as app_module

# Run tests against an isolated temporary copy of the database and uploads folder
_tmp_dir = tempfile.TemporaryDirectory()
_orig_db = app_module.DATABASE_PATH
_test_db = os.path.join(_tmp_dir.name, "test_maxmarket.db")
if os.path.exists(_orig_db):
    shutil.copy2(_orig_db, _test_db)
app_module.DATABASE_PATH = _test_db
app_module.UPLOAD_FOLDER = os.path.join(_tmp_dir.name, "uploads")
os.makedirs(app_module.UPLOAD_FOLDER, exist_ok=True)

app = app_module.app
init_db = app_module.init_db
get_db = app_module.get_db

init_db()
client = app.test_client()

print("==================================================")
print("  MAXMARKET BACKEND AUTOMATED TEST SUITE")
print("==================================================")

# 1. Health Check
res = client.get("/api/health")
assert res.status_code == 200, f"Health check failed: {res.status_code}"
data = res.get_json()
print("✓ Health Check:", data.get("status"), "-", data.get("payment"))

# 2. Categories
res = client.get("/api/categories")
assert res.status_code == 200
cats = res.get_json()
assert len(cats) >= 5, "Categories count too low"
print(f"✓ Categories loaded: {len(cats)} categories")

# 3. Vendors
res = client.get("/api/vendors")
assert res.status_code == 200
vendors = res.get_json()
assert len(vendors) >= 3, "Vendors count too low"
print(f"✓ Vendors loaded: {len(vendors)} active shops")

# 4. Product Catalog
res = client.get("/api/products")
assert res.status_code == 200
products = res.get_json()
assert len(products) >= 9, "Products count too low"
print(f"✓ Product Catalog: {len(products)} live products")

# Test Category Filter
res_cat = client.get("/api/products?category=Groceries")
assert res_cat.status_code == 200
groceries = res_cat.get_json()
print(f"✓ Filter by Category (Groceries): {len(groceries)} products")

# 5. Vendor Shop Request (Submit)
req_payload = {
    "shopName": "Sunrise Herbal & Organics",
    "ownerName": "Pooja Hegde",
    "email": "pooja.sunrise@example.com",
    "phone": "+91 98112 33445",
    "city": "Mumbai",
    "address": "Shop 12, Sunrise Plaza, Andheri East",
    "description": "Authentic Ayurvedic oils, herbal hair care, pure aloe vera gels, and natural soaps."
}
res_req = client.post("/api/vendor-requests", json=req_payload)
assert res_req.status_code == 201, f"Vendor request failed: {res_req.data}"
req_data = res_req.get_json()
req_id = req_data["request_id"]
print(f"✓ Vendor Shop Request Submitted: ID={req_id}, status={req_data['status']}")

# 6. Admin Login (Demo / Direct)
admin_login = client.post("/api/auth/login-admin", json={"demo_mode": True})
assert admin_login.status_code == 200
admin_token = admin_login.get_json()["token"]
headers = {"Authorization": f"Bearer {admin_token}"}
print("✓ Admin Login: Authenticated as vsssteam05@gmail.com")

# 7. Admin List Vendor Requests
res_reqs = client.get("/api/vendor-requests", headers=headers)
assert res_reqs.status_code == 200
all_reqs = res_reqs.get_json()
assert any(r["id"] == req_id for r in all_reqs), "Submitted request not in admin list"
print(f"✓ Admin Vendor Requests View: {len(all_reqs)} total requests")

# 8. Admin Approves Vendor Request (Enables Shop)
res_approve = client.post(f"/api/vendor-requests/{req_id}/approve", headers=headers)
assert res_approve.status_code == 200
approve_data = res_approve.get_json()
new_vendor_id = approve_data["vendor_id"]
print(f"✓ Admin Approved Shop: '{approve_data['message']}' -> Created vendor ID: {new_vendor_id}")

# Verify that the new vendor is now in active vendors list
res_vendors_after = client.get("/api/vendors")
active_vendor_ids = [v["id"] for v in res_vendors_after.get_json()]
assert new_vendor_id in active_vendor_ids, "Newly approved vendor is not in active vendors list!"
print("✓ Verified: Newly approved shop is now active and live in the vendor catalog!")

# 9. Customer Order with Cash on Delivery (COD) ONLY
order_item = products[0]
initial_stock = order_item["stock_quantity"]
order_payload = {
    "customer_name": "Kavita Rao",
    "customer_phone": "+91 98200 44556",
    "delivery_address": "Flat 601, Sea Breeze Apartments, Juhu",
    "delivery_area": "Juhu Tara Road",
    "delivery_city": "Mumbai",
    "notes": "Please call before arrival. Will pay exact cash.",
    "items": [
        {
            "id": order_item["id"],
            "name": order_item["name"],
            "price": order_item["price"],
            "quantity": 2,
            "unit": order_item["unit"],
            "vendor_name": order_item["vendors"]["name"]
        }
    ]
}
assert client.post("/api/orders", json=order_payload).status_code == 401, "Guest order should require sign-in"
res_order = client.post("/api/orders", headers=headers, json=order_payload)
assert res_order.status_code == 201, f"Order placement failed: {res_order.data}"
order_result = res_order.get_json()
order_id = order_result["order_id"]
assert order_result["payment_method"] == "Cash on Delivery (COD)"
print(f"✓ Order Placed with Cash on Delivery (COD): ID={order_id}, Amount={order_result['total_amount']}")

# Verify stock decremented
res_prod_check = client.get(f"/api/products/{order_item['id']}")
updated_prod = res_prod_check.get_json()
assert updated_prod["stock_quantity"] == initial_stock - 2, f"Stock was not decremented correctly: {updated_prod['stock_quantity']} vs {initial_stock - 2}"
print(f"✓ Verified: Stock successfully decremented from {initial_stock} to {updated_prod['stock_quantity']}")

# 10. Customer Order History Lookup
res_my_orders = client.get(f"/api/orders/my?phone=%2B91+98200+44556")
assert res_my_orders.status_code == 200
my_orders = res_my_orders.get_json()
assert any(o["id"] == order_id for o in my_orders), "Order not found in customer orders list"
print(f"✓ Customer Orders Lookup by Phone: Found order {order_id} with status '{my_orders[0]['order_status']}'")

# 11. Admin Orders View & Status Update
res_admin_orders = client.get("/api/orders", headers=headers)
assert res_admin_orders.status_code == 200
assert any(o["id"] == order_id for o in res_admin_orders.get_json())
print(f"✓ Admin Orders View: {len(res_admin_orders.get_json())} total orders")

# Update order status to 'Confirmed'
res_status = client.put(f"/api/orders/{order_id}/status", headers=headers, json={"status": "Confirmed"})
assert res_status.status_code == 200
print(f"✓ Admin Order Status Updated: {order_id} -> 'Confirmed'")

# Update order status to 'Delivered' (Cash collected)
res_status2 = client.put(f"/api/orders/{order_id}/status", headers=headers, json={"status": "Delivered"})
assert res_status2.status_code == 200
assert res_status2.get_json()["payment_status"] == "Paid (Cash collected)"
print(f"✓ Admin Order Status Updated: {order_id} -> 'Delivered (Cash collected)'")

# 12. Google Image Recommendations Search Endpoint
res_img = client.get("/api/search-google-images?q=mangoes&start=0&count=3")
assert res_img.status_code == 200
img_data = res_img.get_json()
assert len(img_data["images"]) > 0
print(f"✓ Google Image Search Proxy: Returned {len(img_data['images'])} recommendations for 'mangoes'")

# 13. Phone OTP Generation & Verification Flow
otp_email = "vsssteam05@gmail.com"
app.config["TESTING"] = True
res_otp_req = client.post("/api/auth/request-otp", json={"email": otp_email, "phone": "9876501234", "purpose": "signup"})
assert res_otp_req.status_code == 200, f"OTP request failed: {res_otp_req.data}"
otp_data = res_otp_req.get_json()
assert otp_data["phone"] == "+919876501234"
assert "demo_otp" not in otp_data, "OTP must never be leaked in HTTP response"

with app.app_context():
    row = get_db().execute("SELECT code FROM phone_otps WHERE phone = ? AND email = ?", ("+919876501234", otp_email)).fetchone()
    assert row is not None, "OTP row missing from DB"
    stored_otp = row["code"]

# Wrong OTP should return 401
res_otp_bad = client.post("/api/auth/verify-otp", json={"email": otp_email, "phone": "+91 98765 01234", "code": "000000" if stored_otp != "000000" else "999999"})
assert res_otp_bad.status_code == 401, f"Expected 401 for wrong OTP, got {res_otp_bad.status_code}"

# Matching OTP (even with spaced formatting) should verify and return otp_token
res_otp_ok = client.post("/api/auth/verify-otp", json={"email": otp_email, "phone": "+91 98765 01234", "code": stored_otp})
assert res_otp_ok.status_code == 200, f"OTP verify failed: {res_otp_ok.data}"
otp_ok = res_otp_ok.get_json()
assert otp_ok["verified"] is True and otp_ok["otp_token"]

# Verify token binds verified phone to user profile
res_vt = client.post("/api/auth/verify-token", json={"id_token": admin_token, "phone": "+91 98765 01234", "otp_token": otp_ok["otp_token"]})
assert res_vt.status_code == 200, f"Verify token failed: {res_vt.data}"
vt_user = res_vt.get_json()["user"]
assert vt_user["phone"] == "+919876501234" and vt_user["phone_verified"] is True

# Mismatched phone for already-verified email must be blocked (403) on both check-phone and request-otp
res_chk_ok = client.post("/api/auth/check-phone", json={"email": otp_email, "phone": "9876501234", "purpose": "login"})
assert res_chk_ok.status_code == 200 and res_chk_ok.get_json()["phone"] == "+919876501234"
res_chk_mismatch = client.post("/api/auth/check-phone", json={"email": otp_email, "phone": "9999988888", "purpose": "login"})
assert res_chk_mismatch.status_code == 403, f"Expected 403 for check-phone mismatch, got {res_chk_mismatch.status_code}"
res_chk_dup = client.post("/api/auth/check-phone", json={"email": "another.user@example.com", "phone": "9876501234", "purpose": "signup"})
assert res_chk_dup.status_code == 409, f"Expected 409 for check-phone duplicate, got {res_chk_dup.status_code}"

res_mismatch = client.post("/api/auth/request-otp", json={"email": otp_email, "phone": "9999988888", "purpose": "login"})
assert res_mismatch.status_code == 403, f"Expected 403 for mismatched phone, got {res_mismatch.status_code}"

# Duplicate verified phone on a new signup email must be blocked (409)
res_dup = client.post("/api/auth/request-otp", json={"email": "another.user@example.com", "phone": "9876501234", "purpose": "signup"})
assert res_dup.status_code == 409, f"Expected 409 for duplicate verified phone, got {res_dup.status_code}"

# Clean up test phone binding and verify both unconfigured (503) and server_console fallback (200, no OTP leak)
import app as app_module
with app.app_context():
    get_db().execute("UPDATE users SET phone = NULL, phone_verified = 0 WHERE id = ?", ("admin-demo-user",))
    get_db().commit()

app.config["TESTING"] = False
prev_console = app_module.OTP_CONSOLE_FALLBACK
prev_smtp_user = app_module.SMTP_USER
prev_smtp_pass = app_module.SMTP_PASS
prev_meta_id = app_module.META_WA_PHONE_NUMBER_ID
prev_twilio_sid = app_module.TWILIO_SID
prev_fast2sms = app_module.FAST2SMS_API_KEY

app_module.OTP_CONSOLE_FALLBACK = False
app_module.SMTP_USER = None
app_module.SMTP_PASS = None
app_module.META_WA_PHONE_NUMBER_ID = None
app_module.TWILIO_SID = None
app_module.FAST2SMS_API_KEY = None
res_unconfigured = client.post("/api/auth/request-otp", json={"email": "unconfigured@example.com", "phone": "9876501235", "purpose": "signup"})
assert res_unconfigured.status_code == 503, f"Expected 503 when OTP provider is unconfigured, got {res_unconfigured.status_code}"
assert "demo_otp" not in (res_unconfigured.get_json() or {})

# Verify multi-channel delivery (Email + SMS simultaneously)
orig_email_otp = app_module._send_email_otp
orig_sms_otp = app_module._send_sms_otp
app_module._send_email_otp = lambda e, p, c: ("email_smtp", True, None)
app_module._send_sms_otp = lambda p, c: ("fast2sms", True, None)
try:
    mode, ok, err = app_module._deliver_otp("multi@example.com", "+919876501237", "123456")
    assert ok is True and mode == "email+sms" and err is None, f"Expected email+sms, got {mode}"
finally:
    app_module._send_email_otp = orig_email_otp
    app_module._send_sms_otp = orig_sms_otp

app_module.OTP_CONSOLE_FALLBACK = True
res_console = client.post("/api/auth/request-otp", json={"email": "console@example.com", "phone": "9876501236", "purpose": "signup"})
assert res_console.status_code == 200, f"Expected 200 in console fallback mode, got {res_console.status_code}"
console_data = res_console.get_json() or {}
assert console_data.get("delivery_mode") == "server_console" and "demo_otp" not in console_data
with app.app_context():
    get_db().execute("DELETE FROM phone_otps WHERE email = ?", ("console@example.com",))
    get_db().commit()

app_module.OTP_CONSOLE_FALLBACK = prev_console
app_module.SMTP_USER = prev_smtp_user
app_module.SMTP_PASS = prev_smtp_pass
app_module.META_WA_PHONE_NUMBER_ID = prev_meta_id
app_module.TWILIO_SID = prev_twilio_sid
app_module.FAST2SMS_API_KEY = prev_fast2sms
print("✓ Phone OTP Generation, Multi-Channel Delivery & Security Binding: Passed")

# 14. Order Acknowledgement & Status Milestone Emails on Checkout (COD Only)
app.config["TESTING"] = True
sent_receipts = []
orig_smtp_send = app_module._send_smtp_email
def _mock_smtp_send(to_email, subject, body_text):
    sent_receipts.append((to_email, subject, body_text))
    return True, None

app_module._send_smtp_email = _mock_smtp_send
try:
    receipt_payload = {
        "customer_name": "Test Buyer",
        "customer_email": "buyer@example.com",
        "customer_phone": "+91 98200 44556",
        "delivery_address": "101 Swaraj Maidan Road, Moodbidri",
        "delivery_area": "Moodbidri Town",
        "delivery_city": "Moodbidri, Mangaluru",
        "items": [{"id": order_item["id"], "quantity": 1}]
    }
    res_receipt = client.post("/api/orders", headers=headers, json=receipt_payload)
    assert res_receipt.status_code == 201, f"Order receipt test failed: {res_receipt.data}"
    rec_data = res_receipt.get_json()
    assert rec_data["confirmation_email_sent"] is True, "Customer must receive an order confirmation email"
    assert len(sent_receipts) >= 1
    cust_mail = next(m for m in sent_receipts if m[0] == "buyer@example.com")
    assert rec_data["order_id"] in cust_mail[1] and order_item["name"] in cust_mail[2]
    assert "Cash on Delivery (COD)" in cust_mail[2]

    # Updating order status should dispatch timely status emails to buyer, vendor, and approved riders
    count_before = len(sent_receipts)
    res_conf_mail = client.put(f"/api/orders/{rec_data['order_id']}/status", headers=headers, json={"status": "Confirmed"})
    assert res_conf_mail.status_code == 200
    new_mails = sent_receipts[count_before:]
    assert any(m[0] == "buyer@example.com" and "Confirmed" in m[1] for m in new_mails)
    assert any("arjun.rider" in m[0] for m in new_mails)
    print(f"✓ Order Email Acknowledgement & Status Milestone Emails: Verified for {rec_data['order_id']}")

    # 15. COD-Only Enforcement, Customer Order Cancellation (+ Stock Restore) & Analytics
    vendor_login = client.post("/api/auth/login-vendor", json={"vendor_id": order_item["vendor_id"]})
    assert vendor_login.status_code == 200, f"Vendor login failed: {vendor_login.data}"
    vendor_token = vendor_login.get_json()["token"]
    vendor_headers = {"Authorization": f"Bearer {vendor_token}"}

    stock_before_upi = client.get(f"/api/products/{order_item['id']}").get_json()["stock_quantity"]
    res_upi_ok = client.post("/api/orders", headers=headers, json={
        **receipt_payload,
        "payment_method": "Online Payment (UPI)"
    })
    assert res_upi_ok.status_code == 201, f"Online UPI checkout should succeed, got {res_upi_ok.status_code}: {res_upi_ok.get_json()}"
    upi_json = res_upi_ok.get_json()
    assert upi_json["payment_method"] == "Online Payment (UPI)"
    assert upi_json["vendor_release_status"] == "unreleased"
    assert upi_json.get("upi_payment", {}).get("upi_link", "").startswith("upi://pay?")
    # Restore stock reference for the subsequent COD cancellation test
    stock_before_upi = client.get(f"/api/products/{order_item['id']}").get_json()["stock_quantity"]

    # Customer places a COD order and cancels it -> stock restores + cancellation email sent
    res_cancel_ord = client.post("/api/orders", headers=headers, json={
        **receipt_payload,
        "customer_email": "cancel.buyer@example.com",
        "items": [{"id": order_item["id"], "quantity": 2}]
    })
    assert res_cancel_ord.status_code == 201
    cancel_oid = res_cancel_ord.get_json()["order_id"]
    stock_after_place = client.get(f"/api/products/{order_item['id']}").get_json()["stock_quantity"]
    assert stock_after_place == stock_before_upi - 2

    res_cancel = client.post(f"/api/orders/{cancel_oid}/cancel", headers=headers, json={"reason": "Ordered wrong quantity"})
    assert res_cancel.status_code == 200 and res_cancel.get_json()["order_status"] == "Cancelled"
    stock_after_cancel = client.get(f"/api/products/{order_item['id']}").get_json()["stock_quantity"]
    assert stock_after_cancel == stock_before_upi, "Cancellation must restore reserved stock"
    assert any(m[0] == "cancel.buyer@example.com" and "Cancelled" in m[1] for m in sent_receipts)

    # Delivery Partner claims and delivers a Confirmed COD order
    rider_login = client.post("/api/delivery-partner/login", json={"rider_id": "rider-arjun-1"})
    assert rider_login.status_code == 200, f"Rider login failed: {rider_login.data}"
    rider_headers = {"Authorization": f"Bearer {rider_login.get_json()['token']}"}
    avail = client.get("/api/delivery-partner/orders", headers=rider_headers).get_json()["available_orders"]
    assert any(o["id"] == rec_data["order_id"] for o in avail)
    assert client.post("/api/delivery-partner/accept", headers=rider_headers, json={"order_id": rec_data["order_id"]}).status_code == 200
    assert client.post("/api/delivery-partner/status", headers=rider_headers, json={"order_id": rec_data["order_id"], "status": "Out for Delivery"}).status_code == 200
    assert client.post("/api/delivery-partner/status", headers=rider_headers, json={"order_id": rec_data["order_id"], "status": "Delivered"}).status_code == 200

    # Admin & Vendor Analytics endpoint returns clean revenue & counts
    res_adm_analytics = client.get("/api/orders/analytics", headers=headers)
    assert res_adm_analytics.status_code == 200
    adm_an = res_adm_analytics.get_json()
    assert adm_an["delivered_orders"] >= 1 and adm_an["cancelled_orders"] >= 1 and adm_an["total_delivered_revenue"] > 0
    res_ven_analytics = client.get("/api/orders/analytics", headers=vendor_headers)
    assert res_ven_analytics.status_code == 200
    print(f"✓ COD-Only Policy, Customer Cancellation (+ Stock Restore) & Analytics: Passed ({cancel_oid})")
finally:
    app_module._send_smtp_email = orig_smtp_send
    app.config["TESTING"] = False

# 16. WhatsApp COD Order Notification Integration (whatsapp-web.js service bridge)
app.config["TESTING"] = True
app.config["WHATSAPP_TEST_SYNC"] = True
wa_sent_messages = []
orig_wa_post = app_module._post_whatsapp_service_message
def _mock_wa_post(phone, message, order_id=None, event_type=None):
    wa_sent_messages.append({
        "phone": phone,
        "message": message,
        "order_id": order_id,
        "event_type": event_type,
    })
    return True, None

app_module._post_whatsapp_service_message = _mock_wa_post
try:
    with app.app_context():
        get_db().execute(
            "INSERT OR REPLACE INTO users (id, email, full_name, phone, role) VALUES (?, ?, ?, ?, 'customer')",
            ("wa-test-cust", "wacust@example.com", "Rohan Shetty", "+919900112233")
        )
        get_db().commit()

    res_wa_cod = client.post("/api/orders", headers=headers, json={
        "customer_name": "Rohan Shetty",
        "customer_email": "wacust@example.com",
        "customer_phone": "9111122222",
        "delivery_address": "Main Road, Moodbidri",
        "delivery_city": "Moodbidri",
        "payment_method": "Cash on Delivery (COD)",
        "items": [{"id": order_item["id"], "quantity": 1}]
    })
    assert res_wa_cod.status_code == 201, f"WA COD order failed: {res_wa_cod.data}"
    wa_cod_id = res_wa_cod.get_json()["order_id"]
    assert len(wa_sent_messages) == 1
    placed_msg = wa_sent_messages[-1]
    assert placed_msg["phone"] == "+919900112233", f"Expected registered user phone, got {placed_msg['phone']}"
    assert placed_msg["event_type"] == "placed"
    for expected_token in ("MAXMARKET", "Rohan Shetty", wa_cod_id, order_item["name"], "Cash on Delivery (COD)", "Confirmed"):
        assert expected_token in placed_msg["message"], f"Missing '{expected_token}' in WhatsApp message"

    for st, expected_phrase in [
        ("Confirmed", "Order Confirmed"),
        ("Packed", "Being Prepared"),
        ("Out for Delivery", "Out for Delivery"),
        ("Delivered", "Completed & Delivered"),
        ("Cancelled", "Order Cancelled"),
    ]:
        res_st = client.put(f"/api/orders/{wa_cod_id}/status", headers=headers, json={"status": st})
        assert res_st.status_code == 200
        assert expected_phrase in wa_sent_messages[-1]["message"]

    res_wa_status = client.get("/api/whatsapp/status")
    assert res_wa_status.status_code == 200
    print(f"✓ WhatsApp COD Order Confirmation & Status Updates ({len(wa_sent_messages)} notifications verified): Passed")
finally:
    app_module._post_whatsapp_service_message = orig_wa_post
    app.config["WHATSAPP_TEST_SYNC"] = False
    app.config["TESTING"] = False

# 17. Persistent In-App Notifications Across All Roles
assert client.get("/api/notifications").status_code == 401
assert client.get("/api/notifications?portal=admin", headers=vendor_headers).status_code == 403

res_adm_notif = client.get("/api/notifications?portal=admin", headers=headers)
assert res_adm_notif.status_code == 200
adm_notif_data = res_adm_notif.get_json()
assert adm_notif_data["unread_count"] > 0 and len(adm_notif_data["notifications"]) > 0
first_adm_nid = adm_notif_data["notifications"][0]["id"]

res_ven_notif = client.get("/api/notifications?portal=vendor", headers=vendor_headers)
assert res_ven_notif.status_code == 200 and len(res_ven_notif.get_json()["notifications"]) > 0

res_rid_notif = client.get("/api/notifications?portal=delivery_partner", headers=rider_headers)
assert res_rid_notif.status_code == 200 and len(res_rid_notif.get_json()["notifications"]) > 0

res_cust_notif = client.get("/api/notifications?portal=customer", headers=headers)
assert res_cust_notif.status_code == 200 and len(res_cust_notif.get_json()["notifications"]) > 0

assert client.post(f"/api/notifications/{first_adm_nid}/read?portal=vendor", headers=vendor_headers).status_code == 403
assert client.post(f"/api/notifications/{first_adm_nid}/read?portal=admin", headers=headers).status_code == 200
res_read_all = client.post("/api/notifications/read-all?portal=admin", headers=headers)
assert res_read_all.status_code == 200 and res_read_all.get_json()["unread_count"] == 0
print("✓ Persistent In-App Notifications: All roles & scoping isolation verified!")

# 18. Authenticated Customer -> Shop Request -> Admin Approval -> Vendor Portal Unlock
orig_fb_verify = app_module.verify_firebase_id_token
def _mock_cust_verify(tok):
    if tok == "MOCK_CUST_OWNER_TOKEN":
        return {"uid": "cust-shop-owner", "email": "owner.personal@example.com", "name": "Ananya Pai"}
    return orig_fb_verify(tok)

app_module.verify_firebase_id_token = _mock_cust_verify
try:
    cust_headers = {"Authorization": "Bearer MOCK_CUST_OWNER_TOKEN"}
    # First sign in as customer
    res_cust_me = client.get("/api/auth/me", headers=cust_headers)
    assert res_cust_me.status_code == 200 and res_cust_me.get_json()["user"]["role"] == "customer"

    # Submit shop request with a different shop contact email
    res_cust_req = client.post("/api/vendor-requests", headers=cust_headers, json={
        "shopName": "Pai Coastal Pickles",
        "ownerName": "Ananya Pai",
        "email": "shop.pickles@example.com",
        "phone": "+91 98450 12345",
        "city": "Moodbidri, Mangaluru",
        "address": "Swaraj Maidan, Moodbidri",
        "description": "Homemade coastal pickles & papads."
    })
    assert res_cust_req.status_code == 201
    cust_req_id = res_cust_req.get_json()["request_id"]

    # Admin approves the shop request
    res_cust_approve = client.post(f"/api/vendor-requests/{cust_req_id}/approve", headers=headers)
    assert res_cust_approve.status_code == 200

    # Customer account should now resolve as Vendor everywhere (by UID even when contact email differs)
    res_req_st = client.get("/api/vendor-requests/status?email=owner.personal@example.com", headers=cust_headers)
    assert res_req_st.status_code == 200 and res_req_st.get_json()["has_shop"] is True and res_req_st.get_json()["status"] == "approved"

    res_cust_prof = client.get("/api/customer/profile", headers=cust_headers)
    assert res_cust_prof.status_code == 200 and res_cust_prof.get_json()["role"] == "vendor" and res_cust_prof.get_json()["has_approved_shop"] is True

    res_my_shop = client.get("/api/vendor/my-shop", headers=cust_headers)
    assert res_my_shop.status_code == 200 and res_my_shop.get_json()["has_shop"] is True
    assert res_my_shop.get_json()["vendor"]["name"] == "Pai Coastal Pickles"
    print("✓ Customer -> Approved Vendor Role Upgrade & UID Shop Unlock: Passed")
finally:
    app_module.verify_firebase_id_token = orig_fb_verify

# 19. Postgres / Neon SQL Compatibility Layer Verification
pg_ins = db_compat.translate_sql_for_postgres(
    "INSERT OR IGNORE INTO coupons (code, description) VALUES (?, '10% off? yes')"
)
assert "ON CONFLICT DO NOTHING" in pg_ins and "%s" in pg_ins and "'10% off? yes'" in pg_ins
pg_rep = db_compat.translate_sql_for_postgres(
    "INSERT OR REPLACE INTO phone_otps (phone, email, code, attempts, expires_at, created_at) VALUES (?, ?, ?, 0, ?, ?)"
)
assert "ON CONFLICT (phone, email) DO UPDATE SET" in pg_rep and pg_rep.count("%s") == 5
pg_ddl = db_compat.translate_sql_for_postgres(
    "CREATE TABLE t (data BLOB, price REAL, created_at TEXT DEFAULT (datetime('now')))"
)
assert "BYTEA" in pg_ddl and "DOUBLE PRECISION" in pg_ddl and "to_char(now() at time zone 'utc'" in pg_ddl
assert db_compat.translate_sql_for_postgres("PRAGMA foreign_keys = ON") is None
pg_alt = db_compat.translate_sql_for_postgres("ALTER TABLE orders ADD COLUMN vendor_id TEXT")
assert "ADD COLUMN IF NOT EXISTS" in pg_alt
row_obj = db_compat.DbRow(["avg", "raw"], [decimal.Decimal("4.5"), memoryview(b"abc")])
assert isinstance(row_obj["avg"], float) and row_obj["avg"] == 4.5
assert row_obj["raw"] == b"abc" and "avg" in row_obj.keys()
print("✓ Dual Postgres/SQLite Compatibility Adapter: Passed")

# 20. Timely Email Alerts across Vendor Request, COD Order, Status, Claim & Delivery
sent_email_log = []
orig_smtp_send = app_module._send_smtp_email
def _capture_smtp(to_email, subject, body_text):
    sent_email_log.append((to_email.lower(), subject, body_text))
    return True, None

app_module.TESTING = True
app.config["TESTING"] = True
app_module._send_smtp_email = _capture_smtp
try:
    # Vendor shop request triggers email to Admin & Applicant and appears immediately in GET /api/vendor-requests
    sent_email_log.clear()
    res_vr2 = client.post("/api/vendor-requests", json={
        "shopName": "Alangar Spice Depot",
        "ownerName": "Deepak Shetty",
        "email": "deepak.shop@example.com",
        "phone": "+91 99112 23344",
        "address": "Car Street",
        "city": "Moodbidri, Mangaluru",
        "description": "Coastal spices and filter coffee"
    })
    assert res_vr2.status_code == 201
    vr2_id = res_vr2.get_json()["request_id"]
    vr_admin_list = client.get("/api/vendor-requests", headers=headers).get_json()
    matched_vr = [x for x in vr_admin_list if x["id"] == vr2_id]
    assert len(matched_vr) == 1 and matched_vr[0]["shop_name"] == "Alangar Spice Depot"
    recipients_vr = {r for r, _, _ in sent_email_log}
    assert app_module.ADMIN_EMAIL.lower() in recipients_vr
    assert "deepak.shop@example.com" in recipients_vr

    sent_email_log.clear()
    assert client.post(f"/api/vendor-requests/{vr2_id}/approve", headers=headers).status_code == 200
    assert any(r == "deepak.shop@example.com" and "Approved" in s for r, s, _ in sent_email_log)

    # Order placed -> Customer + Vendor + Admin receive email
    sent_email_log.clear()
    res_o2 = client.post("/api/orders", headers=headers, json={
        "customer_name": "Kiran Test",
        "customer_email": "kiran.notify@example.com",
        "customer_phone": "+91 98450 55555",
        "delivery_address": "10 Main St, Vidyagiri",
        "delivery_area": "Vidyagiri, Moodbidri",
        "delivery_city": "Moodbidri, Mangaluru",
        "payment_method": "Cash on Delivery (COD)",
        "items": [{"product_id": "prod-1", "quantity": 1}]
    })
    assert res_o2.status_code == 201
    o2_id = res_o2.get_json()["order_id"]
    order_recips = {r for r, _, _ in sent_email_log}
    assert "kiran.notify@example.com" in order_recips
    assert "greenbasket@maxmarket.local" in order_recips
    assert app_module.ADMIN_EMAIL.lower() in order_recips

    # Confirmed status -> Customer + Approved Riders receive email
    sent_email_log.clear()
    assert client.put(f"/api/orders/{o2_id}/status", headers=headers, json={"status": "Confirmed"}).status_code == 200
    confirm_recips = {r for r, _, _ in sent_email_log}
    assert "kiran.notify@example.com" in confirm_recips
    assert "arjun.rider@maxmarket.local" in confirm_recips

    # Rider claims job -> Customer + Vendor + Admin + Claiming Rider receive email
    sent_email_log.clear()
    assert client.post("/api/delivery-partner/accept", headers=rider_headers, json={"order_id": o2_id}).status_code == 200
    claim_recips = {r for r, _, _ in sent_email_log}
    assert "kiran.notify@example.com" in claim_recips
    assert "greenbasket@maxmarket.local" in claim_recips
    assert "arjun.rider@maxmarket.local" in claim_recips
    assert app_module.ADMIN_EMAIL.lower() in claim_recips

    # Rider marks Delivered -> Customer + Vendor + Admin receive email
    sent_email_log.clear()
    assert client.post("/api/delivery-partner/status", headers=rider_headers, json={"order_id": o2_id, "status": "Delivered"}).status_code == 200
    deliv_recips = {r for r, _, _ in sent_email_log}
    assert "kiran.notify@example.com" in deliv_recips
    assert "greenbasket@maxmarket.local" in deliv_recips
    assert app_module.ADMIN_EMAIL.lower() in deliv_recips
    print("✓ Timely Multi-Role Emails (Customer, Vendor, Rider & Admin): Passed")
finally:
    app_module._send_smtp_email = orig_smtp_send

# 21. Strict 10-Digit Mobile Validation
res_bad_phone_order = client.post("/api/orders", headers=headers, json={
    "customer_name": "Short Phone",
    "customer_phone": "12345",
    "delivery_address": "10 Main St, Vidyagiri",
    "items": [{"product_id": "prod-1", "quantity": 1}]
})
assert res_bad_phone_order.status_code == 400
res_bad_phone_vr = client.post("/api/vendor-requests", json={
    "shopName": "Bad Phone Shop",
    "ownerName": "Test",
    "email": "badphone@example.com",
    "phone": "987654321"
})
assert res_bad_phone_vr.status_code == 400
res_bad_phone_prof = client.put("/api/customer/profile", headers=headers, json={"phone": "98765432109876"})
assert res_bad_phone_prof.status_code == 400
print("✓ Strict 10-Digit Mobile Validation: Passed")

# 22. Multi-Vendor UPI Payment Verification, Shop UPI Fallback/Edit & Vendor Settlements
# 22a. Shop request without UPI ID falls back to Admin UPI ID; Admin can edit any shop's UPI ID
res_vr_no_upi = client.post("/api/vendor-requests", json={
    "shopName": "Coastal Spice Hub",
    "ownerName": "Anand Shetty",
    "email": "coastal.spice@example.com",
    "phone": "9845098450",
    "city": "Moodbidri, Mangaluru",
    "address": "Swaraj Maidan",
    "description": "Local spices"
})
assert res_vr_no_upi.status_code == 201
assert res_vr_no_upi.get_json()["upi_id"] == "maxmarket.admin@okaxis"
req_no_upi_id = res_vr_no_upi.get_json()["request_id"]
res_vr_app = client.post(f"/api/vendor-requests/{req_no_upi_id}/approve", headers=headers)
assert res_vr_app.status_code == 200
approved_vid = res_vr_app.get_json()["vendor_id"]
approved_vendor = next(v for v in client.get("/api/vendors").get_json() if v["id"] == approved_vid)
assert approved_vendor["upi_id"] == "maxmarket.admin@okaxis"

res_edit_upi = client.put(f"/api/vendors/{approved_vid}", headers=headers, json={"upi_id": "coastal.spice@okicici"})
assert res_edit_upi.status_code == 200
edited_vendor = next(v for v in client.get("/api/vendors").get_json() if v["id"] == approved_vid)
assert edited_vendor["upi_id"] == "coastal.spice@okicici"

# 22b. Multi-vendor UPI checkout splits 1 main order into N unreleased vendor_orders
all_prods = [p for p in client.get("/api/products").get_json() if p.get("vendor_id") and int(p.get("stock_quantity", 0)) >= 2]
vendor_a_prod = all_prods[0]
vendor_a_id = vendor_a_prod["vendor_id"]
vendor_b_prod = next(p for p in all_prods if p.get("vendor_id") != vendor_a_id)
vendor_a_info = next(v for v in client.get("/api/vendors").get_json() if v["id"] == vendor_a_id)

res_mv_upi = client.post("/api/orders", headers=headers, json={
    "customer_name": "Multi Vendor Buyer",
    "customer_email": "mv.buyer@example.com",
    "customer_phone": "9876501234",
    "delivery_address": "Vidyagiri, Moodbidri",
    "payment_method": "Online Payment (UPI)",
    "items": [
        {"product_id": vendor_a_prod["id"], "quantity": 1},
        {"product_id": vendor_b_prod["id"], "quantity": 1}
    ]
})
assert res_mv_upi.status_code == 201, res_mv_upi.get_json()
mv_data = res_mv_upi.get_json()
mv_order_id = mv_data["order_id"]
assert mv_data["is_multi_vendor"] is True
assert mv_data["vendor_release_status"] == "unreleased"
assert len(mv_data["vendor_orders"]) == 2
assert "tr=" + mv_order_id in mv_data["upi_payment"]["upi_link"]

# Unreleased order must NOT be visible to vendors yet
v_a_login = client.post("/api/auth/login-vendor", json={"vendor_id": vendor_a_id})
assert v_a_login.status_code == 200
v_a_headers = {"Authorization": f"Bearer {v_a_login.get_json()['token']}"}
v_a_orders_before = client.get("/api/orders", headers=v_a_headers).get_json()
assert not any(o["id"] == mv_order_id for o in v_a_orders_before), "Unreleased UPI order must not appear to vendor"

# 22c. Customer submits UTR & screenshot -> PENDING VERIFICATION (still unreleased!)
res_submit_proof = client.post("/api/payments/submit", headers=headers, json={
    "order_id": mv_order_id,
    "utr_number": "412345678901",
    "screenshot_url": "/uploads/test-receipt.png"
})
assert res_submit_proof.status_code == 200
assert res_submit_proof.get_json()["payment_status"] == "PENDING VERIFICATION"

# Admin rejects proof -> stays unreleased with rejection reason
admin_pays = client.get("/api/admin/payments?status=pending_verification", headers=headers).get_json()
mv_pay = next(p for p in admin_pays if p["order_id"] == mv_order_id)
res_reject_pay = client.post(f"/api/admin/payments/{mv_pay['id']}/reject", headers=headers, json={
    "rejection_reason": "UTR not matched in bank statement"
})
assert res_reject_pay.status_code == 200
assert not any(o["id"] == mv_order_id for o in client.get("/api/orders", headers=v_a_headers).get_json())

# Customer re-submits valid UTR -> Admin verifies -> vendor_orders released & Pending settlements created
res_resubmit = client.post("/api/payments/submit", headers=headers, json={
    "order_id": mv_order_id,
    "utr_number": "412345679999",
    "screenshot_url": "/uploads/test-receipt-valid.png"
})
assert res_resubmit.status_code == 200
res_verify_pay = client.post(f"/api/admin/payments/{mv_pay['id']}/verify", headers=headers)
assert res_verify_pay.status_code == 200
assert res_verify_pay.get_json()["released_vendor_count"] == 2

# Vendor A sees ONLY Vendor A's items/sub-order
v_a_orders_after = client.get("/api/orders", headers=v_a_headers).get_json()
v_a_mv = next((o for o in v_a_orders_after if o["id"] == mv_order_id), None)
assert v_a_mv is not None, "Verified UPI order must be released to Vendor A"
assert all(i["vendor_id"] == vendor_a_id for i in v_a_mv["items"]), "Vendor A must only see Vendor A's items"

# Admin checks settlements & marks Vendor A settlement Paid with transaction reference
stl_data = client.get("/api/admin/settlements", headers=headers).get_json()
v_a_stl = next(s for s in stl_data["settlements"] if s["main_order_id"] == mv_order_id and s["vendor_id"] == vendor_a_id)
assert v_a_stl["status"] == "Pending"

# Place & verify a SECOND UPI order for Vendor A -> Pending total must automatically accumulate & generate total QR
res_mv_upi2 = client.post("/api/orders", headers=headers, json={
    "customer_name": "Second Order Buyer",
    "customer_email": "second.buyer@example.com",
    "customer_phone": "9876501235",
    "delivery_address": "Vidyagiri, Moodbidri",
    "payment_method": "Online Payment (UPI)",
    "items": [{"product_id": vendor_a_prod["id"], "quantity": 1}]
})
assert res_mv_upi2.status_code == 201
mv_order_id2 = res_mv_upi2.get_json()["order_id"]
assert client.post("/api/payments/submit", headers=headers, json={
    "order_id": mv_order_id2,
    "utr_number": "412345680001",
    "screenshot_url": "/uploads/test-receipt2.png"
}).status_code == 200
assert client.post(f"/api/admin/payments/{mv_order_id2}/verify", headers=headers).status_code == 200

stl_data2 = client.get("/api/admin/settlements", headers=headers).get_json()
v_a_sum = next(vs for vs in stl_data2["vendor_summary"] if vs["vendor_id"] == vendor_a_id)
expected_accumulated = round(float(v_a_stl["amount"]) * 2, 2)
assert v_a_sum["pending_count"] >= 2
assert abs(v_a_sum["pending_amount"] - expected_accumulated) < 0.01, f"Expected accumulated {expected_accumulated}, got {v_a_sum['pending_amount']}"
assert v_a_sum["payout_upi_link"], f"payout_upi_link is missing in {v_a_sum}"
assert f"am={v_a_sum['pending_amount']:.2f}" in v_a_sum["payout_upi_link"]
assert "api.qrserver.com" in v_a_sum["payout_qr_url"]

res_mark_all_paid = client.post(f"/api/admin/settlements/vendor/{vendor_a_id}/mark-paid", headers=headers, json={
    "payout_reference": "NEFT9988776655"
})
assert res_mark_all_paid.status_code == 200
assert res_mark_all_paid.get_json()["settled_count"] >= 2
assert abs(res_mark_all_paid.get_json()["settled_amount"] - expected_accumulated) < 0.01
print("✓ Multi-Vendor UPI Payment Verification, Shop UPI, Accumulated Payout QR & Settlements: Passed")

print("==================================================")
print("  ALL 22 TESTS PASSED PERFECTLY!")
print("==================================================")
_tmp_dir.cleanup()
