/**
 * Server-only AWS S3 access via the official AWS SDK v3.
 * Reads/writes go through the SDK directly; pre-signed URLs use
 * @aws-sdk/s3-request-presigner.
 *
 * Required environment variables:
 *   AWS_ACCESS_KEY_ID     – IAM access key
 *   AWS_SECRET_ACCESS_KEY – IAM secret key
 *   AWS_REGION            – e.g. "us-east-1"
 *   AWS_S3_BUCKET         – bucket name
 *
 * Security:
 *   - This file is server-only (*.server.ts convention).
 *   - Credentials are read from process.env and NEVER sent to the client.
 *   - No credentials are hardcoded or logged.
 */

import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  HeadBucketCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

/* ── helpers ───────────────────────────────────────────────── */

function env(key: string): string {
  return process.env[key] ?? "";
}

function bucket(): string {
  return env("AWS_S3_BUCKET");
}

let _client: S3Client | null = null;

function client(): S3Client {
  if (!_client) {
    _client = new S3Client({
      region: env("AWS_REGION") || "us-east-1",
      credentials: {
        accessKeyId: env("AWS_ACCESS_KEY_ID"),
        secretAccessKey: env("AWS_SECRET_ACCESS_KEY"),
      },
    });
  }
  return _client;
}

/* ── public API ────────────────────────────────────────────── */

/**
 * Returns true if all required AWS env vars are set.
 * When false, the application falls back to local file storage.
 */
export function s3Configured(): boolean {
  return !!(
    env("AWS_ACCESS_KEY_ID") &&
    env("AWS_SECRET_ACCESS_KEY") &&
    env("AWS_S3_BUCKET")
  );
}

/**
 * Test the S3 connection by issuing a HeadBucket request.
 * Returns an object with `ok` (boolean) and `message` (string).
 * Never throws — errors are captured and returned in the message.
 */
export async function testConnection(): Promise<{
  ok: boolean;
  message: string;
  bucket: string;
  region: string;
  storageMode: "s3" | "local";
}> {
  const b = bucket();
  const r = env("AWS_REGION") || "us-east-1";

  if (!s3Configured()) {
    return {
      ok: false,
      message:
        "S3 is not configured. Set AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, and AWS_S3_BUCKET in your .env file.",
      bucket: b || "(not set)",
      region: r,
      storageMode: "local",
    };
  }

  try {
    await client().send(new HeadBucketCommand({ Bucket: b }));
    return {
      ok: true,
      message: `Successfully connected to S3 bucket "${b}" in ${r}.`,
      bucket: b,
      region: r,
      storageMode: "s3",
    };
  } catch (err: any) {
    let message = `S3 connection failed: ${err.name || "Unknown error"}`;
    if (err.name === "NotFound" || err.$metadata?.httpStatusCode === 404) {
      message = `Bucket "${b}" does not exist. Create it first in the AWS Console.`;
    } else if (
      err.name === "Forbidden" ||
      err.$metadata?.httpStatusCode === 403
    ) {
      message = `Access denied to bucket "${b}". Check your IAM credentials and bucket policy.`;
    } else if (err.name === "CredentialsProviderError") {
      message =
        "Invalid AWS credentials. Verify AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.";
    }
    return {
      ok: false,
      message,
      bucket: b,
      region: r,
      storageMode: "local",
    };
  }
}

/**
 * Generate a pre-signed GET URL for downloading an object.
 */
export async function signDownload(objectKey: string) {
  const cmd = new GetObjectCommand({ Bucket: bucket(), Key: objectKey });
  const url = await getSignedUrl(client(), cmd, { expiresIn: 3600 });
  return { url, expires_in: 3600 };
}

/**
 * Generate a pre-signed PUT URL for uploading an object.
 */
export async function signUpload(objectKey: string) {
  const cmd = new PutObjectCommand({
    Bucket: bucket(),
    Key: objectKey,
    ContentType: "application/json",
  });
  const url = await getSignedUrl(client(), cmd, { expiresIn: 3600 });
  return { url, expires_in: 3600, method: "PUT" };
}

/**
 * Read and parse a JSON object directly from S3.
 */
export async function readJson<T>(objectKey: string): Promise<T | null> {
  try {
    const cmd = new GetObjectCommand({ Bucket: bucket(), Key: objectKey });
    const res = await client().send(cmd);
    const body = await res.Body?.transformToString("utf-8");
    if (!body) return null;
    return JSON.parse(body) as T;
  } catch (err: any) {
    // NoSuchKey or AccessDenied → return null gracefully
    if (
      err.name === "NoSuchKey" ||
      err.$metadata?.httpStatusCode === 404 ||
      err.$metadata?.httpStatusCode === 403
    ) {
      return null;
    }
    console.error(`S3 readJson failed for ${objectKey}:`, err.name);
    return null;
  }
}

/**
 * Write a JSON-serialisable value to S3.
 */
export async function writeJson(
  objectKey: string,
  value: unknown,
): Promise<boolean> {
  try {
    const cmd = new PutObjectCommand({
      Bucket: bucket(),
      Key: objectKey,
      Body: JSON.stringify(value),
      ContentType: "application/json",
    });
    await client().send(cmd);
    return true;
  } catch (err: any) {
    console.error(`S3 writeJson failed for ${objectKey}:`, err.name);
    return false;
  }
}

/**
 * Delete an object from S3.
 */
export async function deleteObject(objectKey: string): Promise<boolean> {
  try {
    const cmd = new DeleteObjectCommand({ Bucket: bucket(), Key: objectKey });
    await client().send(cmd);
    return true;
  } catch (err: any) {
    console.error(`S3 deleteObject failed for ${objectKey}:`, err.name);
    return false;
  }
}

/**
 * List object keys under a given prefix.
 */
export async function listObjects(
  prefix: string,
  maxKeys = 100,
): Promise<string[]> {
  try {
    const cmd = new ListObjectsV2Command({
      Bucket: bucket(),
      Prefix: prefix,
      MaxKeys: maxKeys,
    });
    const res = await client().send(cmd);
    return (res.Contents ?? []).map((obj) => obj.Key!).filter(Boolean);
  } catch (err: any) {
    console.error(`S3 listObjects failed for prefix "${prefix}":`, err.name);
    return [];
  }
}
