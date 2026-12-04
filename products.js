// Cloudflare Pages Function: /api/products
// Storage: KV namespace bound as SHOP. Password: env ADMIN_PASSWORD.
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const STATUSES = ["New", "Confirmed", "On the way", "Delivered", "Cancelled"];

export async function onRequestGet({ env }) {
  const products = await env.SHOP.get("products", "json");
  const logo = await env.SHOP.get("logo");
  const slides = await env.SHOP.get("slides", "json");
  return json({ products: products || null, logo: logo || null, slides: slides || [] });
}

export async function onRequestPost({ request, env, }) {
  let body;
  try { body = await request.json(); } catch (e) { return json({ error: "Bad request" }, 400); }
  const kv = env.SHOP;

  // ---------- Public: a customer places an order ----------
  if (body.action === "order") {
    if (body.website) return json({ ok: true, order: { code: "HS-00000" } });
    const name = clean(body.name, 80), phone = clean(body.phone, 20), address = clean(body.address, 300), note = clean(body.note, 300);
    if (name.length < 2 || !/^\+?[\d\s-]{7,18}$/.test(phone) || address.length < 6)
      return json({ error: "Please check your name, phone number and address." }, 400);
    const asked = Array.isArray(body.items) ? body.items.slice(0, 30) : [];
    if (!asked.length) return json({ error: "Your cart is empty." }, 400);
    let catalog = await kv.get("products", "json");
    if (!catalog) { try { catalog = await (await fetch(new URL("/products.json", request.url))).json(); } catch (e) { catalog = []; } }
    const items = []; let total = 0;
    for (const a of asked) {
      const p = catalog.find((x) => x.id === a.id);
      const qty = Math.floor(Number(a.qty));
      if (!p || !(qty >= 1 && qty <= 50)) return json({ error: "Some items are no longer available. Please refresh and try again." }, 400);
      items.push({ id: p.id, name: p.name, price: p.price, unit: p.unit || "", qty, colour: clean(a.colour, 200), image: p.image || "" });
      total += p.price * qty;
    }
    let code = "";
    for (let i = 0; i < 5; i++) {
      code = "HS-" + Date.now().toString(36).slice(-5).toUpperCase() + Math.random().toString(36).slice(2, 4).toUpperCase();
      if (!(await kv.get("order-" + code))) break;
    }
    const order = { code, createdAt: new Date().toISOString(), status: "New", name, phone, address, note, items, total };
    await kv.put("order-" + code, JSON.stringify(order));
    return json({ ok: true, order });
  }

  // ---------- Public: customer checks their own order status ----------
  if (body.action === "track") {
    const codes = (Array.isArray(body.codes) ? body.codes : []).slice(0, 20).map((c) => clean(c, 20)).filter((c) => /^HS-[A-Z0-9]{4,10}$/.test(c));
    const statuses = {};
    for (const c of codes) { const o = await kv.get("order-" + c, "json"); if (o) statuses[c] = o.status; }
    return json({ statuses });
  }

  // ---------- Owner only ----------
  const pass = env.ADMIN_PASSWORD;
  if (!pass || request.headers.get("x-admin-password") !== pass) return json({ error: "Wrong password" }, 401);

  if (body.action === "check") return json({ ok: true });

  if (body.action === "save") {
    await kv.put("products", JSON.stringify(body.products));
    return json({ ok: true });
  }

  if (body.action === "upload") {
    const id = "img-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
    await kv.put(id, body.data);
    return json({ url: "/api/img/" + id });
  }

  if (body.action === "logo") {
    const previous = await kv.get("logo");
    const prevId = previous && String(previous).split("/api/img/")[1];
    if (prevId && prevId.startsWith("img-") && previous !== body.url) await kv.delete(prevId);
    await kv.put("logo", body.url);
    return json({ ok: true });
  }

  if (body.action === "slides") {
    const list = (Array.isArray(body.slides) ? body.slides : []).slice(0, 300)
      .map((s) => ({ url: String(s.url || "").slice(0, 200) })).filter((s) => s.url.startsWith("/api/img/img-"));
    const prev = (await kv.get("slides", "json")) || [];
    const keep = new Set(list.map((s) => s.url));
    for (const s of prev) if (!keep.has(s.url)) await kv.delete(s.url.split("/api/img/")[1]);
    await kv.put("slides", JSON.stringify(list));
    return json({ ok: true });
  }

  if (body.action === "orders") {
    const { keys } = await kv.list({ prefix: "order-", limit: 1000 });
    const all = await Promise.all(keys.map((k) => kv.get(k.name, "json")));
    const orders = all.filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return json({ orders });
  }

  if (body.action === "orderStatus") {
    const code = clean(body.code, 20);
    if (!STATUSES.includes(body.status)) return json({ error: "Bad status" }, 400);
    const o = await kv.get("order-" + code, "json");
    if (!o) return json({ error: "Order not found" }, 404);
    o.status = body.status; o.updatedAt = new Date().toISOString();
    await kv.put("order-" + code, JSON.stringify(o));
    return json({ ok: true });
  }

  if (body.action === "orderDelete") {
    await kv.delete("order-" + clean(body.code, 20));
    return json({ ok: true });
  }

  // Restore everything from a backup file
  if (body.action === "restore") {
    const b = body.backup || {};
    for (const [url, data] of Object.entries(b.images || {})) {
      const id = String(url).split("/api/img/")[1];
      if (id && id.startsWith("img-")) await kv.put(id, data);
    }
    if (Array.isArray(b.products)) await kv.put("products", JSON.stringify(b.products));
    if (b.logo) await kv.put("logo", b.logo);
    if (Array.isArray(b.slides)) await kv.put("slides", JSON.stringify(b.slides));
    for (const o of b.orders || []) if (o && o.code) await kv.put("order-" + o.code, JSON.stringify(o));
    return json({ ok: true, products: (b.products || []).length, orders: (b.orders || []).length });
  }

  return json({ error: "Bad request" }, 400);
} 
