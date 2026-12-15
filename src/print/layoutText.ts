import { stormTitle, type StormPeriod } from "./stateTitle.ts";

/** Map formatted summaries to the custom text names used in the layouts. */
export function layoutTextValues(
  texts: { uniqueStormCount: string; stateCount: string; countyCount: string } | null,
  hasState: boolean,
): { "Storm Count": string; "Storms per State": string; "Storms per County": string } {
  const unavailable = "Counts unavailable: waiting for visible storm layers.";
  return {
    "Storm Count": texts?.uniqueStormCount ?? unavailable,
    "Storms per State": texts?.stateCount ?? unavailable,
    "Storms per County": hasState ? texts?.countyCount ?? unavailable : "Select a state on the map.",
  };
}

/** Update only text elements present in the layout, preserving other layout text. */
export function updateLayoutElements(
  elements: Record<string, string>[],
  texts: ReturnType<typeof layoutTextValues>,
  period: StormPeriod,
  previousState: string | undefined,
  currentState: string | undefined,
): Record<string, string>[] {
  let changed = false;
  const updated = elements.map((element) => {
    const next = { ...element };
    for (const [name, value] of Object.entries(texts)) {
      if (Object.hasOwn(element, name)) {
        next[name] = value;
        if (element[name] !== value) changed = true;
      }
    }
    if (Object.hasOwn(element, "Title")) {
      next.Title = stormTitle(element.Title, period, previousState, currentState);
      if (element.Title !== next.Title) changed = true;
    }
    return next;
  });
  // Reassigning an unchanged ArcGIS option can trigger unnecessary reactive updates.
  return changed ? updated : elements;
}
