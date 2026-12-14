import type { DefaultError, QueryKey, UseQueryOptions } from "@tanstack/react-query";

/// What a call site may still set on a shared query hook: everything but the
/// key and the fetch, which the hook owns. Polling, `enabled`, `staleTime`
/// and `retry` stay per call site, as each observer of a key may differ.
export type QueryOpts<T> = Omit<UseQueryOptions<T, DefaultError, T, QueryKey>, "queryKey" | "queryFn">;
