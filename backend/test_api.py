import os
import sys
import json

sys.path.append(os.path.dirname(os.path.abspath(__file__)))
from app import app, init_db, get_db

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
res_order = client.post("/api/orders", json=order_payload)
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

print("==================================================")
print("  ALL 12 TESTS PASSED PERFECTLY!")
print("==================================================")
