# MAXMARKET — System Architecture, Flow & API Reference

> Hyperlocal Digital Marketplace for **Moodbidri, Mangaluru (Dakshina Kannada)** supporting **Cash on Delivery (COD)** and **Admin-Verified Online UPI QR Payments**, Multimodal AI search/copilot, and Role-Based Portals.

---

## 1. High-Level System Architecture

```mermaid
flowchart LR
    subgraph Portals["Frontend Portals (HTML5 / CSS3 / ES6 JS)"]
        SF["Storefront (index.html + js/home.js)"]
        PR["My Profile (profile.html)"]
        AD["Admin & Vendor Portal (admin.html + js/app.js)"]
        DP["Delivery Partner Portal (delivery.html)"]
    end

    BR["API & Auth Bridge (js/firebase-init.js -> mmApiFetch)"]

    subgraph Backend["Python Flask REST API (backend/app.py & api/index.py)"]
        AUTH["Auth, Firebase Token & OTP Verification"]
        CAT["Catalog, Reviews, Wishlist & Comparison"]
        ORD["Orders Engine (COD & UPI QR + Proofs)"]
        ADM["Admin Onboarding (Vendors, UPI QRs & Riders)"]
        GEO["Haversine GPS Geofence (Moodbidri Hub)"]
        AI["Multimodal AI Layer (ai/ai_service.py)"]
    end

    subgraph Storage["Persistence & External Services"]
        DB[("SQLite Database (maxmarket.db)\n+ uploaded_assets BLOB")]
        SMTP["Gmail / SMTP Receipts & Approvals"]
        WA["Local WhatsApp Web Service (:3001)"]
        GEM["Google Gemini Vision/Chat + Local Heuristic Fallback"]
    end

    SF --> BR
    PR --> BR
    AD --> BR
    DP --> BR
    BR --> Backend

    AUTH --> DB
    AUTH --> SMTP
    AUTH --> WA
    CAT --> DB
    ORD --> DB
    ORD --> SMTP
    ORD --> WA
    ADM --> DB
    ADM --> SMTP
    GEO --> DB
    AI --> GEM
    AI --> DB
```

---

## 2. End-to-End Order, UPI Payment & Rider Dispatch Flow

```mermaid
sequenceDiagram
    actor C as Customer
    actor V as Vendor Shop
    actor A as Administrator
    actor R as Approved Rider

    Note over C,A: Onboarding & Geofence Setup
    C->>A: Register / Update GPS (Moodbidri 13.0692, 74.9960 · 25 km radius)
    V->>A: Request Shop + Upload UPI QR Image
    A-->>V: Approve Shop & Approve UPI QR
    R->>A: Submit Rider Application (Vehicle, DL, Emergency Contact, Area)
    A-->>R: Grant Rider Access + Verification Email

    Note over C,R: Checkout & Live Fulfillment
    C->>C: Sign In (Firebase / 6-Digit OTP)
    alt Cash on Delivery (COD)
        C->>V: POST /api/orders (Pending)
    else Online Payment (UPI)
        C->>V: Scan Approved UPI QR + POST /api/orders/<id>/payment-proof (UTR + Screenshot)
        A->>C: Verify & Confirm UPI Payment (PAID)
    end

    V->>R: Confirm Order (Confirmed / Ready for Pickup -> BroadcastChannel + 3s Poll)
    R->>R: Accept Delivery Job First-Come-First-Served (Assigned / 409 lock)
    R->>C: Pick Up -> Out for Delivery -> Cash Collected / Delivered
```

---

## 3. Role & Access Control Matrix

| Portal / Resource | Customer | Vendor | Delivery Partner | Admin |
| :--- | :---: | :---: | :---: | :---: |
| Browse Storefront, AI Search & Reviews | ✅ | ✅ | ✅ | ✅ |
| Place COD / UPI Orders (`POST /api/orders`) | ✅ (Signed In) | ✅ | ✅ | ✅ |
| My Profile & GPS Geofence Edit (`profile.html`) | ✅ | ✅ | ✅ | ✅ |
| Manage Shop Products, Orders & UPI QR (`admin.html`) | ❌ | Own Shop | ❌ | Full Access |
| Approve Vendors, UPI QRs, Riders & Geofence (`admin.html`) | ❌ | ❌ | ❌ | ✅ Only |
| Claim & Deliver Jobs (`delivery.html`) | ❌ | ❌ | ✅ (Approved Only) | ✅ |

---

## 4. Clean REST API Reference (`/api/*`)

| Group | Endpoints | Purpose |
| :--- | :--- | :--- |
| **System & Health** | `GET /api/health`, `GET /api/system/architecture` | Service health check & runtime architecture metadata |
| **Auth & OTP** | `POST /api/auth/verify-token`, `POST /api/auth/request-otp`, `POST /api/auth/verify-otp`, `POST /api/auth/login-admin`, `POST /api/auth/login-vendor`, `GET /api/auth/me` | Firebase session verification, 6-digit OTP generation/binding, admin/vendor sign-in |
| **Customer Profile & Wishlist** | `GET/PUT /api/customer/profile`, `GET/POST /api/customer/saved`, `DELETE /api/customer/saved/<product_id>` | Profile & GPS persistence with geofence rejection, wishlist sync |
| **Catalog, Categories & Reviews** | `GET/POST /api/categories`, `DELETE /api/categories/<id>`, `GET/POST /api/products`, `GET/PUT/DELETE /api/products/<id>`, `GET/POST /api/products/<id>/reviews` | Product CRUD, stock tracking, category filter & star reviews |
| **Coupons & Geofencing** | `GET/POST /api/coupons`, `PUT /api/coupons/<code>/toggle`, `DELETE /api/coupons/<code>`, `POST /api/coupons/validate`, `GET/POST /api/delivery/settings`, `POST /api/delivery/check-location` | Promo discount validation & Haversine delivery radius configuration |
| **Orders & UPI Payments** | `GET/POST /api/orders`, `GET /api/orders/my`, `PUT /api/orders/<id>/status`, `POST /api/checkout/upi-preview`, `POST /api/orders/<id>/payment-proof`, `GET /api/payments/screenshot/<file>`, `GET /api/payments`, `POST /api/payments/<id>/confirm`, `POST /api/payments/<id>/reject` | Sign-in gated COD/UPI checkout, QR deep links, proof submission & Admin payment verification |
| **Vendors & QR Onboarding** | `GET/POST /api/vendors`, `GET/PUT/DELETE /api/vendors/<id>`, `GET/PUT /api/vendor/my-shop`, `GET/POST /api/vendor-requests`, `GET /api/vendor-requests/status`, `POST /api/vendor-requests/<id>/approve`, `POST /api/vendor-requests/<id>/reject`, `POST /api/vendor/upi-qr`, `GET /api/vendors/<id>/qr-image/<file>`, `GET /api/admin/upi-qrs`, `POST /api/admin/upi-qrs/<id>/approve`, `POST /api/admin/upi-qrs/<id>/reject` | Shop management, approval requests & persistent UPI QR onboarding |
| **Delivery Partner Dispatch** | `POST /api/delivery-partner/request`, `GET /api/delivery-partner/request/status`, `GET /api/delivery-partner/requests`, `POST /api/delivery-partner/requests/<id>/approve`, `POST /api/delivery-partner/requests/<id>/reject`, `POST /api/delivery-partner/login`, `GET /api/delivery-partner/orders`, `POST /api/delivery-partner/accept`, `POST /api/delivery-partner/status` | Strict admin-approved onboarding, approval email notifications, live pool & first-come claim lock |
| **AI & Uploads** | `POST /api/ai/image-search`, `POST /api/ai/voice-search`, `POST /api/ai/recommendations`, `POST /api/ai/chat`, `GET/POST /api/ai/settings`, `POST /api/upload`, `GET /uploads/<file>`, `GET /api/whatsapp/status` | Gemini + heuristic AI search/chat, image compression & uploads, WhatsApp service health |
