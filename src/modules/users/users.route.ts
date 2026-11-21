import { Router } from "express";
import { prisma } from "../../config/prisma.js";
import { authMiddleware } from "../../middlewares/auth.middleware.js";
import { validateBody } from "../../middlewares/validate.middleware.js";
import { publicUser } from "../auth/auth.service.js";
import { asyncHandler } from "../../utils/async-handler.js";
import { AppError } from "../../utils/errors.js";
import { updateMeSchema } from "./users.schemas.js";

export const usersRouter = Router();
usersRouter.use(authMiddleware);

usersRouter.get("/me", asyncHandler(async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.userId! } });
  if (!user) throw new AppError(404, "USER_NOT_FOUND", "Không tìm thấy tài khoản.");
  res.json({ user: publicUser(user) });
}));

usersRouter.patch("/me", validateBody(updateMeSchema), asyncHandler(async (req, res) => {
  const result = await prisma.user.updateMany({
    where: { id: req.userId! },
    data: req.body,
  });
  if (result.count !== 1) throw new AppError(404, "USER_NOT_FOUND", "Không tìm thấy tài khoản.");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId! } });
  res.json({ user: publicUser(user) });
}));
