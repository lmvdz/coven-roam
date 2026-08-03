#!/usr/bin/env node
import { dispatch } from "./drivers.js";
import { PROTOCOL_VERSION, validateRequest, type DriverResponse } from "./protocol.js";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

let requestId = "unknown";
try {
  const raw = await readStdin();
  const parsed: unknown = JSON.parse(raw);
  if (parsed && typeof parsed === "object" && typeof (parsed as { requestId?: unknown }).requestId === "string") requestId = (parsed as { requestId: string }).requestId;
  const request = validateRequest(parsed);
  const result = await dispatch(request);
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  const result: DriverResponse = {
    protocolVersion: PROTOCOL_VERSION,
    requestId,
    ok: false,
    error: { code: "driver_error", message: error instanceof Error ? error.message : "unknown driver error" },
  };
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = 1;
}
