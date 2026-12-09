-- owner_batch_1208 (docs/pilot/DATA_MODEL.md §5.8; owner decisions 2026-12-08, changes 2–8; changes 1 and 9 need no schema).
-- One transaction. No money: nothing here reads or writes balances or ledger_entries.
-- Generated with the repo's new-migration flow (prisma migrate diff --script from the flat_delivery_cost schema,
-- test/helpers/fixtures/schema.flatcost.prisma = prisma/schema.prisma at df24823, to prisma/schema.prisma), then
-- hand-edited in the DATA_MODEL §2.4 order. Expand only: the previous release keeps starting and writing during
-- the deploy window (it never selects the new columns, always writes serial and qr_code, and checks serial
-- duplicates in code). The values this file adds to existing enums (CylinderEventType, AlertType) are never used
-- as enum literals here (55P04); literals of the four enums it creates are fine.

-- (1) PRE-CHECK [hand edit]: none. Every statement adds a nullable column, a new table, a new enum or
--     enum value, an index over columns that are NULL on every row, or relaxes a rule (cylinders_serial_key
--     dropped, qr_code nullable). No existing row can block it.

-- (2) GENERATED DDL (unchanged)
-- CreateEnum
CREATE TYPE "ConfirmationRecipientKind" AS ENUM ('MAIN', 'SECOND', 'OTHER');

-- CreateEnum
CREATE TYPE "ConfirmationAnswerSource" AS ENUM ('LINK', 'LINK_SMS', 'LINK_SHARED', 'SMS_REPLY');

-- CreateEnum
CREATE TYPE "ConfirmationNoAnswerSource" AS ENUM ('DRIVER', 'TRIP_FINISHED', 'LINK_EXPIRED');

-- CreateEnum
CREATE TYPE "InboundReplyOutcome" AS ENUM ('RECORDED', 'SAME_ANSWER', 'ALREADY_ANSWERED', 'CLOSED', 'NO_MATCH', 'NOT_UNDERSTOOD', 'STAFF_NUMBER', 'REPLIES_OFF', 'CONFIRMATIONS_OFF');

-- AlterEnum
ALTER TYPE "CylinderEventType" ADD VALUE 'HANDOVER_UNDONE';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AlertType" ADD VALUE 'CUSTOMER_HAD_NONE';
ALTER TYPE "AlertType" ADD VALUE 'CUSTOMER_NO_ANSWER';

-- DropIndex
DROP INDEX "cylinders_serial_key";

-- AlterTable
ALTER TABLE "clients" ADD COLUMN     "second_phone" TEXT;

-- AlterTable
ALTER TABLE "cylinders" ADD COLUMN     "maker_id" UUID,
ADD COLUMN     "serial_norm" TEXT,
ADD COLUMN     "tare_kg" DECIMAL(4,1),
ADD COLUMN     "test_date" DATE,
ALTER COLUMN "qr_code" DROP NOT NULL;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "give_short_note" VARCHAR(300),
ADD COLUMN     "give_short_reason_code" TEXT,
ADD COLUMN     "take_back_short_note" VARCHAR(300),
ADD COLUMN     "take_back_short_reason_code" TEXT;

-- AlterTable
ALTER TABLE "delivery_confirmations" ADD COLUMN     "answer_source" "ConfirmationAnswerSource",
ADD COLUMN     "answered_recipient_id" UUID,
ADD COLUMN     "no_answer_at" TIMESTAMP(3),
ADD COLUMN     "no_answer_by_user_id" UUID,
ADD COLUMN     "no_answer_source" "ConfirmationNoAnswerSource";

-- AlterTable
ALTER TABLE "outbound_messages" ADD COLUMN     "recipient_id" UUID,
ADD COLUMN     "sent_by_role" "UserRole";

-- CreateTable
CREATE TABLE "client_contacts" (
    "id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "distributor_id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "phone_e164" TEXT NOT NULL,
    "added_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3),
    "last_answer" "ConfirmationResponse",
    "last_answered_at" TIMESTAMP(3),
    "last_answer_order_id" UUID,
    "archived_at" TIMESTAMP(3),

    CONSTRAINT "client_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cylinder_makers" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "short_name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cylinder_makers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "confirmation_recipients" (
    "id" UUID NOT NULL,
    "confirmation_id" UUID NOT NULL,
    "distributor_id" UUID NOT NULL,
    "kind" "ConfirmationRecipientKind" NOT NULL,
    "client_contact_id" UUID,
    "phone_e164" TEXT NOT NULL,
    "name" VARCHAR(80),
    "token_version" INTEGER NOT NULL,
    "sms_token_hash" CHAR(64) NOT NULL,
    "share_token_hash" CHAR(64) NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "confirmation_recipients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inbound_messages" (
    "id" UUID NOT NULL,
    "channel" "MessageChannel" NOT NULL DEFAULT 'SMS',
    "provider" TEXT NOT NULL,
    "provider_message_id" VARCHAR(200) NOT NULL,
    "from_phone_e164" TEXT,
    "from_raw" VARCHAR(32) NOT NULL,
    "body" VARCHAR(320) NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL,
    "parsed_answer" "ConfirmationResponse",
    "outcome" "InboundReplyOutcome",
    "confirmation_id" UUID,
    "recipient_id" UUID,
    "distributor_id" UUID,
    "simulated_by_user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inbound_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "client_contacts_client_id_archived_at_idx" ON "client_contacts"("client_id", "archived_at");

-- CreateIndex
CREATE UNIQUE INDEX "client_contacts_client_id_phone_e164_key" ON "client_contacts"("client_id", "phone_e164");

-- CreateIndex
CREATE UNIQUE INDEX "cylinder_makers_name_key_key" ON "cylinder_makers"("name_key");

-- CreateIndex
CREATE UNIQUE INDEX "cylinder_makers_short_name_key" ON "cylinder_makers"("short_name");

-- CreateIndex
CREATE UNIQUE INDEX "confirmation_recipients_sms_token_hash_key" ON "confirmation_recipients"("sms_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "confirmation_recipients_share_token_hash_key" ON "confirmation_recipients"("share_token_hash");

-- CreateIndex
CREATE INDEX "confirmation_recipients_client_contact_id_idx" ON "confirmation_recipients"("client_contact_id");

-- CreateIndex
CREATE UNIQUE INDEX "confirmation_recipients_confirmation_id_phone_e164_key" ON "confirmation_recipients"("confirmation_id", "phone_e164");

-- CreateIndex
CREATE INDEX "inbound_messages_from_phone_e164_created_at_idx" ON "inbound_messages"("from_phone_e164", "created_at");

-- CreateIndex
CREATE INDEX "inbound_messages_confirmation_id_created_at_idx" ON "inbound_messages"("confirmation_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_messages_provider_provider_message_id_key" ON "inbound_messages"("provider", "provider_message_id");

-- CreateIndex
CREATE INDEX "cylinders_serial_norm_idx" ON "cylinders"("serial_norm");

-- CreateIndex
CREATE UNIQUE INDEX "cylinders_maker_id_serial_norm_key" ON "cylinders"("maker_id", "serial_norm");

-- CreateIndex
CREATE INDEX "outbound_messages_recipient_id_idx" ON "outbound_messages"("recipient_id");

-- CreateIndex
CREATE INDEX "outbound_messages_to_phone_e164_created_at_idx" ON "outbound_messages"("to_phone_e164", "created_at");

-- AddForeignKey
ALTER TABLE "client_contacts" ADD CONSTRAINT "client_contacts_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cylinders" ADD CONSTRAINT "cylinders_maker_id_fkey" FOREIGN KEY ("maker_id") REFERENCES "cylinder_makers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "confirmation_recipients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "confirmation_recipients" ADD CONSTRAINT "confirmation_recipients_confirmation_id_fkey" FOREIGN KEY ("confirmation_id") REFERENCES "delivery_confirmations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "confirmation_recipients" ADD CONSTRAINT "confirmation_recipients_client_contact_id_fkey" FOREIGN KEY ("client_contact_id") REFERENCES "client_contacts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_confirmation_id_fkey" FOREIGN KEY ("confirmation_id") REFERENCES "delivery_confirmations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "confirmation_recipients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- (3) BACKFILLS [hand edit]. Each re-runnable (IS NULL guards); a no-op on an empty database.
-- B1 (change 2): the short take-back reasons trip_stops.notes has held since Inc 2. closeStop writes exactly
--    JSON.stringify({takeBackShort: {...}}), so the LIKE guard casts only those rows. The reason codes compared
--    here are TakeBackShortReason text from the JSON, not AlertType values.
UPDATE orders o
SET take_back_short_reason_code = s.reason_code,
    take_back_short_note        = s.note
FROM (
  SELECT DISTINCT ON (ts.order_id) ts.order_id,
         ts.notes::jsonb -> 'takeBackShort' ->> 'reasonCode'      AS reason_code,
         LEFT(ts.notes::jsonb -> 'takeBackShort' ->> 'note', 300) AS note
  FROM trip_stops ts
  WHERE ts.stop_type = 'DELIVERY' AND ts.status = 'DONE' AND ts.order_id IS NOT NULL
    AND ts.notes LIKE '{"takeBackShort":%'
  ORDER BY ts.order_id, ts.completed_at DESC NULLS LAST, ts.id DESC
) s
WHERE o.id = s.order_id
  AND o.take_back_short_reason_code IS NULL
  AND s.reason_code IN ('CUSTOMER_KEPT', 'CUSTOMER_HAD_NONE', 'OTHER');
-- B2 (change 6): who sent each existing message (shops and the office shared; drivers never sent). System texts stay NULL.
UPDATE outbound_messages om SET sent_by_role = u.role
FROM users u WHERE u.id = om.created_by_user_id AND om.sent_by_role IS NULL;
-- B3 (change 7): answers given before this release came on the order's own link.
UPDATE delivery_confirmations SET answer_source = 'LINK'
WHERE status = 'ANSWERED' AND answer_source IS NULL;
-- No alert is back-filled for an old "Customer had none" visit, and no no-answer mark for an old link (switches never back-fill).
-- No backfill for cylinders: every existing cylinder keeps its old label (no maker, no stamps).

-- (4) CHECK CONSTRAINTS [hand edit]. Prisma never diffs CHECKs, so later migrations keep them. All validated at
--     once (the new columns are NULL on every existing row) except where NOT VALID.
-- Order reasons: a note only with its reason code.
ALTER TABLE orders ADD CONSTRAINT orders_give_short_note_chk      CHECK (give_short_note IS NULL OR give_short_reason_code IS NOT NULL);
ALTER TABLE orders ADD CONSTRAINT orders_take_back_short_note_chk CHECK (take_back_short_note IS NULL OR take_back_short_reason_code IS NOT NULL);
-- A system mark (LINK_EXPIRED) has no user; a driver's mark always has one. Literals of the new enum are fine here.
ALTER TABLE delivery_confirmations ADD CONSTRAINT delivery_confirmations_no_answer_chk CHECK (
  (no_answer_at IS NULL) = (no_answer_source IS NULL)
  AND (no_answer_by_user_id IS NULL OR no_answer_at IS NOT NULL)
  AND (no_answer_source IS DISTINCT FROM 'DRIVER' OR no_answer_by_user_id IS NOT NULL));
-- How an answer came: only on an answered link; a recipient only with a recipient's link or reply.
ALTER TABLE delivery_confirmations ADD CONSTRAINT delivery_confirmations_attribution_chk CHECK (
  (answer_source IS NULL OR status = 'ANSWERED')
  AND (answered_recipient_id IS NULL OR (answer_source IS NOT NULL AND answer_source <> 'LINK')));
-- NOT VALID: a row of a user whose role later changed must not block the deploy; new rows are checked.
ALTER TABLE outbound_messages ADD CONSTRAINT outbound_messages_sent_by_role_chk CHECK (
  sent_by_role IS NULL OR sent_by_role::text IN ('DRIVER', 'DISTRIBUTOR', 'SUPER_ADMIN')) NOT VALID;
-- Customer numbers: Pakistani mobiles in E.164; the second number is never the main one.
ALTER TABLE clients ADD CONSTRAINT clients_second_phone_chk
  CHECK (second_phone IS NULL OR (second_phone ~ '^\+923[0-9]{9}$' AND second_phone <> phone));
ALTER TABLE client_contacts ADD CONSTRAINT client_contacts_phone_chk CHECK (phone_e164 ~ '^\+923[0-9]{9}$');
ALTER TABLE client_contacts ADD CONSTRAINT client_contacts_last_answer_chk CHECK ((last_answer IS NULL) = (last_answered_at IS NULL));
ALTER TABLE confirmation_recipients ADD CONSTRAINT confirmation_recipients_phone_chk CHECK (phone_e164 ~ '^\+923[0-9]{9}$');
-- A saved contact exactly for an OTHER recipient (a new enum of this file: literals are fine).
ALTER TABLE confirmation_recipients ADD CONSTRAINT confirmation_recipients_kind_chk CHECK ((kind = 'OTHER') = (client_contact_id IS NOT NULL));
-- Makers: a trimmed name, its matching key, and a short name of 2–6 capitals or digits, a letter first.
ALTER TABLE cylinder_makers ADD CONSTRAINT cylinder_makers_name_chk CHECK (char_length(name) BETWEEN 2 AND 60 AND name = btrim(name));
ALTER TABLE cylinder_makers ADD CONSTRAINT cylinder_makers_name_key_chk CHECK (name_key ~ '^[a-z0-9]{2,60}$');
ALTER TABLE cylinder_makers ADD CONSTRAINT cylinder_makers_short_name_chk CHECK (short_name ~ '^[A-Z][A-Z0-9]{1,5}$');
-- Cylinder identity: maker and matching serial come together; a cylinder with a maker has every stamp; every
-- cylinder can be found (by maker + serial, or by its old QR value).
ALTER TABLE cylinders ADD CONSTRAINT cylinders_maker_serial_chk CHECK ((maker_id IS NULL) = (serial_norm IS NULL));
ALTER TABLE cylinders ADD CONSTRAINT cylinders_serial_norm_chk
  CHECK (serial_norm IS NULL OR (serial_norm ~ '^[A-Z0-9]{3,30}$' AND char_length(serial) BETWEEN 3 AND 40));
ALTER TABLE cylinders ADD CONSTRAINT cylinders_stamps_chk CHECK (maker_id IS NULL OR (test_date IS NOT NULL AND tare_kg IS NOT NULL));
ALTER TABLE cylinders ADD CONSTRAINT cylinders_test_date_chk
  CHECK (test_date IS NULL OR (EXTRACT(DAY FROM test_date) = 1 AND test_date >= DATE '1970-01-01' AND test_date < DATE '2100-01-01'));
ALTER TABLE cylinders ADD CONSTRAINT cylinders_tare_chk CHECK (tare_kg IS NULL OR (tare_kg >= 1.0 AND tare_kg <= 150.0));
ALTER TABLE cylinders ADD CONSTRAINT cylinders_findable_chk CHECK (maker_id IS NOT NULL OR qr_code IS NOT NULL);
