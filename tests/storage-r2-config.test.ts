import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { describe, expect, it } from "vitest";
import { s3Client, s3PublicClient } from "../src/config/storage.js";

describe("Cloudflare R2 & MinIO S3 client compatibility", () => {
  it("configures s3Client and s3PublicClient with WHEN_REQUIRED checksum policy", async () => {
    expect(await s3Client.config.requestChecksumCalculation()).toBe("WHEN_REQUIRED");
    expect(await s3Client.config.responseChecksumValidation()).toBe("WHEN_REQUIRED");
    expect(await s3PublicClient.config.requestChecksumCalculation()).toBe("WHEN_REQUIRED");
    expect(await s3PublicClient.config.responseChecksumValidation()).toBe("WHEN_REQUIRED");
  });

  it("generates R2-compatible presigned PUT URL without x-amz-checksum-crc32 query params", async () => {
    const r2Client = new S3Client({
      endpoint: "https://exampleaccountid.r2.cloudflarestorage.com",
      region: "auto",
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      credentials: {
        accessKeyId: "test-r2-access-key",
        secretAccessKey: "test-r2-secret-key",
      },
    });

    const url = await getSignedUrl(
      r2Client,
      new PutObjectCommand({
        Bucket: "duoquiz-media",
        Key: "users/00000000-0000-0000-0000-000000000001/documents/00000000-0000-0000-0000-000000000002/source.pdf",
        ContentType: "application/pdf",
        ContentLength: 1024,
      }),
      { expiresIn: 300 },
    );

    const parsed = new URL(url);
    expect(parsed.hostname).toBe("exampleaccountid.r2.cloudflarestorage.com");
    expect(parsed.searchParams.has("x-amz-checksum-crc32")).toBe(false);
    expect(parsed.searchParams.has("x-amz-sdk-checksum-algorithm")).toBe(false);
    expect(parsed.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(parsed.searchParams.get("X-Amz-Credential")).toContain("/auto/s3/aws4_request");
  });
});

