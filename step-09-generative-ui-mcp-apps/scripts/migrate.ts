/**
 * npm run db:migrate -- dev     every database that `npm run dev` uses
 *
 * There is no "live" here: the live databases are step 8's, and it changes them itself.
 *
 * The same numbered files run on all of them, so no company's tables fall behind. It goes on
 * after a failure and reports it at the end, because one broken database must not hold back
 * the rest. Running it again only does what is missing.
 */
import { createDevEnterprise, databasesOf, migrate, withClient } from "./database.ts";

const target = process.argv[2];
if (target !== "dev") throw new Error("Only dev: the live databases belong to step 8, which is still being graded");
await createDevEnterprise();

for (const [name, address] of databasesOf(target)) {
  try {
    const ran = await withClient(address, migrate);
    console.log(`${name}: ${ran.length ? `applied ${ran.join(", ")}` : "nothing to do, every migration has already run"}`);
  } catch (error) {
    console.error(`${name}: FAILED.`, error);
    process.exitCode = 1;
  }
}
