import type {
  ConfirmationRecipientInput,
  ConfirmationRecipientOption,
  ConfirmationSendResult,
  ConfirmationView,
} from '@smartfleet/shared-types';
import { create } from 'zustand';
import { api, withIdempotencyKey } from '../../../api/client';

/**
 * b1208 (confirm §2.4, contacts §2.8, U-21, U-24): the driver's customer-confirmation routes. Every one is behind
 * `confirmation.enabled` (403 FEATURE_DISABLED, `X-Feature-Disabled: confirmations`) and only for the trip's own
 * driver (404 for anyone else); the writes only while his trip is open (409 SCAN_TRIP_CLOSED). No money.
 */

/** `GET /orders/:id/confirmation`: the view for the driver (no comment, no send log; the picker's rows). */
export async function fetchConfirmation(orderId: string): Promise<ConfirmationView> {
  const { data } = await api.get<ConfirmationView>(`/orders/${orderId}/confirmation`);
  return data;
}

/**
 * `POST /orders/:id/confirmation/send` `{ channel, recipient }`, with one Idempotency-Key per intent (a retry after a
 * lost answer replays it, never a second send). WhatsApp answers its `whatsappUrl` (the recipient's own link in the
 * message); a text answers nothing to open. 409 CONFIRM_SEND_LIMIT `{limit, used}`, CONFIRM_CLOSED,
 * SCAN_TRIP_CLOSED, CONFLICT_STALE_STATE (the second number or the person is gone), CLIENT_PHONE_IS_STAFF; 400
 * CLIENT_PHONE_INVALID `{field: 'phone'}`.
 */
export async function sendConfirmation(
  orderId: string,
  body: { channel: 'WHATSAPP' | 'SMS'; recipient: ConfirmationRecipientInput },
  idempotencyKey: string,
): Promise<ConfirmationSendResult> {
  const { data } = await api.post<ConfirmationSendResult>(`/orders/${orderId}/confirmation/send`, body, withIdempotencyKey(idempotencyKey));
  return data;
}

/**
 * `POST /orders/:id/confirmation/no-answer` `{}`: "Finish without answer". Answers the view (a repeat:
 * `X-Already-Applied`). 409 CONFIRM_ALREADY_ANSWERED `{currentStatus}` when the customer answered meanwhile.
 */
export async function finishWithoutAnswer(orderId: string): Promise<ConfirmationView> {
  const { data } = await api.post<ConfirmationView>(`/orders/${orderId}/confirmation/no-answer`, {});
  return data;
}

/**
 * `POST /orders/:id/confirmation/recipients` (the "Someone else" sheet): resolves and saves the person on the
 * customer, sending nothing; answers their row. 400 CLIENT_PHONE_INVALID, 409 CLIENT_PHONE_IS_STAFF (under the
 * number), 409 CONFIRM_CLOSED, 409 SCAN_TRIP_CLOSED, 429.
 */
export async function pickRecipient(orderId: string, input: ConfirmationRecipientInput): Promise<ConfirmationRecipientOption> {
  const { data } = await api.post<ConfirmationRecipientOption>(`/orders/${orderId}/confirmation/recipients`, input);
  return data;
}

/**
 * The driver's own pick of who gets the link, per order, kept for the app run (confirm §2.7): picking a listed row
 * is local (no call), and a person added through "Someone else" is kept as the server answered them.
 */
export const useRecipientChoice = create<{
  byOrder: Readonly<Record<string, ConfirmationRecipientOption>>;
  choose: (orderId: string, option: ConfirmationRecipientOption) => void;
  forget: (orderId: string) => void;
}>((set) => ({
  byOrder: {},
  choose: (orderId, option) => set((state) => ({ byOrder: { ...state.byOrder, [orderId]: option } })),
  forget: (orderId) =>
    set((state) => {
      if (!state.byOrder[orderId]) return state;
      const byOrder = { ...state.byOrder };
      delete byOrder[orderId];
      return { byOrder };
    }),
}));
