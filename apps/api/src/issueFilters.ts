import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import type { issueQuerySchema } from "@issueflow/shared";

export function issueFilters(query: Pick<z.infer<typeof issueQuerySchema>, "q" | "authorId" | "assigneeId" | "labelId" | "labelIds" | "milestoneId">): Prisma.IssueWhereInput {
  return {
    ...(query.authorId ? { authorId: query.authorId } : {}),
    ...(query.assigneeId ? { assignees: { some: { userId: query.assigneeId } } } : {}),
    ...(query.labelIds?.length ? { AND: query.labelIds.map((labelId) => ({ labels: { some: { labelId } } })) }
      : query.labelId ? { labels: { some: { labelId: query.labelId } } } : {}),
    ...(query.milestoneId ? { milestoneId: query.milestoneId } : {}),
    ...(query.q ? { OR: [{ title: { contains: query.q } }, { body: { contains: query.q } }] } : {}),
  };
}
