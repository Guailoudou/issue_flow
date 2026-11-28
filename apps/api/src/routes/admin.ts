import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { adminPlatformSettingSchema, commitActionSchema, createUserSchema, labelSchema, milestoneSchema, resetPasswordSchema, updateUserRolesSchema, updateUserSchema } from "@issueflow/shared";
import { adminProjectScope, visibleIssues } from "../projectAccess";
import { requirePasswordLogin } from "../auth";
import { ApiError } from "../errors";
import { parseId, publicUser } from "../utils";
import { encryptAiApiKey, type AiOptions } from "../ai/labeler";

const publicSettingSelect = { name: true, description: true, logoUrl: true, defaultPageSize: true, allowUserCreateIssue: true } as const;
const adminSettingView = ({ aiApiKeyEncrypted, ...setting }: Awaited<ReturnType<PrismaClient["platformSetting"]["findUniqueOrThrow"]>>) => ({ ...setting, hasAiApiKey: !!aiApiKeyEncrypted });

export async function adminRoutes(app: FastifyInstance, prisma: PrismaClient, aiOptions: AiOptions = {}, oidcOnly = false) {
  app.get("/settings", async () => prisma.platformSetting.findUniqueOrThrow({ where: { id: 1 }, select: publicSettingSelect }));
  app.get("/admin/settings", { preHandler: app.requireAdmin }, async () => adminSettingView(await prisma.platformSetting.findUniqueOrThrow({ where: { id: 1 } })));
  app.put("/admin/settings", { preHandler: app.requireAdmin }, async (request) => {
    const input = adminPlatformSettingSchema.parse(request.body);
    const current = await prisma.platformSetting.findUniqueOrThrow({ where: { id: 1 } });
    const { aiApiKey, clearAiApiKey, ...data } = input;
    const aiApiKeyEncrypted = clearAiApiKey ? null : aiApiKey ? encryptAiApiKey(aiApiKey, aiOptions) : current.aiApiKeyEncrypted;
    return adminSettingView(await prisma.platformSetting.update({ where: { id: 1 }, data: { ...data, aiApiKeyEncrypted } }));
  });

  app.get("/users", { preHandler: app.authenticate }, async () => {
    const users = await prisma.user.findMany({ orderBy: { username: "asc" }, include: { businessRoles: true } });
    return { items: users.map(publicUser) };
  });
  app.post("/admin/users", { preHandler: app.requireAdmin }, async (request, reply) => {
    requirePasswordLogin(oidcOnly);
    const input = createUserSchema.parse(request.body);
    const { password, ...profile } = input;
    const user = await prisma.user.create({ data: { ...profile, email: profile.email || null, passwordHash: await bcrypt.hash(password, 12), businessRoles: { create: { role: "DEVELOPMENT" } } }, include: { businessRoles: true } });
    reply.status(201);
    return { user: publicUser(user) };
  });
  app.patch("/admin/users/:id", { preHandler: app.requireAdmin }, async (request) => {
    const id = parseId((request.params as { id: string }).id);
    const input = updateUserSchema.parse(request.body);
    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) throw new ApiError(404, "USER_NOT_FOUND", "User not found");
    if (target.id === request.currentUser.id && input.username !== undefined) throw new ApiError(409, "ADMIN_SELF_RENAME_FORBIDDEN", "Use another administrator account to change this username");
    if (target.role === "ADMIN" && input.active === false) throw new ApiError(409, "ADMIN_REQUIRED", "The unique administrator cannot be disabled");
    const data = {
      ...(input.username !== undefined ? { username: input.username } : {}),
      ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
      ...(input.email !== undefined ? { email: input.email || null } : {}),
    };
    const user = input.active === false
      ? await prisma.$transaction(async (tx) => {
        const updated = await tx.user.update({ where: { id }, data, include: { businessRoles: true } });
        await tx.session.deleteMany({ where: { userId: id } });
        await tx.apiToken.deleteMany({ where: { userId: id } });
        return updated;
      })
      : await prisma.user.update({ where: { id }, data, include: { businessRoles: true } });
    if (input.active === false) app.realtime.disconnectUser(id);
    return { user: publicUser(user) };
  });
  app.put("/admin/users/:id/roles", { preHandler: app.authenticate }, async (request) => {
    if (request.currentUser.role !== "ADMIN") throw new ApiError(403, "FORBIDDEN", "Only administrators can change user roles");
    const id = parseId((request.params as { id: string }).id);
    const { roles } = updateUserRolesSchema.parse(request.body);
    if (!(await prisma.user.findUnique({ where: { id }, select: { id: true } }))) throw new ApiError(404, "USER_NOT_FOUND", "User not found");
    const user = await prisma.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId: id } });
      await tx.userRole.createMany({ data: [...new Set(roles)].map((role) => ({ userId: id, role })) });
      return tx.user.findUniqueOrThrow({ where: { id }, include: { businessRoles: true } });
    });
    return { user: publicUser(user) };
  });
  app.post("/admin/users/:id/reset-password", { preHandler: app.requireAdmin }, async (request) => {
    requirePasswordLogin(oidcOnly);
    const id = parseId((request.params as { id: string }).id);
    const { password } = resetPasswordSchema.parse(request.body);
    await prisma.$transaction([
      prisma.user.update({ where: { id }, data: { passwordHash: await bcrypt.hash(password, 12) } }),
      prisma.session.deleteMany({ where: { userId: id } }),
      prisma.apiToken.deleteMany({ where: { userId: id } }),
    ]);
    app.realtime.disconnectUser(id);
    return { ok: true };
  });
  app.delete("/admin/users/:id", { preHandler: app.requireAdmin }, async (request) => {
    const id = parseId((request.params as { id: string }).id);
    const target = await prisma.user.findUnique({ where: { id }, include: { _count: { select: { issues: true, comments: true, assignments: true, events: true } } } });
    if (!target) throw new ApiError(404, "USER_NOT_FOUND", "User not found");
    if (target.role === "ADMIN") throw new ApiError(409, "ADMIN_REQUIRED", "The unique administrator cannot be deleted");
    if (Object.values(target._count).some((count) => count > 0)) throw new ApiError(409, "USER_HAS_HISTORY", "Users with activity history must be disabled instead of deleted");
    await prisma.user.delete({ where: { id } });
    app.realtime.disconnectUser(id);
    return { ok: true };
  });

  async function labels(projectId: number | null) {
    const items = await prisma.label.findMany({ where: { projectId }, orderBy: { name: "asc" }, include: { _count: { select: { issues: true } } } });
    return { items: items.map(({ _count, ...label }) => ({ ...label, issueCount: _count.issues })) };
  }
  app.get("/labels", { preHandler: app.authenticate }, async () => labels(null));
  app.get("/admin/labels", async (request, reply) => labels((await adminProjectScope(app, prisma, request, reply))?.id ?? null));
  app.post("/admin/labels", async (request, reply) => {
    const projectId = (await adminProjectScope(app, prisma, request, reply))?.id ?? null;
    const label = await prisma.label.create({ data: { ...labelSchema.parse(request.body), projectId } });
    return reply.code(201).send(label);
  });
  app.put("/admin/labels/:id", async (request, reply) => {
    const projectId = (await adminProjectScope(app, prisma, request, reply))?.id ?? null;
    return prisma.label.update({ where: { projectId, id: parseId((request.params as { id: string }).id) }, data: labelSchema.parse(request.body) });
  });
  app.delete("/admin/labels/:id", async (request, reply) => {
    const projectId = (await adminProjectScope(app, prisma, request, reply))?.id ?? null;
    await prisma.label.delete({ where: { projectId, id: parseId((request.params as { id: string }).id) } });
    return { ok: true };
  });

  await commitActionRoutes(app, prisma);

  async function milestones(projectId: number | null) {
    return { items: await prisma.milestone.findMany({ where: { projectId }, orderBy: { createdAt: "desc" }, include: { _count: { select: { issues: true } } } }) };
  }
  app.get("/milestones", { preHandler: app.authenticate }, async () => milestones(null));
  app.get("/admin/milestones", async (request, reply) => milestones((await adminProjectScope(app, prisma, request, reply))?.id ?? null));
  app.post("/admin/milestones", async (request, reply) => {
    const projectId = (await adminProjectScope(app, prisma, request, reply))?.id ?? null;
    const input = milestoneSchema.parse(request.body);
    const milestone = await prisma.milestone.create({ data: { projectId, ...input, dueDate: input.dueDate ? new Date(input.dueDate) : null } });
    return reply.code(201).send(milestone);
  });
  app.put("/admin/milestones/:id", async (request, reply) => {
    const projectId = (await adminProjectScope(app, prisma, request, reply))?.id ?? null;
    const input = milestoneSchema.parse(request.body);
    return prisma.milestone.update({ where: { projectId, id: parseId((request.params as { id: string }).id) }, data: { ...input, dueDate: input.dueDate ? new Date(input.dueDate) : null } });
  });
  app.delete("/admin/milestones/:id", async (request, reply) => {
    const projectId = (await adminProjectScope(app, prisma, request, reply))?.id ?? null;
    await prisma.milestone.delete({ where: { projectId, id: parseId((request.params as { id: string }).id) } });
    return { ok: true };
  });

  app.get("/admin/stats", { preHandler: app.requireAdmin }, async (request) => {
    const visible = visibleIssues(request.currentUser.id);
    const since = new Date(Date.now() - 7 * 86400000);
    const [users, activeUsers, openIssues, closedIssues, recentIssues, recentComments, activity] = await Promise.all([
      prisma.user.count(), prisma.user.count({ where: { active: true } }), prisma.issue.count({ where: { ...visible, state: "OPEN" } }),
      prisma.issue.count({ where: { ...visible, state: "CLOSED" } }), prisma.issue.count({ where: { ...visible, createdAt: { gte: since } } }),
      prisma.comment.count({ where: { issue: visible, createdAt: { gte: since } } }), prisma.timelineEvent.findMany({ where: { issue: visible }, take: 10, orderBy: { createdAt: "desc" }, include: { actor: true, issue: { select: { id: true, title: true } } } }),
    ]);
    return { users, activeUsers, openIssues, closedIssues, recentIssues, recentComments, activity: activity.map((event) => ({ ...event, actor: publicUser(event.actor), data: JSON.parse(event.data) })) };
  });
}


async function commitActionRoutes(app: FastifyInstance, prisma: PrismaClient) {
  const endpoint = "/admin/commit-actions";
  app.get(endpoint, async (request, reply) => ({
    items: await prisma.commitAction.findMany({ where: { projectId: (await adminProjectScope(app, prisma, request, reply))?.id ?? null }, orderBy: [{ isSystem: "desc" }, { createdAt: "asc" }], include: { labels: { include: { label: true } } } }),
  }));
  app.post(endpoint, async (request, reply) => {
    const projectId = (await adminProjectScope(app, prisma, request, reply))?.id ?? null;
    const input = commitActionSchema.parse(request.body);
    const labelIds = [...new Set(input.labelIds)];
    if (await prisma.label.count({ where: { projectId, id: { in: labelIds } } }) !== labelIds.length) throw new ApiError(400, "INVALID_LABEL", "One or more labels do not exist");
    reply.status(201);
    return prisma.commitAction.create({ data: { projectId, name: input.name, keyword: input.keyword, state: input.state, labels: { create: labelIds.map((labelId) => ({ labelId })) } }, include: { labels: { include: { label: true } } } });
  });
  app.put(`${endpoint}/:id`, async (request, reply) => {
    const projectId = (await adminProjectScope(app, prisma, request, reply))?.id ?? null;
    const id = parseId((request.params as { id: string }).id);
    const input = commitActionSchema.parse(request.body);
    const labelIds = [...new Set(input.labelIds)];
    if (await prisma.label.count({ where: { projectId, id: { in: labelIds } } }) !== labelIds.length) throw new ApiError(400, "INVALID_LABEL", "One or more labels do not exist");
    return prisma.$transaction(async (tx) => {
      await tx.commitAction.update({ where: { id, projectId }, data: { name: input.name, keyword: input.keyword, state: input.state } });
      await tx.commitActionLabel.deleteMany({ where: { actionId: id } });
      if (labelIds.length) await tx.commitActionLabel.createMany({ data: labelIds.map((labelId) => ({ actionId: id, labelId })) });
      return tx.commitAction.findUniqueOrThrow({ where: { id }, include: { labels: { include: { label: true } } } });
    });
  });
  app.delete(`${endpoint}/:id`, async (request, reply) => {
    const projectId = (await adminProjectScope(app, prisma, request, reply))?.id ?? null;
    const id = parseId((request.params as { id: string }).id);
    const action = await prisma.commitAction.findUnique({ where: { id, projectId } });
    if (!action) throw new ApiError(404, "COMMIT_ACTION_NOT_FOUND", "Commit action not found");
    if (action.isSystem) throw new ApiError(409, "SYSTEM_COMMIT_ACTION", "System commit actions cannot be deleted");
    await prisma.commitAction.delete({ where: { id } });
    return { ok: true };
  });
}
