/**
 * Runs once in Node before the tests. Makes an empty database on the step-05-dev branch,
 * applies the real migrations to it, and deletes it afterwards. Real Postgres and not a
 * mock, because a mock would accept a wrong SQL statement.
 */
import { loadEnvFile } from "node:process";
import type { TestProject } from "vitest/node";
import { directAddress, migrate, withClient } from "../scripts/database.ts";

// Only this setup creates or drops a database with this name.
const NAME = "step05_test_run";

export default async function setup(project: TestProject) {
  loadEnvFile(".env");
  if (!process.env.DEV_DATABASE_URL) throw new Error("DEV_DATABASE_URL is empty in .env, and the tests need it");
  const dev = directAddress(process.env.DEV_DATABASE_URL);
  const drop = () => withClient(dev, (client) => client.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`));

  await drop(); // Left over if the last run was stopped halfway.
  await withClient(dev, (client) => client.query(`CREATE DATABASE ${NAME}`));
  const test = new URL(dev);
  test.pathname = `/${NAME}`;
  await withClient(test.href, migrate);
  project.provide("databaseUrl", test.href);
  return drop;
}

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}
