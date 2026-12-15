import type Graphic from "@arcgis/core/Graphic.js";
import type Geometry from "@arcgis/core/geometry/Geometry.js";
import type FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";
import type FeatureLayerView from "@arcgis/core/views/layers/FeatureLayerView.js";

export type CountRow = readonly [string, number];

const incidentTypeFieldName = "INCIDENT_TYPE";
const incidentCodeFieldName = "INCIDENT_CODE";
const stateFieldName = "STATE";
const countyFieldName = "COUNTY";
const objectIdBatchSize = 500;
const stormServicePath = "/rhvpkkiftonktxq3/arcgis/rest/services/noaa_storm_reports_v1/featureserver";

export interface IncidentCounts {
  typeRows: CountRow[];
  stateRows: CountRow[];
  countyRows: CountRow[];
  total: number;
}

/** Identify the NOAA report layer independently of its display title. */
export function isStormReportsLayer(layer: { url?: string | null; layerId: number }): boolean {
  if (!layer.url || layer.layerId !== 4) return false;
  return new URL(layer.url).pathname.replace(/\/+$/, "").toLowerCase() === stormServicePath;
}

function incidentFields(layer: FeatureLayer) {
  const incidentTypeField = layer.fields.find((field) => field.name.toUpperCase() === incidentTypeFieldName);
  if (!incidentTypeField) throw new Error(`The storm layer does not have an ${incidentTypeFieldName} field.`);
  const incidentCodeField = layer.fields.find((field) => field.name.toUpperCase() === incidentCodeFieldName);
  if (!incidentCodeField) throw new Error(`The storm layer does not have an ${incidentCodeFieldName} field.`);
  const stateField = layer.fields.find((field) => field.name.toUpperCase() === stateFieldName);
  if (!stateField) throw new Error(`The storm layer does not have a ${stateFieldName} field.`);
  const countyField = layer.fields.find((field) => field.name.toUpperCase() === countyFieldName);
  if (!countyField) throw new Error(`The storm layer does not have a ${countyFieldName} field.`);
  if (!layer.objectIdField) throw new Error("The storm layer does not have an object ID field.");
  return { incidentTypeField, incidentCodeField, stateField, countyField, objectIdField: layer.objectIdField };
}

/** Count distinct incidents displayed by the supplied layer views within the visible map polygon. */
export async function queryIncidentCounts(
  layers: readonly { layer: FeatureLayer; layerView: FeatureLayerView }[],
  geometry: Geometry,
  signal?: AbortSignal,
): Promise<IncidentCounts & { incidentCodesByLayer: Map<string, Set<string | null>> }> {
  if (!layers.length) throw new Error("No visible storm layers are available.");
  // Object IDs are only comparable across layers backed by the same service layer.
  const sources = new Set(layers.map(({ layer }) =>
    layer.url ? `${layer.url.replace(/\/+$/, "").toLowerCase()}/${layer.layerId}` : "",
  ));
  if (sources.has("") || sources.size !== 1) {
    throw new Error("Visible storm layers must reference the same service layer to identify duplicate incidents.");
  }
  const features: Graphic[] = [];
  const featuresById = new Map<string | number, Graphic>();
  const incidentCodesByLayer = new Map<string, Set<string | null>>();
  for (const { layer, layerView } of layers) {
    signal?.throwIfAborted();
    // A partial layer-view cache would otherwise produce a plausible but incomplete count.
    if (!layerView.hasAllFeaturesInView) {
      throw new Error(`The map has not loaded all visible incidents in "${layer.title}".`);
    }
    // createQuery preserves the layer-view filter; a separate viewport query is needed
    // when that filter already has its own geometry.
    const query = layerView.createQuery();
    let objectIds: (string | number)[];
    if (query.geometry) {
      const [filteredIds, inView] = await Promise.all([
        layerView.queryObjectIds(query, { signal }),
        layerView.queryObjectIds({ geometry, spatialRelationship: "intersects" }, { signal }),
      ]);
      const visibleIds = new Set(inView);
      objectIds = filteredIds.filter((id) => visibleIds.has(id));
    } else {
      query.geometry = geometry;
      query.spatialRelationship = "intersects";
      objectIds = await layerView.queryObjectIds(query, { signal });
    }
    // Different visible layers can show the same report; count its service object ID once.
    const uniqueIds = objectIds.filter((id) => !featuresById.has(id));
    const fetched = await queryIncidentAttributes(layer, layerView, uniqueIds, signal);
    for (const feature of fetched) {
      const id: unknown = feature.attributes[layer.objectIdField];
      if (typeof id !== "string" && typeof id !== "number") {
        throw new Error(`An incident in "${layer.title}" has no object ID.`);
      }
      if (!featuresById.has(id)) {
        featuresById.set(id, feature);
        features.push(feature);
      }
    }
    const { incidentCodeField } = incidentFields(layer);
    const codes = new Set<string | null>();
    for (const id of objectIds) {
      const feature = featuresById.get(id);
      if (!feature) throw new Error(`An incident in "${layer.title}" is unavailable.`);
      const code: unknown = feature.attributes[incidentCodeField.name];
      if (code !== null && typeof code !== "string") throw new Error("A storm incident code is invalid.");
      codes.add(code);
    }
    incidentCodesByLayer.set(layer.id, codes);
  }
  const { incidentTypeField, stateField, countyField } = incidentFields(layers[0].layer);
  const codedValues = incidentTypeField.domain?.type === "coded-value"
    ? incidentTypeField.domain.codedValues
    : undefined;
  return {
    ...aggregateIncidentCounts(features, incidentTypeField.name, stateField.name, countyField.name, codedValues),
    incidentCodesByLayer,
  };
}

async function queryIncidentAttributes(
  incidentLayer: FeatureLayer,
  layerView: FeatureLayerView,
  objectIds: readonly (string | number)[],
  signal?: AbortSignal,
): Promise<Graphic[]> {
  const { incidentTypeField, incidentCodeField, stateField, countyField, objectIdField } = incidentFields(incidentLayer);

  const outFields = [objectIdField, incidentTypeField.name, incidentCodeField.name, stateField.name, countyField.name];
  // Use the same layer-view snapshot that supplied the IDs. Only go back to the
  // service for missing fields or an incomplete client batch.
  const local = outFields.every((field) => layerView.availableFields?.includes(field));
  const features: Graphic[] = [];
  for (let offset = 0; offset < objectIds.length; offset += objectIdBatchSize) {
    signal?.throwIfAborted();
    const ids = objectIds.slice(offset, offset + objectIdBatchSize);
    const params = { objectIds: ids, outFields, returnGeometry: false };
    if (local) {
      const cached = await layerView.queryFeatures(params, { signal });
      signal?.throwIfAborted();
      if (!cached.exceededTransferLimit && cached.features.length === ids.length) {
        features.push(...cached.features);
        continue;
      }
    }
    signal?.throwIfAborted();
    const query = Object.assign(incidentLayer.createQuery(), params);
    const result = await incidentLayer.queryFeatures(query, { method: "post", signal });
    signal?.throwIfAborted();
    // Refuse to print a partial result if the service omits records or truncates a batch.
    if (result.exceededTransferLimit || result.features.length !== ids.length) {
      throw new Error(`Unable to retrieve all visible incidents in "${incidentLayer.title}". Try again.`);
    }
    features.push(...result.features);
  }
  return features;
}

/** Group reports by type and state, using domain labels and descending counts. */
export function aggregateIncidentCounts(
  features: readonly { attributes: Record<string, unknown> }[],
  incidentTypeFieldName: string,
  stateFieldName: string,
  countyFieldName: string,
  codedValues?: readonly { code: string | number; name: string }[],
): IncidentCounts {
  const typeCounts = new Map<string, number>();
  const stateCounts = new Map<string, number>();
  const countyCounts = new Map<string, number>();
  for (const feature of features) {
    const typeValue = feature.attributes[incidentTypeFieldName];
    let type = typeValue == null || typeValue === "" ? "(Unknown)" : String(typeValue);
    if (codedValues) {
      type = codedValues.find((item) => item.code === typeValue)?.name ?? type;
    }

    const stateValue = feature.attributes[stateFieldName];
    const state = stateValue == null || stateValue === "" ? "(Unknown)" : String(stateValue);
    const countyValue = feature.attributes[countyFieldName];
    const county = countyValue == null || String(countyValue).trim() === ""
      ? "(Unknown)"
      : String(countyValue).trim().toUpperCase();
    typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1);
    stateCounts.set(state, (stateCounts.get(state) ?? 0) + 1);
    countyCounts.set(county, (countyCounts.get(county) ?? 0) + 1);
  }

  const toRows = (counts: Map<string, number>): CountRow[] =>
    [...counts.entries()].sort(([a, aCount], [b, bCount]) =>
      bCount - aCount || a.localeCompare(b),
    );
  const typeRows = toRows(typeCounts);
  const stateRows = toRows(stateCounts);
  return {
    typeRows,
    stateRows,
    countyRows: toRows(countyCounts),
    total: features.length,
  };
}

// ArcGIS text-formatting tags use XML syntax, so report attributes must be escaped.
function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Format counties in descending order, using two columns when that fits more legibly. */
export function formatCountyText(rows: readonly CountRow[]): string {
  const width = Math.max("County".length, ...rows.map(([name]) => name.length));
  const countWidth = Math.max("Incidents".length, ...rows.map(([, count]) => String(count).length));
  const columnWidth = width + 1 + countWidth;
  const sizeFor = (columns: number) => Math.min(
    10,
    180 / ((columnWidth * columns + (columns - 1) * 3) * 0.6),
    340 / ((Math.ceil(rows.length / columns) + 2) * 1.2),
  );
  const columns = sizeFor(2) > sizeFor(1) ? 2 : 1;
  const size = Math.floor(sizeFor(columns) * 10) / 10;
  const midpoint = Math.ceil(rows.length / columns);
  const line = (name: string, value: string) => `${name.padEnd(width)} ${value.padStart(countWidth)}`;
  const header = line("County", "Incidents");
  const lines = rows.slice(0, midpoint).map(([name, count], index) => {
    const right = columns === 2 ? rows[index + midpoint] : undefined;
    return escapeText(line(name, String(count)) + (right ? `   ${line(right[0], String(right[1]))}` : ""));
  });
  return `<FNT name="Consolas" size="${size}">${[
    "<BOL>Incidents by County</BOL>",
    `<BOL>${header}${columns === 2 ? `   ${header}` : ""}</BOL>`,
    ...lines,
  ].join("\n")}</FNT>`;
}

/** Build the ArcGIS formatted text used by the layout's two named custom elements. */
export function formatIncidentTextElements(
  typeRows: readonly CountRow[],
  stateRows: readonly CountRow[],
): { uniqueStormCount: string; stateCount: string } {
  const typeWidth = Math.max("Storm type".length, ...typeRows.map(([name]) => name.length));
  const countWidth = Math.max("Incidents".length, ...typeRows.map(([, count]) => String(count).length));
  const typeLine = (name: string, value: string): string =>
    `${escapeText(name.padEnd(typeWidth))}  ${escapeText(value.padStart(countWidth))}`;
  // The five-inch text frame fits about 26 rows at 10 points after the title and header.
  const columns = stateRows.length > 26 ? 2 : 1;
  const midpoint = Math.ceil(stateRows.length / columns);
  const stateWidth = Math.max(5, ...stateRows.map(([name]) => name.length));
  const stateHeader = `${"State".padEnd(stateWidth)} Incidents`;
  const stateLine = ([name, count]: CountRow): string => `${name.padEnd(stateWidth)} ${String(count).padStart(9)}`;
  const stateLines = stateRows.slice(0, midpoint).map((row, index) => {
    const right = columns === 2 ? stateRows[index + midpoint] : undefined;
    return `${stateLine(row)}${right ? `   ${stateLine(right)}` : ""}`;
  });
  // A fixed-width font keeps the padded columns aligned; BOL marks the column headings.
  return {
    uniqueStormCount: `<FNT name="Consolas" size="14">${[
      `<BOL>${typeLine("Storm type", "Incidents")}</BOL>`,
      ...typeRows.map(([name, count]) => typeLine(name, String(count))),
    ].join("\n")}</FNT>`,
    stateCount: `<FNT name="Consolas" size="10">${[
      "<BOL>Incidents by State</BOL>",
      `<BOL>${stateHeader}${columns === 2 ? `   ${stateHeader}` : ""}</BOL>`,
      ...stateLines.map(escapeText),
    ].join("\n")}</FNT>`,
  };
}
