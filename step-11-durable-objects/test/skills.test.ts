/** What an app gets when it asks for the server's skills. */
import { beforeAll, describe, expect, it } from "vitest";
import * as app from "./client";

interface Entry {
  uri: string;
  frontmatter: { name: string; description: string };
  resources: { uri: string; digest: string; size: number }[];
}
interface Reply {
  result: { skills: Entry[]; skill: Entry; contents: { text: string }[]; tools: { name: string }[]; cacheScope: string };
  error?: { code: number };
}

const REVIEW = "skill://monthly-sales-review/SKILL.md";
let token: string; // Skye's company has no playbook.
const ask = async (method: string, params?: Record<string, unknown>) => (await app.mcp(token, method, params, method === "resources/read" ? String(params?.uri) : undefined)).json<Reply>();

beforeAll(async () => {
  token = (await app.connect("Skye")).access_token;
});

describe("the shared skill", () => {
  it("is listed, for this person's app only", async () => {
    const { result } = await ask("skills/list");
    expect(result.skills.map((skill) => skill.uri)).toEqual([REVIEW]);
    expect(result.cacheScope).toBe("private");
  });

  it("has files that match their published size and digest, as the app checks", async () => {
    const { result } = await ask("skills/get", { uri: REVIEW });
    expect(result.skill.resources).toHaveLength(2);
    for (const { uri, digest, size } of result.skill.resources) {
      const read = await ask("resources/read", { uri });
      const bytes = new TextEncoder().encode(read.result.contents[0]!.text);
      const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      expect([bytes.length, `sha256:${hash}`]).toEqual([size, digest]);
    }
  });

  it("names only tools that the server has", async () => {
    const { result } = await ask("tools/list");
    const tools = result.tools.map((tool) => tool.name);
    const text = (await ask("resources/read", { uri: REVIEW })).result.contents[0]!.text;
    const named = [...text.matchAll(/`((?:get|list|search|answer|create|open|find)_[a-z_]+)`/g)].map((match) => match[1]!);
    expect(new Set(named).size).toBeGreaterThan(3);
    for (const name of named) expect(tools).toContain(name);
  });
});

it.each(["skill://company-secrets/SKILL.md", "skill://monthly-sales-review/../../package.json", "skill://monthly-sales-review/notes.md"])("serves nothing at %s", async (uri) => {
  expect((await ask("skills/get", { uri })).error?.code).toBe(-32602);
  expect((await ask("resources/read", { uri })).error?.code).toBe(-32602);
});
