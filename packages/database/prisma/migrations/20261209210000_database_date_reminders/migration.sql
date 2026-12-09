-- A person's reminder on a DATE column of a database (issue #372).
--
-- One row per person and column: whoever switches it on is whoever receives
-- the push. The deliveries table records which date of which row was
-- announced, so the minute sweep announces each date once and a moved date
-- again. Purely additive.
--
-- Written by hand, like every migration here: `prisma migrate dev` wants to
-- drop and recreate the full-text search index it does not know about.

CREATE TABLE "database_date_reminder" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "leadMinutes" INTEGER NOT NULL,
    "allDayHour" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "database_date_reminder_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "database_date_reminder_lead_check" CHECK ("leadMinutes" >= 0 AND "leadMinutes" <= 1440),
    CONSTRAINT "database_date_reminder_hour_check" CHECK ("allDayHour" >= 0 AND "allDayHour" <= 23)
);

CREATE UNIQUE INDEX "database_date_reminder_propertyId_userId_key" ON "database_date_reminder"("propertyId", "userId");
CREATE INDEX "database_date_reminder_userId_idx" ON "database_date_reminder"("userId");

ALTER TABLE "database_date_reminder" ADD CONSTRAINT "database_date_reminder_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "database_property"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "database_date_reminder" ADD CONSTRAINT "database_date_reminder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "database_date_reminder_delivery" (
    "reminderId" TEXT NOT NULL,
    "rowId" TEXT NOT NULL,
    "remindedFor" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "database_date_reminder_delivery_pkey" PRIMARY KEY ("reminderId", "rowId")
);

CREATE INDEX "database_date_reminder_delivery_rowId_idx" ON "database_date_reminder_delivery"("rowId");

ALTER TABLE "database_date_reminder_delivery" ADD CONSTRAINT "database_date_reminder_delivery_reminderId_fkey" FOREIGN KEY ("reminderId") REFERENCES "database_date_reminder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "database_date_reminder_delivery" ADD CONSTRAINT "database_date_reminder_delivery_rowId_fkey" FOREIGN KEY ("rowId") REFERENCES "document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
