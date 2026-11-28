DROP INDEX "Issue_projectId_number_key";
ALTER TABLE "Issue" DROP COLUMN "number";
ALTER TABLE "Project" DROP COLUMN "nextIssueNumber";
