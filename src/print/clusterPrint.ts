type LegendSource = { id: string; title: string; url: string; renderer: unknown; incidentCodes: ReadonlySet<string | null> };

/** The cluster screenshot has no features for the print service to query.
 * Apply the checkbox to its legend using the report codes from the same view.
 */
function stormLegendRenderer(source: LegendSource, dynamic: boolean): unknown {
  const { renderer, incidentCodes } = source;
  if (!dynamic) return renderer;
  if (!renderer || typeof renderer !== "object" || !("type" in renderer) || renderer.type !== "uniqueValue" ||
      !("field1" in renderer) || renderer.field1 !== "INCIDENT_CODE" ||
      !("uniqueValueInfos" in renderer) || !Array.isArray(renderer.uniqueValueInfos)) {
    throw new Error(`The legend renderer for "${source.title}" is unsupported.`);
  }
  const infos: unknown[] = renderer.uniqueValueInfos;
  const visibleInfos = infos.filter((info): info is { value: string } =>
    !!info && typeof info === "object" && "value" in info &&
    typeof info.value === "string" && incidentCodes.has(info.value));
  const matched = new Set(visibleInfos.map((info) => info.value));
  const unknown = [...incidentCodes].some((code) => code === null || !matched.has(code));
  if (unknown && !("defaultSymbol" in renderer && renderer.defaultSymbol)) {
    throw new Error(`The legend for "${source.title}" has no symbol for an incident type.`);
  }
  const result: Record<string, unknown> = { ...renderer, uniqueValueInfos: visibleInfos };
  // SDK 5.2 serializes the same classes twice. A reader that prefers groups
  // would otherwise restore all the excluded symbols from the original list.
  delete result.uniqueValueGroups;
  if (!unknown) {
    delete result.defaultSymbol;
    delete result.defaultLabel;
  }
  return result;
}

/** Replace clustered feature layers with their on-screen rendering in a print request. */
export function replaceClusterLayers(
  query: Record<string, unknown> | URLSearchParams,
  clusterIds: ReadonlySet<string>,
  extent: object,
  dataUrl: string,
  legendSources: readonly LegendSource[],
  dynamicLegendEnabled?: boolean | null,
): void {
  const value = query instanceof URLSearchParams ? query.get("Web_Map_as_JSON") : query.Web_Map_as_JSON;
  if (typeof value !== "string") throw new Error("The print map JSON is unavailable for clustering.");
  const webMap: unknown = JSON.parse(value);
  if (!webMap || typeof webMap !== "object" || !("operationalLayers" in webMap) ||
      !Array.isArray(webMap.operationalLayers)) {
    throw new Error("The print map has no operational layers.");
  }
  const prefix = "data:image/png;base64,";
  if (!dataUrl.startsWith(prefix) || dataUrl.length === prefix.length) {
    throw new Error("Unable to capture the clustered storm reports for printing.");
  }
  const layers: unknown[] = webMap.operationalLayers;
  const isCluster = (layer: unknown): boolean =>
    !!layer && typeof layer === "object" && "id" in layer && typeof layer.id === "string" && clusterIds.has(layer.id);
  const lastCluster = layers.findLastIndex(isCluster);
  if (lastCluster < 0) throw new Error("The clustered storm layers are unavailable in the print map.");

  if ("layoutOptions" in webMap && webMap.layoutOptions && typeof webMap.layoutOptions === "object" &&
      "legendOptions" in webMap.layoutOptions && webMap.layoutOptions.legendOptions &&
      typeof webMap.layoutOptions.legendOptions === "object" &&
      "operationalLayers" in webMap.layoutOptions.legendOptions &&
      Array.isArray(webMap.layoutOptions.legendOptions.operationalLayers)) {
    const legendLayers: unknown[] = webMap.layoutOptions.legendOptions.operationalLayers.filter(
      (entry: unknown) => !isCluster(entry),
    );
    webMap.layoutOptions.legendOptions.operationalLayers = legendLayers;
    for (const source of legendSources) {
      const legendIndex = legendLayers.findIndex((entry) =>
        !!entry && typeof entry === "object" && "id" in entry && entry.id === source.id);
      const existing = legendLayers[legendIndex];
      const dynamic = dynamicLegendEnabled ?? (!!existing && typeof existing === "object" &&
        "dynamicLegend" in existing && existing.dynamicLegend === true);
      if (dynamic && !source.incidentCodes.size) {
        if (legendIndex >= 0) legendLayers.splice(legendIndex, 1);
        continue;
      }
      const index = layers.findIndex((layer) =>
        !!layer && typeof layer === "object" && "id" in layer && layer.id === source.id);
      if (index < 0) throw new Error(`The legend layer for "${source.title}" is unavailable in the print map.`);
      const legendRenderer = stormLegendRenderer(source, dynamic);
      // Keep the layer visible to the legend but draw no individual reports over the cluster image.
      layers[index] = {
        id: source.id, title: source.title, url: source.url, layerType: "ArcGISFeatureLayer",
        opacity: 1, visibility: true,
        layerDefinition: { definitionExpression: "1=0", drawingInfo: { renderer: legendRenderer } },
      };
      // This legend-only layer draws zero points (1=0). Server-side filtering
      // would remove every symbol. Its renderer already reflects the checkbox.
      if (existing && typeof existing === "object") {
        Object.assign(existing, { dynamicLegend: false });
      } else {
        legendLayers.push({ id: source.id, dynamicLegend: false });
      }
    }
  }
  webMap.operationalLayers = layers.flatMap((layer, index) => {
    if (!isCluster(layer)) return [layer];
    return index === lastCluster ? [{
      id: "storm-clusters",
      title: "Storm clusters",
      type: "image",
      opacity: 1,
      extent,
      imageData: dataUrl.slice(prefix.length),
    }] : [];
  });
  const result = JSON.stringify(webMap);
  if (query instanceof URLSearchParams) query.set("Web_Map_as_JSON", result);
  else query.Web_Map_as_JSON = result;
}
