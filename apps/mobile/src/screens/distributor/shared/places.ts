/**
 * Free place search through OpenStreetMap Nominatim (no key; it asks for an identifying User-Agent),
 * kept from the first Add client screen. It only moves the map: the delivery spot is always the pin,
 * and the server decides its zone and price.
 *
 * The OSMF usage policy (operations.osmfoundation.org/policies/nominatim/) forbids searching as the user
 * types and allows at most 1 request a second per application: the screen searches only when the user
 * taps Search, and `searchPlaces` keeps this phone's searches at least a second apart.
 */
export interface PlaceResult {
  key: string;
  name: string;
  lat: number;
  lng: number;
}

const SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
const SEARCH_TIMEOUT_MS = 10_000;
/** Nominatim's usage policy asks for an application User-Agent. */
const USER_AGENT = 'SmartFleet-ShopApp/1.0';
export const PLACE_SEARCH_MIN_LENGTH = 3;
/** The least time between two searches from this phone (the policy's "1 request per second"). */
export const PLACE_SEARCH_MIN_INTERVAL_MS = 1_000;

/** When the next search may start: one clock for the whole app, so two screens can't double up. */
let nextSearchAt = 0;

/** How long this search must wait for its turn; it books the turn after it at once. */
function takeSearchTurn(now: number): number {
  const startAt = Math.max(now, nextSearchAt);
  nextSearchAt = startAt + PLACE_SEARCH_MIN_INTERVAL_MS;
  return startAt - now;
}

interface NominatimRow {
  place_id?: number | string;
  display_name?: string;
  lat?: string;
  lon?: string;
}

/**
 * Up to 8 places in Pakistan matching `query`, at most one request a second (a search that comes sooner
 * waits for its turn). Rejects on a network failure.
 */
export async function searchPlaces(query: string): Promise<PlaceResult[]> {
  const text = query.trim();
  if (text.length < PLACE_SEARCH_MIN_LENGTH) return [];
  const wait = takeSearchTurn(Date.now());
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  const url = `${SEARCH_URL}?format=json&limit=8&countrycodes=pk&q=${encodeURIComponent(text)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`place search ${response.status}`);
    const rows = (await response.json()) as NominatimRow[];
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((row, index) => {
      const lat = Number(row.lat);
      const lng = Number(row.lon);
      if (!row.display_name || !Number.isFinite(lat) || !Number.isFinite(lng)) return [];
      return [{ key: String(row.place_id ?? index), name: row.display_name, lat, lng }];
    });
  } finally {
    clearTimeout(timer);
  }
}
