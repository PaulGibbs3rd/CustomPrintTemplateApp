import assert from "node:assert/strict";
import test from "node:test";
import { queryIncidentCounts } from "../src/print/incidentCounts.ts";
import { setupStormClustering, nationalClusterScale } from "../src/map/clusterStorms.ts";
import { createStormMap } from "../src/map/createMap.ts";

function countFixture(size: number) {
  const ids = Array.from({ length: size }, (_, i) => i + 1);
  const fields = ["OBJECTID", "INCIDENT_TYPE", "INCIDENT_CODE", "STATE", "COUNTY"];
  const cached: number[] = [];
  const network: number[] = [];
  const features = (ids: number[]) => ids.map(OBJECTID => ({
    attributes: { OBJECTID, INCIDENT_TYPE: "Snow", INCIDENT_CODE: "S", STATE: "CO", COUNTY: "Park" },
  }));
  const layer = {
    id: "week", url: "https://example.test/FeatureServer", layerId: 4, objectIdField: "OBJECTID",
    fields: fields.map(name => ({ name })), createQuery: () => ({}),
    queryFeatures: async ({ objectIds }: { objectIds: number[] }) => {
      network.push(objectIds.length);
      return { features: features(objectIds) };
    },
  };
  const layerView = {
    availableFields: fields, hasAllFeaturesInView: true,
    createQuery: () => ({}), queryObjectIds: async () => ids,
    queryFeatures: async ({ objectIds }: { objectIds: number[] }) => {
      cached.push(objectIds.length);
      return { features: features(objectIds) };
    },
  };
  const run = (signal?: AbortSignal) => queryIncidentCounts([{ layer, layerView }] as never, {} as never, signal);
  return { run, cached, network, layerView };
}

test("recounts 1,267 loaded reports without any service requests", async () => {
  const { run, cached, network } = countFixture(1267);
  const counts = await run();
  assert.equal(counts.total, 1267);
  assert.deepEqual(counts.countyRows, [["PARK", 1267]]);
  assert.deepEqual(counts.incidentCodesByLayer.get("week"), new Set(["S"]));
  assert.deepEqual(cached, [500, 500, 267]);
  assert.deepEqual(network, []);
});

test("a partial client batch falls back to the service without losing rows", async () => {
  const { run, network, layerView } = countFixture(512);
  const read = layerView.queryFeatures;
  layerView.queryFeatures = async query => query.objectIds.length === 12 ? { features: [] } : read(query);
  assert.equal((await run()).total, 512);
  assert.deepEqual(network, [12]);
});

test("a superseded count stops before fetching any further batches", async () => {
  const { run, cached, network, layerView } = countFixture(1200);
  const controller = new AbortController();
  const read = layerView.queryFeatures;
  layerView.queryFeatures = async query => {
    const result = await read(query);
    controller.abort();
    return result;
  };
  await assert.rejects(run(controller.signal), { name: "AbortError" });
  assert.deepEqual(cached, [500]);
  assert.deepEqual(network, []);
});

test("cluster setup skips hidden periods and groups new layers in one map update", async () => {
  const { map, last24Hours, pastWeek } = createStormMap();
  const sizes: number[] = [];
  const errors: unknown[] = [];
  const view = {
    scale: nationalClusterScale, map: { addMany: (layers: unknown[]) => sizes.push(layers.length) },
    whenLayerView: async () => ({ filter: null }),
  };
  const sources = [last24Hours, pastWeek].map(layer => ({ layer, layerView: { filter: null } }));
  const categories = {
    createQuery: () => ({}),
    queryFeatures: async () => ({
      features: ["Snow", "Hail", "Flood"].map(INCIDENT_TYPE => ({ attributes: { INCIDENT_TYPE } })),
    }),
  };
  const manager = setupStormClustering(view as never, sources as never, categories as never, e => errors.push(e), () => {});
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(errors, []);
    assert.deepEqual(sizes, [3]);
    assert.equal(manager.visibleLayers().length, 3);
    assert.equal(pastWeek.opacity, 0);
    view.scale = nationalClusterScale / 2;
    await manager.refresh();
    assert.equal(pastWeek.opacity, 1);
    assert.equal(manager.visibleLayers().length, 0);
    last24Hours.visible = true;
    await manager.refresh();
    assert.deepEqual(sizes, [3]);
    view.scale = nationalClusterScale;
    await manager.refresh();
    assert.deepEqual(sizes, [3, 3]);
    assert.equal(manager.visibleLayers().length, 6);
    assert.deepEqual(errors, []);
  } finally {
    for (const layer of manager.visibleLayers()) layer.destroy();
    map.destroy();
  }
});
