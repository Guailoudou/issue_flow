import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { parseId, visibleNotifications } from "../utils";

export async function notificationRoutes(app: FastifyInstance, prisma: PrismaClient) {
  app.get("/notifications", { preHandler: app.authenticate }, async (request) => {
    const query = request.query as { page?: string; pageSize?: string; unread?: string; project?: string };
    const page = Math.max(1, Number(query.page) || 1); const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const scope = { ...visibleNotifications(request.currentUser.id), ...(query.project ? { issue: { project: { slug: query.project } } } : {}) };
    const where = { ...scope, ...(query.unread === "true" ? { readAt: null } : {}) };
    const [items, total, unread] = await Promise.all([
      prisma.notification.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize, include: { issue: { select: { id: true, title: true, state: true, number: true, project: { select: { slug: true } } } } } }),
      prisma.notification.count({ where }), prisma.notification.count({ where: { ...scope, readAt: null } }),
    ]);
    return { items, unread, pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } };
  });
  app.patch("/notifications/:id/read", { preHandler: app.authenticate }, async (request) => {
    const id = parseId((request.params as { id: string }).id);
    const notification = await prisma.notification.findFirst({ where: { id, ...visibleNotifications(request.currentUser.id) }, select: { issueId: true } });
    const readAt = new Date();
    const result = await prisma.notification.updateMany({ where: { id, ...visibleNotifications(request.currentUser.id) }, data: { readAt } });
    if (!result.count) return { ok: false };
    app.realtime.publish([request.currentUser.id], { type: "notification.read", issueId: notification?.issueId ?? null, notificationIds: [id], readAt: readAt.toISOString() });
    return { ok: true };
  });
  app.patch("/notifications/issues/:issueId/read", { preHandler: app.authenticate }, async (request) => {
    const issueId = parseId((request.params as { issueId: string }).issueId);
    const userId = request.currentUser.id;
    const readAt = new Date();
    const where = { issueId, ...visibleNotifications(userId), readAt: null };
    const ids = await prisma.$transaction(async (tx) => {
      const rows = await tx.notification.findMany({ where, select: { id: true } });
      if (rows.length) await tx.notification.updateMany({ where, data: { readAt } });
      return rows.map(({ id }) => id);
    });
    if (ids.length) app.realtime.publish([userId], { type: "notification.read", issueId, notificationIds: ids, readAt: readAt.toISOString() });
    return { ok: true, count: ids.length };
  });
  app.post("/notifications/read-all", { preHandler: app.authenticate }, async (request) => {
    const project = (request.query as { project?: string }).project;
    const readAt = new Date();
    const userId = request.currentUser.id;
    const scope = { ...visibleNotifications(userId), readAt: null, ...(project ? { issue: { project: { slug: project } } } : {}) };
    const result = await prisma.$transaction(async (tx) => {
      const items = project ? await tx.notification.findMany({ where: scope, select: { id: true, issueId: true } }) : [];
      const { count } = await tx.notification.updateMany({ where: scope, data: { readAt } });
      return { count, items };
    });
    if (project) {
      for (const item of result.items) app.realtime.publish([userId], { type: "notification.read", issueId: item.issueId, notificationIds: [item.id], readAt: readAt.toISOString() });
    } else if (result.count) {
      app.realtime.publish([userId], { type: "notification.read", issueId: null, notificationIds: [], readAt: readAt.toISOString() });
    }
    return { ok: true, count: result.count };
  });

  app.patch("/issues/:id/notifications/read", { preHandler: app.authenticate }, async (request) => {
    const issueId = parseId((request.params as { id: string }).id);
    const notifications = await prisma.notification.findMany({ where: { issueId, ...visibleNotifications(request.currentUser.id), readAt: null }, select: { id: true } });
    const readAt = new Date();
    if (notifications.length) {
      await prisma.notification.updateMany({ where: { id: { in: notifications.map(({ id }) => id) }, userId: request.currentUser.id }, data: { readAt } });
      app.realtime.publish([request.currentUser.id], { type: "notification.read", issueId, notificationIds: notifications.map(({ id }) => id), readAt: readAt.toISOString() });
    }
    return { ok: true, count: notifications.length, readAt };
  });
}
