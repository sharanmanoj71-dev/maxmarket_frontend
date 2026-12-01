import os
import sys
import re
import json
import base64
import math
import sqlite3
import requests

# Try importing PIL for local image color/dimension analysis
try:
    from PIL import Image
    import io
    PIL_AVAILABLE = True
except ImportError:
    PIL_AVAILABLE = False

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

def get_gemini_api_key(db=None):
    """Retrieves GEMINI_API_KEY from environment, .env.local, or database settings."""
    key = os.environ.get("GEMINI_API_KEY")
    if key and key.strip():
        return key.strip()

    # Check .env.local or .env in project root
    for env_name in [".env.local", ".env"]:
        env_path = os.path.join(BASE_DIR, env_name)
        if os.path.exists(env_path):
            try:
                with open(env_path, "r", encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if line.startswith("GEMINI_API_KEY="):
                            val = line.split("=", 1)[1].strip().strip('"').strip("'")
                            if val:
                                return val
            except Exception:
                pass

    # Check app_settings table in database if available
    if db is not None:
        try:
            row = db.execute("SELECT value FROM app_settings WHERE key = 'gemini_api_key'").fetchone()
            if row and row[0] and row[0].strip():
                return row[0].strip()
        except Exception:
            pass

    return None

def set_gemini_api_key_in_db(db, key_value):
    """Saves or clears GEMINI_API_KEY in the database."""
    try:
        db.execute("""
            CREATE TABLE IF NOT EXISTS app_settings (
                key TEXT PRIMARY KEY,
                value TEXT,
                updated_at TEXT DEFAULT (datetime('now'))
            )
        """)
        db.execute("""
            INSERT INTO app_settings (key, value, updated_at)
            VALUES ('gemini_api_key', ?, datetime('now'))
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
        """, (key_value.strip() if key_value else None,))
        db.commit()
        return True
    except Exception as e:
        print("Error saving API key in DB:", e)
        return False

# ==============================================================================
# 1. IMAGE SEARCH & VISUAL RECOGNITION
# ==============================================================================

def analyze_image_with_gemini(api_key, image_bytes, mime_type="image/jpeg"):
    """Uses Gemini 3.8 Flash multimodal API to analyze an uploaded product image."""
    b64_data = base64.b64encode(image_bytes).decode("utf-8")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key={api_key}"

    prompt = """
    Analyze this product image for an Indian neighbourhood marketplace (MAXMARKET).
    Identify the item shown, its primary category from this list:
    ['Groceries', 'Food & Bakery', 'Dairy & Cold', 'Fashion', 'Electronics', 'Home & Living', 'Beauty & Ritual', 'Other Essentials'].

    Respond ONLY in valid raw JSON with this exact schema (no markdown fences):
    {
      "detected_item": "concise product name, e.g. Alphonso Mangoes",
      "category": "exact category name from list",
      "subcategory": "e.g. Seasonal Fruits / Breads / Audio",
      "keywords": ["tag1", "tag2", "tag3", "tag4", "color", "type"],
      "visual_description": "short 1-sentence description of the visual item"
    }
    """

    payload = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {
                        "inline_data": {
                            "mime_type": mime_type,
                            "data": b64_data
                        }
                    }
                ]
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.2
        }
    }

    resp = requests.post(url, json=payload, timeout=12)
    if resp.status_code == 200:
        data = resp.json()
        try:
            cand = data["candidates"][0]["content"]["parts"][0]["text"]
            # Clean possible markdown wrap
            cleaned = cand.strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip()
            return json.loads(cleaned)
        except Exception as e:
            print("Gemini response parse error:", e)
    return None

def analyze_image_locally(image_bytes, filename=""):
    """
    Intelligent local visual & metadata analyzer when no API key is available.
    Analyzes image color palette, aspect ratio, and filename cues.
    """
    detected_color = "neutral"
    width, height = 0, 0
    if PIL_AVAILABLE and image_bytes:
        try:
            img = Image.open(io.BytesIO(image_bytes))
            width, height = img.size
            img_small = img.convert("RGB").resize((40, 40))
            pixels = list(img_small.getdata())
            # Calculate dominant RGB channels
            avg_r = sum(p[0] for p in pixels) / len(pixels)
            avg_g = sum(p[1] for p in pixels) / len(pixels)
            avg_b = sum(p[2] for p in pixels) / len(pixels)

            if avg_g > avg_r + 20 and avg_g > avg_b + 20:
                detected_color = "green"
            elif avg_r > 160 and avg_g > 140 and avg_b < 100:
                detected_color = "yellow_golden"
            elif avg_r > avg_g + 30 and avg_r > avg_b + 30:
                detected_color = "red_warm"
            elif avg_b > avg_r + 20 and avg_b > avg_g + 20:
                detected_color = "blue_cool"
            elif avg_r < 60 and avg_g < 60 and avg_b < 60:
                detected_color = "dark_tech"
            elif avg_r > 200 and avg_g > 200 and avg_b > 200:
                detected_color = "white_cream"
        except Exception:
            pass

    # Extract keywords from filename or default cues
    clean_name = re.sub(r"[_\-0-9]+", " ", os.path.splitext(filename or "")[0]).strip().lower()
    inferred_category = "Groceries"
    keywords = []

    if detected_color == "green" or any(w in clean_name for w in ["spinach", "methi", "veggie", "green", "leaf", "plant"]):
        inferred_category = "Groceries"
        keywords = ["green", "fresh", "farm", "organic", "vegetables", "healthy"]
    elif detected_color == "yellow_golden" or any(w in clean_name for w in ["mango", "banana", "oil", "bread", "sourdough", "bakery", "cake", "ghee"]):
        if any(w in clean_name for w in ["bread", "sourdough", "cake", "bakery", "brownie"]):
            inferred_category = "Food & Bakery"
            keywords = ["bakery", "freshly baked", "artisan", "loaf", "golden"]
        else:
            inferred_category = "Groceries"
            keywords = ["fruits", "mango", "ripe", "golden", "fresh", "oil"]
    elif detected_color == "white_cream" or any(w in clean_name for w in ["milk", "dairy", "paneer", "cheese", "curd", "butter"]):
        inferred_category = "Dairy & Cold"
        keywords = ["dairy", "fresh milk", "paneer", "chilled", "pure"]
    elif detected_color == "dark_tech" or any(w in clean_name for w in ["earbud", "audio", "headphone", "cable", "tech", "electronic", "gadget"]):
        inferred_category = "Electronics"
        keywords = ["audio", "tech", "gadget", "bluetooth", "accessories"]
    elif any(w in clean_name for w in ["shirt", "dress", "cloth", "fashion", "wear", "apparel"]):
        inferred_category = "Fashion"
        keywords = ["style", "clothing", "apparel", "wear", "cotton"]
    else:
        # Default smart harvest detection
        keywords = ["local", "market", "fresh", "popular"]

    item_name = clean_name.title() if len(clean_name) > 3 else f"Identified {inferred_category} Item"

    return {
        "detected_item": item_name,
        "category": inferred_category,
        "subcategory": "Local Specialty",
        "keywords": keywords,
        "visual_description": f"Visual match detected with {detected_color} color profile and {inferred_category} characteristics.",
        "dimensions": f"{width}x{height}" if width else None
    }

def match_products_by_visual_tags(catalog_products, detected_info):
    """
    Ranks catalog products by visual / keyword / category similarity.
    Returns list of products with a match score (0.0 - 1.0) and visual match tag.
    """
    target_category = (detected_info.get("category") or "").lower()
    target_item = (detected_info.get("detected_item") or "").lower()
    keywords = [k.lower() for k in detected_info.get("keywords", [])]

    scored = []
    for p in catalog_products:
        score = 0.0
        reasons = []

        p_name = (p.get("name") or "").lower()
        p_desc = (p.get("description") or "").lower()
        p_cat = ((p.get("categories") or {}).get("name") or p.get("category_name") or "").lower()
        p_sub = (p.get("subcategory") or "").lower()

        # Category match
        if target_category and target_category in p_cat:
            score += 0.45
            reasons.append(f"Matching category: {p.get('category_name') or target_category.title()}")

        # Name overlap with detected item
        words_target = set(re.findall(r"\w+", target_item))
        words_p = set(re.findall(r"\w+", p_name))
        common_words = words_target.intersection(words_p) - {"item", "product", "identified", "and", "the", "for"}
        if common_words:
            score += 0.35 * len(common_words)
            reasons.append(f"Visual keyword: {', '.join(common_words)}")

        # Keywords match
        for kw in keywords:
            if kw in p_name or kw in p_desc or kw in p_sub:
                score += 0.15
                if len(reasons) < 3 and kw not in " ".join(reasons):
                    reasons.append(f"Visual feature: {kw}")

        # Image URL hints
        p_img = (p.get("image_url") or "").lower()
        for kw in keywords:
            if kw in p_img:
                score += 0.1

        # Normalize score
        final_score = min(0.99, round(max(0.20, score), 2))
        p_copy = dict(p)
        p_copy["match_score"] = final_score
        p_copy["match_percentage"] = int(final_score * 100)
        p_copy["visual_reason"] = " • ".join(reasons) if reasons else "Catalog visual match"
        scored.append(p_copy)

    # Sort descending by match score
    scored.sort(key=lambda x: x["match_score"], reverse=True)
    return scored

# ==============================================================================
# 2. VOICE SEARCH & NATURAL LANGUAGE INTENT PARSING
# ==============================================================================

def parse_voice_query(transcript, categories_list):
    """
    Parses a voice search transcript into structured filter intent:
    - query: cleaned keywords
    - category: matched category if mentioned
    - max_price: numeric price cap if mentioned (e.g., 'under 500', 'below 300')
    - sort: sorting intent ('price-low', 'price-high', 'newest')
    - area: location intent
    """
    raw = (transcript or "").strip()
    low = raw.lower()

    detected_category = "All"
    for cat in categories_list:
        cat_name = cat.get("name") if isinstance(cat, dict) else str(cat)
        if cat_name.lower() in low:
            detected_category = cat_name
            break

    # Price detection (under 500, below 200, less than 1000, max 300)
    max_price = None
    price_match = re.search(r"(?:under|below|less than|within|max|upto|up to|₹|rs\.?)\s*(\d+)", low)
    if price_match:
        try:
            max_price = float(price_match.group(1))
        except ValueError:
            pass

    # Sort intent
    sort_by = "newest"
    if any(w in low for w in ["cheap", "cheapest", "low price", "affordable", "lowest"]):
        sort_by = "price-low"
    elif any(w in low for w in ["expensive", "premium", "highest price"]):
        sort_by = "price-high"

    # Clean query by removing common filler speech words
    clean_q = low
    filler_patterns = [
        r"\b(?:find|search|show me|look for|i want|i need|get me|please|can you find|give me)\b",
        r"\b(?:under|below|less than|within|max|upto|up to)\s*\d+\s*(?:rupees|rs|inr)?\b",
        r"\b(?:in moodbidri|in moodubidre|in mangalore|in mangaluru|near me|nearby|around here|locally)\b",
        r"\b(?:cheapest|cheap|affordable|expensive|latest|newest)\b",
        r"\b(?:products|items|things)\b"
    ]
    for pat in filler_patterns:
        clean_q = re.sub(pat, " ", clean_q)
    clean_q = re.sub(r"\s+", " ", clean_q).strip()

    return {
        "raw_transcript": raw,
        "clean_query": clean_q,
        "detected_category": detected_category,
        "max_price": max_price,
        "sort_by": sort_by,
        "message": f"Understood: '{clean_q or raw}'" + (f" in {detected_category}" if detected_category != "All" else "") + (f" under ₹{int(max_price)}" if max_price else "")
    }

# ==============================================================================
# 3. AUTO RECOMMENDATION ENGINE (BASED ON RECENTLY VIEWED)
# ==============================================================================

def generate_recommendations(viewed_ids, catalog_products, limit=6):
    """
    Computes personalized AI recommendations using recently viewed items:
    - Learns user preference weights for categories & subcategories.
    - Estimates price range affinity.
    - Matches visual and descriptive tags.
    - Generates personalized reasons for each recommended item.
    """
    if not catalog_products:
        return []

    viewed_set = set(str(vid) for vid in (viewed_ids or []))
    viewed_products = [p for p in catalog_products if str(p.get("id")) in viewed_set]

    # If user hasn't viewed anything yet, return top popular / diverse products
    if not viewed_products:
        recommendations = []
        for p in catalog_products[:limit]:
            p_copy = dict(p)
            p_copy["recommendation_reason"] = "Popular neighborhood favorite"
            p_copy["recommendation_score"] = 0.85
            recommendations.append(p_copy)
        return recommendations

    # Compute preference profile
    cat_counts = {}
    subcat_counts = {}
    prices = []
    keywords = []

    for vp in viewed_products:
        cat_name = (vp.get("categories") or {}).get("name") or vp.get("category_name") or ""
        sub_name = vp.get("subcategory") or ""
        if cat_name:
            cat_counts[cat_name] = cat_counts.get(cat_name, 0) + 1
        if sub_name:
            subcat_counts[sub_name] = subcat_counts.get(sub_name, 0) + 1
        try:
            prices.append(float(vp.get("price") or 0))
        except (ValueError, TypeError):
            pass

        # Collect keywords from title & description
        words = re.findall(r"\w+", (vp.get("name", "") + " " + vp.get("description", "")).lower())
        for w in words:
            if len(w) > 3 and w not in ["with", "from", "fresh", "product", "local", "market", "this", "that"]:
                keywords.append(w)

    avg_price = sum(prices) / len(prices) if prices else 250.0
    top_viewed_name = viewed_products[-1].get("name", "items")
    top_viewed_cat = (viewed_products[-1].get("categories") or {}).get("name") or viewed_products[-1].get("category_name") or "Local Goods"

    scored_candidates = []
    for p in catalog_products:
        pid = str(p.get("id"))
        # Exclude items the user just viewed
        if pid in viewed_set:
            continue

        p_cat = (p.get("categories") or {}).get("name") or p.get("category_name") or ""
        p_sub = p.get("subcategory") or ""
        p_price = float(p.get("price") or 0)
        p_name = p.get("name") or ""
        p_desc = p.get("description") or ""

        score = 0.0
        reason = "Recommended for you"

        # 1. Category affinity
        if p_cat in cat_counts:
            weight = cat_counts[p_cat]
            score += 0.40 * min(weight, 3)
            reason = f"Based on your interest in {p_cat}"

        # 2. Subcategory affinity
        if p_sub and p_sub in subcat_counts:
            score += 0.30
            reason = f"Similar to your interest in {p_sub}"

        # 3. Price proximity affinity (within 50% - 150% of avg viewed price)
        if avg_price > 0:
            price_ratio = min(p_price, avg_price) / max(p_price, avg_price)
            score += 0.20 * price_ratio

        # 4. Keyword overlap
        p_text = (p_name + " " + p_desc).lower()
        matched_kw = [kw for kw in set(keywords) if kw in p_text]
        if matched_kw:
            score += 0.15 * min(len(matched_kw), 3)
            if "interest" not in reason:
                reason = f"Matches tags: {', '.join(matched_kw[:2])}"

        # Specific tie-in with latest viewed item
        if p_cat == top_viewed_cat and len(viewed_products) == 1:
            reason = f"Because you viewed {top_viewed_name[:24]}"

        p_copy = dict(p)
        p_copy["recommendation_score"] = round(score, 3)
        p_copy["recommendation_reason"] = reason
        scored_candidates.append(p_copy)

    # Sort by recommendation score
    scored_candidates.sort(key=lambda x: x["recommendation_score"], reverse=True)
    return scored_candidates[:limit]

# ==============================================================================
# 4. AI CHATBOT (MAXMARKET SHOPPING COPILOT)
# ==============================================================================

def chat_with_gemini(api_key, message, history, catalog_summary, order_info=None):
    """Generates conversational shopping assistant response using Gemini 3.8 Flash."""
    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key={api_key}"

    system_instruction = f"""
    You are the official MAXMARKET AI Shopping Assistant.
    MAXMARKET is a hyperlocal marketplace platform serving Moodbidri, Mangaluru (Dakshina Kannada, Karnataka), where neighbourhood customers discover verified local shops.

    KEY POLICIES:
    1. PAYMENT: 100% Cash on Delivery (COD) ONLY. Customers pay cash when their package arrives at the doorstep. No credit card or online prepayment required.
    2. LOCAL SHOPS: All items are sourced from local neighbourhood vendors (e.g. Green Basket Organics, City Fresh Bakery & Dairy, Apex Tech & Audio).
    3. DELIVERY: Fast, safe local doorstep delivery with free local delivery currently.
    4. VENDOR SHOP REQUESTS: Shop owners can register their shop via 'Request to enable shop' button on the homepage; once approved by Admin, they receive orders.

    CURRENT CATALOG SNAPSHOT:
    {catalog_summary}

    LIVE ORDER CONTEXT (if requested by user):
    {order_info if order_info else "No specific order queried yet."}

    GUIDELINES FOR YOUR RESPONSE:
    - Keep responses concise, warm, helpful, and polite. Use rupees (₹) for prices.
    - When recommending products from the catalog, specify their exact product ID in your response in brackets, e.g. [PROD_ID: prod-1], so the UI can render interactive product cards.
    - If user asks about Cash on Delivery, assure them of doorstep cash payment convenience and zero upfront payment.
    - If user asks about order tracking, explain their live order status clearly.
    """

    contents = []
    # Include history turns
    for turn in (history or [])[-6:]:
        role = "user" if turn.get("role") == "user" else "model"
        contents.append({
            "role": role,
            "parts": [{"text": turn.get("text", "")}]
        })

    contents.append({
        "role": "user",
        "parts": [{"text": message}]
    })

    payload = {
        "systemInstruction": {
            "parts": [{"text": system_instruction}]
        },
        "contents": contents,
        "generationConfig": {
            "temperature": 0.4,
            "maxOutputTokens": 600
        }
    }

    try:
        resp = requests.post(url, json=payload, timeout=12)
        if resp.status_code == 200:
            data = resp.json()
            return data["candidates"][0]["content"]["parts"][0]["text"]
    except Exception as e:
        print("Gemini chat error:", e)
    return None

def chat_locally(message, catalog_products, categories, db_conn=None):
    """
    Smart, contextual local rule-based and intent-driven shopping chatbot engine.
    Handles product discovery, price comparisons, Cash on Delivery FAQs, and live order status.
    """
    msg = message.strip()
    low = msg.lower()

    # 1. Check for live order status query (e.g., ORD-xxx, COD-xxx, or 'track order', or phone number)
    order_id_match = re.search(r"\b((?:ORD|COD)-[a-zA-Z0-9\-]+)\b", msg, re.IGNORECASE)
    phone_match = re.search(r"\b(\d{10})\b", msg)

    if (order_id_match or phone_match or any(w in low for w in ["track", "status of order", "where is my order", "order status"])) and db_conn:
        query_val = order_id_match.group(1) if order_id_match else (phone_match.group(1) if phone_match else None)
        if query_val:
            try:
                norm_q = re.sub(r"\D", "", query_val)[-10:] if not order_id_match else query_val.upper()
                row = db_conn.execute("""
                    SELECT *
                    FROM orders
                    WHERE upper(id) = ?
                       OR replace(replace(replace(replace(customer_phone, ' ', ''), '-', ''), '+', ''), '(', '') LIKE ?
                    ORDER BY created_at DESC LIMIT 1
                """, (query_val.upper(), f"%{norm_q}%")).fetchone()
                if row:
                    order = dict(row)
                    items_cnt = 0
                    raw_items = order.get("items_json") or order.get("items") or "[]"
                    try:
                        items_cnt = len(json.loads(raw_items))
                    except Exception:
                        pass
                    return {
                        "reply": f"📦 **Order Found: {order['id']}**\n\n• **Customer:** {order.get('customer_name')}\n• **Status:** {order.get('order_status', 'Pending').upper()}\n• **Payment:** {order.get('payment_status', 'Pending (COD)')}\n• **Amount:** ₹{order.get('total_amount'):.2f} (Pay Cash on Delivery)\n• **Items:** {items_cnt} item(s)\n• **Placed:** {order.get('created_at')}\n\nOur local delivery team in Moodbidri & Mangaluru is handling your package!",
                        "suggested_products": [],
                        "suggested_actions": ["Track another order", "Browse catalog"]
                    }
                else:
                    return {
                        "reply": f"I couldn't find an active order matching '{query_val}'. Please verify your Order ID (e.g., `COD-20261201-5510` or `ORD-MNG-8491`) or 10-digit mobile number.",
                        "suggested_products": [],
                        "suggested_actions": ["View My Orders", "Browse catalog"]
                    }
            except Exception as e:
                print("Order lookup error:", e)
        else:
            return {
                "reply": "📦 To track your delivery, please provide your **Order ID** (e.g. `COD-20261201-5510` or `ORD-MNG-8491`) or your registered **10-digit mobile number**! All MAXMARKET deliveries in Moodbidri & Mangaluru are 100% Cash on Delivery (COD).",
                "suggested_products": [],
                "suggested_actions": ["Track ORD-MNG-8491", "Browse catalog"]
            }

    # 2. Cash on Delivery (COD) Questions
    if any(w in low for w in ["cod", "cash on delivery", "how to pay", "payment", "card", "upi", "online payment"]):
        return {
            "reply": "💵 **100% Cash on Delivery (COD) Only!**\n\nAt MAXMARKET, all orders are fulfilled with Cash on Delivery:\n• **Zero upfront prepayment** or credit card needed.\n• Simply inspect your items at your doorstep.\n• Hand cash directly to the courier.\n• Safe, secure, and hassle-free!",
            "suggested_products": catalog_products[:3],
            "suggested_actions": ["Explore catalog", "View cart", "How it works"]
        }

    # 3. Vendor / Opening Shop Questions
    if any(w in low for w in ["open shop", "become vendor", "sell", "my shop", "register shop", "vendor request"]):
        return {
            "reply": "🏪 **Sell on MAXMARKET!**\n\nIf you own a local store (groceries, bakery, tech, fashion, etc.):\n1. Click **'Request to enable shop'** on the homepage.\n2. Submit your business name, address, and product details.\n3. Our admin reviews and approves your storefront.\n4. You get a dedicated Vendor Dashboard to list products and fulfill Cash on Delivery orders!",
            "suggested_products": [],
            "suggested_actions": ["Request to enable shop", "Admin portal"]
        }

    # 4. Search / Category / Product Recommendations
    matched_products = []
    # Check category match
    matched_cat = None
    for cat in categories:
        c_name = cat.get("name", "")
        if c_name.lower() in low:
            matched_cat = c_name
            break

    # Price constraint in message
    max_price = None
    pm = re.search(r"(?:under|below|less than|within|upto)\s*(\d+)", low)
    if pm:
        max_price = float(pm.group(1))

    for p in catalog_products:
        p_name = (p.get("name") or "").lower()
        p_desc = (p.get("description") or "").lower()
        p_cat = ((p.get("categories") or {}).get("name") or p.get("category_name") or "").lower()
        p_sub = (p.get("subcategory") or "").lower()
        p_price = float(p.get("price") or 0)

        is_match = False
        if matched_cat and matched_cat.lower() in p_cat:
            is_match = True
        elif any(w in p_name or w in p_desc or w in p_sub for w in re.findall(r"\w+", low) if len(w) > 3 and w not in ["show", "find", "have", "want", "need", "what", "which", "give"]):
            is_match = True

        if is_match:
            if max_price is None or p_price <= max_price:
                matched_products.append(p)

    if matched_products:
        top_matches = matched_products[:4]
        names = ", ".join(f"**{p['name']}** (₹{p['price']})" for p in top_matches)
        return {
            "reply": f"Here are the top matches I found for you from our neighbourhood shops:\n\n{names}\n\nAll items are eligible for convenient **Cash on Delivery**!",
            "suggested_products": top_matches,
            "suggested_actions": ["Add to cart", "Filter by price", "Clear search"]
        }

    # 5. Greetings / General inquiry
    if any(w in low for w in ["hi", "hello", "hey", "namaste", "good morning", "good evening", "help"]):
        return {
            "reply": "👋 **Hello! Welcome to MAXMARKET!**\n\nI am your AI Shopping Assistant. Here's what I can help you with:\n• 🔍 **Find products & local shops**\n• 📷 **Try visual image search** or 🎙️ **voice search**\n• 📦 **Check live COD order status**\n• 💵 **Explain Cash on Delivery**\n\nWhat are you looking for today?",
            "suggested_products": catalog_products[:3],
            "suggested_actions": ["Fresh Groceries", "Bakery Breads", "Earbuds & Tech", "How COD works"]
        }

    # 6. Fallback response
    return {
        "reply": f"I searched our local catalog for '{msg}'. Explore our featured neighbourhood essentials below, all available with doorstep **Cash on Delivery**!",
        "suggested_products": catalog_products[:3],
        "suggested_actions": ["Groceries", "Food & Bakery", "Electronics", "Track an order"]
    }
