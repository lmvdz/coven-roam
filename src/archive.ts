import { createHash } from "node:crypto";
import { mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as tar from "tar";

function safeArchivePath(value: string): boolean {
  const normalized = value.replaceAll("\\", "/");
  return !path.posix.isAbsolute(normalized) && !normalized.split("/").includes("..");
}

function safeLink(entryPath: string, linkPath: string): boolean {
  if (!safeArchivePath(entryPath) || path.posix.isAbsolute(linkPath)) return false;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(entryPath), linkPath));
  return resolved !== ".." && !resolved.startsWith("../");
}

export async function createWorkspaceArchive(workspacePath: string): Promise<{ path: string; bytes: Buffer; sha256: string }> {
  const workspace = path.resolve(workspacePath);
  if (!(await stat(workspace)).isDirectory()) throw new Error("workspacePath must be a directory");
  const scratch = await mkdtemp(path.join(tmpdir(), "coven-roam-checkpoint-"));
  const archivePath = path.join(scratch, "workspace.tar.gz");
  await tar.c({ cwd: workspace, file: archivePath, gzip: true, portable: true, noMtime: true }, ["."]);
  const bytes = await readFile(archivePath);
  return { path: archivePath, bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

export async function restoreWorkspaceArchive(archivePath: string, destinationPath: string, expectedSha256: string): Promise<void> {
  const bytes = await readFile(archivePath);
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expectedSha256) throw new Error("checkpoint hash mismatch");

  const destination = path.resolve(destinationPath);
  const parent = path.dirname(destination);
  const scratch = await mkdtemp(path.join(parent, ".coven-roam-restore-"));
  try {
    await tar.x({
      cwd: scratch,
      file: archivePath,
      preservePaths: false,
      strict: true,
      filter(entryPath, entry) {
        if (!safeArchivePath(entryPath)) return false;
        const archiveEntry = entry as unknown as { type?: string; linkpath?: string };
        if ((archiveEntry.type === "SymbolicLink" || archiveEntry.type === "Link") && !safeLink(entryPath, archiveEntry.linkpath ?? "")) return false;
        return true;
      },
    });
    await stat(destination).then(() => { throw new Error("destinationPath already exists"); }, () => undefined);
    await rename(scratch, destination);
  } catch (error) {
    await rm(scratch, { recursive: true, force: true });
    throw error;
  }
}
