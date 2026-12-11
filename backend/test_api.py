import os
import sys
import json
import shutil
import tempfile

sys.path.append(os.path.dirname(os.path.abspath(__file__)))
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

# 14. Order Confirmation Email Receipt on Checkout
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
        "delivery_address": "101 Test Street, Bandra",
        "delivery_area": "Bandra West",
        "delivery_city": "Mumbai",
        "items": [{"id": order_item["id"], "quantity": 1}]
    }
    res_receipt = client.post("/api/orders", headers=headers, json=receipt_payload)
    assert res_receipt.status_code == 201, f"Order receipt test failed: {res_receipt.data}"
    rec_data = res_receipt.get_json()
    assert rec_data["confirmation_email_sent"] is False
    assert len(sent_receipts) == 0
    print(f"✓ Order Placement (No Gmail Email Sent): Verified for {rec_data['order_id']}")
finally:
    app_module._send_smtp_email = orig_smtp_send

# 15. Complete Online Payment (UPI) Workflow, Approvals & Security
import io
PNG_BYTES = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc```\x00\x00\x00\x04\x00\x01\xf6\x178U\x00\x00\x00\x00IEND\xaeB`\x82"

vendor_login = client.post("/api/auth/login-vendor", json={"vendor_id": order_item["vendor_id"]})
assert vendor_login.status_code == 200, f"Vendor login failed: {vendor_login.data}"
vendor_token = vendor_login.get_json()["token"]
vendor_headers = {"Authorization": f"Bearer {vendor_token}"}

# Reject invalid QR format
res_bad_qr = client.post(
    "/api/vendor/upi-qr",
    headers=vendor_headers,
    data={"upi_id": "shop@okicici", "qr_image": (io.BytesIO(b"not-a-png"), "qr.txt")},
    content_type="multipart/form-data"
)
assert res_bad_qr.status_code == 400

# Upload valid QR PNG
res_qr_up = client.post(
    "/api/vendor/upi-qr",
    headers=vendor_headers,
    data={"upi_id": "shop@okicici", "qr_image": (io.BytesIO(PNG_BYTES), "shop-qr.png")},
    content_type="multipart/form-data"
)
assert res_qr_up.status_code == 200, f"QR upload failed: {res_qr_up.data}"
qr_url = res_qr_up.get_json()["vendor"]["upi_qr_url"]

# Unapproved QR is hidden from public/checkout
assert client.get(qr_url).status_code == 403
prev_unapproved = client.post("/api/checkout/upi-preview", json={"items": [{"id": order_item["id"], "quantity": 1}]})
assert prev_unapproved.get_json()["eligible"] is False

# Vendor cannot self-approve QR
assert client.post(f"/api/admin/upi-qrs/{order_item['vendor_id']}/approve", headers=vendor_headers).status_code == 403

# Admin approves QR
res_qr_app = client.post(f"/api/admin/upi-qrs/{order_item['vendor_id']}/approve", headers=headers)
assert res_qr_app.status_code == 200
assert client.get(qr_url).status_code == 200
prev_approved = client.post("/api/checkout/upi-preview", json={"items": [{"id": order_item["id"], "quantity": 1}]})
assert prev_approved.get_json()["eligible"] is True

# Place UPI order
upi_order_payload = {
    "customer_name": "Ananya Pai",
    "customer_email": "ananya@example.com",
    "customer_phone": "+91 98450 11223",
    "delivery_address": "Vidyagiri Main Rd, Moodbidri",
    "delivery_area": "Vidyagiri",
    "delivery_city": "Moodbidri, Mangaluru",
    "payment_method": "Online Payment (UPI)",
    "items": [{"id": order_item["id"], "quantity": 1}]
}

# Unapproved second vendor UPI order must fail without decrementing stock
second_vendor_prod = next(p for p in products if p["vendor_id"] != order_item["vendor_id"])
stock_before_fail = client.get(f"/api/products/{second_vendor_prod['id']}").get_json()["stock_quantity"]
res_unapproved_ord = client.post("/api/orders", headers=headers, json={
    **upi_order_payload,
    "items": [{"id": second_vendor_prod["id"], "quantity": 1}]
})
assert res_unapproved_ord.status_code == 400
stock_after_fail = client.get(f"/api/products/{second_vendor_prod['id']}").get_json()["stock_quantity"]
assert stock_after_fail == stock_before_fail, "Failed UPI order must not decrement product stock"

res_upi_ord = client.post("/api/orders", headers=headers, json=upi_order_payload)
assert res_upi_ord.status_code == 201, f"UPI order creation failed: {res_upi_ord.data}"
upi_ord = res_upi_ord.get_json()
assert upi_ord["payment_status"] == "Awaiting Payment" and upi_ord["is_static_qr"] is True
assert "upi://pay?" in upi_ord["upi_uri"]
upi_order_id = upi_ord["order_id"]

# Order cannot be confirmed before Admin verifies payment, nor updated by another vendor
assert client.put(f"/api/orders/{upi_order_id}/status", headers=vendor_headers, json={"status": "Confirmed"}).status_code == 400
other_vendor_login = client.post("/api/auth/login-vendor", json={"vendor_id": second_vendor_prod["vendor_id"]})
assert other_vendor_login.status_code == 200
other_vendor_headers = {"Authorization": f"Bearer {other_vendor_login.get_json()['token']}"}
assert client.put(f"/api/orders/{upi_order_id}/status", headers=other_vendor_headers, json={"status": "Cancelled"}).status_code == 403

# Delivery Partner cannot see or accept unverified UPI order
rider_login = client.post("/api/delivery-partner/login", json={"rider_id": "rider-arjun-1"})
assert rider_login.status_code == 200, f"Rider login failed: {rider_login.data}"
rider_headers = {"Authorization": f"Bearer {rider_login.get_json()['token']}"}
avail_before = client.get("/api/delivery-partner/orders", headers=rider_headers).get_json()["available_orders"]
assert not any(o["id"] == upi_order_id for o in avail_before), "Unverified UPI order must not appear in rider pool"
assert client.post("/api/delivery-partner/accept", headers=rider_headers, json={"order_id": upi_order_id}).status_code == 400

# Customer submits payment proof
res_pay = client.post(
    "/api/payments/submit",
    headers=headers,
    data={"order_id": upi_order_id, "transaction_id": "UTR9988776655", "screenshot": (io.BytesIO(PNG_BYTES), "pay.png")},
    content_type="multipart/form-data"
)
assert res_pay.status_code == 201, f"Payment proof submit failed: {res_pay.data}"
pay_id = res_pay.get_json()["payment_id"]
screenshot_url = res_pay.get_json()["screenshot_url"]

# Pending Verification order is still hidden from rider pool and blocked from vendor processing
avail_pending = client.get("/api/delivery-partner/orders", headers=rider_headers).get_json()["available_orders"]
assert not any(o["id"] == upi_order_id for o in avail_pending), "Pending Verification UPI order must not appear in rider pool"

# Screenshot protected from unauthenticated & unrelated vendor access; visible to order's vendor and Admin
assert client.get(screenshot_url).status_code == 401
assert client.get(screenshot_url, headers=other_vendor_headers).status_code == 403
assert client.get(screenshot_url, headers=vendor_headers).status_code == 200
assert client.get(screenshot_url, headers=headers).status_code == 200

# Admin payment route remains Admin-only; unrelated vendor cannot accept another shop's payment; order's vendor CAN accept via /api/vendor/payments
assert client.post(f"/api/admin/payments/{pay_id}/confirm", headers=vendor_headers).status_code == 403
assert client.post(f"/api/vendor/payments/{pay_id}/confirm", headers=other_vendor_headers).status_code == 403
vendor_pays_list = client.get("/api/vendor/payments", headers=vendor_headers).get_json()
assert any(p["id"] == pay_id for p in vendor_pays_list)
res_confirm = client.post(f"/api/vendor/payments/{pay_id}/confirm", headers=vendor_headers)
assert res_confirm.status_code == 200 and res_confirm.get_json()["payment_status"] == "PAID"

# Duplicate confirmation blocked
assert client.post(f"/api/admin/payments/{pay_id}/confirm", headers=headers).status_code == 409

# Vendor can now move paid order to Packed without overwriting UPI payment_status
res_pack = client.put(f"/api/orders/{upi_order_id}/status", headers=vendor_headers, json={"status": "Packed"})
assert res_pack.status_code == 200 and res_pack.get_json()["payment_status"] == "Paid"

# Delivery Partner can now see, accept, and deliver the verified UPI order without overwriting payment_status to COD
avail_after = client.get("/api/delivery-partner/orders", headers=rider_headers).get_json()["available_orders"]
assert any(o["id"] == upi_order_id for o in avail_after), "Verified UPI order should appear in rider pool"
assert client.post("/api/delivery-partner/accept", headers=rider_headers, json={"order_id": upi_order_id}).status_code == 200
assert client.post("/api/delivery-partner/status", headers=rider_headers, json={"order_id": upi_order_id, "status": "Out for Delivery"}).status_code == 200
assert client.post("/api/delivery-partner/status", headers=rider_headers, json={"order_id": upi_order_id, "status": "Delivered"}).status_code == 200
with app.app_context():
    delivered_upi = get_db().execute("SELECT order_status, payment_status, payment_verified FROM orders WHERE id = ?", (upi_order_id,)).fetchone()
    assert delivered_upi["order_status"] == "Delivered" and delivered_upi["payment_status"] == "Paid" and delivered_upi["payment_verified"] == 1

# Rejection & resubmission + duplicate UTR prevention
res_upi_ord2 = client.post("/api/orders", headers=headers, json=upi_order_payload)
upi_order_id2 = res_upi_ord2.get_json()["order_id"]
assert client.post(
    "/api/payments/submit",
    headers=headers,
    data={"order_id": upi_order_id2, "transaction_id": "UTR9988776655", "screenshot": (io.BytesIO(PNG_BYTES), "dup.png")},
    content_type="multipart/form-data"
).status_code == 409

res_pay2 = client.post(
    "/api/payments/submit",
    headers=headers,
    data={"order_id": upi_order_id2, "transaction_id": "UTR1122334455", "screenshot": (io.BytesIO(PNG_BYTES), "pay2.png")},
    content_type="multipart/form-data"
)
assert res_pay2.status_code == 201
pay_id2 = res_pay2.get_json()["payment_id"]
assert client.post(f"/api/admin/payments/{pay_id2}/reject", headers=headers, json={"rejection_reason": "Amount mismatch"}).status_code == 200

# Resubmit after rejection works, and Admin can also confirm payment
res_resub = client.post(
    "/api/payments/submit",
    headers=headers,
    data={"order_id": upi_order_id2, "transaction_id": "UTR1122334466", "screenshot": (io.BytesIO(PNG_BYTES), "pay3.png")},
    content_type="multipart/form-data"
)
assert res_resub.status_code == 201
pay_id3 = res_resub.get_json()["payment_id"]
res_admin_confirm = client.post(f"/api/admin/payments/{pay_id3}/confirm", headers=headers)
assert res_admin_confirm.status_code == 200 and res_admin_confirm.get_json()["payment_status"] == "PAID"
print(f"✓ Online UPI QR Approval, Proof Submission, Admin Verification & Security: Passed ({upi_order_id}, {upi_order_id2})")

# 16. WhatsApp Order Notification Integration (whatsapp-web.js service bridge)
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

    # COD order should resolve registered phone from users table (+919900112233) and send branded MAXMARKET WhatsApp message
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

    # Order lifecycle status updates: Confirmed -> Packed -> Out for Delivery -> Delivered, plus Cancelled
    for st, expected_phrase in [
        ("Confirmed", "Order Confirmed"),
        ("Packed", "Being Prepared"),
        ("Out for Delivery", "Out for Delivery"),
        ("Delivered", "Completed & Delivered"),
    ]:
        res_st = client.put(f"/api/orders/{wa_cod_id}/status", headers=headers, json={"status": st})
        assert res_st.status_code == 200
        assert expected_phrase in wa_sent_messages[-1]["message"]

    # UPI order placement + payment confirmation + cancellation notifications
    res_wa_upi = client.post("/api/orders", headers=headers, json={
        "customer_name": "Rohan Shetty",
        "customer_email": "wacust@example.com",
        "customer_phone": "+919900112233",
        "delivery_address": "Main Road, Moodbidri",
        "delivery_city": "Moodbidri",
        "payment_method": "Online Payment (UPI)",
        "items": [{"id": order_item["id"], "quantity": 1}]
    })
    assert res_wa_upi.status_code == 201
    wa_upi_id = res_wa_upi.get_json()["order_id"]
    assert "Online Payment (UPI)" in wa_sent_messages[-1]["message"]

    res_wa_pay = client.post(
        "/api/payments/submit",
        headers=headers,
        data={"order_id": wa_upi_id, "transaction_id": "UTRWA88776655", "screenshot": (io.BytesIO(PNG_BYTES), "wa.png")},
        content_type="multipart/form-data"
    )
    assert res_wa_pay.status_code == 201
    wa_pay_id = res_wa_pay.get_json()["payment_id"]
    assert client.post(f"/api/vendor/payments/{wa_pay_id}/confirm", headers=vendor_headers).status_code == 200
    assert "UTRWA88776655" in wa_sent_messages[-1]["message"]

    assert client.put(f"/api/orders/{wa_upi_id}/status", headers=headers, json={"status": "Cancelled"}).status_code == 200
    assert "Order Cancelled" in wa_sent_messages[-1]["message"]

    # WhatsApp status endpoint degrades gracefully when service is offline
    res_wa_status = client.get("/api/whatsapp/status")
    assert res_wa_status.status_code == 200
    print(f"✓ WhatsApp Order Confirmation & Status Updates ({len(wa_sent_messages)} notifications verified): Passed")
finally:
    app_module._post_whatsapp_service_message = orig_wa_post
    app.config["WHATSAPP_TEST_SYNC"] = False
    app.config["TESTING"] = False

# 17. Persistent In-App Notifications & Pre-Seeded Approved UPI QR PNGs
res_seed_qr = client.get("/api/vendors/ven-city-bakes/qr-image/seed-qr-city-bakes.png")
assert res_seed_qr.status_code == 200 and res_seed_qr.data.startswith(b"\x89PNG\r\n\x1a\n"), "Pre-seeded flagship UPI QR PNG should serve cleanly"
assert client.get("/api/vendors/ven-malabar-spice/qr-image/seed-qr-malabar-spice.png").status_code == 403, "Pending seeded QR must stay protected"

res_adm_qrs = client.get("/api/admin/upi-qrs", headers=headers)
assert res_adm_qrs.status_code == 200 and len(res_adm_qrs.get_json()) >= 5

# Notifications endpoint scoping & unread lifecycle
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

# Vendor cannot mark Admin-only notification as read
assert client.post(f"/api/notifications/{first_adm_nid}/read?portal=vendor", headers=vendor_headers).status_code == 403

# Admin marks one read then marks all read
res_read_one = client.post(f"/api/notifications/{first_adm_nid}/read?portal=admin", headers=headers)
assert res_read_one.status_code == 200
res_read_all = client.post("/api/notifications/read-all?portal=admin", headers=headers)
assert res_read_all.status_code == 200 and res_read_all.get_json()["unread_count"] == 0
print("✓ Persistent In-App Notifications & Pre-Seeded Flagship UPI QRs: All roles, isolation & PNG assets verified!")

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

print("==================================================")
print("  ALL 18 TESTS PASSED PERFECTLY!")
print("==================================================")
_tmp_dir.cleanup()
