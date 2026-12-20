-- Removes the access requests and per-person admin permissions added by 20261219120000_staff_access.
-- The admin account (ADMIN_EMAIL) has every permission through its role.

-- DropTable
DROP TABLE IF EXISTS "access_requests";

-- DropEnum
DROP TYPE IF EXISTS "AccessRequestStatus";

-- AlterTable
ALTER TABLE "users" DROP COLUMN IF EXISTS "permissions";
