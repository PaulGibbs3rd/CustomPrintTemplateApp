import assert from "node:assert/strict";
import test from "node:test";
import FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";
import FeatureFilter from "@arcgis/core/layers/support/FeatureFilter.js";
import TileLayer from "@arcgis/core/layers/TileLayer.js";
import { createEventClusterLayer, eventTypeWhere, syncClusterFilter } from "../src/map/clusterStorms.ts";
import { createStormMap, last24HoursExpression, stormReportsUrl } from "../src/map/createMap.ts";

test("both storm layers reference the live NOAA layer and the 24-hour layer is filtered", () => {
  const { map, last24Hours } = createStormMap();
  try {
    assert.equal(map.declaredClass, "esri.Map");
    const storms = map.layers.toArray().filter((layer): layer is FeatureLayer => layer instanceof FeatureLayer);
    assert.equal(storms.length, 2);
    assert.deepEqual(storms.map((layer) => `${layer.url}/${layer.layerId}`), [stormReportsUrl, stormReportsUrl]);
    assert.equal(last24Hours.visible, false);
    assert.match(last24Hours.definitionExpression ?? "", /^INCIDENT_DATETIME >= TIMESTAMP '/);
    assert.equal(storms[1].definitionExpression, null);
    assert.equal(storms[1].visible, true);
    assert.equal(storms[1].refreshInterval, 15);
  } finally {
    map.destroy();
  }
});

test("hillshade remains in the basemap but is excluded from the legend", () => {
  const { map } = createStormMap();
  try {
    const hillshade = map.basemap.baseLayers.find((layer) => layer instanceof TileLayer);
    assert.ok(hillshade);
    assert.equal(hillshade.visible, true);
    assert.equal(hillshade.legendEnabled, false);
  } finally {
    map.destroy();
  }
});

test("roads overlay matches the ZIP boundary scale range", () => {
  const { map } = createStormMap();
  try {
    const roads = map.layers.find((layer) => layer.id === "roads-and-highways");
    assert.ok(roads instanceof TileLayer);
    assert.equal(roads.minScale, 800000);
    assert.equal(roads.maxScale, 1874);
    assert.match(roads.url, /Reference\/World_Transportation\/MapServer$/);
  } finally {
    map.destroy();
  }
});

test("24-hour filter rolls across dates using UTC and excludes future incidents", () => {
  const now = new Date("2026-01-01T00:15:12.500Z");
  assert.equal(
    last24HoursExpression(now),
    "INCIDENT_DATETIME >= TIMESTAMP '2025-12-31 00:15:12.500' AND INCIDENT_DATETIME <= TIMESTAMP '2026-01-01 00:15:12.500'",
  );
  assert.equal(
    last24HoursExpression(new Date("2026-01-01T00:16:12Z")),
    "INCIDENT_DATETIME >= TIMESTAMP '2025-12-31 00:16:12.000' AND INCIDENT_DATETIME <= TIMESTAMP '2026-01-01 00:16:12.000'",
  );
});

test("event clusters keep live source filters and separate event types safely", () => {
  const { map, last24Hours } = createStormMap();
  const layer = createEventClusterLayer(last24Hours, "Wind's Damage");
  try {
    assert.equal(eventTypeWhere(null), "INCIDENT_TYPE IS NULL");
    assert.match(layer.definitionExpression ?? "", /INCIDENT_TYPE = 'Wind''s Damage'/);
    assert.match(layer.definitionExpression ?? "", /INCIDENT_DATETIME >= TIMESTAMP/);
    assert.equal(`${layer.url}/${layer.layerId}`, stormReportsUrl);
    assert.equal(layer.maxScale, 20_000_000);
    assert.equal(layer.featureReduction?.type, "cluster");
    if (layer.featureReduction?.type === "cluster") {
      assert.equal(layer.featureReduction.labelsVisible, false);
      assert.ok(layer.featureReduction.clusterMaxSize > layer.featureReduction.clusterMinSize);
    }
  } finally {
    layer.destroy();
    map.destroy();
  }
});

test("cluster layers share the source filter, including changes and clearing", () => {
  const filter = new FeatureFilter({ where: "STATE = 'CA'" });
  const source = { filter };
  const cluster: { filter: FeatureFilter | null } = { filter: null };
  syncClusterFilter(source, cluster);
  assert.strictEqual(cluster.filter, filter);
  filter.where = "STATE = 'WA'";
  assert.equal(cluster.filter?.where, "STATE = 'WA'");
  const cleared: { filter: FeatureFilter | null } = { filter: null };
  syncClusterFilter(cleared, cluster);
  assert.equal(cluster.filter, null);
});
