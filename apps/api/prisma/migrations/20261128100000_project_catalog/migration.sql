ALTER TABLE "Label" ADD COLUMN "projectId" INTEGER REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Milestone" ADD COLUMN "projectId" INTEGER REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
DROP INDEX "Label_name_key";
DROP INDEX "Milestone_title_key";
CREATE UNIQUE INDEX "Label_projectId_name_key" ON "Label"("projectId", "name");
CREATE UNIQUE INDEX "Milestone_projectId_title_key" ON "Milestone"("projectId", "title");
CREATE UNIQUE INDEX "Label_legacy_name_key" ON "Label"("name") WHERE "projectId" IS NULL;
CREATE UNIQUE INDEX "Milestone_legacy_title_key" ON "Milestone"("title") WHERE "projectId" IS NULL;

CREATE TRIGGER "IssueLabel_check_project_insert" BEFORE INSERT ON "IssueLabel"
WHEN (SELECT "projectId" FROM "Issue" WHERE "id" = NEW."issueId")
  IS NOT (SELECT "projectId" FROM "Label" WHERE "id" = NEW."labelId")
BEGIN
  SELECT RAISE(ABORT, 'Issue and label projects must match');
END;

CREATE TRIGGER "Issue_check_milestone_project_insert" BEFORE INSERT ON "Issue"
WHEN NEW."milestoneId" IS NOT NULL AND NEW."projectId"
  IS NOT (SELECT "projectId" FROM "Milestone" WHERE "id" = NEW."milestoneId")
BEGIN
  SELECT RAISE(ABORT, 'Issue and milestone projects must match');
END;

CREATE TRIGGER "Issue_check_milestone_project_update" BEFORE UPDATE OF "milestoneId" ON "Issue"
WHEN NEW."milestoneId" IS NOT NULL AND NEW."projectId"
  IS NOT (SELECT "projectId" FROM "Milestone" WHERE "id" = NEW."milestoneId")
BEGIN
  SELECT RAISE(ABORT, 'Issue and milestone projects must match');
END;
