export interface NavigationGroupLike {
  label: string;
  items: ReadonlyArray<{ route: string }>;
}

/** Toggle one controlled accordion group; null means all groups are collapsed. */
export function toggleSingleExpandedGroup(current: string | null, target: string): string | null {
  return current === target ? null : target;
}

/** Find the top-level group containing a route, or null for standalone routes. */
export function expandedGroupForRoute(
  route: string,
  groups: ReadonlyArray<NavigationGroupLike>
): string | null {
  return groups.find((group) => group.items.some((item) => item.route === route))?.label ?? null;
}
