/**
 * npm run secrets    Stores the live Worker's two secrets in Cloudflare, printing neither.
 * Run it once, before the first real deploy. Running it again makes a new sign-in secret,
 * so everyone has to connect again.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const address = process.env.STEP05_DATABASE_URL;
if (!address) throw new Error("STEP05_DATABASE_URL is empty in .env");

const secrets = { BETTER_AUTH_SECRET: randomBytes(32).toString("base64"), DATABASE_URL: address };
for (const [name, value] of Object.entries(secrets)) {
  console.log(`Setting ${name} ...`);
  // The value goes in through the input, never on the command line, where other programs could see it.
  const { status } = spawnSync(`npx cf workers secrets update ${name} --worker learn-mcp-step-05 --type secret_text`, {
    input: value,
    shell: true,
    stdio: ["pipe", "inherit", "inherit"],
  });
  if (status !== 0) throw new Error(`${name} was not saved`);
}
console.log("Done. Both secrets are saved in Cloudflare.");
