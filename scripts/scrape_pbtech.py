#!/usr/bin/env python3
"""
Automated daily PBTech Hot Deals scraper for aryanpcs.com.
Runs politely via Playwright on GitHub Actions (6:00 AM NZDT daily) and updates deals_data.json.
"""

import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout

ROOT = Path(__file__).resolve().parent.parent
DEALS_PATH = ROOT / "deals_data.json"
META_PATH = ROOT / "deals_meta.json"

CATEGORIES = [
    ("Networking & Wi-Fi", "https://www.pbtech.co.nz/hot-deals/filter/networking", 2),
    ("Power Banks & Chargers", "https://www.pbtech.co.nz/hot-deals/filter/phones-gps/power-banks", 2),
    ("Cables & Adapters", "https://www.pbtech.co.nz/hot-deals/filter/peripherals/cables", 2),
    ("USB Hubs & Docks", "https://www.pbtech.co.nz/hot-deals/filter/peripherals/usb-hubs", 2),
    ("PC Components", "https://www.pbtech.co.nz/hot-deals/filter/components", 4),
    ("Peripherals", "https://www.pbtech.co.nz/hot-deals/filter/peripherals", 3),
    ("Peripherals - Monitors", "https://www.pbtech.co.nz/hot-deals/filter/peripherals/monitors", 2),
    ("Computers - Laptops", "https://www.pbtech.co.nz/hot-deals/filter/computers/laptops", 3),
    ("Computers - Desktops", "https://www.pbtech.co.nz/hot-deals/filter/computers/pcs", 2),
    ("Tablets", "https://www.pbtech.co.nz/hot-deals/filter/computers/tablets", 2),
    ("Headphones & Audio", "https://www.pbtech.co.nz/hot-deals/filter/headphones-audio", 4),
    ("Phones & Wearables", "https://www.pbtech.co.nz/hot-deals/filter/phones-gps", 4),
    ("Gaming & Consoles", "https://www.pbtech.co.nz/hot-deals/filter/gaming", 4),
    ("TV & Home Theatre", "https://www.pbtech.co.nz/hot-deals/filter/tv-av", 2),
    ("Smart Home & Security", "https://www.pbtech.co.nz/hot-deals/filter/smart-home-security", 2),
    ("Cameras & Drones", "https://www.pbtech.co.nz/hot-deals/filter/cameras", 2),
    ("Home Appliances", "https://www.pbtech.co.nz/hot-deals/filter/home-appliances", 3),
    ("Power & Lighting", "https://www.pbtech.co.nz/hot-deals/filter/power-and-lighting", 2),
    ("Health & Outdoors", "https://www.pbtech.co.nz/hot-deals/filter/health-fitness-and-outdoors", 2),
    ("Print & Office", "https://www.pbtech.co.nz/hot-deals/filter/consumables", 2),
    ("Toys & STEM", "https://www.pbtech.co.nz/hot-deals/filter/toys-hobbies-stem", 2),
]

EXTRACT_JS = r"""
() => {
  const cards = Array.from(document.querySelectorAll('.js-product-card, .products_list_wrapper .item, [data-product-id], .product_item'));
  const seen = new Set();
  const out = [];

  for (const card of cards) {
    const linkEl = card.querySelector('a[href*="/product/"]');
    if (!linkEl) continue;
    const href = linkEl.getAttribute('href') || '';
    const fullUrl = href.startsWith('http') ? href : ('https://www.pbtech.co.nz' + href);
    const skuMatch = fullUrl.match(/\/product\/([^\/\?]+)/i);
    if (!skuMatch) continue;
    const sku = skuMatch[1].toUpperCase();
    if (seen.has(sku)) continue;
    seen.add(sku);

    const titleEl = card.querySelector('.js-product-title, .item_line_name, h2 a, h3 a, a.np_link_title') || linkEl;
    const product = (titleEl.getAttribute('title') || titleEl.textContent || '').replace(/\s+/g, ' ').trim();
    if (!product || product.length < 3) continue;

    const text = (card.innerText || '').replace(/\s+/g, ' ');

    // Extract inc GST sale price
    let price = null;
    const priceEl = card.querySelector('.ginc .price_full, .ginc .item_price_full, .price_full, [data-price]');
    if (priceEl) {
      const m = (priceEl.textContent || '').replace(/,/g, '').match(/(\d+(?:\.\d{1,2})?)/);
      if (m) price = parseFloat(m[1]);
    }
    if (!price) {
      const m = text.replace(/,/g, '').match(/\$\s*(\d+(?:\.\d{2})?)/);
      if (m) price = parseFloat(m[1]);
    }
    if (!price || price <= 0) continue;

    // Extract Was / Normal price if shown
    let was = null;
    const wasEl = card.querySelector('.was_price, .rrp, .item_was_price, del, s');
    if (wasEl) {
      const m = (wasEl.textContent || '').replace(/,/g, '').match(/(\d+(?:\.\d{1,2})?)/);
      if (m) {
        const w = parseFloat(m[1]);
        if (w > price) was = w;
      }
    }
    if (!was) {
      const m = text.replace(/,/g, '').match(/(?:was|normally|rrp)\s*\$?\s*(\d+(?:\.\d{2})?)/i);
      if (m) {
        const w = parseFloat(m[1]);
        if (w > price) was = w;
      }
    }

    // Extract promo code if shown (e.g. "with code EARLYBD" / "Use code PBDEAL")
    let code = '';
    const codeMatch = text.match(/(?:promo\s*code|use\s*code|with\s*code)\s*[:\-]?\s*([A-Z0-9]{3,16})/i);
    if (codeMatch) code = codeMatch[1].toUpperCase();

    // Notes
    const notesParts = [];
    if (/boxing day/i.test(text)) notesParts.push('Boxing Day Sale');
    else if (/clearance/i.test(text)) notesParts.push('Clearance');
    else if (/hot deal/i.test(text)) notesParts.push('Hot Deal');
    if (/1\s*per\s*customer/i.test(text)) notesParts.push('1/cust');

    out.push({
      sku,
      product,
      price: Math.round(price * 100) / 100,
      was: was ? Math.round(was * 100) / 100 : null,
      code,
      notes: notesParts.join('; '),
      url: 'https://www.pbtech.co.nz/product/' + skuMatch[1]
    });
  }
  return out;
}
"""


def main():
    by_sku = {}
    blocked_pages = 0

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(
            user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            viewport={"width": 1280, "height": 900},
            locale="en-NZ",
        )
        page = context.new_page()

        for cat_name, base_url, max_pages in CATEGORIES:
            for pg in range(1, max_pages + 1):
                url = base_url if pg == 1 else f"{base_url}?pg={pg}"
                try:
                    resp = page.goto(url, wait_until="domcontentloaded", timeout=35000)
                    if resp and resp.status in (403, 429):
                        print(f"[WARN] HTTP {resp.status} on {url}; skipping gracefully")
                        blocked_pages += 1
                        break

                    # Wait briefly for product cards
                    try:
                        page.wait_for_selector('a[href*="/product/"]', timeout=10000)
                    except PWTimeout:
                        print(f"[INFO] No products found on {url}; stopping category")
                        break

                    # Check for anti-bot challenge page; never attempt to bypass
                    title = (page.title() or "").lower()
                    if "just a moment" in title or "access denied" in title or "captcha" in title:
                        print(f"[WARN] Challenge/gate detected on {url}; stopping politely")
                        blocked_pages += 1
                        break

                    items = page.evaluate(EXTRACT_JS)
                    print(f"[OK] {cat_name} pg={pg}: {len(items)} items")
                    if not items:
                        break

                    for it in items:
                        sku = it["sku"]
                        if sku in by_sku:
                            prev = by_sku[sku]
                            by_sku[sku] = {
                                "category": prev["category"],
                                "product": it["product"] if len(it["product"]) >= len(prev["product"]) else prev["product"],
                                "price": it["price"],
                                "was": it["was"] if it["was"] else prev["was"],
                                "code": it["code"] or prev["code"],
                                "notes": it["notes"] or prev["notes"],
                                "url": prev["url"],
                            }
                        else:
                            by_sku[sku] = {
                                "category": cat_name,
                                "product": it["product"],
                                "price": it["price"],
                                "was": it["was"],
                                "code": it["code"],
                                "notes": it["notes"],
                                "url": it["url"],
                            }

                    # Polite delay between page requests
                    time.sleep(1.5)
                except Exception as exc:
                    print(f"[WARN] Error on {url}: {exc}")
                    break

        browser.close()

    total = len(by_sku)
    print(f"Finished sweep: {total} unique deals collected (blocked_pages={blocked_pages})")

    # Safety guard: only overwrite deals_data.json if we collected a healthy dataset
    if total < 100:
        print(f"[WARN] Only {total} deals collected (<100); keeping existing deals_data.json intact.")
        return

    deals_list = list(by_sku.values())
    DEALS_PATH.write_text(json.dumps(deals_list, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    meta = {
        "updated_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "count": total,
    }
    META_PATH.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(f"Wrote {total} deals to {DEALS_PATH} and metadata to {META_PATH}")


if __name__ == "__main__":
    main()
