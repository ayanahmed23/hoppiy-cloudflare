// Cloudflare Pages Function: /api/img/<id>  (serves photos saved in KV)
export async function onRequestGet({ params, env }) {
  const id = String(params.id || "");
  if (!id.startsWith("img-")) return new Response("Not found", { status: 404 });
  const data = await env.SHOP.get(id);
  if (!data) return new Response("Not found", { status: 404 });
  const m = data.match(/^data:(.+?);base64,(.*)$/);
  if (!m) return new Response("Bad image", { status: 400 });
  const bin = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
  return new Response(bin, { headers: { "content-type": m[1], "cache-control": "public, max-age=31536000" } });
}
