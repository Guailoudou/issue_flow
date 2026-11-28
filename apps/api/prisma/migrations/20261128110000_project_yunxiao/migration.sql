ALTER TABLE "YunxiaoIntegration" ADD COLUMN "projectId" INTEGER REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "YunxiaoIntegration_projectId_key" ON "YunxiaoIntegration"("projectId");

ALTER TABLE "CommitAction" ADD COLUMN "projectId" INTEGER REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
DROP INDEX "CommitAction_keyword_key";
CREATE UNIQUE INDEX "CommitAction_projectId_keyword_key" ON "CommitAction"("projectId", "keyword");
CREATE UNIQUE INDEX "CommitAction_legacy_keyword_key" ON "CommitAction"("keyword") WHERE "projectId" IS NULL;

INSERT INTO "CommitAction" ("projectId", "name", "keyword", "state", "isSystem", "updatedAt")
SELECT "id", '开启 Issue', 'o', 'OPEN', true, CURRENT_TIMESTAMP FROM "Project";
INSERT INTO "CommitAction" ("projectId", "name", "keyword", "state", "isSystem", "updatedAt")
SELECT "id", '关闭 Issue', 'c', 'CLOSED', true, CURRENT_TIMESTAMP FROM "Project";
