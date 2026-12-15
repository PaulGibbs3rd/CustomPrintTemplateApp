import { sqlStringLiteral } from "@arcgis/core/core/sql.js";
import * as reactiveUtils from "@arcgis/core/core/reactiveUtils.js";
import type FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";
import type FeatureLayerView from "@arcgis/core/views/layers/FeatureLayerView.js";
import type MapView from "@arcgis/core/views/MapView.js";

export const nationalClusterScale = 20_000_000;
type StormLayerView = { layer: FeatureLayer; layerView: FeatureLayerView };
type EventType = string | null;
type ClusterLayer = { source: StormLayerView; type: EventType; layer: FeatureLayer; layerView: FeatureLayerView };

export function syncClusterFilter(source: Pick<FeatureLayerView, "filter">, cluster: Pick<FeatureLayerView, "filter">): void {
  if (cluster.filter !== source.filter) cluster.filter = source.filter;
}

export function eventTypeWhere(type: EventType): string {
  return type === null ? "INCIDENT_TYPE IS NULL" : `INCIDENT_TYPE = ${sqlStringLiteral(type)}`;
}

export function createEventClusterLayer(source: FeatureLayer, type: EventType): FeatureLayer {
  const layer = source.clone();
  layer.title = `${source.title}: ${type ?? "(Unknown)"}`;
  layer.listMode = "hide";
  layer.legendEnabled = false;
  layer.maxScale = nationalClusterScale;
  layer.opacity = 1;
  layer.definitionExpression = combineFilters(source.definitionExpression, type);
  layer.featureReduction = {
    type: "cluster",
    maxScale: nationalClusterScale,
    clusterRadius: "80px",
    clusterMinSize: 25.5,
    clusterMaxSize: 45,
    labelsVisible: false,
    popupTemplate: {
      title: type ?? "Unknown storm type",
      content: "This cluster represents {cluster_count} reports.",
    },
  };
  return layer;
}

function combineFilters(where: string | null | undefined, type: EventType): string {
  const category = eventTypeWhere(type);
  return where ? `(${where}) AND (${category})` : category;
}

/** Separate layer views keep ArcGIS clusters from combining different event types. */
export async function setupStormClustering(
  view: MapView,
  sources: readonly StormLayerView[],
  categorySource: FeatureLayer,
  onError: (error: unknown) => void,
  onRecovery: () => void,
): Promise<{ refresh: () => Promise<void>; visibleLayers: () => FeatureLayer[] }> {
  const map = view.map;
  if (!map || !sources.length) throw new Error("Storm layers are unavailable for clustering.");
  const clusters: ClusterLayer[] = [];
  const originalOpacities = sources.map(({ layer }) => layer.opacity);
  let enabled = false;
  let refreshing = false;
  let failed = false;

  const sync = () => {
    const national = enabled && view.scale >= nationalClusterScale;
    for (const [index, source] of sources.entries()) {
      // Keep the original layer view available for counts, filters, and legend.
      source.layer.opacity = national ? 0 : originalOpacities[index];
    }
    for (const cluster of clusters) {
      const { source, layer, layerView } = cluster;
      layer.visible = enabled && source.layer.visible;
      const where = combineFilters(source.layer.definitionExpression, cluster.type);
      if (layer.definitionExpression !== where) layer.definitionExpression = where;
      syncClusterFilter(source.layerView, layerView);
    }
  };

  const refresh = async () => {
    if (refreshing) return;
    refreshing = true;
    try {
      const query = categorySource.createQuery();
      query.where = "1=1";
      query.outFields = ["INCIDENT_TYPE"];
      query.returnDistinctValues = true;
      query.returnGeometry = false;
      const result = await categorySource.queryFeatures(query);
      if (result.exceededTransferLimit) throw new Error("The storm event type list is incomplete.");
      const types = new Set<EventType>();
      for (const feature of result.features) {
        const type: unknown = feature.attributes.INCIDENT_TYPE;
        if (type !== null && typeof type !== "string") throw new Error("A storm event type is invalid.");
        types.add(type);
      }
      for (const source of sources) {
        for (const type of types) {
          if (clusters.some((cluster) => cluster.source === source && cluster.type === type)) continue;
          const layer = createEventClusterLayer(source.layer, type);
          layer.visible = source.layer.visible;
          try {
            await layer.load();
            map.add(layer);
            const layerView = await view.whenLayerView(layer);
            clusters.push({ source, type, layer, layerView });
          } catch (error) {
            map.remove(layer);
            layer.destroy();
            throw error;
          }
        }
      }
      enabled = true;
      sync();
      if (failed) onRecovery();
      failed = false;
    } catch (error) {
      enabled = false;
      sync();
      failed = true;
      onError(error);
    } finally {
      refreshing = false;
    }
  };

  reactiveUtils.watch(
    () => [
      view.scale,
      ...sources.flatMap(({ layer, layerView }) => [layer.visible, layer.definitionExpression, layerView.filter]),
    ],
    sync,
  );
  await refresh();
  return {
    refresh,
    visibleLayers: () => enabled && view.scale >= nationalClusterScale
      ? clusters.filter(({ layer }) => layer.visible).map(({ layer }) => layer)
      : [],
  };
}
