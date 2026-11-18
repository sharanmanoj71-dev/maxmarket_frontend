# MAXMARKET — Full Backend, Firebase Auth & COD Ordering System

This package contains the fully functional backend, Firebase authentication integration, vendor shop request & approval workflow, live product catalog, and a complete **Cash on Delivery (COD) Only** checkout and order management system.

---

## 🚀 Quick Start (Running the System)

1. **Start the Unified Backend Server**:
   Double click `run_backend.bat` or run from PowerShell:
   ```powershell
   cd C:\Users\Student\Music\MAXMARKET_FIREBASE_BOTH_AUTH\maxmarket_frontend
   python backend\app.py
   ```

2. **Access the Website**:
   - **Customer Storefront**: [http://localhost:5000/](http://localhost:5000/)
   - **Admin Management Portal**: [http://localhost:5000/admin.html](http://localhost:5000/admin.html)
   - **Backend API Health Check**: [http://localhost:5000/api/health](http://localhost:5000/api/health)

---

## 🌟 Implemented Features

### 1. Unified REST API Backend (`backend/app.py` & `backend/maxmarket.db`)
- Powered by Python (Flask, SQLite, PyJWT, Cryptography).
- SQLite database with persistent tables:
  - `categories` (Categories catalog with default items)
  - `vendors` (Active verified local shops)
  - `products` (Live inventory, pricing, units, images)
  - `vendor_requests` (Incoming shop enablement requests)
  - `users` (Customer and admin accounts synchronized with Firebase)
  - `orders` (Cash on Delivery orders with customer details, items, and status tracking)
  - `customer_saved_products` (User liked/saved items)
- Integrated static file server: serves `index.html`, `admin.html`, `css/`, `js/`, and file uploads with zero CORS hassles.

### 2. Firebase Authentication Provider
- **Sign-in Options**:
  - **Google Login Provider** (`firebase.auth.GoogleAuthProvider`)
  - **Email & Password Login Provider**
  - **1-Click Administrator Sign-In** for instant administrative testing
- Tokens are verified by the backend against Google's public certificates.
- Role management (`customer`, `vendor`, `admin`). Admin privileges are assigned to `vsssteam05@gmail.com` or admin sessions.

### 3. Vendor Shop Enablement Workflow (Request & Admin Approval)
- **Vendor Request (`index.html`)**:
  - Prospective sellers click *"Request to enable shop"* on the storefront.
  - Fill in Shop Name, Owner Name, Email, Phone, City, Address, and Business Description.
  - Submits to `POST /api/vendor-requests` with `pending` status.
- **Admin Approval (`admin.html`)**:
  - The admin visits the *"Vendor Requests"* tab.
  - Reviews pending shop applications.
  - Clicks **"✓ Approve & Enable Shop"** (`POST /api/vendor-requests/<id>/approve`):
    - Automatically creates an active shop profile in the `vendors` table.
    - Upgrades the user account to vendor status.
    - The shop is immediately live in the storefront and available for adding products!
  - Or clicks **"✕ Reject Request"** with reason notes.

### 4. Live Product Catalog
- Real-time catalog populated from `/api/products` and `/api/categories`.
- Dynamic filtering by category pill cards (Groceries, Food & Bakery, Dairy, Fashion, Electronics, Home, Beauty).
- Real-time text search (searches title, vendor name, category, and subcategory).
- Sorting by newest, price low-to-high, price high-to-low.
- Stock availability indicator (`In stock (COD)` / `Out of stock`).
- Product preview modal with full details, quantity selector, and save/like button.

### 5. Cash on Delivery (COD) Ordering System
- **Strictly Cash on Delivery (COD)**: No card or prepayment gateway needed; customers pay cash upon doorstep delivery.
- **Cart & COD Checkout Modal**:
  - Add items to cart from product tiles or detail view.
  - Header cart counter badge (`🛒 Cart (X)`).
  - Quantity adjusters (`+` / `−`) and remove item.
  - COD Highlight Notice: *"Pay cash to the courier when your package arrives at your door."*
  - Delivery details form: Recipient Full Name, Contact Phone, Delivery Address, Area/Landmark, City, and Special Delivery Notes.
- **Order Placement (`POST /api/orders`)**:
  - Automatically decrements stock quantities in the database.
  - Generates unique order number (e.g., `COD-20261118-XXXX`).
  - Clears cart and displays celebratory Order Confirmation modal.
- **Order Tracking & Management**:
  - **Customer View (`index.html`)**: Customers can click *"Orders"* in the top navigation or profile to view past orders, ordered items, and real-time delivery status.
  - **Admin View (`admin.html`)**: Admin can view all COD orders, filter by ID or customer, and update order statuses: `Pending` → `Confirmed` → `Out for Delivery` → `Delivered (Cash Collected)` or `Cancelled`.

---

## 🧪 Automated Test Suite

A complete automated test suite is provided in `backend/test_api.py`.
Run it anytime with:
```powershell
python backend\test_api.py
```
It tests and verifies all 12 core workflow operations:
1. Health check & COD mode
2. Category listing
3. Vendor listing
4. Product catalog & category filtering
5. Vendor shop request submission
6. Admin authentication
7. Admin vendor requests queue
8. Admin shop approval & automated vendor creation
9. COD order placement & automatic stock decrement
10. Customer order history lookup
11. Admin order status progression
12. Google image search recommendation proxy
