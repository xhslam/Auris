import { createHash } from "node:crypto";

export const dynamic = "force-dynamic";

export function GET() {
  const nonce = process.env.AURIS_RENDERER_STARTUP_NONCE;
  if (!nonce) return new Response(null, { status: 404 });

  // The parent checks its own child's per-launch proof before showing or
  // trusting this loopback origin. Never send the nonce to another listener.
  return new Response(createHash("sha256").update(nonce).digest("hex"), {
    headers: { "Cache-Control": "no-store", "Content-Type": "text/plain" },
  });
}
