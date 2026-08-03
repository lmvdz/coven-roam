export const PROTOCOL_VERSION = "coven.workspace-driver.v1" as const;

export type DriverName = "filesystem" | "s3-checkpoint" | "archil";
export type DriverRequestName = DriverName | "tailscale-s3";
export type DriverCapability = "checkpoint" | "restore" | "presignedTransfer" | "sharedMount" | "remoteExec";
export type Operation = "probe" | "prepare" | "checkpoint" | "restore" | "release" | "acquire" | "presign" | "exec";

export type DriverRequest = {
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
  driver: DriverRequestName;
  operation: Operation;
  sessionId?: string;
  generation?: number;
  workspacePath?: string;
  destinationPath?: string;
  locator?: Record<string, unknown>;
  checkpoint?: CheckpointRef;
  command?: string;
  timeoutSeconds?: number;
};

export type CheckpointRef = {
  driver: DriverName;
  generation: number;
  sha256: string;
  sizeBytes: number;
  createdAt: string;
  locator: Record<string, unknown>;
};

export type DriverResponse = {
  protocolVersion: typeof PROTOCOL_VERSION;
  requestId: string;
  ok: boolean;
  capabilities?: DriverCapability[];
  checkpoint?: CheckpointRef;
  locator?: Record<string, unknown>;
  exec?: { exitCode: number; stdout: string; stderr: string; timing?: unknown };
  error?: { code: string; message: string };
};

export function validateRequest(value: unknown): DriverRequest {
  if (!value || typeof value !== "object") throw new Error("request must be an object");
  const request = value as Partial<DriverRequest>;
  if (request.protocolVersion !== PROTOCOL_VERSION) throw new Error("unsupported protocolVersion");
  if (typeof request.requestId !== "string" || !request.requestId.trim()) throw new Error("requestId is required");
  if (request.driver !== "filesystem" && request.driver !== "s3-checkpoint" && request.driver !== "tailscale-s3" && request.driver !== "archil") throw new Error("unsupported driver");
  const operations: Operation[] = ["probe", "prepare", "checkpoint", "restore", "release", "acquire", "presign", "exec"];
  if (!operations.includes(request.operation as Operation)) throw new Error("unsupported operation");
  return request.driver === "tailscale-s3"
    ? { ...request, driver: "s3-checkpoint" } as DriverRequest
    : request as DriverRequest;
}
