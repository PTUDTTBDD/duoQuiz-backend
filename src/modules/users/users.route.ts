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
  const userId = req.userId!;
  // R7: Record dedicated reminderOptedOutAt timestamp ONLY on reminderEnabled transitions,
  // unaffected by fullName, reminderTime, or password updates.
  const updated = await prisma.$transaction(async (tx) => {
    const current = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true, reminderEnabled: true, reminderOptedOutAt: true },
    });
    if (!current) throw new AppError(404, "USER_NOT_FOUND", "Không tìm thấy tài khoản.");

    let reminderOptedOutAtUpdate: Date | null | undefined;
    if (req.body.reminderEnabled === false && current.reminderEnabled) {
      reminderOptedOutAtUpdate = new Date();
    } else if (req.body.reminderEnabled === true) {
      reminderOptedOutAtUpdate = null;
    }

    return tx.user.update({
      where: { id: userId },
      data: {
        ...req.body,
        ...(reminderOptedOutAtUpdate !== undefined ? { reminderOptedOutAt: reminderOptedOutAtUpdate } : {}),
      },
    });
  });

  res.json({ user: publicUser(updated) });
}));
