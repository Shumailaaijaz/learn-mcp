/**
 * Runs once in Node before the tests. Makes an empty database on the step-06-dev branch,
 * applies the real migrations to it, and deletes it afterwards. Real Postgres and not a
 * mock, because a mock would accept a wrong SQL statement and has no row-level security.
 */
import { randomBytes } from "node:crypto";
import { loadEnvFile } from "node:process";
import type { TestProject } from "vitest/node";
import { CONNECTOR, directAddress, migrate, withClient } from "../scripts/database.ts";

// Only this setup creates or drops a database and a role with these names.
const DATABASE = "step06_test_run";
const TESTER = "step06_test_connector";

export default async function setup(project: TestProject) {
  loadEnvFile(".env");
  if (!process.env.DEV_DATABASE_URL) throw new Error("DEV_DATABASE_URL is empty in .env, and the tests need it");
  const dev = directAddress(process.env.DEV_DATABASE_URL);
  const drop = () =>
    withClient(dev, async (client) => {
      await client.query(`DROP DATABASE IF EXISTS ${DATABASE} WITH (FORCE)`);
      await client.query(`DROP ROLE IF EXISTS ${TESTER}`);
    });

  await drop(); // Left over if the last run was stopped halfway.
  await withClient(dev, (client) => client.query(`CREATE DATABASE ${DATABASE}`));
  const owner = new URL(dev);
  owner.pathname = `/${DATABASE}`;
  await withClient(owner.href, migrate);

  // The tests sign in as a member of the connector role, with exactly its rights. Giving the
  // connector itself a new password would lock out `npm run dev`, which uses this branch too.
  const password = randomBytes(24).toString("base64url");
  await withClient(dev, (client) => client.query(`CREATE ROLE ${TESTER} LOGIN PASSWORD '${password}' IN ROLE ${CONNECTOR}`));
  const connector = new URL(owner);
  connector.username = TESTER;
  connector.password = password;
  connector.search = "?sslmode=require"; // The local stand-in for Hyperdrive reads this one.

  project.provide("ownerUrl", owner.href);
  project.provide("connectorUrl", connector.href);
  return drop;
}

declare module "vitest" {
  export interface ProvidedContext {
    ownerUrl: string;
    connectorUrl: string;
  }
}
