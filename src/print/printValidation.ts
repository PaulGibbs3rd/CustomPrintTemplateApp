/** The layout metadata task also sends Layout_Item_ID to /execute, without a map. */
export function isMapExport(query: Record<string, unknown> | URLSearchParams): boolean {
  return query instanceof URLSearchParams ? query.has("Web_Map_as_JSON") : query.Web_Map_as_JSON != null;
}

/** Skip metadata requests and reject state exports without a selection or current counts. */
export function validateStatePrint(
  query: Record<string, unknown> | URLSearchParams,
  stateLayoutId: string | undefined,
  stateLayoutName: string,
  hasState: boolean,
  hasCounts: boolean,
): void {
  if (!isMapExport(query)) return;
  const value = (name: string): unknown => query instanceof URLSearchParams ? query.get(name) : query[name];
  const itemValue = value("Layout_Item_ID");
  let itemId: unknown;
  if (typeof itemValue === "string" && itemValue) {
    const item: unknown = JSON.parse(itemValue);
    if (item && typeof item === "object" && "id" in item) itemId = item.id;
  }
  const isStateLayout = value("Layout_Template") === stateLayoutName ||
    (stateLayoutId !== undefined && itemId === stateLayoutId);
  if (!isStateLayout) return;
  if (!hasState) throw new Error("Select a state on the map before printing the state layout.");
  if (!hasCounts) throw new Error("Wait for the selected state's incident counts before printing.");
}
