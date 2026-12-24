/**
 * Fetches the public "who am I" documents that AI apps publish about themselves
 * (Client ID Metadata Documents), and the public keys those documents point to.
 *
 * The address comes from whoever starts a sign-in, so it can't be trusted: a
 * stranger could name any address and make our server visit it (SSRF). A Worker
 * can't check which computer a hostname leads to, so we only visit hosts on a
 * short list. Other apps can still connect through Dynamic Client Registration.
 */
const TRUSTED_HOSTS: ReadonlySet<string> = new Set([
  "claude.ai", // https://claude.ai/oauth/mcp-oauth-client-metadata
  "chatgpt.com", // https://chatgpt.com/oauth/client.json
]);

export function isTrustedClientUrl(address: string): boolean {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return url.protocol === "https:" && url.port === "" && TRUSTED_HOSTS.has(url.hostname);
}

export async function fetchClientMetadata(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input, { ...init, redirect: "manual" });
  if (!isTrustedClientUrl(request.url)) throw new Error("This client metadata host is not on the trusted list");

  // "manual" hands a redirect back to us instead of following it. (Better Auth asks
  // for redirect: "error", which a Worker's fetch does not accept.)
  const response = await fetch(request);

  // Refuse every redirect, because the new address could be anywhere. 304 is in the
  // same number range but only means "your saved copy is still good", so it passes.
  if (response.status >= 300 && response.status < 400 && response.status !== 304) {
    await response.body?.cancel();
    throw new Error(`Client metadata must not redirect (HTTP ${response.status})`);
  }
  return response;
}
