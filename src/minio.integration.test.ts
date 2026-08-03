import { CreateBucketCommand, DeleteBucketCommand, DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { dispatch } from "./drivers.js";
import { PROTOCOL_VERSION, type DriverRequest } from "./protocol.js";

const live = process.env.COVEN_ROAM_MINIO_TEST === "1";

function request(values: Partial<DriverRequest>): DriverRequest {
  return { protocolVersion: PROTOCOL_VERSION, requestId: crypto.randomUUID(), driver: "s3-checkpoint", operation: "probe", ...values };
}

test.runIf(live)("moves a checkpoint through a live S3-compatible MinIO server", async () => {
  const endpoint = process.env.COVEN_ROAM_S3_ENDPOINT!;
  const bucket = process.env.COVEN_ROAM_S3_BUCKET!;
  const client = new S3Client({
    endpoint,
    region: process.env.COVEN_ROAM_S3_REGION,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.COVEN_ROAM_S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.COVEN_ROAM_S3_SECRET_ACCESS_KEY!,
    },
  });
  await client.send(new CreateBucketCommand({ Bucket: bucket }));
  let objectKey = "";
  try {
    const root = await mkdtemp(path.join(tmpdir(), "coven-roam-minio-"));
    const source = path.join(root, "source");
    const restored = path.join(root, "restored");
    await mkdir(source);
    await writeFile(path.join(source, "handoff.txt"), "executor A checkpoint");
    const signed = await dispatch(request({ operation: "presign", sessionId: "session-live", generation: 1 }));
    objectKey = String(signed.locator?.objectKey);
    const saved = await dispatch(request({ operation: "checkpoint", workspacePath: source, generation: 1, locator: signed.locator }));
    await dispatch(request({ operation: "restore", destinationPath: restored, checkpoint: saved.checkpoint }));
    expect(await readFile(path.join(restored, "handoff.txt"), "utf8")).toBe("executor A checkpoint");
  } finally {
    if (objectKey) await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
    await client.send(new DeleteBucketCommand({ Bucket: bucket }));
    client.destroy();
  }
});
