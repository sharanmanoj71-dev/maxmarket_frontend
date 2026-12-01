# 🛒 MAXMARKET — Hyperlocal Community Marketplace with AI

[![Live on Vercel](https://img.shields.io/badge/Vercel-Deployed-black?style=for-the-badge&logo=vercel)](https://maxmarketfrontend.vercel.app)
[![Python 3.12](https://img.shields.io/badge/Python-3.12-blue?style=for-the-badge&logo=python)](https://python.org)
[![Powered by Gemini](https://img.shields.io/badge/Google%20Gemini-Multimodal%20AI-orange?style=for-the-badge&logo=google)](https://deepmind.google/technologies/gemini/)

> **Live Deployment:** [https://maxmarketfrontend.vercel.app](https://maxmarketfrontend.vercel.app)

MAXMARKET is a modern hyperlocal e-commerce web platform connecting local **Moodbidri & Mangaluru** (Dakshina Kannada) neighborhood vendors with community shoppers. The platform is designed around 100% **Cash on Delivery (COD)**, Admin-approved Delivery Partner onboarding, GPS geofenced delivery zones (`13.0692, 74.9960` central hub), and integrated **Multimodal AI capabilities**.

---

## ✨ AI Features & Capabilities

### 1. 📷 Visual Image Search
* Upload or snap photos of produce, bakery goods, snacks, or daily essentials.
* Powered by **Google Gemini 3.8 Flash** multimodal vision with an automated local heuristic fallback.
* Detects visual attributes, categories, and colors to match active neighborhood vendor inventory instantly.

### 2. 🎙️ Voice Search
* Voice input powered by the Web Speech API with natural language intent extraction.
* Parses spoken speech like *"Find organic mangoes under 700 rupees"* or *"Show me fresh paneer from Vidyagiri, Moodbidri"*, extracting category filters, price thresholds, and search terms.

### 3. 🎯 Affinity Auto-Recommendations
* Dynamically updates as users view catalog products and upload search images.
* Calculates category and vendor affinity weights to suggest related products across Moodbidri & Mangaluru vendors in real-time.

### 4. 🕒 Recently Viewed Products
* Local persistent shelf tracking recently inspected items.
* Allows one-click re-ordering and fast navigation.

### 5. 🤖 AI Shopping Copilot Chatbot
* Hyperlocal conversational assistant available 24/7 on the bottom-right corner.
* Answers questions on vendor locations, products, and Cash on Delivery rules.
* **Live Order Tracking**: Instant tracking for active orders using Order IDs (e.g., `COD-20261201-5510`, `ORD-MNG-8491`) or registered 10-digit phone numbers.
* Dismissible via close button (`×`), minimize (`−`), outside click, or `Escape` key.

### 6. 🛵 Admin-Approved Delivery Partner Portal (`delivery.html`)
* Delivery partners apply via a complete onboarding form (Full Name, Phone, Email, Vehicle Type, Registration Number, Driving License/ID, Emergency Contact, Moodbidri/Mangaluru Street Address, Service Ward/Area, Shift Availability).
* Admin reviews and grants/rejects access in `admin.html` (`🛵 Rider Requests`). Only approved riders can sign in and accept COD deliveries first-come-first-served.

---

## 🏬 Product Catalog & Categories

Populated with 37+ verified products across 14 Moodbidri & Mangaluru local sellers (Vidyagiri, Swaraj Maidan, Alangar, Belvai, Ganjimutt, Kadri, Hampankatta):

| Category | Icon | Highlights |
| :--- | :---: | :--- |
| **Groceries** | 🥬 | Organic Alphonso Mangoes, Farm Spinach, Cold-Pressed Groundnut Oil, Kashmiri Walnuts, Malabar Peppercorns |
| **Food & Bakery** | 🥐 | Artisan Whole Wheat Sourdough, Belgian Chocolate Brownies, Kaju Katli, Methi Khakhra |
| **Dairy & Cold** | 🥛 | Fresh Malai Paneer, A2 Gir Cow Milk, Bilona Cow Ghee, Cultured Salted Butter |
| **Fashion** | 👕 | Handwoven Khadi Kurta, Indigo Block-Print Dupatta, Breathable Linen Shirt, Kolhapuri Chappals |
| **Electronics** | 🎧 | Pro Bass ANC Earbuds, Braided 65W USB-C Cable, MagSafe 10k Power Bank, Retro Wood Speaker |
| **Home & Living** | 🪴 | Handcrafted Terracotta Planters, Pour-Over Coffee Dripper Set, Soy Wax Candles, Snake Plants |
| **Beauty & Ritual** | 🌸 | Kumkumadi Facial Glow Oil, Kasturi Haldi Pack, Neem & Tea Tree Soap, Rosewater Mist |
| **Other Essentials**| 📦 | Deckle-Edge Cotton Rag Journals, Natural Catnip Toys, Bamboo Cutlery Travel Kits |

---

## 🛠️ Tech Stack & Architecture

* **Frontend**: Vanilla JavaScript (ES6+), responsive CSS design system with custom brand typography and dark accents.
* **Backend**: Python Flask serverless backend deployed via Vercel Serverless Functions (`api/index.py` & `backend/app.py`).
* **Database**: Embedded SQLite database (`backend/maxmarket.db`) with automatic table creation and persistent synthetic seed routines.
* **AI Service Layer**: Dual-mode engine (`ai/ai_service.py`):
  * **Cloud Engine**: Google Gemini API via official REST interface.
  * **Local Engine**: Zero-config heuristic matcher ensuring 100% uptime even without an API key.

---

## 🚀 Getting Started Locally

### Prerequisites
* Python 3.10+
* Git

### Installation

1. **Clone the repository:**
   ```bash
   git clone https://github.com/sharanmanoj71-dev/maxmarket_frontend.git
   cd maxmarket_frontend
   ```

2. **Install dependencies:**
   ```bash
   pip install -r requirements.txt
   ```

3. **Initialize the database & start server:**
   ```bash
   python backend/app.py
   ```

4. **Open in browser:**
   ```
   http://localhost:5000
   ```

---

## 🌐 Deploy to Vercel

The project includes pre-configured Vercel configurations (`vercel.json` and `api/index.py`):

```bash
# Install Vercel CLI
npm install -g vercel

# Deploy to production
vercel --prod
```

---

## 📜 License

MIT License. Designed and built for the community.
