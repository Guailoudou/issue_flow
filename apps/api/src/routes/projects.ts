import type { FastifyInstance } from "fastify";
import type { Prisma, PrismaClient } from "@prisma/client";
import { projectSlugSchema } from "@issueflow/shared";
import { z } from "zod";
import { optionalAuthentication } from "../auth";
import { ApiError } from "../errors";
import { managedProject, projectSelect, projectView, selectProjectAccess, visibleProjects } from "../projectAccess";
import { parseId } from "../utils";

const settingsSchema = z.object({
  name: z.string().trim().min(1).max(100),
  requireLoginToView: z.boolean(),
  membersOnly: z.boolean(),
  allowNonMemberSubmit: z.boolean(),
});
const createSchema = settingsSchema.pick({ name: true, requireLoginToView: true, membersOnly: true })
  .partial({ requireLoginToView: true, membersOnly: true }).extend({ slug: projectSlugSchema });
const memberSchema = z.object({
  username: z.string().trim().min(1).max(100),
  role: z.enum(["ADMIN", "MEMBER", "VIEWER"]),
});
const memberUser = { id: true, username: true, displayName: true, active: true } as const;
const orderBy = [{ name: "asc" }, { slug: "asc" }] satisfies Prisma.ProjectOrderByWithRelationInput[];

export async function projectRoutes(app: FastifyInstance, prisma: PrismaClient) {
  app.get("/projects", async (request, reply) => {
    await optionalAuthentication(app, request, reply);
    reply.header("Cache-Control", "private, no-store");
    const userId = request.currentUser?.id;
    const projects = await prisma.project.findMany({
      where: visibleProjects(userId), select: selectProjectAccess(userId), orderBy,
    });
    return { items: projects.map(projectView) };
  });

  app.get("/admin/projects", { preHandler: app.authenticate }, async (request, reply) => {
    const user = request.currentUser;
    reply.header("Cache-Control", "private, no-store");
    const projects = await prisma.project.findMany({
      where: user.role === "ADMIN" ? {} : { members: { some: { userId: user.id, role: "ADMIN" } } },
      select: selectProjectAccess(user.id), orderBy,
    });
    return { items: projects.map(projectView) };
  });

  app.post("/admin/projects", { preHandler: app.authenticate }, async (request, reply) => {
    if (request.currentUser.role !== "ADMIN") throw new ApiError(403, "FORBIDDEN", "需要平台管理员权限");
    const input = createSchema.parse(request.body);
    const project = await prisma.project.create({
      data: {
        name: input.name, slug: input.slug, requireLoginToView: input.requireLoginToView ?? false, membersOnly: input.membersOnly ?? false,
        members: { create: { userId: request.currentUser.id, role: "ADMIN" } },
        commitActions: { create: [
          { name: "开启 Issue", keyword: "o", state: "OPEN", isSystem: true },
          { name: "关闭 Issue", keyword: "c", state: "CLOSED", isSystem: true },
        ] },
      },
      select: projectSelect,
    });
    return reply.code(201).send(project);
  });

  app.patch<{ Params: { slug: string } }>("/admin/projects/:slug", { preHandler: app.authenticate }, async (request) => {
    const { name, requireLoginToView, membersOnly, allowNonMemberSubmit } = settingsSchema.partial().strict().parse(request.body);
    const { slug } = request.params;
    const user = request.currentUser;
    if (user.role !== "ADMIN") {
      await managedProject(prisma, slug, user.id);
      if (requireLoginToView !== undefined || membersOnly !== undefined) throw new ApiError(403, "FORBIDDEN", "仅平台管理员可修改可见性");
    }
    return prisma.project.update({
      where: { slug },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(requireLoginToView !== undefined ? { requireLoginToView } : {}),
        ...(membersOnly !== undefined ? { membersOnly } : {}),
        ...(allowNonMemberSubmit !== undefined ? { allowNonMemberSubmit } : {}),
      },
      select: projectSelect,
    });
  });

  app.get<{ Params: { slug: string } }>("/admin/projects/:slug/members", { preHandler: app.authenticate }, async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const project = await managedProject(prisma, request.params.slug, request.currentUser.id);
    return { items: await prisma.projectMember.findMany({
      where: { projectId: project.id }, select: { user: { select: memberUser }, role: true },
      orderBy: [{ user: { displayName: "asc" } }, { userId: "asc" }],
    }) };
  });

  app.put<{ Params: { slug: string } }>("/admin/projects/:slug/members", { preHandler: app.authenticate }, async (request) => {
    const actorId = request.currentUser.id;
    const { username, role } = memberSchema.parse(request.body);
    return prisma.$transaction(async (tx) => {
      const project = await managedProject(tx, request.params.slug, actorId);
      const user = await tx.user.findUnique({ where: { username, active: true }, select: memberUser });
      if (!user) throw new ApiError(404, "USER_NOT_FOUND", "找不到该账号");
      if (user.id === actorId && role !== "ADMIN") throw new ApiError(409, "PROJECT_ADMIN_REQUIRED", "不能降级自己的项目管理员权限");
      const key = { projectId: project.id, userId: user.id };
      await tx.projectMember.upsert({ where: { projectId_userId: key }, create: { ...key, role }, update: { role } });
      return { user, role };
    });
  });

  app.delete<{ Params: { slug: string; userId: string } }>("/admin/projects/:slug/members/:userId", { preHandler: app.authenticate }, async (request, reply) => {
    const actorId = request.currentUser.id;
    const userId = parseId(request.params.userId);
    await prisma.$transaction(async (tx) => {
      const project = await managedProject(tx, request.params.slug, actorId);
      if (userId === actorId) throw new ApiError(409, "PROJECT_ADMIN_REQUIRED", "不能移除自己的项目管理员权限");
      await tx.projectMember.deleteMany({ where: { projectId: project.id, userId } });
    });
    return reply.code(204).send();
  });
}
