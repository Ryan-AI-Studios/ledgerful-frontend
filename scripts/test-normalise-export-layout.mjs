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

test("a POSIX symlink followed by a parent segment uses the checked root", {
  skip: process.platform === "win32",
}, async (t) => {
  const parent = await temporaryDirectory(t);
  const root = path.join(parent, "out");
  const segment = path.join(root, "__next.actual");
  const alternate = path.join(parent, "alternate");
  const aliasTarget = path.join(alternate, "child");
  const unrelated = path.join(alternate, "out", "__next.unrelated");
  await mkdir(segment, { recursive: true });
  await mkdir(aliasTarget, { recursive: true });
  await mkdir(unrelated, { recursive: true });
  await symlink(aliasTarget, path.join(parent, "alias"), "dir");
  const payload = path.join(segment, "leaf.txt");
  const untouched = path.join(unrelated, "leaf.txt");
  await writeFile(payload, "checked export");
  await writeFile(untouched, "unrelated export");

  // Keep the alias/.. literal so the caller supplies the ambiguous spelling.
  const relative = (file) => path.relative(process.cwd(), file);
  const throughAlias = relative(parent) + "/alias/../out";
  assert.equal(await readFile(throughAlias + "/__next.unrelated/leaf.txt", "utf8"), "unrelated export");
  const canonical = path.join(root, "__next.actual.leaf.txt");
  assert.deepEqual(await normaliseExportLayout(throughAlias), [
    { from: relative(payload), to: relative(canonical) },
  ]);
  assert.equal(await readFile(canonical, "utf8"), "checked export");
  assert.equal(await readFile(untouched, "utf8"), "unrelated export");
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

  const relative = (file) => path.relative(process.cwd(), file);
  assert.deepEqual(await normaliseExportLayout(relative(root)), [
    { from: relative(leaf), to: relative(intermediate) },
    { from: relative(intermediate), to: relative(canonical) },
  ]);
  assert.equal(await readFile(canonical, "utf8"), "new segment");
  assert.deepEqual(await normaliseExportLayout(root), []);
});
