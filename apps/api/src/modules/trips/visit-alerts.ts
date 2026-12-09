import { AlertSeverity, AlertStatus, AlertType, type Prisma } from '@prisma/client';
import type { CustomerHadNoneContext } from '@smartfleet/shared-types';
import type { AlertsService } from '../alerts/alerts.service';
import type { Tx } from '../orders/support/tx';

/** A visit's problems point at the order (`resourceType` / `resourceId`), as CUSTOMER_PROBLEM does. */
export const VISIT_ALERT_RESOURCE_TYPE = 'Order';

/**
 * b1208 (change 3, visit §2.5b): a visit finished short on take-back with "Customer had none" opens one
 * CUSTOMER_HAD_NONE problem (a case: WARNING, with the order's `distributorId`, so the owning shop lists it in
 * `GET /alerts/mine?type=CASES` and the office on Problems; only the office closes it, with a note). Raised in the
 * finish's transaction, so if it can't be raised the finish rolls back. One per order: an OPEN or ACKNOWLEDGED one is
 * refreshed instead (a finished stop never finishes again, so in practice this never happens). `expected` is the
 * effective expected take-back (U-12.6). The title and body are English fallbacks only: the apps read `context`.
 * Writes no audit row (raising a case never does) and moves no money.
 */
export async function raiseCustomerHadNone(alerts: AlertsService, tx: Tx, context: CustomerHadNoneContext): Promise<void> {
  await alerts.raise(
    {
      alertType: AlertType.CUSTOMER_HAD_NONE,
      severity: AlertSeverity.WARNING,
      title: `Customer had none: ${context.orderShortCode}`,
      body: `${context.driver.name} took back ${context.taken} of ${context.expected} on ${context.orderShortCode}: the customer had none.`,
      resourceType: VISIT_ALERT_RESOURCE_TYPE,
      resourceId: context.orderId,
      distributorId: context.distributorId,
      context: context as unknown as Prisma.InputJsonValue,
      dedupeKey: { resourceType: VISIT_ALERT_RESOURCE_TYPE, resourceId: context.orderId, alertType: AlertType.CUSTOMER_HAD_NONE },
      dedupeStatuses: [AlertStatus.OPEN, AlertStatus.ACKNOWLEDGED],
    },
    tx,
  );
}
