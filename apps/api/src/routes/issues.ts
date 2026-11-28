import type { FastifyInstance } from "fastify";
import type { Prisma, PrismaClient } from "@prisma/client";
import { createIssueSchema, issueQuerySchema, projectSlugSchema, subscriptionSchema, updateIssueSchema } from "@issueflow/shared";
import { z } from "zod";
import { issueFilters } from "../issueFilters";
import { projectForFilter, projectSelect, projectView, requireIssueRead, requireProjectSubmission, selectProjectAccess, visibleIssues, visibleProjects } from "../projectAccess";
import { ApiError } from "../errors";
import { hasRole, isAdmin, issueAccess, issuePermissions, issueRelatedUserIds, issueRelationDiff, notifyIssue, parseId, publishNotifications, timelineData } from "../utils";
import { assignAiLabels, type AiOptions } from "../ai/labeler";

const userSelect = { id: true, displayName: true } as const;
const issueInclude = {
  author: { select: userSelect }, milestone: true, project: { select: projectSelect },
  assignees: { include: { user: { select: userSelect } } },
  labels: { include: { label: true } },
  _count: { select: { comments: { where: { deletedAt: null } } } },
} as const;

async function validateRelations(
  tx: Prisma.TransactionClient, projectId: number | null, actorIsMember: boolean,
  productOwnerIds?: number[], developerOwnerIds?: number[], labelIds?: number[], milestoneId?: number | null,
) {
  for (const [ids, role] of [[productOwnerIds, "PRODUCT"], [developerOwnerIds, "DEVELOPMENT"]] as const) {
    if (!ids?.length) continue;
    if (projectId !== null && !actorIsMember) throw new ApiError(403, "FORBIDDEN", "只有项目成员可以分派负责人");
    const uniqueIds = [...new Set(ids)];
    const count = await tx.user.count({
      where: { id: { in: uniqueIds }, active: true, businessRoles: { some: { role } },
        ...(projectId !== null ? { projectMemberships: { some: { projectId, role: { not: "VIEWER" } } } } : {}) },
    });
    if (count !== uniqueIds.length) throw new ApiError(400, "INVALID_ASSIGNEE", "负责人必须属于当前范围，并具有相应业务角色");
  }
  if (labelIds?.length) {
    const uniqueIds = [...new Set(labelIds)];
    if (await tx.label.count({ where: { projectId, id: { in: uniqueIds } } }) !== uniqueIds.length) {
      throw new ApiError(400, "INVALID_LABEL", "标签不属于当前范围");
    }
  }
  if (milestoneId && !await tx.milestone.findUnique({ where: { id: milestoneId, projectId }, select: { id: true } })) {
    throw new ApiError(400, "INVALID_MILESTONE", "里程碑不属于当前范围");
  }
}

export async function issueRoutes(app: FastifyInstance, prisma: PrismaClient, aiOptions: AiOptions = {}) {
  // ponytail: in-process queue; use persistent jobs when restart-safe delivery or multi-instance coordination is required.
  let aiLabelQueue = Promise.resolve();
  const publishIssueChanged = async (issueId: number, updatedAt: Date, actorId: number, additionalUserIds: number[] = []) => {
    try {
      const userIds = await issueRelatedUserIds(prisma, issueId, additionalUserIds);
      app.realtime.publish(userIds, { type: "issue.changed", issueId, updatedAt: updatedAt.toISOString(), actorId });
    } catch (error) {
      app.log.warn({ err: error, issueId }, "Realtime issue publication failed after commit");
    }
  };

  app.get("/issues", async (request, reply) => {
    const query = issueQuerySchema.parse(request.query);
    const project = await projectForFilter(app, prisma, request, reply, query.project);
    const setting = await prisma.platformSetting.findUniqueOrThrow({ where: { id: 1 } });
    const pageSize = query.pageSize ?? setting.defaultPageSize;
    const where: Prisma.IssueWhereInput = { AND: [
      visibleIssues(request.currentUser?.id), issueFilters(query), ...(project ? [{ projectId: project.id }] : []),
      ...(query.state ? [{ state: query.state }] : []),
    ] };
    const [items, total] = await prisma.$transaction([
      prisma.issue.findMany({ where, include: issueInclude, orderBy: [{ [query.sort]: query.order }, { id: "desc" }], skip: (query.page - 1) * pageSize, take: pageSize }),
      prisma.issue.count({ where }),
    ]);
    return { items, project: project ? projectView(project) : null, pagination: { page: query.page, pageSize, total, totalPages: Math.ceil(total / pageSize) } };
  });

  app.get("/issues/metadata", async (request, reply) => {
    const { project: slug, unassigned } = z.object({
      project: projectSlugSchema.optional(), unassigned: z.literal("true").optional(),
    }).parse(request.query);
    const project = await projectForFilter(app, prisma, request, reply, slug);
    const userId = request.currentUser?.id;
    if (unassigned && !userId) await app.authenticate(request, reply);
    const scope = project ? { projectId: project.id } : unassigned ? { projectId: null }
      : { OR: [...(userId ? [{ projectId: null }] : []), { project: visibleProjects(userId) }] };
    const role = project?.members[0]?.role;
    const [labels, milestones, users] = await prisma.$transaction([
      prisma.label.findMany({ where: scope, orderBy: [{ name: "asc" }, { id: "asc" }] }),
      prisma.milestone.findMany({ where: scope, orderBy: [{ title: "asc" }, { id: "asc" }] }),
      prisma.user.findMany({
        where: { active: true, ...(project
          ? { projectMemberships: { some: { projectId: project.id, role: { not: "VIEWER" } } } }
          : unassigned ? {} : { OR: [{ issues: { some: visibleIssues(userId) } }, { assignments: { some: { issue: visibleIssues(userId) } } }] }) },
        select: { ...userSelect, username: true, active: true, businessRoles: { select: { role: true } } },
        orderBy: [{ displayName: "asc" }, { id: "asc" }],
      }),
    ]);
    return {
      labels, milestones,
      users: !userId || (project && role !== "ADMIN" && role !== "MEMBER") ? []
        : users.map(({ businessRoles, ...user }) => ({ ...user, roles: businessRoles.map(({ role: name }) => name) })),
    };
  });

  app.get("/issues/:id", async (request, reply) => {
    const id = parseId((request.params as { id: string }).id);
    await requireIssueRead(app, prisma, request, reply, id);
    const userId = request.currentUser?.id;
    const issue = await prisma.issue.findUnique({ where: { id, ...visibleIssues(userId) }, include: { ...issueInclude,
      project: { select: selectProjectAccess(userId) },
      comments: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { author: { select: userSelect } } },
      timeline: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { actor: { select: userSelect } } },
      codeReferences: { orderBy: { updatedAt: "asc" } },
      subscriptions: { where: { userId: userId ?? 0 }, select: { userId: true } },
    } });
    if (!issue) throw new ApiError(404, "ISSUE_NOT_FOUND", "Issue not found");
    const { project, subscriptions, comments, timeline, codeReferences, ...fields } = issue;
    return {
      ...fields, project: project ? projectView(project) : null,
      ...issuePermissions(issue, request.currentUser), subscribed: subscriptions.length > 0,
      comments: comments.map((comment) => comment.deletedAt ? { ...comment, body: "", deleted: true } : { ...comment, deleted: false }),
      timeline: [
        ...timeline.map((event) => ({ ...event, data: JSON.parse(event.data) })),
        ...codeReferences.map((reference) => ({ id: -reference.id, issueId: id, actorId: issue.authorId, actor: { ...issue.author, displayName: reference.authorName || "云效" }, type: reference.type === "COMMIT" ? "YUNXIAO_COMMIT_REFERENCED" : "YUNXIAO_MR_REFERENCED", data: reference, createdAt: reference.updatedAt })),
      ].sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime()),
    };
  });

  app.post("/issues", { preHandler: app.authenticate }, async (request, reply) => {
    const input = createIssueSchema.parse(request.body);
    const productOwnerIds = input.productOwnerIds ?? [];
    const developerOwnerIds = input.developerOwnerIds ?? input.assigneeIds ?? [];
    const setting = await prisma.platformSetting.findUniqueOrThrow({ where: { id: 1 } });
    const { issue, notifications } = await prisma.$transaction(async (tx) => {
      const project = input.project ? await tx.project.findUnique({
        where: { slug: input.project }, select: selectProjectAccess(request.currentUser.id),
      }) : null;
      if (input.project && !project) throw new ApiError(404, "PROJECT_NOT_FOUND", "项目不存在");
      if (project) requireProjectSubmission(project);
      else {
        if (await tx.project.count()) throw new ApiError(400, "PROJECT_REQUIRED", "请选择 Issue 所属项目");
        if (!isAdmin(request.currentUser) && !setting.allowUserCreateIssue) throw new ApiError(403, "ISSUE_CREATION_DISABLED", "Issue creation is disabled");
      }
      const projectId = project?.id ?? null;
      await validateRelations(tx, projectId, Boolean(project?.members.length), productOwnerIds, developerOwnerIds, input.labelIds, input.milestoneId);
      const created = await tx.issue.create({ data: {
        projectId, title: input.title, body: input.body, authorId: request.currentUser.id, milestoneId: input.milestoneId ?? null, isProductIssue: hasRole(request.currentUser, "PRODUCT"),
        assignees: { create: [
          ...[...new Set(productOwnerIds)].map((userId) => ({ userId, ownerType: "PRODUCT" })),
          ...[...new Set(developerOwnerIds)].map((userId) => ({ userId, ownerType: "DEVELOPMENT" })),
        ] },
        labels: { create: [...new Set(input.labelIds ?? [])].map((labelId) => ({ labelId })) },
      }, include: issueInclude });
      await tx.subscription.create({ data: { issueId: created.id, userId: request.currentUser.id } });
      for (const userId of new Set([...productOwnerIds, ...developerOwnerIds])) await tx.subscription.upsert({ where: { issueId_userId: { issueId: created.id, userId } }, update: {}, create: { issueId: created.id, userId } });
      await tx.timelineEvent.create({ data: { issueId: created.id, actorId: request.currentUser.id, type: "ISSUE_CREATED", data: timelineData({ title: created.title }) } });
      const notifications = await notifyIssue(tx, created.id, request.currentUser.id, "ISSUE_CREATED", `Issue #${created.id} was created`, [...productOwnerIds, ...developerOwnerIds], "ASSIGNED", `You were assigned to #${created.id}`);
      return { issue: created, notifications };
    });
    publishNotifications(app.realtime, notifications);
    await publishIssueChanged(issue.id, issue.updatedAt, request.currentUser.id, [request.currentUser.id]);
    if (issue.projectId === null && setting.aiEnabled && !input.labelIds?.length) {
      aiLabelQueue = aiLabelQueue.then(async () => {
        const assignment = await assignAiLabels(prisma, issue, setting, aiOptions);
        if (assignment.labelIds.length && assignment.updatedAt) {
          await publishIssueChanged(issue.id, assignment.updatedAt, request.currentUser.id, [request.currentUser.id]);
        }
      }).catch((error) => {
        app.log.warn({ err: error, issueId: issue.id }, "AI issue labeling failed");
      });
    }
    reply.status(201);
    return issue;
  });

  app.patch("/issues/:id", { preHandler: app.authenticate }, async (request) => {
    const id = parseId((request.params as { id: string }).id);
    const input = updateIssueSchema.parse(request.body);
    const productOwnerIds = input.productOwnerIds;
    const developerOwnerIds = input.developerOwnerIds ?? input.assigneeIds;
    const editsContent = input.title !== undefined || input.body !== undefined;
    const managesRelations = productOwnerIds !== undefined || developerOwnerIds !== undefined || input.labelIds !== undefined || input.milestoneId !== undefined;
    const mode = editsContent ? "edit" : managesRelations || input.state === undefined ? "manage" : "transition";
    const old = await issueAccess(prisma, id, request.currentUser, mode);
    const oldProductOwners = old.assignees.filter((item) => item.ownerType === "PRODUCT").map((item) => item.userId);
    const oldDeveloperOwners = old.assignees.filter((item) => item.ownerType === "DEVELOPMENT").map((item) => item.userId);
    const oldLabels = await prisma.issueLabel.findMany({ where: { issueId: id }, select: { labelId: true } });
    const productOwnerChange = productOwnerIds ? issueRelationDiff(oldProductOwners, [...new Set(productOwnerIds)]) : null;
    const developerOwnerChange = developerOwnerIds ? issueRelationDiff(oldDeveloperOwners, [...new Set(developerOwnerIds)]) : null;
    const labelChange = input.labelIds ? issueRelationDiff(oldLabels.map((item) => item.labelId), [...new Set(input.labelIds)]) : null;
    const titleChanged = input.title !== undefined && input.title !== old.title;
    const bodyChanged = input.body !== undefined && input.body !== old.body;
    const ownersChanged = Boolean(
      (productOwnerChange && (productOwnerChange.added.length || productOwnerChange.removed.length))
      || (developerOwnerChange && (developerOwnerChange.added.length || developerOwnerChange.removed.length)),
    );
    const eventType = input.state && input.state !== old.state ? "STATE_CHANGED" : ownersChanged ? "ASSIGNEES_CHANGED" : "ISSUE_UPDATED";
    const { issue, notifications } = await prisma.$transaction(async (tx) => {
      await validateRelations(tx, old.projectId, Boolean(old.project?.members.length), productOwnerIds, developerOwnerIds, input.labelIds, input.milestoneId);
      const changed = await tx.issue.updateMany({ where: { id, ...visibleIssues(request.currentUser.id), updatedAt: new Date(input.updatedAt) }, data: {
        ...(input.title !== undefined ? { title: input.title } : {}), ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.state !== undefined && input.state !== old.state ? { state: input.state, closedAt: input.state === "CLOSED" ? new Date() : null } : {}),
        ...(input.milestoneId !== undefined ? { milestoneId: input.milestoneId } : {}), updatedAt: new Date(Math.max(Date.now(), Date.parse(input.updatedAt) + 1)),
      } });
      if (!changed.count) throw new ApiError(409, "STALE_UPDATE", "Issue was changed by another user; refresh and retry");
      if (productOwnerIds) { await tx.issueAssignee.deleteMany({ where: { issueId: id, ownerType: "PRODUCT" } }); await tx.issueAssignee.createMany({ data: [...new Set(productOwnerIds)].map((userId) => ({ issueId: id, userId, ownerType: "PRODUCT" })) }); }
      if (developerOwnerIds) { await tx.issueAssignee.deleteMany({ where: { issueId: id, ownerType: "DEVELOPMENT" } }); await tx.issueAssignee.createMany({ data: [...new Set(developerOwnerIds)].map((userId) => ({ issueId: id, userId, ownerType: "DEVELOPMENT" })) }); }
      if (input.labelIds) { await tx.issueLabel.deleteMany({ where: { issueId: id } }); await tx.issueLabel.createMany({ data: [...new Set(input.labelIds)].map((labelId) => ({ issueId: id, labelId })) }); }
      const events: { type: string; data: unknown }[] = [];
      if (titleChanged || bodyChanged) events.push({ type: "ISSUE_EDITED", data: { ...(titleChanged ? { title: { from: old.title, to: input.title } } : {}), bodyChanged } });
      if (input.state && input.state !== old.state) events.push({
        type: input.state === "CLOSED" ? "ISSUE_CLOSED" : "ISSUE_REOPENED",
        data: { from: old.state, to: input.state },
      });
      if ((productOwnerChange && (productOwnerChange.added.length || productOwnerChange.removed.length)) || (developerOwnerChange && (developerOwnerChange.added.length || developerOwnerChange.removed.length))) events.push({ type: "ASSIGNEES_CHANGED", data: { product: productOwnerChange, development: developerOwnerChange } });
      if (labelChange && (labelChange.added.length || labelChange.removed.length)) events.push({ type: "LABELS_CHANGED", data: labelChange });
      if (input.milestoneId !== undefined && input.milestoneId !== old.milestoneId) events.push({ type: "MILESTONE_CHANGED", data: { from: old.milestoneId, to: input.milestoneId } });
      if (events.length) await tx.timelineEvent.createMany({ data: events.map((event) => ({ issueId: id, actorId: request.currentUser.id, type: event.type, data: timelineData(event.data) })) });
      for (const userId of new Set([...(productOwnerChange?.added ?? []), ...(developerOwnerChange?.added ?? [])])) await tx.subscription.upsert({ where: { issueId_userId: { issueId: id, userId } }, update: {}, create: { issueId: id, userId } });
      const issue = await tx.issue.findUniqueOrThrow({ where: { id }, include: issueInclude });
      const notifications = await notifyIssue(tx, id, request.currentUser.id, eventType, `Issue #${id} was updated`, [...(productOwnerChange?.added ?? []), ...(developerOwnerChange?.added ?? [])], "ASSIGNED", `You were assigned to #${id}`);
      return { issue, notifications };
    });
    publishNotifications(app.realtime, notifications);
    await publishIssueChanged(id, issue.updatedAt, request.currentUser.id, [...oldProductOwners, ...oldDeveloperOwners, request.currentUser.id]);
    return issue;
  });

  app.put("/issues/:id/subscription", { preHandler: app.authenticate }, async (request) => {
    const issueId = parseId((request.params as { id: string }).id); const { subscribed } = subscriptionSchema.parse(request.body);
    if (!(await prisma.issue.findUnique({ where: { id: issueId, ...visibleIssues(request.currentUser.id) }, select: { id: true } }))) throw new ApiError(404, "ISSUE_NOT_FOUND", "Issue not found");
    if (subscribed) await prisma.subscription.upsert({ where: { issueId_userId: { issueId, userId: request.currentUser.id } }, update: {}, create: { issueId, userId: request.currentUser.id } });
    else await prisma.subscription.deleteMany({ where: { issueId, userId: request.currentUser.id } });
    app.realtime.publish([request.currentUser.id], { type: "subscription.changed", issueId, subscribed });
    return { subscribed };
  });
}
