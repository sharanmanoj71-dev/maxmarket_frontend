import re

CATEGORY_GUIDES = {
    "electronics": "everyday performance, convenience, and practical use",
    "fashion": "comfort, style, fit, and everyday wear",
    "beauty": "personal care, ease of use, and a comfortable routine",
    "food": "taste, quality, convenience, and everyday enjoyment",
    "grocery": "everyday convenience, quality, and practical household use",
    "beverage": "refreshment, taste, and convenient everyday use",
    "home": "practicality, convenience, and everyday household use",
    "stationery": "organized work, study, and everyday writing needs",
    "sports": "active use, comfort, durability, and performance",
    "automotive": "practical vehicle use, convenience, and reliability",
}

def clean(value, limit=500):
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]

def sentence(value):
    value = clean(value)
    if not value:
        return ""
    return value if value[-1] in ".!?" else value + "."

def make_description(data):
    name = clean(data.get("product_name"), 120)
    category = clean(data.get("category"), 100)
    subcategory = clean(data.get("subcategory"), 100)
    product_type = clean(data.get("product_type"), 100)
    features = clean(data.get("features"), 700)
    quantity = clean(data.get("quantity"), 80)
    unit = clean(data.get("unit"), 40)
    price = clean(data.get("price"), 40)
    stock = clean(data.get("stock"), 40)
    vendor = clean(data.get("vendor"), 120)

    if not name:
        raise ValueError("Please enter a product name.")
    if not category:
        raise ValueError("Please select a product category.")

    lower_category = category.lower()
    guide = next((v for k, v in CATEGORY_GUIDES.items() if k in lower_category),
                 "quality, convenience, and everyday use")

    # Build a product-specific description instead of inserting unrelated facts.
    intro_type = product_type or subcategory or category
    intro = f"{name} is a {intro_type.lower()} designed for {guide}."

    parts = [intro]

    if features:
        # Turn comma/semicolon-separated features into readable prose.
        feature_items = [sentence(x) for x in re.split(r"[,;|]", features) if clean(x)]
        if feature_items:
            if len(feature_items) == 1:
                parts.append(f"Key detail: {feature_items[0]}")
            else:
                parts.append("Key features include " + ", ".join(x.rstrip(".") for x in feature_items[:6]) + ".")

    if subcategory and subcategory.lower() not in name.lower() and subcategory.lower() not in intro_type.lower():
        parts.append(f"It is categorized under {subcategory}.")

    if quantity:
        parts.append(f"It is available in {quantity}.")
    elif unit:
        parts.append(f"The selling unit is {unit}.")

    if price:
        parts.append(f"The listed price is ₹{price}.")

    if stock:
        parts.append(f"Current available stock is {stock}{(' ' + unit) if unit else ''}.")

    if vendor:
        parts.append(f"This product is supplied by {vendor}.")

    parts.append("It is a practical option for customers looking for a product in this category.")
    return " ".join(parts)
