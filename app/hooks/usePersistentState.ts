import { useCallback, useEffect, useState } from "react";

/**
 * useState backed by localStorage. Starts from `initial` so SSR and the first
 * client render match, then loads the stored value after hydration.
 */
export function usePersistentState<T>(key: string, initial: T) {
	const [value, setValue] = useState<T>(initial);

	useEffect(() => {
		try {
			const stored = window.localStorage.getItem(key);
			if (stored !== null) setValue(JSON.parse(stored) as T);
		} catch {
			// Storage unavailable or corrupt: keep the initial value.
		}
	}, [key]);

	const update = useCallback(
		(next: T | ((prev: T) => T)) => {
			setValue((prev) => {
				const resolved =
					typeof next === "function" ? (next as (prev: T) => T)(prev) : next;
				try {
					window.localStorage.setItem(key, JSON.stringify(resolved));
				} catch {
					// Storage unavailable: the value still lives for this session.
				}
				return resolved;
			});
		},
		[key],
	);

	return [value, update] as const;
}
