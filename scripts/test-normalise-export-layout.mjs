import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";
import { normaliseExportLayout } from "./normalise-export-layout.mjs";

async function temporaryDirectory(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "ledgerful-export-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("an invalid later name leaves that directory's files and prior destinations intact", async (t) => {
  const root = await temporaryDirectory(t);
  const segment = path.join(root, "__next.changes");
  await mkdir(segment);
  const valid = path.join(segment, "a.txt");
  const invalid = path.join(segment, "z.json");
  const destination = path.join(root, "__next.changes.a.txt");
  await writeFile(valid, "new segment");
  await writeFile(invalid, "unexpected payload");
  await writeFile(destination, "prior segment");

  await assert.rejects(normaliseExportLayout(root), /refusing to guess a name/);
  assert.equal(await readFile(valid, "utf8"), "new segment");
  assert.equal(await readFile(invalid, "utf8"), "unexpected payload");
  assert.equal(await readFile(destination, "utf8"), "prior segment");
});

test("a malformed export root is rejected before visiting its descendants", async (t) => {
  const parent = await temporaryDirectory(t);
  const root = path.join(parent, "__next.changes");
  const nested = path.join(root, "__next.detail");
  await mkdir(nested, { recursive: true });
  const payload = path.join(nested, "leaf.txt");
  await writeFile(payload, "unmoved segment");

  await assert.rejects(normaliseExportLayout(root), /export root cannot be a segment payload directory/);
  assert.equal(await readFile(payload, "utf8"), "unmoved segment");
});

test("a symlink export root is rejected even with a trailing separator", async (t) => {
  const parent = await temporaryDirectory(t);
  const realRoot = path.join(parent, "actual");
  const segment = path.join(realRoot, "__next.changes");
  await mkdir(segment, { recursive: true });
  const payload = path.join(segment, "leaf.txt");
  await writeFile(payload, "unmoved segment");
  const link = path.join(parent, "out");
  await symlink(realRoot, link, process.platform === "win32" ? "junction" : "dir");

  await assert.rejects(normaliseExportLayout(link + path.sep), /export root must be a non-symlink directory/);
  assert.equal(await readFile(payload, "utf8"), "unmoved segment");
});

test("nested segments move in post-order and replace a previously canonical file", async (t) => {
  const root = await temporaryDirectory(t);
  const route = path.join(root, "changes");
  const outer = path.join(route, "__next.changes");
  const inner = path.join(outer, "__next.detail");
  await mkdir(inner, { recursive: true });
  const leaf = path.join(inner, "leaf.txt");
  const intermediate = path.join(outer, "__next.detail.leaf.txt");
  const canonical = path.join(route, "__next.changes.__next.detail.leaf.txt");
  await writeFile(leaf, "new segment");
  await writeFile(canonical, "prior segment");

  assert.deepEqual(await normaliseExportLayout(root), [
    { from: leaf, to: intermediate },
    { from: intermediate, to: canonical },
  ]);
  assert.equal(await readFile(canonical, "utf8"), "new segment");
  assert.deepEqual(await normaliseExportLayout(root), []);
});
