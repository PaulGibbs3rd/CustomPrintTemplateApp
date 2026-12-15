/** Reject state-layout exports until a state and its current counts are available. */
export function validateStatePrint(
  query: Record<string, unknown> | URLSearchParams,
  stateLayoutId: string | undefined,
  stateLayoutName: string,
  hasState: boolean,
  hasCounts: boolean,
): void {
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
