import { describe, expect, it } from "vitest";
import { authorization, bucketConfig, EMPTY_HASH } from "./s3";

describe("bucket config", () => {
  it("is off until every credential is set", () => {
    expect(bucketConfig({})).toBeNull();
    expect(bucketConfig({ BUCKET: "b", ENDPOINT: "https://s3.example", ACCESS_KEY_ID: "k" })).toBeNull();
  });

  it("reads Railway's preset names, with defaults", () => {
    expect(bucketConfig({ BUCKET: "b", ENDPOINT: "https://s3.example/", ACCESS_KEY_ID: "k", SECRET_ACCESS_KEY: "s" })).toEqual({
      bucket: "b",
      endpoint: "https://s3.example",
      region: "auto",
      accessKeyId: "k",
      secretAccessKey: "s",
      style: "virtual",
    });
    expect(bucketConfig({ BUCKET: "b", ENDPOINT: "https://s3.example", ACCESS_KEY_ID: "k", SECRET_ACCESS_KEY: "s", REGION: "us-east-1", BUCKET_URL_STYLE: "path" })).toMatchObject({ region: "us-east-1", style: "path" });
  });

  it("reads the AWS SDK preset's names too, and a plain name wins", () => {
    const aws = { AWS_S3_BUCKET_NAME: "b", AWS_ENDPOINT_URL: "https://s3.example", AWS_ACCESS_KEY_ID: "k", AWS_SECRET_ACCESS_KEY: "s", AWS_DEFAULT_REGION: "auto" };
    expect(bucketConfig(aws)).toEqual({ bucket: "b", endpoint: "https://s3.example", region: "auto", accessKeyId: "k", secretAccessKey: "s", style: "virtual" });
    expect(bucketConfig({ ...aws, AWS_SECRET_ACCESS_KEY: undefined })).toBeNull();
    expect(bucketConfig({ ...aws, BUCKET: "plain" })).toMatchObject({ bucket: "plain" });
  });
});

describe("signature version 4", () => {
  it("matches AWS's published GET example", () => {
    // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html, "GET Object".
    const header = authorization({
      method: "GET",
      path: "/test.txt",
      headers: { host: "examplebucket.s3.amazonaws.com", range: "bytes=0-9", "x-amz-content-sha256": EMPTY_HASH, "x-amz-date": "20130524T000000Z" },
      payloadHash: EMPTY_HASH,
      region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      amzDate: "20130524T000000Z",
    });
    expect(header).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });

  it("matches AWS's published list example, query string included", () => {
    // Same page, "GET Bucket (List Objects)".
    const header = authorization({
      method: "GET",
      path: "/",
      query: { "max-keys": "2", prefix: "J" },
      headers: { host: "examplebucket.s3.amazonaws.com", "x-amz-content-sha256": EMPTY_HASH, "x-amz-date": "20130524T000000Z" },
      payloadHash: EMPTY_HASH,
      region: "us-east-1",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      amzDate: "20130524T000000Z",
    });
    expect(header).toContain("Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7");
  });
});
