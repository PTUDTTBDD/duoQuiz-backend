import { S3Client } from "@aws-sdk/client-s3";
import { env } from "./env.js";

// Tương thích cả Cloudflare R2 (region=auto) và MinIO (region=us-east-1).
// Đặt requestChecksumCalculation="WHEN_REQUIRED" để ngăn AWS SDK v3 tự chèn header/query
// x-amz-checksum-crc32 vào Presigned PUT URL (Cloudflare R2 từ chối các checksum không khớp từ mobile).
const sharedS3Config = {
  region: env.S3_REGION,
  forcePathStyle: env.S3_FORCE_PATH_STYLE,
  requestChecksumCalculation: "WHEN_REQUIRED" as const,
  responseChecksumValidation: "WHEN_REQUIRED" as const,
  credentials: {
    accessKeyId: env.S3_ACCESS_KEY,
    secretAccessKey: env.S3_SECRET_KEY,
  },
};

export const s3Client = new S3Client({
  endpoint: env.S3_ENDPOINT,
  ...sharedS3Config,
});

export const s3PublicClient = new S3Client({
  endpoint: env.S3_PUBLIC_ENDPOINT,
  ...sharedS3Config,
});

