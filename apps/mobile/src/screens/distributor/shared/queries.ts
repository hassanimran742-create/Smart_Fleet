import { useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query';
import type { ClientContactDto, ClientDto, CylinderMakerDto, OrderDto, OrderListTab, Page, StoreStockDto } from '@smartfleet/shared-types';
import type { ApiError } from '../../../api/errors';
import { qk } from '../../../api/keys';
import {
  fetchClientContacts,
  fetchClients,
  fetchCylinderMakers,
  fetchCylinderTypes,
  fetchOrdersPage,
  fetchStoreStock,
  type CylinderTypeRow,
} from './api';
import { CYLINDER_TYPES_STALE_MS, shopKeys } from './keys';

/**
 * The shop's shared queries. Every screen that reads a key reads it through here, with the same
 * options, so the cache holds one shape per key: My orders, Home's active rows and the customer
 * list's "Recent" all share `qk.orders.list(tab)` (UX_MOBILE Appendix C).
 */

export type OrderPages = InfiniteData<Page<OrderDto>>;

/**
 * `GET /orders?tab=active|done`, page by page (S10). Pass `refetchInterval` to poll while on screen,
 * and `enabled: false` to read only what is cached.
 */
export function useOrderPages(tab: OrderListTab, options: { refetchInterval?: number | false; enabled?: boolean } = {}) {
  return useInfiniteQuery<Page<OrderDto>, ApiError, OrderPages, ReturnType<typeof qk.orders.list>, string | null>({
    queryKey: qk.orders.list(tab),
    queryFn: ({ pageParam }) => fetchOrdersPage(tab, pageParam),
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: options.refetchInterval ?? false,
    enabled: options.enabled ?? true,
  });
}

/** The newest orders of a list: its first page, or undefined before it has loaded. */
export function firstPageOf(data: OrderPages | undefined): OrderDto[] | undefined {
  return data?.pages[0]?.items;
}

/** `GET /clients`: the shop's customers with each address's live price status. */
export function useClients(options: { enabled?: boolean } = {}) {
  return useQuery<ClientDto[], ApiError>({ queryKey: qk.clients, queryFn: fetchClients, enabled: options.enabled ?? true });
}

/** `GET /cylinder-types`: the sizes a shop can order or refill. Rarely changes. */
export function useCylinderTypes() {
  return useQuery<CylinderTypeRow[], ApiError>({
    queryKey: shopKeys.cylinderTypes,
    queryFn: fetchCylinderTypes,
    staleTime: CYLINDER_TYPES_STALE_MS,
  });
}

/**
 * b1208 (change 8) `GET /cylinder-makers`: the makers a batch picks from. The app's usual freshness, not the
 * sizes' 10 minutes: after "Maker not here? Call office" the office adds the maker while the shop waits, and the
 * list must show it as soon as the app comes back from the call (a stale query refetches on return).
 */
export function useCylinderMakers() {
  return useQuery<CylinderMakerDto[], ApiError>({
    queryKey: shopKeys.cylinderMakers,
    queryFn: fetchCylinderMakers,
  });
}

/** b1208 (change 8) `GET /store/stock` (S21). */
export function useStoreStock() {
  return useQuery<StoreStockDto, ApiError>({ queryKey: shopKeys.storeStock, queryFn: fetchStoreStock });
}

/** b1208 (change 7) `GET /clients/:id/contacts` (S15b's "Other people"). */
export function useClientContacts(clientId: string, options: { enabled?: boolean } = {}) {
  return useQuery<ClientContactDto[], ApiError>({
    queryKey: shopKeys.clientContacts(clientId),
    queryFn: () => fetchClientContacts(clientId),
    enabled: options.enabled ?? true,
  });
}
