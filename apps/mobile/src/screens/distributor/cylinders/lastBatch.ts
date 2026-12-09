import * as SecureStore from 'expo-secure-store';
import { parseLastBatch, type Batch } from './addCylindersModel';

/**
 * b1208 (change 8, cylinders.md §6.2): the last batch started, so S22 can offer "Same as last time". Kept on the
 * phone with the store the app already uses for its small settings (the office contact, the day-end folder);
 * a phone that can't keep it simply never offers the chip.
 */
const LAST_BATCH_KEY = 'cylinders.lastBatch';

export async function readLastBatch(): Promise<Batch | null> {
  try {
    return parseLastBatch(await SecureStore.getItemAsync(LAST_BATCH_KEY));
  } catch {
    return null;
  }
}

export async function saveLastBatch(batch: Batch): Promise<void> {
  try {
    await SecureStore.setItemAsync(LAST_BATCH_KEY, JSON.stringify(batch));
  } catch {
    // Not kept: the chip just won't show next time.
  }
}
