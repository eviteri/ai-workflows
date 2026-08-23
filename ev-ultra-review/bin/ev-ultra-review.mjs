#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(await readFile(path.join(root, "dist/manifest.json"), "utf8"));
const entry = manifest.entrypoints.cli;

if (!entry || Object.keys(manifest.entrypoints).length !== 7) {
  throw new Error("Invalid build manifest");
}

const bytes = await readFile(path.join(root, entry.path));

if (createHash("sha256").update(bytes).digest("hex") !== entry.digest) {
  throw new Error("CLI bundle digest mismatch");
}

const { main } = await import(pathToFileURL(path.join(root, entry.path)).href);

await main(process.argv.slice(2));
