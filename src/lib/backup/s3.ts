import { createHash, createHmac } from "node:crypto";
import fs from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Just enough of the S3 API for the nightly backup: put a file, get one, list and delete keys.
 * AWS Signature Version 4 by hand, so no SDK comes in for four calls. Railway's storage buckets
 * (and any S3-compatible store) take it. The bucket's Credentials tab supplies the variables.
 */
export interface BucketConfig {
  bucket: string;
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Railway's Credentials tab says which: "virtual" (bucket.host) or "path" (host/bucket). */
  style: "virtual" | "path";
}

/**
 * From the variables Railway's bucket presets name. Null while any is missing. Railway offers the
 * plain names (BUCKET, ENDPOINT, …) and the AWS SDK names (AWS_S3_BUCKET_NAME, AWS_ENDPOINT_URL, …);
 * either preset works, and a plain name wins when both are set.
 */
export function bucketConfig(env: Record<string, string | undefined> = process.env): BucketConfig | null {
  const bucket = env.BUCKET || env.AWS_S3_BUCKET_NAME;
  const endpoint = env.ENDPOINT || env.AWS_ENDPOINT_URL;
  const accessKeyId = env.ACCESS_KEY_ID || env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = env.SECRET_ACCESS_KEY || env.AWS_SECRET_ACCESS_KEY;
  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) return null;
  return {
    bucket,
    endpoint: endpoint.replace(/\/+$/, ""),
    region: env.REGION || env.AWS_DEFAULT_REGION || env.AWS_REGION || "auto",
    accessKeyId,
    secretAccessKey,
    style: env.BUCKET_URL_STYLE === "path" ? "path" : "virtual",
  };
}

const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const hmac = (key: Buffer | string, s: string) => createHmac("sha256", key).update(s).digest();
/** RFC 3986, as SigV4 wants it: encodeURIComponent leaves !'()* alone. */
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export const UNSIGNED = "UNSIGNED-PAYLOAD";
export const EMPTY_HASH = sha256("");

/**
 * The Authorization header for one request. `headers` must already hold host,
 * x-amz-content-sha256 and x-amz-date; every header passed is signed.
 */
export function authorization(input: {
  method: string;
  path: string;
  query?: Record<string, string>;
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  amzDate: string;
}): string {
  const date = input.amzDate.slice(0, 8);
  const scope = `${date}/${input.region}/s3/aws4_request`;
  const names = Object.keys(input.headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(input.headers).map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, " ")]));
  const query = Object.entries(input.query ?? {})
    .map(([k, v]) => [rfc3986(k), rfc3986(v)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const canonical = [input.method, input.path.split("/").map(rfc3986).join("/"), query, names.map((n) => `${n}:${lower[n]}\n`).join(""), names.join(";"), input.payloadHash].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", input.amzDate, scope, sha256(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, date), input.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`;
}

function target(cfg: BucketConfig, key: string): { url: URL; path: string } {
  const base = new URL(cfg.endpoint);
  const path = cfg.style === "path" ? `/${cfg.bucket}/${key}` : `/${key}`;
  if (cfg.style === "virtual") base.host = `${cfg.bucket}.${base.host}`;
  base.pathname = path;
  return { url: base, path };
}

async function send(cfg: BucketConfig, method: string, key: string, opts: { query?: Record<string, string>; body?: BodyInit; length?: number; payloadHash?: string } = {}): Promise<Response> {
  const { url, path } = target(cfg, key);
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
  const amzDate = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const payloadHash = opts.payloadHash ?? EMPTY_HASH;
  const headers: Record<string, string> = { host: url.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  if (opts.length !== undefined) headers["content-length"] = String(opts.length);
  headers.authorization = authorization({ method, path, query: opts.query, headers: { ...headers }, payloadHash, region: cfg.region, accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, amzDate });
  delete headers.host;
  const init: RequestInit & { duplex?: "half" } = { method, headers, body: opts.body };
  if (opts.body instanceof ReadableStream) init.duplex = "half";
  return fetch(url, init);
}

async function refuse(what: string, res: Response): Promise<never> {
  const body = (await res.text().catch(() => "")).match(/<Code>([^<]+)<\/Code>/)?.[1];
  throw new Error(`The backup bucket refused ${what} (${res.status}${body ? ` ${body}` : ""}).`);
}

/** Streams a file up, so a large backup is never held in memory. */
export async function putFile(cfg: BucketConfig, key: string, file: string): Promise<number> {
  const size = fs.statSync(file).size;
  const body = Readable.toWeb(fs.createReadStream(file)) as ReadableStream;
  const res = await send(cfg, "PUT", key, { body, length: size, payloadHash: UNSIGNED });
  if (!res.ok) await refuse(`the upload of ${key}`, res);
  return size;
}

/** Streams an object down to a file. */
export async function getFile(cfg: BucketConfig, key: string, file: string): Promise<number> {
  const res = await send(cfg, "GET", key);
  if (!res.ok || !res.body) await refuse(`the download of ${key}`, res);
  await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), fs.createWriteStream(file));
  return fs.statSync(file).size;
}

export interface BucketObject {
  key: string;
  size: number;
}

/** Every object under a prefix, following continuation tokens. */
export async function list(cfg: BucketConfig, prefix: string): Promise<BucketObject[]> {
  const out: BucketObject[] = [];
  let token: string | undefined;
  do {
    const query: Record<string, string> = { "list-type": "2", prefix };
    if (token) query["continuation-token"] = token;
    const res = await send(cfg, "GET", "", { query });
    if (!res.ok) await refuse("the list of backups", res);
    const xml = await res.text();
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = m[1].match(/<Key>([^<]*)<\/Key>/)?.[1];
      const size = Number(m[1].match(/<Size>(\d+)<\/Size>/)?.[1] ?? 0);
      if (key) out.push({ key: key.replace(/&amp;/g, "&"), size });
    }
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1] : undefined;
  } while (token);
  return out;
}

export async function remove(cfg: BucketConfig, key: string): Promise<void> {
  const res = await send(cfg, "DELETE", key);
  if (!res.ok && res.status !== 404) await refuse(`deleting ${key}`, res);
}
