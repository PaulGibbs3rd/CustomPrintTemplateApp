import assert from "node:assert/strict";
import test from "node:test";
import { isBoundaryLayer, preserveBoundaryVisibility } from "../src/print/boundaryPrint.ts";
import { replaceClusterLayers } from "../src/print/clusterPrint.ts";
import { aggregateIncidentCounts, formatCountyText, formatIncidentTextElements, isStormReportsLayer, queryIncidentCounts } from "../src/print/incidentCounts.ts";
import { layoutTextValues, updateLayoutElements } from "../src/print/layoutText.ts";
import { isMapExport, validateStatePrint } from "../src/print/printValidation.ts";
import { stateTitle, stormTitle, visibleStormPeriod } from "../src/print/stateTitle.ts";

test("identifies demographic boundary layers by service and layer ID", () => {
  const url = "https://example.test/arcgis/rest/services/USA_Latest_Esri_Demographics/FeatureServer";
  assert.equal(isBoundaryLayer({ url, layerId: 3 }), true);
  assert.equal(isBoundaryLayer({ url: `${url}/2`, layerId: 2 }), true);
  assert.equal(isBoundaryLayer({ url, layerId: 4 }), false);
  assert.equal(isBoundaryLayer({ url: "https://example.test/other/FeatureServer", layerId: 3 }), false);
});

test("preserves visible boundaries at the map scale without changing the print extent or other layers", () => {
  const original = {
    mapOptions: { extent: { xmin: 1, xmax: 2 } },
    operationalLayers: [
      { id: "states", minScale: 100, maxScale: 10 },
      { id: "county", minScale: 50, maxScale: 5, opacity: 0.5 },
      { id: "zip", minScale: 10, maxScale: 1 },
      { id: "storms", minScale: 60, maxScale: 4 },
    ],
  };
  for (const query of [
    { Web_Map_as_JSON: JSON.stringify(original) },
    new URLSearchParams({ Web_Map_as_JSON: JSON.stringify(original) }),
  ]) {
    preserveBoundaryVisibility(query, new Map([["states", true], ["county", true], ["zip", false]]));
    const value = query instanceof URLSearchParams ? query.get("Web_Map_as_JSON") : query.Web_Map_as_JSON;
    assert.ok(value);
    const result = JSON.parse(value);
    assert.deepEqual(result.mapOptions, original.mapOptions);
    assert.deepEqual(result.operationalLayers, [
      { id: "states", minScale: 0, maxScale: 0 },
      { id: "county", minScale: 0, maxScale: 0, opacity: 0.5 },
      { id: "zip", minScale: 10, maxScale: 1, visibility: false },
      original.operationalLayers[3],
    ]);
  }
});

test("rejects malformed print map JSON instead of sending an inconsistent print", () => {
  assert.throws(() => preserveBoundaryVisibility(
    { Web_Map_as_JSON: "{}" }, new Map([["county", true]]),
  ), /no operational layers/);
});

test("prints cluster symbols as one image while preserving other layers and legend", () => {
  const renderer = {
    type: "uniqueValue", field1: "INCIDENT_CODE",
    uniqueValueInfos: [{ value: "S", label: "Snow" }, { value: "T", label: "Tornado" }],
    defaultSymbol: { type: "esriSMS" }, defaultLabel: "Unknown",
  };
  const sources = [{ id: "storms", title: "Storms", url: "https://example.test/FeatureServer/4", renderer, incidentCodes: new Set<string | null>(["S"]) }];
  const original = {
    operationalLayers: [{ id: "roads" }, { id: "storms", opacity: 0, featureCollection: { layers: [] } }, { id: "snow" }, { id: "wind" }, { id: "labels" }],
    layoutOptions: { legendOptions: { operationalLayers: [{ id: "storms", dynamicLegend: true }] } },
  };
  for (const query of [
    { Web_Map_as_JSON: JSON.stringify(original) },
    new URLSearchParams({ Web_Map_as_JSON: JSON.stringify(original) }),
  ]) {
    replaceClusterLayers(query, new Set(["snow", "wind"]), { xmin: 1 }, "data:image/png;base64,YWJj", sources);
    const value = query instanceof URLSearchParams ? query.get("Web_Map_as_JSON") : query.Web_Map_as_JSON;
    assert.ok(value);
    const map = JSON.parse(value);
    assert.deepEqual(map.operationalLayers, [
      { id: "roads" },
      {
        id: "storms", title: "Storms", url: "https://example.test/FeatureServer/4", layerType: "ArcGISFeatureLayer",
        opacity: 1, visibility: true,
        layerDefinition: { definitionExpression: "1=0", drawingInfo: { renderer: {
          type: "uniqueValue", field1: "INCIDENT_CODE", uniqueValueInfos: [{ value: "S", label: "Snow" }],
        } } },
      },
      { id: "storm-clusters", title: "Storm clusters", type: "image", opacity: 1, extent: { xmin: 1 }, imageData: "YWJj" },
      { id: "labels" },
    ]);
    assert.deepEqual(map.layoutOptions.legendOptions.operationalLayers, [{ id: "storms", dynamicLegend: false }]);
  }
  assert.throws(() => replaceClusterLayers(
    { Web_Map_as_JSON: JSON.stringify(original) }, new Set(["missing"]), {}, "data:image/png;base64,YWJj", sources,
  ), /unavailable/);
  const unknown = { Web_Map_as_JSON: JSON.stringify(original) };
  replaceClusterLayers(unknown, new Set(["snow", "wind"]), {}, "data:image/png;base64,YWJj", [{ ...sources[0], incidentCodes: new Set([null]) }]);
  const legendRenderer = JSON.parse(unknown.Web_Map_as_JSON).operationalLayers[1].layerDefinition.drawingInfo.renderer;
  assert.deepEqual(legendRenderer.uniqueValueInfos, []);
  assert.deepEqual(legendRenderer.defaultSymbol, renderer.defaultSymbol);
});

test("identifies NOAA report layers by service and layer ID, not their map title", () => {
  const layer = {
    url: "https://services9.arcgis.com/RHVPKKiFTONKtxq3/arcgis/rest/services/NOAA_storm_reports_v1/FeatureServer/",
    layerId: 4,
    title: "Storm Incidents (Past Week)",
  };
  const renamed = { ...layer, title: "Renamed" };
  assert.equal(isStormReportsLayer(layer), true);
  assert.equal(isStormReportsLayer(renamed), true);
  assert.equal(isStormReportsLayer({ ...layer, layerId: 3 }), false);
  assert.equal(isStormReportsLayer({ ...layer, url: "https://example.test/other/FeatureServer" }), false);
  assert.equal(isStormReportsLayer({ ...layer, url: null }), false);
});

test("counts incident types and state abbreviations from feature attributes", () => {
  const counts = aggregateIncidentCounts(
    [
      { attributes: { INCIDENT_TYPE: "Snow", STATE: "WA", COUNTY: "King" } },
      { attributes: { INCIDENT_TYPE: "Snow", STATE: "WA", COUNTY: "King" } },
      { attributes: { INCIDENT_TYPE: "Wind Gust", STATE: "OR", COUNTY: "Lane" } },
    ],
    "INCIDENT_TYPE",
    "STATE",
    "COUNTY",
  );

  assert.deepEqual(counts, {
    typeRows: [["Snow", 2], ["Wind Gust", 1]],
    stateRows: [["WA", 2], ["OR", 1]],
    countyRows: [["KING", 2], ["LANE", 1]],
    total: 3,
  });
});

test("formats both named print text elements with all provided counts", () => {
  assert.deepEqual(
    formatIncidentTextElements(
      [["Snow", 1392], ["(Unknown)", 0]],
      [["DC", 0], ["WA", 4]],
    ),
    {
      uniqueStormCount: '<FNT name="Consolas" size="14"><BOL>Storm type  Incidents</BOL>\nSnow             1392\n(Unknown)           0</FNT>',
      stateCount: '<FNT name="Consolas" size="10"><BOL>Incidents by State</BOL>\n<BOL>State Incidents</BOL>\nDC            0\nWA            4</FNT>',
    },
  );
});

test("uses a second state column only when the first column would be full", () => {
  const rows = Array.from({ length: 27 }, (_, i) => [`S${String(i + 1).padStart(2, "0")}`, 27 - i] as const);
  const empty = formatIncidentTextElements([], []).stateCount;
  const single = formatIncidentTextElements([], [["SD", 2]]).stateCount;
  const full = formatIncidentTextElements([], rows.slice(0, 26)).stateCount;
  const split = formatIncidentTextElements([], rows).stateCount;
  assert.match(empty, /<BOL>State Incidents<\/BOL>/);
  assert.match(single, /<BOL>State Incidents<\/BOL>\nSD\s+2<\/FNT>/);
  assert.match(full, /<BOL>State Incidents<\/BOL>/);
  assert.match(split, /<BOL>State Incidents   State Incidents<\/BOL>/);
  const lines = split.split("\n").slice(2);
  assert.equal(lines.length, 14);
  assert.match(lines[0], /^S01\s+27\s+S15\s+13$/);
  assert.match(lines[12], /^S13\s+15\s+S27\s+1$/);
  assert.match(lines[13], /^S14\s+14<\/FNT>$/);
});

test("sorts both tables by descending count, breaking ties alphabetically", () => {
  const features = [
    ["Snow", "WA", "King"], ["Wind", "OR", "Lane"], ["Snow", "WA", " KING "],
    ["Hail", "CA", ""], ["Wind", "OR", "Lane"],
  ].map(([type, state, county]) => ({ attributes: { INCIDENT_TYPE: type, STATE: state, COUNTY: county } }));
  const counts = aggregateIncidentCounts(features, "INCIDENT_TYPE", "STATE", "COUNTY");
  assert.deepEqual(counts.stateRows, [
    ["OR", 2], ["WA", 2], ["CA", 1],
  ]);
  assert.deepEqual(counts.typeRows, [["Snow", 2], ["Wind", 2], ["Hail", 1]]);
  assert.deepEqual(counts.countyRows, [["KING", 2], ["LANE", 2], ["(Unknown)", 1]]);
});

test("counts visible IDs once across overlapping layers and requests attributes in batches", async () => {
  const geometry = { type: "extent" };
  const calls: number[][] = [];
  const layer = {
    id: "week", title: "Storm reports", url: "https://example.test/FeatureServer", layerId: 4, objectIdField: "OBJECTID",
    fields: [{ name: "INCIDENT_TYPE" }, { name: "INCIDENT_CODE" }, { name: "STATE" }, { name: "COUNTY" }],
    createQuery: () => ({}),
    queryFeatures: async (query: { objectIds: number[]; outFields: string[]; returnGeometry: boolean }) => {
      calls.push(query.objectIds);
      assert.deepEqual(query.outFields, ["OBJECTID", "INCIDENT_TYPE", "INCIDENT_CODE", "STATE", "COUNTY"]);
      assert.equal(query.returnGeometry, false);
      return { features: query.objectIds.map((id) => ({
        attributes: { OBJECTID: id, INCIDENT_TYPE: "Snow", INCIDENT_CODE: id === 502 ? "T" : "S", STATE: "WA", COUNTY: "King" },
      })) };
    },
  };
  const makeView = (ids: number[]) => ({
    hasAllFeaturesInView: true,
    createQuery: () => ({}),
    queryObjectIds: async (query: { geometry: unknown }) => {
      assert.equal(query.geometry, geometry);
      return ids;
    },
  });
  const counts = await queryIncidentCounts(
    [
      { layer, layerView: makeView(Array.from({ length: 501 }, (_, i) => i + 1)) },
      { layer: { ...layer, id: "24-hours" }, layerView: makeView([500, 501, 502]) },
    ] as never,
    geometry as never,
  );
  assert.equal(counts.total, 502);
  assert.deepEqual(counts.incidentCodesByLayer.get("week"), new Set(["S"]));
  assert.deepEqual(counts.incidentCodesByLayer.get("24-hours"), new Set(["S", "T"]));
  assert.deepEqual(counts.stateRows, [["WA", 502]]);
  assert.deepEqual(counts.countyRows, [["KING", 502]]);
  assert.deepEqual(calls.map((ids) => ids.length), [500, 1, 1]);
});

test("applies the layer-view filter alongside the map extent", async () => {
  const geometry = { type: "extent" };
  const filterGeometry = { type: "polygon" };
  const layer = {
    id: "storms", title: "Storm reports", url: "https://example.test/FeatureServer", layerId: 4, objectIdField: "OBJECTID",
    fields: [{ name: "INCIDENT_TYPE" }, { name: "INCIDENT_CODE" }, { name: "STATE" }, { name: "COUNTY" }],
    createQuery: () => ({}),
    queryFeatures: async (query: { objectIds: number[] }) => ({
      features: query.objectIds.map((id) => ({
        attributes: { OBJECTID: id, INCIDENT_TYPE: "Snow", INCIDENT_CODE: "S", STATE: "WA", COUNTY: "King" },
      })),
    }),
  };
  const layerView = {
    hasAllFeaturesInView: true,
    createQuery: () => ({ where: "INCIDENT_CODE = 1", geometry: filterGeometry }),
    queryObjectIds: async (query: { geometry: unknown; where?: string }) => {
      if (query.geometry === filterGeometry) {
        assert.equal(query.where, "INCIDENT_CODE = 1");
        return [1, 2];
      }
      assert.equal(query.geometry, geometry);
      return [2, 3];
    },
  };
  const counts = await queryIncidentCounts([{ layer, layerView }] as never, geometry as never);
  assert.equal(counts.total, 1);
});

test("cancels obsolete counts before requesting further attribute batches", async () => {
  const controller = new AbortController();
  let requests = 0;
  const layer = {
    id: "storms", title: "Storm reports", url: "https://example.test/FeatureServer", layerId: 4, objectIdField: "OBJECTID",
    fields: [{ name: "INCIDENT_TYPE" }, { name: "INCIDENT_CODE" }, { name: "STATE" }, { name: "COUNTY" }],
    createQuery: () => ({}),
    queryFeatures: async (_query: unknown, options: { signal: AbortSignal }) => {
      assert.strictEqual(options.signal, controller.signal);
      requests++;
      controller.abort();
      return { features: [] };
    },
  };
  const layerView = {
    hasAllFeaturesInView: true,
    createQuery: () => ({}),
    queryObjectIds: async (_query: unknown, options: { signal: AbortSignal }) => {
      assert.strictEqual(options.signal, controller.signal);
      return Array.from({ length: 501 }, (_, i) => i + 1);
    },
  };
  await assert.rejects(
    queryIncidentCounts([{ layer, layerView }] as never, {} as never, controller.signal),
    { name: "AbortError" },
  );
  assert.equal(requests, 1);
});

test("formats county counts with bold headings and escaped values, including an empty result", () => {
  const text = formatCountyText([["A & B", 10], ["C < D", 1]]);
  assert.match(text, /<BOL>Incidents by County<\/BOL>/);
  assert.match(text, /<BOL>County\s+Incidents<\/BOL>/);
  assert.match(text, /A &amp; B\s+10/);
  assert.match(text, /C &lt; D\s+1/);
  assert.match(formatCountyText([]), /<BOL>County\s+Incidents<\/BOL>/);
});

test("maps summaries to the renamed layout elements and requires a state for county text", () => {
  const summaries = { uniqueStormCount: "types", stateCount: "states", countyCount: "counties" };
  assert.deepEqual(layoutTextValues(summaries, true), {
    "Storm Count": "types",
    "Storms per State": "states",
    "Storms per County": "counties",
  });
  assert.equal(layoutTextValues(summaries, false)["Storms per County"], "Select a state on the map.");
  assert.equal(layoutTextValues(null, true)["Storms per County"], "Counts unavailable: waiting for visible storm layers.");
});

test("updates only existing layout elements and keeps unchanged options stable", () => {
  const texts = layoutTextValues({ uniqueStormCount: "types", stateCount: "states", countyCount: "counties" }, true);
  const elements = [
    { Title: "My report - Past Week - Wyoming", "Storm Count": "old" },
    { "Storms per County": "old", date: "today" },
    { "Other text": "keep" },
  ];
  const updated = updateLayoutElements(elements, texts, "24-hours", "Wyoming", "Idaho");
  assert.deepEqual(updated, [
    { Title: "My report - Past 24 Hours - Idaho", "Storm Count": "types" },
    { "Storms per County": "counties", date: "today" },
    { "Other text": "keep" },
  ]);
  assert.equal(elements[0].Title, "My report - Past Week - Wyoming");
  assert.strictEqual(updateLayoutElements(updated, texts, "24-hours", "Idaho", "Idaho"), updated);
});

test("allows the SDK to fetch state layout text fields before a state or counts are ready", () => {
  const id = "state-layout-id";
  const metadata = { Layout_Item_ID: JSON.stringify({ id }) };
  for (const query of [metadata, new URLSearchParams(metadata)]) {
    assert.equal(isMapExport(query), false);
    assert.doesNotThrow(() => validateStatePrint(query, id, "Storm Reports State", false, true));
    assert.doesNotThrow(() => validateStatePrint(query, id, "Storm Reports State", true, false));
  }
});

test("prevents state exports without a selected state and current counts", () => {
  const id = "state-layout-id";
  const portalQuery = { Layout_Item_ID: JSON.stringify({ id }), Web_Map_as_JSON: "{}" };
  const serviceQuery = { Layout_Template: "Storm Reports State", Web_Map_as_JSON: "{}" };
  for (const query of [portalQuery, new URLSearchParams(portalQuery), serviceQuery, new URLSearchParams(serviceQuery)]) {
    assert.equal(isMapExport(query), true);
    assert.throws(() => validateStatePrint(query, id, "Storm Reports State", false, true), /Select a state/);
    assert.throws(() => validateStatePrint(query, id, "Storm Reports State", true, false), /Wait for/);
    assert.doesNotThrow(() => validateStatePrint(query, id, "Storm Reports State", true, true));
  }
  assert.doesNotThrow(() => validateStatePrint({ Layout_Template: "Storm Reports National", Web_Map_as_JSON: "{}" }, id, "Storm Reports State", false, true));
});

test("adds, replaces and removes a state suffix without overwriting an edited title", () => {
  assert.equal(stateTitle("Storm reports", undefined, "Wyoming"), "Storm reports - Wyoming");
  assert.equal(stateTitle("Storm reports - Wyoming", "Wyoming", "Idaho"), "Storm reports - Idaho");
  assert.equal(stateTitle("My report - Wyoming", "Wyoming", undefined), "My report");
  assert.equal(stateTitle("My edited report", "Wyoming", "Idaho"), "My edited report - Idaho");
  assert.equal(stateTitle("Storm reports - Wyoming", undefined, "Wyoming"), "Storm reports - Wyoming");
});

test("titles reflect visible storm periods while retaining custom text and state", () => {
  assert.equal(visibleStormPeriod(true, false), "week");
  assert.equal(visibleStormPeriod(false, true), "24-hours");
  assert.equal(visibleStormPeriod(true, true), "week");
  assert.equal(visibleStormPeriod(false, false), undefined);
  assert.equal(stormTitle("NOAA Storms Reported in the Past Week", "24-hours", undefined, undefined),
    "NOAA Storms Reported in the Past 24 Hours");
  assert.equal(stormTitle("My report - Past 24 Hours - Wyoming", "week", "Wyoming", "Idaho"),
    "My report - Past Week - Idaho");
  assert.equal(stormTitle("My edited report - Wyoming", "24-hours", "Wyoming", "Wyoming"),
    "My edited report - Past 24 Hours - Wyoming");
  assert.equal(stormTitle("My report - Past Week - Wyoming", undefined, "Wyoming", undefined),
    "My report - Past Week");
});

test("fails rather than counting incomplete map data or unrelated sources", async () => {
  const layer = { title: "Storm reports", url: "https://example.test/FeatureServer", layerId: 4 };
  await assert.rejects(
    queryIncidentCounts([{ layer, layerView: { hasAllFeaturesInView: false } }] as never, {} as never),
    /not loaded all visible incidents/,
  );
  await assert.rejects(
    queryIncidentCounts([
      { layer, layerView: {} },
      { layer: { ...layer, layerId: 5 }, layerView: {} },
    ] as never, {} as never),
    /same service layer/,
  );
});
