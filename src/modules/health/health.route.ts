import { HeadBucketCommand } from "@aws-sdk/client-s3";
import { Router } from "express";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { redis } from "../../config/redis.js";
import { s3Client } from "../../config/storage.js";

export const healthRouter = Router();

type CheckStatus = "ok" | "degraded" | "down";

async function checkWithTimeout(fn: () => Promise<void>): Promise<CheckStatus> {
  try {
    await Promise.race([
      fn(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 2500)),
    ]);
    return "ok";
  } catch {
    return "down";
  }
}

healthRouter.get("/", async (_req, res) => {
  const [postgres, redisStatus, storage, docling] = await Promise.all([
    checkWithTimeout(async () => {
      await prisma.$queryRaw`SELECT 1`;
    }),
    checkWithTimeout(async () => {
      if (redis.status === "wait") {
        await redis.connect();
      }
      await redis.ping();
    }),
    checkWithTimeout(async () => {
      await s3Client.send(new HeadBucketCommand({ Bucket: env.S3_BUCKET }));
    }),
    checkWithTimeout(async () => {
      const response = await fetch(`${env.DOCLING_SERVICE_URL}/health`);
      if (!response.ok) {
        throw new Error(`docling status ${response.status}`);
      }
    }),
  ]);

  const dependencies = { postgres, redis: redisStatus, storage, docling };
  const allOk = Object.values(dependencies).every((status) => status === "ok");

  res.status(allOk ? 200 : 503).json({
    status: allOk ? "ok" : "degraded",
    service: "duoquiz-backend",
    timestamp: new Date().toISOString(),
    dependencies,
    limits: {
      maxPdfPages: env.MAX_PDF_PAGES,
      maxPdfSizeBytes: 25 * 1024 * 1024,
    },
  });
});

