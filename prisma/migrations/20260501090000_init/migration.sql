-- CreateEnum
CREATE TYPE "IncidentStatus" AS ENUM ('RECEIVED', 'QUEUED', 'REPRODUCING', 'PATCHING', 'OPENING_PR', 'PR_OPENED', 'REJECTED', 'FAILED');

-- CreateTable
CREATE TABLE "Incident" (
    "id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "status" "IncidentStatus" NOT NULL DEFAULT 'RECEIVED',
    "source" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "environment" TEXT,
    "release" TEXT,
    "errorName" TEXT NOT NULL,
    "errorMessage" TEXT NOT NULL,
    "stackTrace" TEXT NOT NULL,
    "endpoint" TEXT,
    "httpMethod" TEXT,
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "rawPayload" JSONB,
    "reproTrace" TEXT,
    "reproFiles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sandboxLog" TEXT,
    "patchDiff" TEXT,
    "patchReason" TEXT,
    "branch" TEXT,
    "prUrl" TEXT,
    "prNumber" INTEGER,
    "failureReason" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Incident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IncidentEvent" (
    "id" TEXT NOT NULL,
    "incidentId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "message" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IncidentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Incident_fingerprint_key" ON "Incident"("fingerprint");

-- CreateIndex
CREATE INDEX "Incident_status_idx" ON "Incident"("status");

-- CreateIndex
CREATE INDEX "Incident_createdAt_idx" ON "Incident"("createdAt");

-- CreateIndex
CREATE INDEX "IncidentEvent_incidentId_createdAt_idx" ON "IncidentEvent"("incidentId", "createdAt");

-- AddForeignKey
ALTER TABLE "IncidentEvent" ADD CONSTRAINT "IncidentEvent_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE CASCADE ON UPDATE CASCADE;
