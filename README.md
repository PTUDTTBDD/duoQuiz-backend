# duoQuiz-backend

Backend API & BullMQ Worker cho **DuoQuiz** (Node.js + ExpressJS + TypeScript + Prisma + PostgreSQL).

## Quy ước Port PostgreSQL

- **Chạy từ máy local (Prisma migrate, dev server trên host):** `localhost:5434`
- **Chạy trong Docker network (`duoquiz-net`):** `postgres:5432`

## Lệnh phát triển nhanh

```bash
cp .env.example .env
pnpm install
pnpm prisma:generate
pnpm prisma:migrate:dev
pnpm dev
```

Chạy kiểm tra chất lượng mã nguồn:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm openapi:export
```
