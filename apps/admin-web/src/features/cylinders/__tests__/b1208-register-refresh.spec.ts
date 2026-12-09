import { afterEach, describe, expect, it, jest } from '@jest/globals';
// The real classes (the mock below keeps every export of the package but the two hooks).
import { InfiniteQueryObserver, QueryClient, type InfiniteData } from '@tanstack/react-query';
import type { AdminCylinderRowDto, RegisterCylindersResult } from '@smartfleet/shared-types';
import { cylinderKeys, LEGACY_STOCK_KEYS, useAdminCylinders, useRegisterCylinders } from '../api';
import { stickersFor, stickersQuery } from '../stickers';

/**
 * The b1208 review's fix RV-WEB-3 (office website finding WEB-3): after Add cylinders, "Print stickers for these"
 * must list the new cylinders at once, and the stock counts must follow. The reviewer's probe
 * (`zz-rv4-stickers-stale.probe.ts`) with its expectations turned to the fixed behaviour: the exact options of
 * `useAdminCylinders` and `useRegisterCylinders` run with a real QueryClient set up as main.tsx sets it up.
 */

jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());
// The real client reads import.meta (Vite); the list's GET is a stand-in server.
jest.mock('../../../api/client', () => ({ api: { get: jest.fn(), post: jest.fn(), patch: jest.fn() } }));
jest.mock('@tanstack/react-query', () => {
  const actual = jest.requireActual<Record<string, unknown>>('@tanstack/react-query');
  const captured: { infinite?: unknown; queryClient?: unknown } = {};
  return {
    ...actual,
    useInfiniteQuery: (options: unknown) => {
      captured.infinite = options;
      return {};
    },
    useQueryClient: () => captured.queryClient,
    __captured: captured,
  };
});
// The options the page's hook gives useApiMutation, as written in cylinders/api.ts.
jest.mock('../../../api/useApiMutation', () => {
  const captured: { options?: Record<string, unknown> } = {};
  return {
    useApiMutation: (options: Record<string, unknown>) => {
      captured.options = options;
      return {};
    },
    __captured: captured,
  };
});

const client = jest.requireMock('../../../api/client') as { api: { get: jest.Mock } };
const captured = (jest.requireMock('@tanstack/react-query') as { __captured: { infinite?: unknown; queryClient?: QueryClient } }).__captured;
const mutationOptions = (jest.requireMock('../../../api/useApiMutation') as { __captured: { options?: Record<string, unknown> } }).__captured;
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

function row(id: string, serial: string): AdminCylinderRowDto {
  return {
    id,
    label: `FAS ${serial}`,
    cylinderTypeId: 's1',
    sizeLabel: '11.8 kg',
    state: 'FULL',
    stamps: { maker: { id: 'm1', name: 'Fast Gas', shortName: 'FAS' }, serial, testDate: '2025-12', tareKg: 13.5 },
    distributor: { id: 'd1', code: 'D1', businessName: 'Ahmed Gas' },
    addedAt: '2026-12-09T06:00:00.000Z',
  } as unknown as AdminCylinderRowDto;
}

/** main.tsx's query defaults. */
function appQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: false, networkMode: 'always' } } });
}

/** A page of `GET /admin/cylinders`. */
type ListPage = { items: AdminCylinderRowDto[]; nextCursor: string | null };

afterEach(() => {
  jest.restoreAllMocks();
});

describe('RV-WEB-3 adding cylinders refreshes Stickers and the stock counts', () => {
  it('CYL-021 RV-WEB-3 the register mutation refreshes on success: every cylinder list and the legacy stock counts', async () => {
    const queryClient = appQueryClient();
    captured.queryClient = queryClient;
    // What the screens hold: a Stickers list, a maker list, and the old screens' stock counts.
    queryClient.setQueryData(cylinderKeys.stickers({ distributorId: 'd1' }), { pages: [], pageParams: [] });
    queryClient.setQueryData(cylinderKeys.makers(false), []);
    queryClient.setQueryData(['inventory-by-store-all'], []);
    queryClient.setQueryData(['inventory-by-store-filtered', 'st1'], []);
    queryClient.setQueryData(['inventory-by-store-report'], []);
    queryClient.setQueryData(['transfer-stock', 'st1'], []);
    queryClient.setQueryData(['drivers'], []);

    useRegisterCylinders();
    const onSuccess = mutationOptions.options?.onSuccess as ((result: RegisterCylindersResult) => unknown) | undefined;
    expect(typeof onSuccess).toBe('function');
    onSuccess!({ items: [] });
    await flush();

    const invalidated = (key: readonly unknown[]) => queryClient.getQueryState(key)?.isInvalidated;
    expect(invalidated(cylinderKeys.stickers({ distributorId: 'd1' }))).toBe(true);
    expect(invalidated(cylinderKeys.makers(false))).toBe(true);
    expect(LEGACY_STOCK_KEYS.map((key) => key[0])).toEqual(['inventory-by-store-all', 'inventory-by-store-filtered', 'inventory-by-store-report', 'transfer-stock']);
    expect(invalidated(['inventory-by-store-all'])).toBe(true);
    expect(invalidated(['inventory-by-store-filtered', 'st1'])).toBe(true);
    expect(invalidated(['inventory-by-store-report'])).toBe(true);
    expect(invalidated(['transfer-stock', 'st1'])).toBe(true);
    // Nothing else.
    expect(invalidated(['drivers'])).toBe(false);
    queryClient.clear();
  });

  it('CYL-021 RV-WEB-3 "Print stickers for these" 20 s after the last Stickers list shows the new cylinders and can print them', async () => {
    const queryClient = appQueryClient();
    captured.queryClient = queryClient;
    let now = Date.parse('2026-12-09T06:00:00.000Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);

    const params = stickersQuery({ distributorId: 'd1', added: 'today', typedOnly: true }, '2026-12-09' as never);
    useAdminCylinders(params, true);
    const options = captured.infinite as ConstructorParameters<typeof InfiniteQueryObserver>[1];

    // 1. The first batch's "Print stickers for these": Stickers mounts and fetches.
    client.api.get.mockResolvedValue({ data: { items: [row('c1', '240225'), row('c2', '240226')], nextCursor: null } } as never);
    const first = new InfiniteQueryObserver(queryClient, options);
    const unsubscribe = first.subscribe(() => undefined);
    await flush();
    expect(client.api.get).toHaveBeenCalledTimes(1);
    unsubscribe(); // back to Add cylinders: Stickers unmounts

    // 2. 20 seconds later the second batch is added (c3, c4): the registration's success refreshes the lists.
    now += 20_000;
    useRegisterCylinders();
    (mutationOptions.options?.onSuccess as (result: RegisterCylindersResult) => unknown)({ items: [] });
    client.api.get.mockResolvedValue({
      data: { items: [row('c4', '240228'), row('c3', '240227'), row('c1', '240225'), row('c2', '240226')], nextCursor: null },
    } as never);

    // 3. "Print stickers for these": Stickers mounts again and reads the list again.
    const second = new InfiniteQueryObserver(queryClient, options);
    const unsubscribe2 = second.subscribe(() => undefined);
    await flush();
    expect(client.api.get).toHaveBeenCalledTimes(2);
    const data = second.getCurrentResult().data as InfiniteData<ListPage> | undefined;
    const rows = (data?.pages ?? []).flatMap((page) => page.items);
    expect(rows.map((r) => r.id)).toEqual(['c4', 'c3', 'c1', 'c2']);
    // The page ticks the new ids: both print.
    expect(stickersFor(rows, new Set(['c3', 'c4'])).map((sticker) => sticker.id)).toEqual(['c4', 'c3']);
    unsubscribe2();
    queryClient.clear();
  });
});
