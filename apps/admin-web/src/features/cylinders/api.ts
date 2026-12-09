import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  AdminCylinderRowDto,
  CylinderHistoryDto,
  CylinderMakerDto,
  RegisterCylindersResult,
  StampedCylinderDto,
} from '@smartfleet/shared-types';
import type {
  CreateCylinderMakerInput,
  CylinderStampsInput,
  RegisterCylindersInput,
  UpdateCylinderMakerInput,
} from '@smartfleet/shared-validation';
import { api } from '../../api/client';
import { toApiError } from '../../api/errors';
import { qk } from '../../api/keys';
import { useApiMutation } from '../../api/useApiMutation';

/**
 * A cylinder's holder and moves (`GET /cylinders/:code/history`, API_CONTRACT §9.4): Find cylinder, and
 * the check of each number named in the office's manual delivery. The office passes the QR value or the
 * full number (AG-C0042); no match is 404 NOT_FOUND.
 *
 * b1208 (change 8, API_CONTRACT §11.8): a label ("FAS 240225") or a stamped serial ("240225") is looked up as sent;
 * a serial two makers share is 409 `CYLINDER_PICK_MAKER {serial, makers}`. Also the makers (`/cylinder-makers`),
 * the office's registration (`POST /cylinders/register`), stamps (`PATCH /cylinders/:id/stamps`) and the Stickers
 * list (`GET /admin/cylinders`). None of these moves money.
 */

export const cylinderKeys = {
  all: ['cylinders'] as const,
  history: (code: string) => ['cylinders', 'history', code] as const,
  makers: (includeArchived: boolean) => ['cylinders', 'makers', includeArchived] as const,
  stickers: (params: Record<string, unknown>) => ['cylinders', 'stickers', params] as const,
};

async function getHistory(code: string, signal?: AbortSignal): Promise<CylinderHistoryDto> {
  return (await api.get<CylinderHistoryDto>(`/cylinders/${encodeURIComponent(code)}/history`, { signal })).data;
}

/**
 * The first of `codes` that finds a cylinder (b1208: a bare number may be a serial or an old number, `lookupCodes`);
 * a not-found on the last one, or any other refusal, is thrown.
 */
async function getFirstHistory(codes: readonly string[], signal?: AbortSignal): Promise<CylinderHistoryDto> {
  for (const [index, code] of codes.entries()) {
    try {
      return await getHistory(code, signal);
    } catch (error) {
      if (index < codes.length - 1 && toApiError(error).is('NOT_FOUND')) continue;
      throw error;
    }
  }
  throw new Error('no code to look up');
}

/** The Find cylinder page: `number` as searched, then the other ways to read it (`fallbacks`). */
export function useCylinderHistory(number: string, fallbacks: readonly string[] = []) {
  const codes = [number, ...fallbacks.filter((code) => code !== number)];
  return useQuery({
    queryKey: [...cylinderKeys.history(number), ...fallbacks] as const,
    queryFn: ({ signal }) => getFirstHistory(codes, signal),
    enabled: number.length > 0,
    refetchOnWindowFocus: true,
  });
}

/** One lookup outside a component's render (each chip of the manual delivery dialog). */
export function fetchCylinderHistory(queryClient: QueryClient, code: string): Promise<CylinderHistoryDto> {
  return queryClient.fetchQuery({
    queryKey: cylinderKeys.history(code),
    queryFn: ({ signal }) => getHistory(code, signal),
    // A cylinder moves often: an answer older than a few seconds is checked again.
    staleTime: 5_000,
  });
}

/** A cylinder size (`GET /cylinder-types`): "11.8 kg" from its weight. */
export interface CylinderSize {
  id: string;
  code: string;
  name: string;
  /** A decimal on the wire ("11.80"). */
  weightKg: string | number;
}

/** `GET /cylinder-types`: the sizes, for the batch and the stamps' Size. */
export function useCylinderSizes() {
  return useQuery({
    queryKey: qk.cylinderTypes.list(),
    queryFn: async ({ signal }) => (await api.get<CylinderSize[]>('/cylinder-types', { signal })).data,
    staleTime: 5 * 60_000,
  });
}

/**
 * `GET /cylinder-makers` (office: with `cylinders` and `shortNameLocked`): the active makers, or every maker with
 * `includeArchived` (active first, by name).
 */
export function useCylinderMakers(includeArchived = false) {
  return useQuery({
    queryKey: cylinderKeys.makers(includeArchived),
    queryFn: async ({ signal }) =>
      (await api.get<CylinderMakerDto[]>('/cylinder-makers', { params: includeArchived ? { includeArchived: true } : {}, signal })).data,
    staleTime: 30_000,
  });
}

/** After a maker changes: both maker lists (the Makers page and the pickers). */
export function useInvalidateMakers(): () => Promise<void> {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: [...cylinderKeys.all, 'makers'] });
}

/** `POST /cylinder-makers { name, shortName }` (201; the same maker again is 200 `X-Already-Applied`). */
export function useCreateMaker() {
  return useApiMutation({
    mutationFn: (body: CreateCylinderMakerInput) => api.post<CylinderMakerDto>('/cylinder-makers', body).then((r) => r.data),
  });
}

/** `PATCH /cylinder-makers/:id { name?, shortName?, isActive? }`: rename, change the short name, archive or restore. */
export function useUpdateMaker() {
  return useApiMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateCylinderMakerInput }) =>
      api.patch<CylinderMakerDto>(`/cylinder-makers/${encodeURIComponent(id)}`, body).then((r) => r.data),
  });
}

/**
 * The old screens' stock counts that new cylinders change: In stores (all stores, one store), the reports' stock and
 * the transfers' "from" stock. Their keys are the legacy flat ones (`api/keys.ts`), matched as prefixes.
 */
export const LEGACY_STOCK_KEYS = [
  ['inventory-by-store-all'],
  ['inventory-by-store-filtered'],
  ['inventory-by-store-report'],
  ['transfer-stock'],
] as const;

/**
 * After cylinders are added (b1208 review RV-WEB-3): every cylinder list (Stickers, a maker's count and locked short
 * name, Find cylinder) and the legacy stock counts are read again, so "Print stickers for these" lists the new ones
 * at once. Not awaited: the result card never waits for the refetches.
 */
export function invalidateAfterRegister(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: cylinderKeys.all });
  for (const queryKey of LEGACY_STOCK_KEYS) void queryClient.invalidateQueries({ queryKey });
}

/**
 * `POST /cylinders/register` (office, with `distributorId`): a batch into the distributor's store. A conflict on
 * any row is 409 `CYLINDER_ALREADY_REGISTERED` and nothing is added; all already there is 200 `X-Already-Applied`.
 * A success refreshes the cylinder lists and the stock counts (`invalidateAfterRegister`).
 */
export function useRegisterCylinders() {
  const queryClient = useQueryClient();
  return useApiMutation({
    mutationFn: (body: RegisterCylindersInput) => api.post<RegisterCylindersResult>('/cylinders/register', body).then((r) => r.data),
    onSuccess: () => invalidateAfterRegister(queryClient),
  });
}

/** `PATCH /cylinders/:id/stamps`: add an old cylinder's stamps, or fix them (the office gives a reason). */
export function useSaveStamps(cylinderId: string) {
  return useApiMutation({
    mutationFn: (body: CylinderStampsInput) =>
      api.patch<StampedCylinderDto>(`/cylinders/${encodeURIComponent(cylinderId)}/stamps`, body).then((r) => r.data),
  });
}

/** A page of `GET /admin/cylinders`. */
interface AdminCylindersPage {
  items: AdminCylinderRowDto[];
  nextCursor: string | null;
}

/** `GET /admin/cylinders?distributorId&addedFrom&typed&limit&cursor` (newest first), with "Load more". */
export function useAdminCylinders(params: Record<string, string | number | boolean | undefined>, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: cylinderKeys.stickers(params),
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) =>
      (await api.get<AdminCylindersPage>('/admin/cylinders', { params: { ...params, cursor: pageParam ?? undefined }, signal })).data,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    enabled,
  });
}
