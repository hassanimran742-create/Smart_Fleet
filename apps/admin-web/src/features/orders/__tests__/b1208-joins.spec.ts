import { describe, expect, it, jest } from '@jest/globals';
import type { OrderDto, TripDetailDto } from '@smartfleet/shared-types';
import i18n from '../../../i18n';
import { busyFromBoard, joinsLoadingTrip, loadingAt, onAnotherTrip, sameTripNames } from '../joins';

// The app's i18n reads `import.meta`; the test stands in a real i18next with the same English resources (hoisted).
jest.mock('../../../i18n', () => jest.requireActual<typeof import('../../../i18n/testing')>('../../../i18n/testing').i18nForTests());

const STORE_A = '00000000-0000-4000-8000-00000000000a';
const STORE_B = '00000000-0000-4000-8000-00000000000b';
const KASHIF = '00000000-0000-4000-8000-0000000000d1';
const IMRAN = '00000000-0000-4000-8000-0000000000d2';

type BoardRow = Pick<OrderDto, 'id' | 'status' | 'trip' | 'originStore'>;

function row(id: string, status: OrderDto['status'], driverId: string | null, storeId: string | null): BoardRow {
  return {
    id,
    status,
    trip: driverId ? { id: `trip-${driverId}`, status: 'IN_PROGRESS', driver: { id: driverId, name: 'Driver', phone: '+923001234567' }, vehicle: { plateNo: 'LEA-101' } } : null,
    originStore: storeId ? { id: storeId, name: 'Store', address: '' } : null,
  };
}

describe('OFF-024 the assign dialog knows which drivers have a trip still loading at the order\'s store', () => {
  it('OFF-024 an ASSIGNED order means its driver\'s trip still loads at its store; on the way it doesn\'t', () => {
    const busy = busyFromBoard([
      row('o1', 'ASSIGNED', KASHIF, STORE_A),
      row('o2', 'IN_TRANSIT', IMRAN, STORE_B),
      row('o3', 'ASSIGNED', null, STORE_A),
    ]);
    expect([...busy.keys()].sort()).toEqual([KASHIF, IMRAN].sort());
    expect([...(busy.get(KASHIF)?.loadingStoreIds ?? [])]).toEqual([STORE_A]);
    expect([...(busy.get(IMRAN)?.loadingStoreIds ?? [])]).toEqual([]);
    expect(loadingAt(KASHIF, STORE_A, busy)).toBe(true);
    expect(loadingAt(KASHIF, STORE_B, busy)).toBe(false);
    expect(loadingAt(IMRAN, STORE_B, busy)).toBe(false);
    expect(loadingAt(KASHIF, null, busy)).toBe(false);
    expect(loadingAt(KASHIF, STORE_A, undefined)).toBe(false);
  });

  it('OFF-024 "Add to Kashif\'s trip" only when the order\'s start store is where his trip loads', () => {
    const busy = busyFromBoard([row('o1', 'ASSIGNED', KASHIF, STORE_A)]);
    expect(joinsLoadingTrip({ originStore: { id: STORE_A } }, KASHIF, busy)).toBe(true);
    expect(joinsLoadingTrip({ originStore: { id: STORE_B } }, KASHIF, busy)).toBe(false);
    expect(joinsLoadingTrip({ originStore: null }, KASHIF, busy)).toBe(false);
    expect(joinsLoadingTrip({ originStore: { id: STORE_A } }, IMRAN, busy)).toBe(false);
    // The words of the card, the button and the toast (trips §2.8).
    expect(i18n.t('orders:assign.vanLoading', { plate: 'LEA-101' })).toBe('Van LEA-101 · loading here');
    expect(i18n.t('orders:assign.confirmJoin', { driver: 'Kashif' })).toBe("Add to Kashif's trip");
    expect(i18n.t('orders:assign.toastJoined', { no: 'AG-0142', driver: 'Kashif' })).toBe("AG-0142 added to Kashif's trip");
    expect(i18n.t('orders:assign.toast', { no: 'AG-0142', driver: 'Kashif' })).toBe('AG-0142 assigned to Kashif');
  });

  it('OFF-024 "on a trip" leaves out the order itself (a change of driver)', () => {
    const busy = busyFromBoard([row('o1', 'ASSIGNED', KASHIF, STORE_A)]);
    expect(onAnotherTrip(KASHIF, 'o1', busy)).toBe(false);
    expect(onAnotherTrip(KASHIF, 'o9', busy)).toBe(true);
    expect(onAnotherTrip(IMRAN, 'o9', busy)).toBe(false);
  });

  it('OFF-024 "Same trip: Sana, Usman" names the other customers while the trip is open, never a cancelled one', () => {
    const trip = {
      status: 'IN_PROGRESS',
      orders: [
        { id: 'me', status: 'ASSIGNED', client: { id: 'c0', name: 'Bilal', phone: '', address: null, area: null } },
        { id: 'o2', status: 'IN_TRANSIT', client: { id: 'c1', name: 'Sana', phone: '', address: null, area: null } },
        { id: 'o3', status: 'CANCELLED', client: { id: 'c2', name: 'Ali', phone: '', address: null, area: null } },
        { id: 'o4', status: 'DELIVERED', client: { id: 'c3', name: 'Usman', phone: '', address: null, area: null } },
      ],
    } as unknown as Pick<TripDetailDto, 'status' | 'orders'>;
    expect(sameTripNames('me', trip)).toEqual(['Sana', 'Usman']);
    expect(i18n.t('orders:drawer.sameTrip', { names: sameTripNames('me', trip).join(', ') })).toBe('Same trip: Sana, Usman');
    expect(sameTripNames('me', { ...trip, status: 'COMPLETED' })).toEqual([]);
    expect(sameTripNames('me', undefined)).toEqual([]);
  });
});
