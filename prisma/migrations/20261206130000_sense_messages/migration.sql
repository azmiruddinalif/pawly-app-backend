-- CreateEnum
CREATE TYPE "SenseRole" AS ENUM ('USER', 'SENSE');

-- CreateTable
CREATE TABLE "sense_messages" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "pet_id" UUID,
    "role" "SenseRole" NOT NULL,
    "body" VARCHAR(4000) NOT NULL,
    "topic" VARCHAR(50),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sense_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sense_messages_user_id_created_at_idx" ON "sense_messages"("user_id", "created_at");

