/**
 * Log in to Continente's official AI connection (its MCP server,
 * https://mcp.continente.pt/mcp), READ-ONLY CATALOGUE permission only.
 *
 *   npx tsx src/scripts/continente-login.ts
 *
 * Why (the owner, 14 December 2026): Continente's website refuses our server
 * since 13 December (Cloudflare, status 403), while it invites AI assistants to
 * this connection. We want to see what it gives - prices, sizes, prices per
 * kilo, barcodes - before deciding whether the nightly can use it.
 *
 * What it does, and nothing more:
 *   1. registers this program with Continente's login service, as its public
 *      description invites (https://mcp.continente.pt/.well-known/oauth-authorization-server);
 *   2. opens Continente's OWN login page in your browser. You type your
 *      password there, never here: this program never sees it;
 *   3. asks for the permission "catalog:read" only - no cart, no orders, no
 *      profile;
 *   4. keeps the access key Continente gives back in .continente-auth.json, in
 *      this folder, which git is told to ignore: it never goes to GitHub.
 * About 3 requests to Continente. It stops when the key is saved, or after 10
 * minutes without a login.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";

const ISSUER = "https://mcp.continente.pt";
const RESOURCE = "https://mcp.continente.pt/mcp";
// Permissions asked for: the catalogue only, unless named on the command line.
// "catalog:read profile:read profile:write" adds reading and setting the
// account's delivery address (the owner's yes, 14 December 2026, for the
// test of whether availability depends on the delivery place).
const SCOPE = process.argv[2] ?? "catalog:read";
const PORT = 8976;
const REDIRECT = `http://127.0.0.1:${PORT}/callback`;
export const AUTH_FILE = path.resolve(".continente-auth.json");
const UA = "grocery-price-tracker/1.0 (Poupa Facil price comparison; catalogue read only)";

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function main() {
  const reg = await fetch(`${ISSUER}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": UA },
    body: JSON.stringify({
      client_name: "Poupa Facil - price comparison (catalogue, read only)",
      redirect_uris: [REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: SCOPE,
    }),
  });
  const client = (await reg.json().catch(() => ({}))) as { client_id?: string };
  if (!reg.ok || !client.client_id) throw new Error(`registration refused: status ${reg.status}`);

  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(16));
  const url = new URL(`${ISSUER}/oauth/authorize`);
  for (const [k, v] of Object.entries({
    response_type: "code", client_id: client.client_id, redirect_uri: REDIRECT, scope: SCOPE,
    state, code_challenge: challenge, code_challenge_method: "S256", resource: RESOURCE,
  })) url.searchParams.set(k, v);

  const code = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => { server.close(); reject(new Error("no login within 10 minutes")); }, 10 * 60_000);
    const server = createServer((req, res) => {
      const got = new URL(req.url ?? "/", REDIRECT);
      if (got.pathname !== "/callback") { res.writeHead(404).end(); return; }
      const error = got.searchParams.get("error");
      const ok = !error && got.searchParams.get("state") === state && got.searchParams.get("code");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        .end(ok ? "<p>Done - you can close this tab and go back to Claude.</p>" : `<p>Login not completed (${error ?? "unexpected answer"}).</p>`);
      clearTimeout(timer);
      server.close();
      if (ok) resolve(got.searchParams.get("code")!);
      else reject(new Error(`login not completed: ${error ?? "state did not match"}`));
    });
    server.listen(PORT, "127.0.0.1", () => {
      console.log("Opening Continente's login page in your browser. Sign in there.");
      console.log(`If it does not open, paste this address into your browser:\n${url}\n`);
      spawn("rundll32", ["url.dll,FileProtocolHandler", url.toString()], { detached: true, stdio: "ignore" }).unref();
    });
  });

  const tok = await fetch(`${ISSUER}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": UA },
    body: new URLSearchParams({
      grant_type: "authorization_code", code, redirect_uri: REDIRECT,
      client_id: client.client_id, code_verifier: verifier, resource: RESOURCE,
    }),
  });
  const body = (await tok.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string };
  if (!tok.ok || !body.access_token) throw new Error(`key not issued: status ${tok.status}`);
  writeFileSync(AUTH_FILE, JSON.stringify({
    client_id: client.client_id,
    access_token: body.access_token,
    refresh_token: body.refresh_token ?? null,
    expires_at: Date.now() + (body.expires_in ?? 3600) * 1000,
    scope: body.scope ?? SCOPE,
    saved_at: new Date().toISOString(),
  }, null, 2));
  // The keys themselves are never printed.
  console.log(`Saved. Permission granted: ${body.scope ?? SCOPE}. Refresh key: ${body.refresh_token ? "yes" : "no"}.`);
}

main().catch((e: Error) => { console.error(e.message); process.exit(1); });
