/**
 * First look at Continente's official AI connection (the owner, 14 December
 * 2026): which tools it offers, and what one search returns.
 *
 *   npx tsx src/scripts/continente-mcp-probe.ts tools
 *   npx tsx src/scripts/continente-mcp-probe.ts call <tool> '<json arguments>'
 *
 * Reads the key saved by continente-login.ts (.continente-auth.json, never in
 * git), renews it when it has expired, and prints what comes back. Each run:
 * 3 requests (start, started, the question), 4 when the key is renewed.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ISSUER = "https://mcp.continente.pt";
const MCP = "https://mcp.continente.pt/mcp";
const AUTH_FILE = path.resolve(".continente-auth.json");
const UA = "grocery-price-tracker/1.0 (Poupa Facil price comparison; catalogue read only)";

interface Auth { client_id: string; access_token: string; refresh_token: string | null; expires_at: number; scope: string }

async function token(): Promise<string> {
  const auth = JSON.parse(readFileSync(AUTH_FILE, "utf8")) as Auth;
  if (auth.expires_at > Date.now() + 60_000) return auth.access_token;
  if (!auth.refresh_token) throw new Error("the key expired and there is no renewal code: log in again");
  const res = await fetch(`${ISSUER}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": UA },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: auth.refresh_token, client_id: auth.client_id, resource: MCP }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!res.ok || !body.access_token) throw new Error(`renewal refused: status ${res.status} - log in again`);
  const next = { ...auth, access_token: body.access_token, refresh_token: body.refresh_token ?? auth.refresh_token,
    expires_at: Date.now() + (body.expires_in ?? 3600) * 1000 };
  writeFileSync(AUTH_FILE, JSON.stringify(next, null, 2));
  console.error("(key renewed)");
  return next.access_token;
}

async function rpc(tok: string, session: string | null, message: object): Promise<{ data: unknown; session: string | null; status: number }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${tok}`, "Content-Type": "application/json",
    Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18", "User-Agent": UA,
  };
  if (session) headers["Mcp-Session-Id"] = session;
  const res = await fetch(MCP, { method: "POST", headers, body: JSON.stringify(message) });
  const text = await res.text();
  let data: unknown = null;
  if ("id" in message && text) {
    if ((res.headers.get("content-type") ?? "").includes("text/event-stream")) {
      for (const line of text.split("\n")) if (line.startsWith("data:")) { try { data = JSON.parse(line.slice(5)); } catch { /* partial line */ } }
    } else {
      try { data = JSON.parse(text); } catch { data = text.slice(0, 500); }
    }
  }
  return { data, session: res.headers.get("mcp-session-id") ?? session, status: res.status };
}

async function main() {
  const [what, tool, args] = process.argv.slice(2);
  const tok = await token();
  const init = await rpc(tok, null, { jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Poupa Facil", version: "1.0" } } });
  if (init.status !== 200) { console.log(`start refused: status ${init.status}`, init.data); return; }
  await rpc(tok, init.session, { jsonrpc: "2.0", method: "notifications/initialized" });
  const message = what === "tools"
    ? { jsonrpc: "2.0", id: 2, method: "tools/list" }
    : { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: JSON.parse(args ?? "{}") } };
  const out = await rpc(tok, init.session, message);
  console.log(`status ${out.status}`);
  console.log(JSON.stringify(out.data, null, 2));
}

main().catch((e: Error) => { console.error(e.message); process.exit(1); });
