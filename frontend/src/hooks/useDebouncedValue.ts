import { useEffect, useState } from "react";

/**
 * `value`, but only once it has stopped changing for `delayMs`. The first value is returned
 * right away, so there is no empty first render.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
