/**
 * Normalise the static-export layout of RSC "segment payload" files so that a
 * Windows build produces the same file names as a Linux build.
 *
 * Next 16.4.6 composes those names from an operating-system path:
 *
 *   node_modules/next/dist/export/index.js
 *     collectSegmentPathsImpl()  ->  path.relative(...)   // native separators
 *     segmentPath = "/" + segmentFileSrc.slice(0, -RSC_SEGMENT_SUFFIX.length)
 *   node_modules/next/dist/shared/lib/segment-cache/segment-value-encoding.js
 *     convertSegmentPathToStaticExportFilename()
 *       => `__next${segmentPath.replace(/\//g, ".")}.txt`  // only rewrites "/"
 *
 * On Linux the relative path is `changes/__PAGE__.segment.rsc`, so the file
 * lands as `changes/__next.changes.__PAGE__.txt` — exactly what the browser
 * requests, because the client builds the same name from a URL path
 * (next/dist/client/components/segment-cache/cache.js,
 * addSegmentPathToUrlInOutputExportMode).
 *
 * On Windows the relative path is `changes\__PAGE__.segment.rsc`; the
 * backslash is not rewritten, so the export writes a *directory*
 * `changes/__next.changes/__PAGE__.txt` instead. No client can request that
 * path, and the tree no longer matches the Linux export.
 *
 * Rewriting the tree into the canonical single-file form fixes the Windows
 * artifact and lets `csp-parity` compare Windows and Linux byte-for-byte. It is
 * a no-op on Linux and on any tree that is already canonical.
 */
import { lstat, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

/** Segment payload file name as the browser requests it. */
const CANONICAL_SEGMENT_FILENAME = /^__next\.[^\\/\s]+\.txt$/;

/** Directory the malformed Windows layout creates, e.g. `__next.changes`. */
const MALFORMED_DIRECTORY = "__next.";

async function collectFiles(dir, prefix, files) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      await collectFiles(path.join(dir, entry.name), relative, files);
      continue;
    }
    files.push(relative);
  }
  return files;
}

async function canonicalise(directory, renames) {
  const parent = path.dirname(directory);
  const base = path.basename(directory);
  const files = await collectFiles(directory, "", []);

  // Validate this directory's complete plan before applying its first move.
  const moves = files.map((relative) => {
    const canonical = `${base}.${relative.split("/").join(".")}`;
    if (!CANONICAL_SEGMENT_FILENAME.test(canonical)) {
      throw new Error(
        `normalise-export-layout: refusing to guess a name for ${path.join(
          directory,
          relative,
        )} (would become ${canonical}).`,
      );
    }
    return {
      from: path.join(directory, relative),
      to: path.join(parent, canonical),
    };
  });
  for (const move of moves) {
    // A previous build may have left the canonical file behind; replace it.
    await rm(move.to, { force: true });
    await rename(move.from, move.to);
    renames.push(move);
  }

  // Every file below this directory was just moved out, so the directory (and
  // any now-empty route segments it held, e.g. `detail/`) is safe to drop.
  await rm(directory, { recursive: true, force: true });
}

async function visit(directory, renames) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      await visit(path.join(directory, entry.name), renames);
    }
  }
  // Post-order: nested malformed directories are flattened before their parent
  // is rebuilt, so each pass only ever sees plain files below it.
  if (path.basename(directory).startsWith(MALFORMED_DIRECTORY)) {
    await canonicalise(directory, renames);
  }
}

/**
 * @param {string} outDir static export directory (`out/`)
 * @returns {Promise<Array<{ from: string, to: string }>>} renames performed
 */
export async function normaliseExportLayout(outDir) {
  const directory = path.normalize(outDir);
  const root = path.resolve(directory);
  if (path.basename(root).startsWith(MALFORMED_DIRECTORY)) {
    throw new Error("normalise-export-layout: export root cannot be a segment payload directory.");
  }
  if (!(await lstat(root)).isDirectory()) {
    throw new Error("normalise-export-layout: export root must be a non-symlink directory.");
  }

  const renames = [];
  await visit(directory, renames);

  if (renames.length > 0) {
    const relative = (file) => path.relative(directory, file).split(path.sep).join("/");
    console.log(
      `export-layout: normalised ${renames.length} segment payload path(s) ` +
        `(platform ${process.platform}); e.g. ${relative(renames[0].from)} -> ` +
        `${relative(renames[0].to)}`,
    );
  }
  return renames;
}
