/**
 * Policy documents: splitting one into passages, and saving them. The embed script uses this
 * file in Node, so it imports only types.
 */
import type { Query } from "./db";

/** Something in the document that its author can fix. The message says what. */
export class PolicyError extends Error {}

/** Enough for a long policy. More would be slow to embed, and is probably not a list of rules. */
export const MAX_CHARACTERS = 20_000;
const MAX_RULES = 100;
/** A longer passage points less exactly at any one question, and makes a poor citation. */
const MAX_RULE_CHARACTERS = 1_000;

export interface Passage {
  /** The line of the document where the rule starts, counting the title and the empty lines. */
  line: number;
  content: string;
}

export interface PolicyDocument {
  /** The document's name in citations and keys, such as credit-terms. */
  id: string;
  title: string;
  passages: Passage[];
}

/**
 * One passage for each numbered rule ("1. ..."), so an answer can cite exactly one rule. A rule
 * may run over several lines. The title is the first line that starts with "#". Without an id,
 * the document is named after its title.
 */
export function splitPolicy(id: string | null, text: string): PolicyDocument {
  let title = "";
  let open = false; // True while the lines still belong to the last rule.
  const passages: Passage[] = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    const rule = /^\d+[.)]\s+(.+)$/.exec(line)?.[1];
    if (rule) {
      passages.push({ line: index + 1, content: rule });
      open = true;
    } else if (!line) {
      open = false;
    } else if (line.startsWith("#")) {
      title ||= line.replace(/^#+\s*/, "");
      open = false;
    } else if (open) {
      passages.at(-1)!.content += ` ${line}`;
    } else {
      // Skipping it would lose a rule without anyone noticing.
      throw new PolicyError(`Line ${index + 1} belongs to no numbered rule. Start each rule on its own line, such as "1. Returns are free."`);
    }
  }
  if (!title) throw new PolicyError('The document has no title. Start it with a line such as "# Returns".');
  if (passages.length === 0) throw new PolicyError('The document has no numbered rules, such as "1. Returns are free."');
  if (passages.length > MAX_RULES) throw new PolicyError(`The document has ${passages.length} rules, and the most is ${MAX_RULES}. Split it into several documents, each with its own title.`);
  const long = passages.find((passage) => passage.content.length > MAX_RULE_CHARACTERS);
  if (long) throw new PolicyError(`The rule on line ${long.line} has more than ${MAX_RULE_CHARACTERS} characters. Split it into shorter rules.`);
  return { id: id ?? idFrom(title), title, passages };
}

/** "Credit terms" becomes credit-terms, the same name as the file policies/.../credit-terms.md. */
function idFrom(title: string): string {
  const id = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!id || id.length > 100) throw new PolicyError("The title needs some English letters or digits, and at most 100 characters.");
  return id;
}

/**
 * Saves a document for one company in place of its last version. embeddings are in pgvector's
 * text form, one for each passage, all from the model that is named. Run it in one
 * transaction, so a search never sees half of a document. Returns how many rules the last
 * version had, 0 for a new document.
 */
export async function replacePolicy(query: Query, orgId: string, document: PolicyDocument, embeddings: string[], model: string): Promise<number> {
  const { id, title, passages } = document;
  if (embeddings.length !== passages.length) throw new Error(`${id} has ${passages.length} passages but ${embeddings.length} embeddings`);
  await query(
    `INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)
     ON CONFLICT (org_id, document_id) DO UPDATE SET title = excluded.title, updated_at = now()`,
    [orgId, id, title],
  );
  const old = await query("DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2 RETURNING line", [orgId, id]);
  await query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, $2, p.line, p.content, p.embedding::vector, $6
     FROM unnest($3::int[], $4::text[], $5::text[]) AS p (line, content, embedding)`,
    [orgId, id, passages.map((p) => p.line), passages.map((p) => p.content), embeddings, model],
  );
  return old.length;
}
