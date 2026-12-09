/**
 * Customer confirmation [Inc 2] (docs/pilot/CUSTOMER_PAGE.md, API_CONTRACT §5.9 and §9.7, ADR-15): the
 * cross-lane entry point. Every name other lanes and tests import is re-exported here, and the global
 * module is defined here, so app.module.ts keeps its import.
 *
 * - confirmation.contract.ts: `ConfirmationService` (abstract class, also the DI token) and its types.
 * - confirmation-token.ts: the link-token rules (CUSTOMER_PAGE §2).
 * - confirmation.service.ts: `ConfirmationServiceImpl`, the real service.
 * - confirmation.controller.ts: `GET /orders/:id/confirmation`, `…/send`, `…/no-answer`, `…/share`, `…/new-link`.
 * - public/: the `/c/:token` page (controller, page service, limits, the HTML error filter).
 * - page/: the page's templates, copy, tokens and icons.
 * - confirmation-expiry.job.ts: every 15 minutes, PENDING past `expires_at` → EXPIRED.
 * - b1208: confirmation-access.ts (who may reach a confirmation, the row lock), confirmation-view.ts (the view and
 *   its role rules), confirm-send.service.ts (the driver's and the office's sends), no-answer.service.ts ("Finish
 *   without answer", the trip-end net, the U-17 auto-close), confirm-message.ts (the words), send-log.ts (the log,
 *   the driver's count, the office's flood guard), recipients/ (who a link goes to), sms-replies/ (text replies:
 *   the webhook, the parser, the test-mode simulation).
 *
 * A record only: nothing in this module reaches the wallet or the ledger.
 */
import { forwardRef, Global, Module } from '@nestjs/common';
import { ConfirmationAccess } from './confirmation-access';
import { ConfirmationExpiryJob } from './confirmation-expiry.job';
import { ConfirmationViews } from './confirmation-view';
import { ConfirmationController } from './confirmation.controller';
import { ConfirmationService } from './confirmation.contract';
import { ConfirmationServiceImpl } from './confirmation.service';
import { ConfirmSendService } from './confirm-send.service';
import { NoAnswerService } from './no-answer.service';
import { PageLimits } from './public/page-limits';
import { PublicConfirmController } from './public/public-confirm.controller';
import { PublicPageExceptionFilter } from './public/public-page.filter';
import { PublicPageService } from './public/public-page.service';
import { ConfirmationRecipientsController } from './recipients/recipients.controller';
import { ConfirmationRecipientsService } from './recipients/recipients.service';
import { SmsRepliesController } from './sms-replies/sms-replies.controller';
import { SmsRepliesService } from './sms-replies/sms-replies.service';

export * from './confirmation.contract';
export * from './confirmation-token';
export { ConfirmationServiceImpl, effectiveStatus, reachOf, QUEUED_LOST_AFTER_MS, type FoundLink, type LinkRow } from './confirmation.service';
export { ConfirmationAccess, OPEN_TRIP_STATUSES } from './confirmation-access';
export { ConfirmationViews, REPLY_LOG_LIMIT } from './confirmation-view';
export { assertSameSend, ConfirmSendService, type SendInput } from './confirm-send.service';
export { shareMessage, smsMessage } from './confirm-message';
export { AUTO_CLOSE_ACTOR, AUTO_CLOSE_NOTE, EXPIRY_JOB_ACTOR, NO_ANSWER_AUTO_CLOSE_SOURCES, NoAnswerService } from './no-answer.service';
export {
  assertOfficeFlood,
  countDriverSends,
  OFFICE_SENDS_PER_HOUR,
  SEND_LOG_LIMIT,
  sendChannelOf,
  sendRoleOf,
  sendStateOf,
  toSendDto,
  type SendLogContext,
  type SendRow,
} from './send-log';
export { answeredByOf, ConfirmationRecipientsService, type RecipientOptions, type ResolvedRecipient } from './recipients/recipients.service';
export { parseSmsReply, type ParsedReply } from './sms-replies/sms-reply-parse';
export { REPLY_MATCH_DAYS, SmsRepliesService, type ReceiveInput, type ReceiveResult } from './sms-replies/sms-replies.service';
export { INBOUND_BAD_SECRETS, SmsRepliesController } from './sms-replies/sms-replies.controller';
export { buildSnapshot, readSnapshot, sizeLabel, snapshotCounts, type SnapshotInput } from './confirmation-snapshot';
export { confirmationPath, confirmationUrl, publicLinkBase, smsUrl, telHref, waMeNumber, whatsappUrl } from './confirmation-links';
export { CONFIRMATION_EXPIRY_JOB, ConfirmationExpiryJob } from './confirmation-expiry.job';
export { CONFIRM_PAGE_PREFIX_EXCLUDE, PublicConfirmController } from './public/public-confirm.controller';
export { PublicPageExceptionFilter, pageForError } from './public/public-page.filter';
export { PAGE_HEADERS } from './public/page-response';
export { PAGE_LIMITS } from './public/page-limits';

/**
 * b1208 (change 7): `ClientsModule`, for `ClientContactsService` (the recipients' saved people). A lazy reference:
 * clients.service.ts imports this file for `ConfirmationService`, so a static import of the clients module here
 * would close a require cycle and could leave either name undefined while the files load.
 */
function clientsModule(): typeof import('../clients/clients.module').ClientsModule {
  // eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-require-imports
  return (require('../clients/clients.module') as typeof import('../clients/clients.module')).ClientsModule;
}

/** Global, so the scan, trips and orders modules inject `ConfirmationService` without importing this module. */
@Global()
@Module({
  imports: [forwardRef(() => clientsModule())],
  controllers: [ConfirmationController, ConfirmationRecipientsController, SmsRepliesController, PublicConfirmController],
  providers: [
    ConfirmationAccess,
    ConfirmationRecipientsService,
    ConfirmationViews,
    NoAnswerService,
    ConfirmSendService,
    ConfirmationServiceImpl,
    { provide: ConfirmationService, useExisting: ConfirmationServiceImpl },
    SmsRepliesService,
    ConfirmationExpiryJob,
    PageLimits,
    PublicPageService,
    PublicPageExceptionFilter,
  ],
  exports: [ConfirmationService, ConfirmationServiceImpl, NoAnswerService, ConfirmSendService, ConfirmationRecipientsService],
})
export class ConfirmationModule {}
