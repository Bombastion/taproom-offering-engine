-- Menus and everything on them now belong to an organization rather than to a person, and people
-- belong to an organization with a role in it.
--
-- Every existing account gets an organization of its own, so nobody gains sight of anyone else's
-- data, and becomes its admin. Accounts that were admins of the whole install become operators.
-- All of it happens or none of it does.
BEGIN;

CREATE TYPE "OrganizationStatus" AS ENUM ('PENDING', 'ACTIVE', 'DISABLED');

CREATE TABLE "Organization" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "OrganizationStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedAt" TIMESTAMP(3),
    "approvedById" TEXT,

    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "User" ADD COLUMN "organizationId" TEXT;
ALTER TABLE "User" ADD COLUMN "isOperator" BOOLEAN NOT NULL DEFAULT false;

-- One new organization per account. Its ID is deliberately not the account's ID, so that code which
-- mistakes one for the other fails for everybody rather than only for accounts made later.
UPDATE "User" SET "organizationId" = gen_random_uuid()::text;

INSERT INTO "Organization" ("id", "name", "status", "createdAt", "approvedAt", "approvedById")
SELECT "organizationId",
       -- "Admin" is the name the first admin was given automatically, so it says nothing
       COALESCE(NULLIF(NULLIF(btrim("displayName"), ''), 'Admin'), "email"),
       "status"::text::"OrganizationStatus",
       "createdAt", "approvedAt", "approvedById"
FROM "User";

UPDATE "User" SET "isOperator" = ("role" = 'ADMIN');

-- USER / ADMIN become READER / WRITER / ADMIN, and everyone is the admin of their own organization
ALTER TYPE "UserRole" RENAME TO "UserRole_old";
CREATE TYPE "UserRole" AS ENUM ('READER', 'WRITER', 'ADMIN');
ALTER TABLE "User" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "User" ALTER COLUMN "role" TYPE "UserRole" USING 'ADMIN'::"UserRole";
ALTER TABLE "User" ALTER COLUMN "role" SET DEFAULT 'READER';
DROP TYPE "UserRole_old";

ALTER TABLE "User" ALTER COLUMN "organizationId" SET NOT NULL;
CREATE INDEX "User_organizationId_idx" ON "User"("organizationId");
ALTER TABLE "User" ADD CONSTRAINT "User_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- "ownerId" keeps its name and now holds an organization's ID

ALTER TABLE "Brewery" DROP CONSTRAINT "Brewery_ownerId_fkey";
UPDATE "Brewery" SET "ownerId" = "User"."organizationId" FROM "User" WHERE "Brewery"."ownerId" = "User"."id";
ALTER TABLE "Brewery" ADD CONSTRAINT "Brewery_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ItemContainer" DROP CONSTRAINT "ItemContainer_ownerId_fkey";
UPDATE "ItemContainer" SET "ownerId" = "User"."organizationId" FROM "User" WHERE "ItemContainer"."ownerId" = "User"."id";
ALTER TABLE "ItemContainer" ADD CONSTRAINT "ItemContainer_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SaleContainer" DROP CONSTRAINT "SaleContainer_ownerId_fkey";
UPDATE "SaleContainer" SET "ownerId" = "User"."organizationId" FROM "User" WHERE "SaleContainer"."ownerId" = "User"."id";
ALTER TABLE "SaleContainer" ADD CONSTRAINT "SaleContainer_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Item" DROP CONSTRAINT "Item_ownerId_fkey";
UPDATE "Item" SET "ownerId" = "User"."organizationId" FROM "User" WHERE "Item"."ownerId" = "User"."id";
ALTER TABLE "Item" ADD CONSTRAINT "Item_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Menu" DROP CONSTRAINT "Menu_ownerId_fkey";
UPDATE "Menu" SET "ownerId" = "User"."organizationId" FROM "User" WHERE "Menu"."ownerId" = "User"."id";
ALTER TABLE "Menu" ADD CONSTRAINT "Menu_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SubMenu" DROP CONSTRAINT "SubMenu_ownerId_fkey";
UPDATE "SubMenu" SET "ownerId" = "User"."organizationId" FROM "User" WHERE "SubMenu"."ownerId" = "User"."id";
ALTER TABLE "SubMenu" ADD CONSTRAINT "SubMenu_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MenuItem" DROP CONSTRAINT "MenuItem_ownerId_fkey";
UPDATE "MenuItem" SET "ownerId" = "User"."organizationId" FROM "User" WHERE "MenuItem"."ownerId" = "User"."id";
ALTER TABLE "MenuItem" ADD CONSTRAINT "MenuItem_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MenuDesign" DROP CONSTRAINT "MenuDesign_ownerId_fkey";
UPDATE "MenuDesign" SET "ownerId" = "User"."organizationId" FROM "User" WHERE "MenuDesign"."ownerId" = "User"."id";
ALTER TABLE "MenuDesign" ADD CONSTRAINT "MenuDesign_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
