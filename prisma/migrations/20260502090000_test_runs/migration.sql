-- CreateTable
CREATE TABLE "TestRun" (
    "id" TEXT NOT NULL,
    "incidentId" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "exitCode" INTEGER NOT NULL,
    "durationMs" INTEGER,
    "output" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TestRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TestRun_incidentId_attempt_idx" ON "TestRun"("incidentId", "attempt");

-- AddForeignKey
ALTER TABLE "TestRun" ADD CONSTRAINT "TestRun_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE CASCADE ON UPDATE CASCADE;
