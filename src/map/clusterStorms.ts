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
  // Cluster clones only draw markers. The source holds the summary attributes.
  layer.outFields = ["INCIDENT_TYPE", "INCIDENT_CODE"];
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
export function setupStormClustering(
  view: MapView,
  sources: readonly StormLayerView[],
  categorySource: FeatureLayer,
  onError: (error: unknown) => void,
  onRecovery: () => void,
): { refresh: () => Promise<void>; visibleLayers: () => FeatureLayer[] } {
  const map = view.map;
  if (!map || !sources.length) throw new Error("Storm layers are unavailable for clustering.");
  const clusters: ClusterLayer[] = [];
  const originalOpacities = sources.map(({ layer }) => layer.opacity);
  let types = new Set<EventType>();
  let refreshing = false;
  let creating = false;
  let failed = false;

  const display = (national: boolean) => {
    for (const [index, source] of sources.entries()) {
      // Keep source views available for counts and the legend.
      source.layer.opacity = national ? 0 : originalOpacities[index];
    }
    for (const cluster of clusters) {
      const { source, layer, layerView } = cluster;
      const visible = national && source.layer.visible && types.has(cluster.type);
      if (visible) {
        const where = combineFilters(source.layer.definitionExpression, cluster.type);
        if (layer.definitionExpression !== where) layer.definitionExpression = where;
        syncClusterFilter(source.layerView, layerView);
      }
      layer.visible = visible;
    }
  };

  const fail = (error: unknown) => {
    failed = true;
    display(false);
    onError(error);
  };

  // Prepare only the visible time periods. Add the layers in one map change,
  // leaving individual reports on screen until the entire group is ready.
  const sync = async (): Promise<void> => {
    if (creating) return;
    if (failed || !types.size || view.scale < nationalClusterScale) {
      display(false);
      return;
    }
    const pending: Omit<ClusterLayer, "layerView">[] = [];
    for (const source of sources) {
      if (!source.layer.visible) continue;
      for (const type of types) {
        if (clusters.some((cluster) => cluster.source === source && cluster.type === type)) continue;
        const layer = createEventClusterLayer(source.layer, type);
        layer.visible = false;
        pending.push({ source, type, layer });
      }
    }
    if (!pending.length) {
      display(true);
      return;
    }
    creating = true;
    display(false);
    const layers = pending.map(({ layer }) => layer);
    try {
      map.addMany(layers);
      const ready = await Promise.all(pending.map(async (entry) => ({
        ...entry, layerView: await view.whenLayerView(entry.layer),
      })));
      clusters.push(...ready);
    } catch (error) {
      map.removeMany(layers);
      layers.forEach((layer) => layer.destroy());
      fail(error);
      return;
    } finally {
      creating = false;
    }
    // A selection, zoom or time period may have changed during setup.
    await sync();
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
      const nextTypes = new Set<EventType>();
      for (const feature of result.features) {
        const type: unknown = feature.attributes.INCIDENT_TYPE;
        if (type !== null && typeof type !== "string") throw new Error("A storm event type is invalid.");
        nextTypes.add(type);
      }
      types = nextTypes;
      const recovering = failed;
      failed = false;
      const expired = clusters.filter((cluster) => !types.has(cluster.type));
      if (expired.length) {
        map.removeMany(expired.map(({ layer }) => layer));
        for (const cluster of expired) {
          clusters.splice(clusters.indexOf(cluster), 1);
          cluster.layer.destroy();
        }
      }
      await sync();
      if (recovering && !failed) onRecovery();
    } catch (error) {
      fail(error);
    } finally {
      refreshing = false;
    }
  };

  reactiveUtils.watch(
    () => [
      view.scale >= nationalClusterScale,
      ...sources.flatMap(({ layer, layerView }) => [layer.visible, layer.definitionExpression, layerView.filter]),
    ],
    () => { void sync().catch(fail); },
  );
  void refresh();
  return {
    refresh,
    visibleLayers: () => !failed && !creating && view.scale >= nationalClusterScale
      ? clusters.filter(({ layer }) => layer.visible).map(({ layer }) => layer)
      : [],
  };
}
