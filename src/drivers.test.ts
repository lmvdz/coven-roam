import { mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { dispatch } from "./drivers.js";
import { PROTOCOL_VERSION, validateRequest, type DriverRequest } from "./protocol.js";

function request(values: Partial<DriverRequest>): DriverRequest {
  return { protocolVersion: PROTOCOL_VERSION, requestId: "test", driver: "filesystem", operation: "probe", ...values };
}

describe("filesystem driver", () => {
  test("checkpoints and restores a workspace", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "coven-roam-test-"));
    const source = path.join(root, "source");
    const archivePath = path.join(root, "checkpoint.tar.gz");
    const destination = path.join(root, "restored");
    await import("node:fs/promises").then(({ mkdir }) => mkdir(source));
    await writeFile(path.join(source, "work.txt"), "from executor A\n", { mode: 0o640 });
    await symlink("work.txt", path.join(source, "latest"));
    const saved = await dispatch(request({ operation: "checkpoint", workspacePath: source, generation: 2, locator: { archivePath } }));
    expect(saved.ok).toBe(true);
    await dispatch(request({ operation: "restore", destinationPath: destination, checkpoint: saved.checkpoint }));
    expect(await readFile(path.join(destination, "work.txt"), "utf8")).toBe("from executor A\n");
    expect(await readFile(path.join(destination, "latest"), "utf8")).toBe("from executor A\n");
  });

  test("rejects a modified checkpoint before activation", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "coven-roam-test-"));
    const source = path.join(root, "source");
    const archivePath = path.join(root, "checkpoint.tar.gz");
    await import("node:fs/promises").then(({ mkdir }) => mkdir(source));
    await writeFile(path.join(source, "work.txt"), "trusted");
    const saved = await dispatch(request({ operation: "checkpoint", workspacePath: source, generation: 1, locator: { archivePath } }));
    await writeFile(archivePath, "tampered");
    await expect(dispatch(request({ operation: "restore", destinationPath: path.join(root, "restored"), checkpoint: saved.checkpoint }))).rejects.toThrow("hash mismatch");
  });
});

describe("portable driver contract", () => {
  test("exposes checkpoint transfer independently of Tailscale or Archil", async () => {
    const result = await dispatch(request({ driver: "s3-checkpoint", operation: "probe" }));
    expect(result.capabilities).toEqual(["checkpoint", "restore", "presignedTransfer"]);
    expect(result.capabilities).not.toContain("sharedMount");
    expect(result.capabilities).not.toContain("remoteExec");
  });

  test("normalizes the former Tailscale-specific adapter name", () => {
    const parsed = validateRequest({
      protocolVersion: PROTOCOL_VERSION,
      requestId: "legacy",
      driver: "tailscale-s3",
      operation: "probe",
    });
    expect(parsed.driver).toBe("s3-checkpoint");
  });

  test("does not present Archil as the portable checkpoint baseline", async () => {
    const result = await dispatch(request({ driver: "archil", operation: "probe" }));
    expect(result.capabilities).toEqual(["sharedMount", "remoteExec"]);
    expect(result.capabilities).not.toContain("checkpoint");
    await expect(dispatch(request({
      driver: "archil",
      operation: "checkpoint",
      workspacePath: "/workspace",
      generation: 1,
    }))).rejects.toThrow("optional shared-mount/remote-exec capability");
  });
});
