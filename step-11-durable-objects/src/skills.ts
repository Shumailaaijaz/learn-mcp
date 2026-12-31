/**
 * The skills this server offers (Skills over MCP): written know-how that an app loads only when
 * a task needs it.
 *   - monthly-sales-review: the same for every company. Its text is in skills/, next to the tools
 *     it explains, so a change to a tool and to its instructions ships together
 *   - company-playbook: made for the caller's company from its rows in Neon (src/playbook.ts)
 *
 * The SDK answers skills/list, skills/get and the reads, and checks each entry. What we decide
 * here is which skills the caller may see, and how long an answer may be kept.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { skillEntry, SkillsExtension, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import review from "../skills/monthly-sales-review/SKILL.md?raw";
import reviewSpecialCases from "../skills/monthly-sales-review/references/special-cases.md?raw";
import { describeError } from "./db";
import { playbookSkill } from "./playbook";
import type { TenantContext } from "./tenant";

/** The files of one skill, by their path in its folder. */
type Files = Record<string, string>;

/** The same for every company, so nothing about any company may be written in these files. */
const SHARED: Record<string, Files> = {
  "monthly-sales-review": { "SKILL.md": review, "references/special-cases.md": reviewSpecialCases },
};
const PLAYBOOK = "company-playbook";

export function registerSkills(server: McpServer, tenant: TenantContext): void {
  /** The files of a skill this caller may see. The company comes from the token, never from the address. */
  async function filesOf(name: string): Promise<Files | undefined> {
    if (Object.hasOwn(SHARED, name)) return SHARED[name];
    if (name !== PLAYBOOK) return undefined;
    try {
      const text = await playbookSkill(tenant);
      return text === null ? undefined : { "SKILL.md": text };
    } catch (error) {
      const { orgId, requestId } = tenant;
      console.error("Could not read the playbook:", JSON.stringify({ orgId, requestId, error: describeError(error) }));
      throw new Error("The company playbook could not be read. Try again in a moment.");
    }
  }
  // The digests come from the text itself. When an admin changes the playbook they change too,
  // so the app knows that the skill is new and that an old approval no longer counts.
  async function entryOf(name: string) {
    const files = await filesOf(name);
    return files && skillEntry(name, files);
  }

  const source: SkillSource = {
    async list() {
      const entries = await Promise.all([...Object.keys(SHARED), PLAYBOOK].map(entryOf));
      return { skills: entries.filter((entry) => entry !== undefined) };
    },
    async get(uri) {
      const name = /^skill:\/\/([a-z0-9-]+)\/SKILL\.md$/.exec(uri)?.[1];
      return name === undefined ? undefined : entryOf(name);
    },
    async read(uri) {
      const [, name, path] = /^skill:\/\/([a-z0-9-]+)\/(.+)$/.exec(uri) ?? [];
      if (name === undefined || path === undefined) return undefined;
      const files = await filesOf(name);
      return files && Object.hasOwn(files, path) ? { text: files[path]!, mimeType: "text/markdown" } : undefined;
    },
  };
  // "private": the answers depend on the caller's company, so no shared cache may hand one
  // person's answer to another. ttlMs 0: ask again each time, so a change is seen at once.
  new SkillsExtension({ source, cacheHint: { ttlMs: 0, cacheScope: "private" }, strict: true }).attach(server);
}
