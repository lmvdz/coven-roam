import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createWorkspaceArchive, restoreWorkspaceArchive } from "./archive.js";
import type { CheckpointRef, DriverRequest, DriverResponse } from "./protocol.js";
import { PROTOCOL_VERSION } from "./protocol.js";

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${field} is required`);
  return value;
}

function response(request: DriverRequest, values: Omit<DriverResponse, "protocolVersion" | "requestId" | "ok"> = {}): DriverResponse {
  return { protocolVersion: PROTOCOL_VERSION, requestId: request.requestId, ok: true, ...values };
}

async function upload(url: string, bytes: Buffer): Promise<void> {
  const result = await fetch(url, { method: "PUT", body: new Blob([Uint8Array.from(bytes)]) });
  if (!result.ok) throw new Error(`checkpoint upload failed with HTTP ${result.status}`);
}

async function download(url: string): Promise<Buffer> {
  const result = await fetch(url);
  if (!result.ok) throw new Error(`checkpoint download failed with HTTP ${result.status}`);
  return Buffer.from(await result.arrayBuffer());
}

async function checkpoint(request: DriverRequest): Promise<DriverResponse> {
  const workspacePath = requiredString(request.workspacePath, "workspacePath");
  const generation = request.generation;
  if (!Number.isSafeInteger(generation) || generation! < 1) throw new Error("generation must be a positive integer");
  if (request.driver === "archil") throw new Error("archil is an optional shared-mount/remote-exec capability; use filesystem or s3-checkpoint for portable checkpoints");
  const archive = await createWorkspaceArchive(workspacePath);
  try {
    let locator: Record<string, unknown>;
    if (request.driver === "filesystem") {
      const archivePath = requiredString(request.locator?.archivePath, "locator.archivePath");
      await copyFile(archive.path, archivePath);
      locator = { archivePath };
    } else {
      const putUrl = requiredString(request.locator?.putUrl, "locator.putUrl");
      await upload(putUrl, archive.bytes);
      locator = { objectKey: request.locator?.objectKey, getUrl: request.locator?.getUrl };
    }
    const checkpoint: CheckpointRef = {
      driver: request.driver === "tailscale-s3" ? "s3-checkpoint" : request.driver,
      generation: generation!,
      sha256: archive.sha256,
      sizeBytes: archive.bytes.byteLength,
      createdAt: new Date().toISOString(),
      locator,
    };
    return response(request, { checkpoint });
  } finally {
    await rm(path.dirname(archive.path), { recursive: true, force: true });
  }
}

async function restore(request: DriverRequest): Promise<DriverResponse> {
  const destinationPath = requiredString(request.destinationPath, "destinationPath");
  if (!request.checkpoint) throw new Error("checkpoint is required");
  if (request.driver === "archil") throw new Error("archil does not restore portable checkpoints; use filesystem or s3-checkpoint");
  const scratch = await mkdtemp(path.join(tmpdir(), "coven-roam-download-"));
  const archivePath = path.join(scratch, "workspace.tar.gz");
  try {
    if (request.driver === "filesystem") {
      await copyFile(requiredString(request.checkpoint.locator.archivePath, "checkpoint.locator.archivePath"), archivePath);
    } else {
      const bytes = await download(requiredString(request.checkpoint.locator.getUrl, "checkpoint.locator.getUrl"));
      await writeFile(archivePath, bytes, { mode: 0o600 });
    }
    await restoreWorkspaceArchive(archivePath, destinationPath, request.checkpoint.sha256);
    return response(request);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

function s3Client(): { client: S3Client; bucket: string } {
  const endpoint = requiredString(process.env.COVEN_ROAM_S3_ENDPOINT, "COVEN_ROAM_S3_ENDPOINT");
  const bucket = requiredString(process.env.COVEN_ROAM_S3_BUCKET, "COVEN_ROAM_S3_BUCKET");
  const accessKeyId = requiredString(process.env.COVEN_ROAM_S3_ACCESS_KEY_ID, "COVEN_ROAM_S3_ACCESS_KEY_ID");
  const secretAccessKey = requiredString(process.env.COVEN_ROAM_S3_SECRET_ACCESS_KEY, "COVEN_ROAM_S3_SECRET_ACCESS_KEY");
  return { bucket, client: new S3Client({ endpoint, region: process.env.COVEN_ROAM_S3_REGION ?? "us-east-1", forcePathStyle: true, credentials: { accessKeyId, secretAccessKey } }) };
}

async function presign(request: DriverRequest): Promise<DriverResponse> {
  if (request.driver !== "s3-checkpoint" && request.driver !== "tailscale-s3") throw new Error("presign is only supported by s3-checkpoint");
  const sessionId = requiredString(request.sessionId, "sessionId");
  const generation = request.generation;
  if (!Number.isSafeInteger(generation) || generation! < 1) throw new Error("generation must be a positive integer");
  const objectKey = `coven-roam/sessions/${encodeURIComponent(sessionId)}/generations/${generation}/workspace.tar.gz`;
  const { client, bucket } = s3Client();
  const expiresIn = 300;
  const [putUrl, getUrl] = await Promise.all([
    getSignedUrl(client, new PutObjectCommand({ Bucket: bucket, Key: objectKey }), { expiresIn }),
    getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: objectKey }), { expiresIn }),
  ]);
  return response(request, { locator: { objectKey, putUrl, getUrl, expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString() } });
}

async function archilDelegation(request: DriverRequest, operation: "checkout" | "checkin"): Promise<DriverResponse> {
  const workspacePath = requiredString(request.workspacePath, "workspacePath");
  await new Promise<void>((resolve, reject) => {
    const child = spawn("archil", [operation, workspacePath], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`archil ${operation} failed: ${stderr.trim() || `exit ${code}`}`)));
  });
  return response(request);
}

async function archilExec(request: DriverRequest): Promise<DriverResponse> {
  const diskId = requiredString(request.locator?.diskId, "locator.diskId");
  const command = requiredString(request.command, "command");
  if (request.timeoutSeconds && request.timeoutSeconds > 300) throw new Error("Archil exec timeout cannot exceed 300 seconds");
  const archil = await import("disk");
  archil.configure({ apiKey: process.env.ARCHIL_API_KEY, region: process.env.ARCHIL_REGION });
  const disk = await archil.getDisk(diskId);
  const result = await disk.exec(command);
  return response(request, { exec: { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr, timing: result.timing } });
}

export async function dispatch(request: DriverRequest): Promise<DriverResponse> {
  if (request.operation === "probe") return response(request, { capabilities: request.driver === "s3-checkpoint" || request.driver === "tailscale-s3" ? ["checkpoint", "restore", "presignedTransfer"] : request.driver === "archil" ? ["sharedMount", "remoteExec"] : ["checkpoint", "restore"] });
  if (request.operation === "prepare") return response(request);
  if (request.driver === "archil" && request.operation === "release") return archilDelegation(request, "checkin");
  if (request.driver === "archil" && request.operation === "acquire") return archilDelegation(request, "checkout");
  if (["release", "acquire"].includes(request.operation)) return response(request);
  if (request.operation === "checkpoint") return checkpoint(request);
  if (request.operation === "restore") return restore(request);
  if (request.operation === "presign") return presign(request);
  if (request.operation === "exec" && request.driver === "archil") return archilExec(request);
  throw new Error("unsupported operation");
}
