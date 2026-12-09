import type { Address, IdName, IsoDateTime, UUID } from './common.types';
import type { ConfirmationResponse } from './confirmation.types';
import type { PriceStatus, PriceView } from './pricing.types';

/** The legacy customer shape. New screens read {@link ClientDto}. */
export interface Client {
  id: UUID;
  distributorId: UUID;
  name: string;
  phone: string;
  addresses: Address[];
}

/** A saved delivery address (addresses are add-only in the pilot). */
export interface ClientAddressDto {
  id: UUID;
  label: string;
  lat: number;
  lng: number;
  /** The active zone covering the pin now (live check); null when outside every active zone. */
  zone: IdName | null;
  /** From the same live check, then this distributor's price in that zone. */
  priceStatus: PriceStatus;
}

/** A row of `GET /clients` (a bare array, as today). Installed apps may also read legacy fields. */
export interface ClientDto {
  id: UUID;
  name: string;
  /** Normalised `+923XXXXXXXXX`; older rows that could not be fixed keep what was typed. */
  phone: string;
  /** b1208: the optional second mobile, E.164 (absent from an older server). */
  secondPhone?: string | null;
  area: string | null;
  notes: string | null;
  addresses: ClientAddressDto[];
}

/** `POST /clients`: the customer, the address saved with it, and that address's delivery price. */
export interface ClientCreateResult {
  client: { id: UUID; name: string; phone: string; area: string | null; notes: string | null; secondPhone?: string | null };
  address: { id: UUID; label: string; lat: number; lng: number; zone: IdName } | null;
  price: PriceView | null;
}

/** [Inc 2] `PATCH /clients/:id` (the owning distributor): the customer as `GET /clients` lists it. */
export interface ClientUpdateResult extends ClientDto {
  /**
   * @deprecated never sent from b1208; kept so 0.1.1 shop builds compile (U-26.7). It was true when the phone
   * changed while a confirmation was pending.
   */
  confirmationNeedsNewLink?: boolean;
}

/** b1208 (change 7): a saved "other person" of a customer (`GET /clients/:id/contacts`). */
export interface ClientContactDto {
  id: UUID;
  name: string;
  phoneE164: string;
  addedBy: { id: UUID; name: string } | null;
  addedAt: IsoDateTime;
  lastUsedAt: IsoDateTime | null;
  lastAnswer: { answer: ConfirmationResponse; at: IsoDateTime; orderShortCode: string | null } | null;
  /** The number now belongs to a staff login: it can't get links. */
  staff: boolean;
}

/** `POST /clients/:id/addresses`: the address passed the coverage check, so it has a zone and a price. */
export interface ClientAddressCreateResult {
  id: UUID;
  label: string;
  lat: number;
  lng: number;
  zone: IdName;
  price: PriceView;
  ok: true;
}
