import "dotenv/config";
import { z } from "zod";

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    PORT: z.coerce.number().int().positive().default(4000),
    DATABASE_URL: z
      .string()
      .min(1)
      .default(
        "postgresql://duoquiz:duoquiz_secret@localhost:5434/duoquiz?schema=public",
      ),
    REDIS_URL: z.string().min(1).default("redis://localhost:6379"),
    JWT_ACCESS_SECRET: z
      .string()
      .min(16)
      .default("change_me_access_secret_min_32_chars_dev"),
    JWT_REFRESH_SECRET: z
      .string()
      .min(16)
      .default("change_me_refresh_secret_min_32_chars_dev"),
    JWT_ACCESS_EXPIRES_IN: z.string().default("15m"),
    JWT_REFRESH_EXPIRES_IN: z.string().default("30d"),
    GOOGLE_CLIENT_ID: z.string().optional().default(""),
    SMTP_HOST: z.string().optional().default(""),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_USER: z.string().optional().default(""),
    SMTP_PASS: z.string().optional().default(""),
    EMAIL_FROM: z.string().default("noreply@duoquiz.app"),
    S3_ENDPOINT: z.string().default("http://localhost:9000"),
    S3_PUBLIC_ENDPOINT: z.string().default("http://10.0.2.2:9000"),
    S3_REGION: z.string().min(1).default("auto"),
    S3_FORCE_PATH_STYLE: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
    S3_BUCKET: z.string().default("duoquiz-media"),
    S3_ACCESS_KEY: z.string().default("minioadmin"),
    S3_SECRET_KEY: z.string().default("minioadmin"),
    DOCLING_SERVICE_URL: z.string().default("http://localhost:8001"),
    MAX_PDF_PAGES: z.coerce.number().int().min(1).default(250),
    GEMINI_API_KEY: z.string().optional().default(""),
    OPENROUTER_API_KEY: z.string().optional().default(""),
    OPENROUTER_QUIZ_MODEL: z.string().default("meta/muse-ember-1.1:free"),
    OPENROUTER_QUIZ_FALLBACK_MODEL: z.string().default("openrouter/free"),
    OPENAI_API_KEY: z.string().optional().default(""),
    LLM_PROVIDER: z
      .enum(["gemini", "openrouter", "openai", "fake"])
      .default("gemini"),
    LLM_MODEL: z.string().default("gemini-3.5-flash-lite"),
    LLM_FALLBACK_MODEL: z.string().default("gemini-3.5-flash"),
    LLM_PROMPT_VERSION: z.string().default("quiz-v1"),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV !== "production") return;
    for (const key of ["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET"] as const) {
      if (value[key].length < 32 || value[key].startsWith("change_me_")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: "Cần secret ngẫu nhiên tối thiểu 32 ký tự ở production.",
        });
      }
    }
    if (value.JWT_ACCESS_SECRET === value.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["JWT_REFRESH_SECRET"],
        message: "Refresh secret phải khác Access secret.",
      });
    }
  });

export const env = envSchema.parse(process.env);
