/** Calls bge-m3 from your computer, over the internet, with the token in .env. For the scripts only. */
import { WORKERS_AI_MODEL } from "../src/embeddings.ts";

export async function callWorkersAi(text: string[]): Promise<unknown> {
  const { WORKERS_AI_ACCOUNT_ID: account, WORKERS_AI_API_TOKEN: token } = process.env;
  if (!account || !token) throw new Error("WORKERS_AI_ACCOUNT_ID or WORKERS_AI_API_TOKEN is not filled in in .env");
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${WORKERS_AI_MODEL}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await response.json().catch(() => null)) as { success?: boolean; result?: unknown; errors?: { message: string }[] } | null;
  if (!response.ok || !body?.success) {
    throw new Error(`Workers AI answered ${response.status}: ${body?.errors?.map((error) => error.message).join("; ") || "no reason given"}`);
  }
  return body.result;
}
