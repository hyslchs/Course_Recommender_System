import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SortDescriptor } from "@heroui/react";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router";
import type { RecommendFilters } from "@/domain/courseFilters";

interface ExploreView {
  query: string;
  filters: RecommendFilters;
  containsDay: boolean;
  page: number;
  sortDescriptor?: SortDescriptor;
}

interface Snapshot extends ExploreView {
  y: number;
  key: string;
}

// One transient snapshot per view per running app. No keywords go into the URL,
// analytics, persistent storage, or another browser tab.
const snapshots = new WeakMap<QueryClient, { all?: Snapshot; favorites?: Snapshot }>();

export function useExploreReturn(favoritesOnly: boolean) {
  const client = useQueryClient();
  const { key } = useLocation();
  const [initial] = useState(() => {
    const saved = snapshots.get(client);
    // A new link from Data should always reveal the entire favorites list.
    if (favoritesOnly) return saved?.favorites?.key === key ? saved.favorites : undefined;
    return saved?.all;
  });
  const latest = useRef<ExploreView | null>(null);
  const toRestore = useRef(initial?.y ?? 0);

  useLayoutEffect(() => () => {
    if (!latest.current) return;
    snapshots.set(client, {
      ...snapshots.get(client),
      [favoritesOnly ? "favorites" : "all"]: { ...latest.current, key, y: window.scrollY },
    });
  }, [client, favoritesOnly, key]);

  return { initial, latest, toRestore, key, previousSearch: () => snapshots.get(client)?.all };
}

export function useRememberExploreView(
  memory: ReturnType<typeof useExploreReturn>,
  view: ExploreView,
  ready: boolean,
) {
  const { latest, toRestore, key } = memory;
  useLayoutEffect(() => { latest.current = view; });
  useEffect(() => {
    if (!ready || !toRestore.current) return;
    // Let RouteFocusManager place the heading first, then restore the viewport
    // after the result rows (not the loading placeholders) have been painted.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        window.scrollTo({ top: toRestore.current, behavior: "instant" });
        toRestore.current = 0;
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, toRestore, key]);
}
