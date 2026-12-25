/**
 * The pages a person sees: sign in, choose a company and allow while connecting, and the
 * page an invitation link opens.
 *
 * Better Auth sends the browser here with the app's request in the address, signed
 * so nobody can change it. Each page sends that signed text back as oauth_query,
 * and Better Auth answers with the next address to open.
 */
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { Auth } from "./auth";
import { findRole, listCompanies } from "./companies";
import { openInvitation } from "./members";

/** invited: they came from an invitation link, so after signing in they go back to it. */
export async function signInPage(invited = false): Promise<Response> {
  return page(
    "Sign in to Stockroom",
    `<form id="form">
      <label class="new" hidden>Your name <input name="name" autocomplete="name" maxlength="100"></label>
      <label>Email <input name="email" type="email" autocomplete="email" required></label>
      <label>Password <input name="password" type="password" autocomplete="current-password" minlength="10" maxlength="128" required></label>
      <button id="submit">Sign in</button>
    </form>
    <button id="switch" class="link">New here? Create an account</button>`,
    `const form = document.getElementById("form"), other = document.getElementById("switch");
    const nameLabel = document.querySelector(".new"), submit = document.getElementById("submit");
    let creating = false;
    other.onclick = () => {
      creating = !creating;
      nameLabel.hidden = !creating;
      form.elements.name.required = creating;
      form.password.autocomplete = creating ? "new-password" : "current-password";
      submit.textContent = creating ? "Create account" : "Sign in";
      other.textContent = creating ? "Already have an account? Sign in" : "New here? Create an account";
    };
    const enter = ${invited ? "async (path, account) => { if (await send(path, account, false)) location.reload(); }" : "send"};
    form.onsubmit = (event) => {
      event.preventDefault();
      const account = { email: form.email.value, password: form.password.value };
      if (creating) enter("/sign-up/email", { ...account, name: form.elements.name.value });
      else enter("/sign-in/email", account);
    };`,
  );
}

export async function selectCompanyPage(request: Request, auth: Auth): Promise<Response> {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return startAgain();
  const companies = await listCompanies(session.user.id);
  return page(
    "Choose a company",
    `<p>The app will work only with this company's data.</p>
    ${companies.map((c) => `<button class="company" data-id="${escape(c.id)}">${escape(c.name)} (${c.role})</button>`).join("")}`,
    `for (const button of document.querySelectorAll(".company")) button.onclick = async () => {
      if (await send("/organization/set-active", { organizationId: button.dataset.id }, false))
        send("/oauth2/continue", { postLogin: true });
    };`,
  );
}

export async function consentPage(request: Request, auth: Auth): Promise<Response> {
  const query = await verifiedQuery(request, auth);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!query || !session) return startAgain();

  const clientId = query.get("client_id") ?? "";
  const client = await auth.api.getOAuthClientPublic({ query: { client_id: clientId }, headers: request.headers });
  const orgId = String(session.session.activeOrganizationId ?? "");
  const company = (await listCompanies(session.user.id)).find((c) => c.id === orgId);
  if (!company || !(await findRole(orgId, session.user.id))) return startAgain();

  // An app picks its own name, so anyone could call theirs "Claude". The address the
  // browser returns to is what the user should check, so the page shows that too.
  return page(
    "Allow access?",
    `<p><b>${escape(client.client_name ?? "An app")}</b> wants to use Stockroom for you.</p>
    <dl>
      <dt>You will return to</dt><dd>${escape(destination(query.get("redirect_uri") ?? ""))}</dd>
      <dt>Signed in as</dt><dd>${escape(session.user.email)}</dd>
      <dt>Company</dt><dd>${escape(company.name)} (${company.role})</dd>
      <dt>It will be able to</dt><dd>Read and record your company's sales${company.role === "admin" ? ", change its settings, and list, invite and remove its members" : ""}</dd>
    </dl>
    <button id="allow">Allow</button>
    <button id="deny" class="link">Don't allow</button>
    <button id="out" class="link">Use another account</button>`,
    `document.getElementById("allow").onclick = () => send("/oauth2/consent", { accept: true });
    document.getElementById("deny").onclick = () => send("/oauth2/consent", { accept: false });
    document.getElementById("out").onclick = async () => {
      if (await send("/sign-out", {}, false)) location.href = "/sign-in" + location.search;
    };`,
  );
}

/** Better Auth checks all of this again when the button is pressed. The page only explains it. */
export async function invitationPage(request: Request, auth: Auth): Promise<Response> {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return signInPage(true);
  const invitation = await openInvitation(auth, new URL(request.url).searchParams.get("id") ?? "", session.user.email);
  const signedInAs = `<p>Signed in as ${escape(session.user.email)}.</p>`;
  const other = `<button id="out" class="link">Use another account</button>`;
  const signOut = `document.getElementById("out").onclick = async () => { if (await send("/sign-out", {}, false)) location.reload(); };`;
  if (!invitation) {
    return page("This invitation can't be used", `<p>It has expired, was used already, or is for another email address.</p>${signedInAs}${other}`, signOut, 404);
  }
  if (!session.user.emailVerified) {
    return page(
      "Confirm your email first",
      `<p>Stockroom has not confirmed yet that this address is yours, so you can't join a company with it. Ask Stockroom support to confirm it, then open this link again.</p>${signedInAs}${other}`,
      signOut,
      403,
    );
  }
  return page(
    "Join a company?",
    `<div id="ask"><p><b>${escape(invitation.company)}</b> invited you to join as ${escape(invitation.role)}.</p>${signedInAs}
    <button id="join">Join</button>${other}</div>
    <p id="done" hidden>You have joined. To work in this company, connect Stockroom again in Claude or ChatGPT, and choose it.</p>`,
    `${signOut}
    document.getElementById("join").onclick = async () => {
      if (await send("/organization/accept-invitation", { invitationId: new URLSearchParams(location.search).get("id") }, false)) {
        document.getElementById("ask").hidden = true;
        document.getElementById("done").hidden = false;
      }
    };`,
  );
}

/** Only the parameters Better Auth signed, or null if they were changed or are too old. */
async function verifiedQuery(request: Request, auth: Auth): Promise<URLSearchParams | null> {
  const params = new URL(request.url).searchParams;
  const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const query = new URLSearchParams([...params].filter(([key]) => signed.has(key)));
  const { secret } = await auth.$context;
  return (await verifyOAuthQueryParams(query.toString(), secret)) ? query : null;
}

function destination(redirectUri: string): string {
  if (!URL.canParse(redirectUri)) return redirectUri;
  return new URL(redirectUri).host || redirectUri;
}

function startAgain(): Response {
  return page(
    "Please start again",
    "<p>This page has expired. Go back to Claude or ChatGPT and connect Stockroom again.</p>",
    "",
    400,
  );
}

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function page(title: string, body: string, script: string, status = 200): Response {
  // Only the script and style with this one-time code may run, so text that slips
  // into the page can't become code.
  const nonce = crypto.randomUUID();
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style nonce="${nonce}">
  body { font: 16px/1.5 system-ui, sans-serif; background: #f4f5f7; color: #1c2430; margin: 0; }
  main { max-width: 380px; margin: 10vh auto; padding: 28px; background: #fff; border-radius: 12px; box-shadow: 0 2px 12px #0002; }
  h1 { font-size: 22px; margin: 0 0 16px; }
  label { display: block; margin-bottom: 14px; }
  [hidden] { display: none; }
  input, button { font: inherit; width: 100%; box-sizing: border-box; padding: 10px; border-radius: 8px; border: 1px solid #b8c0cc; }
  button { background: #1f5eff; border-color: #1f5eff; color: #fff; cursor: pointer; margin-top: 8px; }
  button:disabled { opacity: 0.5; cursor: wait; }
  button.link { background: none; border: 0; color: #1f5eff; }
  dt { color: #5a6675; font-size: 14px; }
  dd { margin: 0 0 10px; overflow-wrap: anywhere; }
  #error { color: #b3261e; }
</style>
</head>
<body>
<main>
<h1>${title}</h1>
${body}
<p id="error" role="alert"></p>
</main>
<script nonce="${nonce}">
  async function send(path, body, follow = true) {
    const error = document.getElementById("error");
    const busy = (on) => document.querySelectorAll("button").forEach((button) => (button.disabled = on));
    error.textContent = "";
    busy(true);
    let leaving = false;
    try {
      const signed = follow && location.search ? { oauth_query: location.search.slice(1) } : {};
      const response = await fetch("/api/auth" + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, ...signed }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        error.textContent = result?.message ?? result?.error_description ?? "That didn't work. Please try again.";
        return false;
      }
      if (follow && result?.url) {
        leaving = true; // The next page can take a few seconds, so the buttons stay off.
        location.href = result.url;
      }
      else if (follow) error.textContent = "You are signed in. Now connect Stockroom from Claude or ChatGPT.";
      return true;
    } catch {
      error.textContent = "Could not reach the server. Please try again.";
      return false;
    } finally {
      if (!leaving) busy(false);
    }
  }
  ${script}
</script>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
