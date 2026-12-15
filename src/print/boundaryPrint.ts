const boundaryService = /\/USA_Latest_Esri_Demographics\/FeatureServer(?:\/[123])?\/?$/i;

export function isBoundaryLayer(layer: { url?: string | null; layerId: number }): boolean {
  return [1, 2, 3].includes(layer.layerId) && boundaryService.test(layer.url ?? "");
}

export function preserveBoundaryVisibility(
  query: Record<string, unknown> | URLSearchParams,
  visibility: ReadonlyMap<string, boolean>,
): void {
  const value = query instanceof URLSearchParams ? query.get("Web_Map_as_JSON") : query.Web_Map_as_JSON;
  if (value == null || !visibility.size) return;
  if (typeof value !== "string") throw new Error("The print map JSON is not a string.");
  const webMap: unknown = JSON.parse(value);
  if (!webMap || typeof webMap !== "object" || !("operationalLayers" in webMap) ||
      !Array.isArray(webMap.operationalLayers)) {
    throw new Error("The print map has no operational layers.");
  }
  for (const layer of webMap.operationalLayers) {
    if (!layer || typeof layer !== "object" || typeof layer.id !== "string" || !visibility.has(layer.id)) continue;
    if (visibility.get(layer.id)) {
      layer.minScale = 0;
      layer.maxScale = 0;
    } else {
      layer.visibility = false;
    }
  }
  const result = JSON.stringify(webMap);
  if (query instanceof URLSearchParams) query.set("Web_Map_as_JSON", result);
  else query.Web_Map_as_JSON = result;
}
