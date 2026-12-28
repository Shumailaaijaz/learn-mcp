/**
 * Runs once in Node before the tests. Makes two empty databases on the step-08-dev branch (steps 8 and 9 share it),
 * applies the real migrations to both, and deletes them afterwards. Real Postgres and not a
 * mock, because a mock would accept a wrong SQL statement and has no row-level security.
 */
import { randomBytes } from "node:crypto";
import { loadEnvFile } from "node:process";
import type { TestProject } from "vitest/node";
import { CONNECTOR, directAddress, migrate, withClient } from "../scripts/database.ts";

// Only this setup creates or drops a database and a role with these names. TEST_PART gives
// each half of the tests its own pair, so two halves can run at the same time.
const PART = process.env.TEST_PART ?? "all";
if (!/^[a-z]+$/.test(PART)) throw new Error("TEST_PART may only have small letters");
const DATABASE = `step09_test_${PART}`;
/** Stands in for the enterprise company's own Neon project. */
const ENTERPRISE = `${DATABASE}_enterprise`;
const TESTER = `step09_connector_${PART}`;

export default async function setup(project: TestProject) {
  loadEnvFile(".env");
  if (!process.env.DEV_DATABASE_URL) throw new Error("DEV_DATABASE_URL is empty in .env, and the tests need it");
  const dev = directAddress(process.env.DEV_DATABASE_URL);
  const drop = () =>
    withClient(dev, async (client) => {
      for (const name of [DATABASE, ENTERPRISE]) await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await client.query(`DROP ROLE IF EXISTS ${TESTER}`);
    });

  await drop(); // Left over if the last run was stopped halfway.
  await withClient(dev, async (client) => {
    for (const name of [DATABASE, ENTERPRISE]) await client.query(`CREATE DATABASE ${name}`);
  });
  const inDatabase = (address: string, name: string) => Object.assign(new URL(address), { pathname: `/${name}` });
  const owner = inDatabase(dev, DATABASE);
  const enterpriseOwner = inDatabase(dev, ENTERPRISE);
  // One after the other: both make the connector role, which belongs to the whole branch.
  for (const address of [owner, enterpriseOwner]) await withClient(address.href, migrate);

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
  project.provide("enterpriseOwnerUrl", enterpriseOwner.href);
  project.provide("enterpriseConnectorUrl", inDatabase(connector.href, ENTERPRISE).href);
  return drop;
}

declare module "vitest" {
  export interface ProvidedContext {
    ownerUrl: string;
    connectorUrl: string;
    enterpriseOwnerUrl: string;
    enterpriseConnectorUrl: string;
  }
}
