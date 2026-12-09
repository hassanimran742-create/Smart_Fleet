/**
 * b1208 (change 8, cylinders.md §5.8): the pilot setup file's makers and its two stock forms (SET-015, the unit
 * part; the run itself is in apps/api/test/inc3/setup/pilot-setup.e2e-spec.ts). The CLI adds what needs the whole
 * file or shared-utils: stock by count only with `--test`, the serials normalised, the test months in range and a
 * shop code never a maker's short name (apps/api/test/inc3/setup/pilot-cli.spec.ts).
 */
import { isListedStock, parseRequest, pilotSetupFileSchema, type FieldIssue, type PilotSetupFile } from '..';

const box = (minLng: number, minLat: number, maxLng: number, maxLat: number) => ({
  type: 'MultiPolygon',
  coordinates: [[[[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]]]],
});

/** A small valid file: one zone, one shop, one size, two makers, both stock forms. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function file(over: Record<string, any> = {}): Record<string, any> {
  return {
    city: { name: 'Lahore' },
    zones: [{ name: 'North', shape: box(74.2, 31.5, 74.25, 31.55) }],
    distributors: [
      {
        code: 'AG',
        businessName: 'Ahmed Gas',
        phone: '0321 1234567',
        store: { name: 'Ahmed Gas Store', address: 'Main Boulevard', lat: 31.52, lng: 74.22 },
      },
    ],
    cylinderTypes: [{ code: 'STD_11_8KG', name: '11.8 kg', weightKg: 11.8 }],
    makers: [
      { name: 'Alpha Cylinders', shortName: 'alp' },
      { name: 'Beta Cylinders', shortName: 'BET' },
    ],
    stock: [
      { distributor: 'AG', cylinderType: 'STD_11_8KG', count: 20 },
      {
        distributor: 'AG',
        cylinders: [
          { maker: 'ALP', serial: '240225', cylinderType: 'STD_11_8KG', testDate: '2025-12', tareKg: 13.5 },
          { maker: 'bet', serial: '240225', cylinderType: 'STD_11_8KG', testDate: '2025-12', tareKg: 13.8 },
        ],
      },
    ],
    ...over,
  };
}

function ok(input: unknown): PilotSetupFile {
  const result = parseRequest(pilotSetupFileSchema, input);
  if (!result.success) throw new Error(`expected success, got ${JSON.stringify(result.fields)}`);
  return result.data;
}

function fields(input: unknown): FieldIssue[] {
  const result = parseRequest(pilotSetupFileSchema, input);
  if (result.success) throw new Error('expected a failure');
  return result.fields;
}

describe('SET-015 the pilot setup file: makers and the two stock forms (b1208)', () => {
  it('SET-015 reads the makers (short names upper-cased) and both stock forms, with their defaults', () => {
    const parsed = ok(file());
    expect(parsed.makers).toEqual([
      { name: 'Alpha Cylinders', shortName: 'ALP' },
      { name: 'Beta Cylinders', shortName: 'BET' },
    ]);
    const [count, listed] = parsed.stock;
    expect(isListedStock(count)).toBe(false);
    expect(count).toEqual({ distributor: 'AG', cylinderType: 'STD_11_8KG', count: 20, state: 'FULL' });
    expect(isListedStock(listed)).toBe(true);
    expect(listed).toEqual({
      distributor: 'AG',
      state: 'FULL',
      cylinders: [
        { maker: 'ALP', serial: '240225', cylinderType: 'STD_11_8KG', testDate: '2025-12', tareKg: 13.5 },
        { maker: 'BET', serial: '240225', cylinderType: 'STD_11_8KG', testDate: '2025-12', tareKg: 13.8 },
      ],
    });
    // A file written before b1208 has no makers: an empty list.
    const old = file();
    delete old.makers;
    old.stock = [old.stock[0]];
    expect(ok(old).makers).toEqual([]);
  });

  it('SET-015 names a problem of a listed cylinder at its own field', () => {
    const cylinder = (over: Record<string, unknown>) => {
      const json = file();
      Object.assign(json.stock[1].cylinders[0], over);
      return fields(json);
    };
    expect(cylinder({ tareKg: 13.25 })).toEqual([{ path: 'stock.1.cylinders.0.tareKg', code: 'INVALID_TARE' }]);
    expect(cylinder({ tareKg: '13.5' })).toEqual([{ path: 'stock.1.cylinders.0.tareKg', code: 'INVALID_TARE' }]);
    expect(cylinder({ testDate: '12/2025' })).toEqual([{ path: 'stock.1.cylinders.0.testDate', code: 'INVALID_TEST_DATE' }]);
    expect(cylinder({ maker: 'fast gas' })).toEqual([{ path: 'stock.1.cylinders.0.maker', code: 'INVALID_FORMAT' }]);
    expect(cylinder({ colour: 'red' })).toEqual([{ path: 'stock.1.cylinders.0', code: 'NOT_ALLOWED' }]);
    const missing = file();
    delete missing.stock[1].cylinders[1].serial;
    expect(fields(missing)).toEqual([{ path: 'stock.1.cylinders.1.serial', code: 'REQUIRED' }]);
    const none = file();
    none.stock[1].cylinders = [];
    expect(fields(none)).toEqual([{ path: 'stock.1.cylinders', code: 'TOO_FEW_ITEMS', params: { min: 1 } }]);
    // The count form keeps its own rules: a count with a cylinders list is the cylinders form, refused for its keys.
    const mixed = file();
    mixed.stock[0].cylinders = mixed.stock[1].cylinders;
    expect(fields(mixed)).toEqual([{ path: 'stock.0', code: 'NOT_ALLOWED' }]);
    const badCount = file();
    badCount.stock[0].count = 0;
    expect(fields(badCount)).toEqual([{ path: 'stock.0.count', code: 'TOO_SMALL', params: { min: 1 } }]);
  });

  it('SET-015 a listed cylinder names a maker and a size of the file, and its maker + serial once', () => {
    const json = file();
    json.stock[1].cylinders.push(
      { maker: 'FAS', serial: '1', cylinderType: 'STD_11_8KG', testDate: '2025-12', tareKg: 13 },
      { maker: 'ALP', serial: '9', cylinderType: 'STD_15KG', testDate: '2025-12', tareKg: 15.1 },
      { maker: 'ALP', serial: '24-02-25', cylinderType: 'STD_11_8KG', testDate: '2026-01', tareKg: 13.5 },
    );
    expect(fields(json)).toEqual([
      { path: 'stock.1.cylinders.2.maker', code: 'INVALID_CHOICE' },
      { path: 'stock.1.cylinders.3.cylinderType', code: 'INVALID_CHOICE' },
      { path: 'stock.1.cylinders.4.serial', code: 'DUPLICATE_ITEM' },
    ]);
  });

  it('SET-015 makers are unique by short name and by name key, at most 50', () => {
    // Only the makers here (no listed stock naming them).
    expect(fields(file({ stock: [], makers: [{ name: 'Alpha Cylinders', shortName: 'ALP' }, { name: 'Another', shortName: 'alp' }] }))).toEqual([
      { path: 'makers.1.shortName', code: 'DUPLICATE_ITEM' },
    ]);
    expect(fields(file({ stock: [], makers: [{ name: 'Alpha Cylinders', shortName: 'ALP' }, { name: ' alpha-CYLINDERS ', shortName: 'BET' }] }))).toEqual([
      { path: 'makers.1.name', code: 'DUPLICATE_ITEM' },
    ]);
    expect(fields(file({ stock: [], makers: [{ name: 'Alpha Cylinders', shortName: '1AB' }, { name: 'Beta Cylinders', shortName: 'BET' }] }))).toEqual([
      { path: 'makers.0.shortName', code: 'INVALID_FORMAT' },
    ]);
    const many = Array.from({ length: 51 }, (_, i) => ({ name: `Maker ${i}`, shortName: `M${i}` }));
    expect(fields(file({ makers: many, stock: [] }))).toEqual([{ path: 'makers', code: 'TOO_MANY_ITEMS', params: { max: 50 } }]);
  });

  it('SET-015 the count form is still unique per shop and size, and the listed form may repeat a shop', () => {
    const json = file();
    json.stock.push({ distributor: 'AG', cylinderType: 'STD_11_8KG', count: 3 });
    json.stock.push({ distributor: 'AG', cylinders: [{ maker: 'ALP', serial: '240226', cylinderType: 'STD_11_8KG', testDate: '2025-12', tareKg: 13.6 }] });
    expect(fields(json)).toEqual([{ path: 'stock.2.cylinderType', code: 'DUPLICATE_ITEM' }]);
    json.stock.splice(2, 1);
    expect(ok(json).stock).toHaveLength(3);
  });
});
