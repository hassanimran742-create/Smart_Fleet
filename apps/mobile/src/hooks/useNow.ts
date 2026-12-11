import { useEffect, useState } from 'react';
import { useFocusedInterval } from './useFocusedInterval';

/**
 * [launch] The time now (ms since 1970), re-rendering the caller every `ms` while its screen is focused and the app
 * active (useFocusedInterval), and reading the clock again the moment it comes back. So words like "Updated 2 min
 * ago" age between polls, and things that expire hide on time, also offline, where no refetch re-renders the
 * screen (S23 "Your drivers").
 */
export function useNow(ms: number): number {
  const interval = useFocusedInterval(ms);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (interval === false) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(timer);
  }, [interval]);

  return now;
}
