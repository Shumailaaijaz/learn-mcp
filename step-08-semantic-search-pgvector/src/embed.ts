/** Embeddings inside the Worker. The model and the checks are in embeddings.ts. */
import { env } from "cloudflare:workers";
import { embedderFor, WORKERS_AI_MODEL, type Embedder } from "./embeddings";

/** The embedder this deployment uses. EMBEDDINGS is "test" only in the tests (vitest.config.ts). */
export const embedder = (): Embedder => embedderFor(env.EMBEDDINGS, (text) => env.AI.run(WORKERS_AI_MODEL, { text }));

/** One text, such as a question, with the model's name. Throws unless it gets all 1,024 numbers. */
export async function embed(text: string): Promise<{ vector: number[]; model: string }> {
  const { model, embed: embedAll } = embedder();
  const [vector] = await embedAll([text]);
  return { vector: vector!, model };
}
