import assert from "node:assert/strict";
import test from "node:test";
import UniqueValueRenderer from "@arcgis/core/renderers/UniqueValueRenderer.js";
import { replaceClusterLayers } from "../src/print/clusterPrint.ts";

// Match the 15 classes in the NOAA storm layer and use the installed SDK's
// serialization so we catch symbols reintroduced by uniqueValueGroups.
const categories = [
  ["B", "Blizzard"], ["H", "Heavy Snow"], ["S", "Snow"], ["L", "Sleet"],
  ["A", "Hail"], ["I", "Ice Storm"], ["F", "Freezing Rain"], ["V", "Heavy Rain"],
  ["O", "Flash Flood"], ["D", "Flood"], ["C", "Lightning"], ["G", "Wind Gust"],
  ["W", "Wind Damage"], ["T", "Tornado"], ["R", "Wildfire"],
];
const renderer = new UniqueValueRenderer({
  field: "INCIDENT_CODE",
  uniqueValueInfos: categories.map(([value, label]) => ({
    value, label, symbol: { type: "simple-marker" as const },
  })),
}).toJSON();
const boundary = { id: "states", dynamicLegend: true };
const week = {
  id: "week", title: "Past Week", url: "https://example.test/FeatureServer/4", renderer,
  incidentCodes: new Set(["S", "W", "O", "T", "A", "D", "G", "C", "F"]),
};
const day = { ...week, id: "day", title: "Past 24 Hours", incidentCodes: new Set(["O"]) };

function prepare(dynamic: boolean, sources = [week], includeLegend = true) {
  const query = new URLSearchParams({ Web_Map_as_JSON: JSON.stringify({
    operationalLayers: [{ id: "states" }, ...sources.map(({ id }) => ({ id, opacity: 0 })), { id: "clusters" }],
    layoutOptions: { legendOptions: { operationalLayers: includeLegend
      ? [boundary, { id: "week", dynamicLegend: !dynamic }, { id: "clusters" }]
      : [] } },
  }) });
  replaceClusterLayers(query, new Set(["clusters"]), {}, "data:image/png;base64,YWJj",
    includeLegend ? sources : [], dynamic);
  const map = JSON.parse(query.get("Web_Map_as_JSON")!);
  const legend = map.layoutOptions.legendOptions.operationalLayers;
  const codes = (id: string) => {
    const layer = map.operationalLayers.find((item: { id: string }) => item.id === id);
    const roundTrip = UniqueValueRenderer.fromJSON(layer.layerDefinition.drawingInfo.renderer);
    return roundTrip.uniqueValueInfos.map(info => info.value);
  };
  return { legend, codes };
}

test("national dynamic legend shows the nine reported classes from the December 11 example", () => {
  const { legend, codes } = prepare(true);
  assert.deepEqual(new Set(codes("week")), week.incidentCodes);
  assert.deepEqual(legend, [boundary, { id: "week", dynamicLegend: false }]);
});

test("turning dynamic legend off restores all 15 symbols without changing subsequent prints", () => {
  assert.equal(prepare(true).codes("week").length, 9);
  assert.deepEqual(prepare(false).codes("week"), categories.map(([code]) => code));
  assert.equal(prepare(true).codes("week").length, 9);
});

test("each visible period gets its own symbols even if the SDK omits its legend entry", () => {
  const { codes } = prepare(true, [day, week]);
  assert.deepEqual(codes("day"), ["O"]);
  assert.deepEqual(new Set(codes("week")), week.incidentCodes);
});

test("an empty storm layer is omitted only in dynamic mode, and disabling the legend wins", () => {
  const empty = { ...week, incidentCodes: new Set<string>() };
  assert.deepEqual(prepare(true, [empty]).legend, [boundary]);
  assert.equal(prepare(false, [empty]).codes("week").length, 15);
  assert.deepEqual(prepare(true, [week], false).legend, []);
});
