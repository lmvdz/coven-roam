# Coven Roam

Portable, harness-, storage-, network-, and executor-neutral workspace
checkpoints for OpenCoven.

`coven-roam` implements the `coven.workspace-driver.v1` JSON protocol. It can
move immutable checkpoints through a local filesystem for tests or any
S3-compatible service using short-lived presigned URLs. That service may be
private MinIO over Tailscale, AWS S3, R2, Backblaze B2, Wasabi, or another
compatible implementation. Tailscale is a possible network path, not part of
the storage protocol. Provider OAuth credentials are never part of a checkpoint.

```sh
printf '%s\n' '{"protocolVersion":"coven.workspace-driver.v1","requestId":"demo","driver":"filesystem","operation":"probe"}' \
  | npx coven-roam
```

The S3 signing operation reads `COVEN_ROAM_S3_ENDPOINT`,
`COVEN_ROAM_S3_BUCKET`, `COVEN_ROAM_S3_ACCESS_KEY_ID`,
`COVEN_ROAM_S3_SECRET_ACCESS_KEY`, and optionally `COVEN_ROAM_S3_REGION`.
Checkpoint and restore workers receive only the returned scoped URL.

## Driver contract

Every portable executor path is based on two capabilities: `checkpoint` and
`restore`. A source computer needs only an ordinary local filesystem and HTTPS
access to a scoped object URL; it does not need a shared filesystem client.

- `filesystem` copies immutable archives through a caller-selected local path.
- `s3-checkpoint` transfers hash-verified archives through presigned S3 URLs.
- `archil` exposes only optional shared POSIX mount and remote execution
  capabilities. It does not masquerade a shared directory reference as an
  immutable checkpoint.

`tailscale-s3` is accepted as a legacy request alias and normalized to
`s3-checkpoint`. New integrations should use the canonical name.

The workspace archive contains only the selected workspace root. Coven hub
state, executor leases, OAuth tokens, API keys, SSH keys, harness credential
stores, and user home directories are not part of the archive. The hub should
store the authoritative session generation and checkpoint reference separately.

## Archil is optional

Archil's native mount is useful when a compatible executor needs a live shared
POSIX filesystem. It is not required for session roaming. A Mac that cannot run
the Archil mount client can still create an `s3-checkpoint`, and a Linux or
serverless executor can restore and continue it. Archil `remoteExec` is likewise
an optional execution capability for data already present on an Archil disk.
