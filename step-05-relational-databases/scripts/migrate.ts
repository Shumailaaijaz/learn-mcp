/** npm run db:migrate -- dev      (or step05) */
import { addressFromArgs, migrate, withClient } from "./database.ts";

const ran = await withClient(addressFromArgs(), migrate);
console.log(ran.length ? `Applied: ${ran.join(", ")}` : "Nothing to do: every migration has already run.");
