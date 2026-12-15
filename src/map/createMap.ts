import Basemap from "@arcgis/core/Basemap.js";
import ArcGISMap from "@arcgis/core/Map.js";
import FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";
import GroupLayer from "@arcgis/core/layers/GroupLayer.js";
import TileLayer from "@arcgis/core/layers/TileLayer.js";
import VectorTileLayer from "@arcgis/core/layers/VectorTileLayer.js";

export const stormReportsUrl = "https://services9.arcgis.com/RHVPKKiFTONKtxq3/arcgis/rest/services/NOAA_storm_reports_v1/FeatureServer/4";
export const stormRefreshIntervalMinutes = 15;
export const transportationLayerId = "roads-and-highways";
const boundariesUrl = "https://services8.arcgis.com/peDZJliSvYims39Q/arcgis/rest/services/USA_Latest_Esri_Demographics/FeatureServer";

export function last24HoursExpression(now: Date): string {
  // Bound both ends in UTC so future-dated reports are not included.
  const timestamp = (date: Date) => date.toISOString().slice(0, 23).replace("T", " ");
  const start = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  return `INCIDENT_DATETIME >= TIMESTAMP '${timestamp(start)}' AND INCIDENT_DATETIME <= TIMESTAMP '${timestamp(now)}'`;
}

export function createStormMap(): { map: ArcGISMap; last24Hours: FeatureLayer; pastWeek: FeatureLayer } {
  // Each boundary level has its own visibility range and renderer.
  const boundaries = new GroupLayer({
    title: "Esri USA Boundaries and Demographics",
    layers: [
      new FeatureLayer({
        url: `${boundariesUrl}/2`,
        title: "States",
        opacity: 0.65,
        minScale: 86292724.661636,
        maxScale: 1500000,
        renderer: {
          type: "simple",
          symbol: { type: "simple-fill", color: [72, 136, 92, 0.75], outline: { color: [0, 0, 0, 1], width: 1.5 } },
        },
      }),
      new FeatureLayer({
        url: `${boundariesUrl}/3`,
        title: "County",
        opacity: 0.75,
        minScale: 11000000,
        maxScale: 26063,
        renderer: {
          type: "simple",
          symbol: { type: "simple-fill", color: [252, 62, 90, 0.75], outline: { color: [52, 52, 52, 1], width: 1 } },
        },
        popupTemplate: { title: "{NAME}", content: "County: {NAME}<br>State: {ST_ABBREV}" },
      }),
      new FeatureLayer({
        url: `${boundariesUrl}/1`,
        title: "Zip Code",
        opacity: 0.75,
        minScale: 800000,
        maxScale: 1874,
        renderer: {
          type: "simple",
          symbol: { type: "simple-fill", color: [252, 225, 56, 0.75], outline: { color: [0, 0, 0, 1], width: 0.75 } },
        },
        popupTemplate: { title: "ZIP code {ID}", content: "State: {ST_ABBREV}" },
        labelingInfo: [{
          labelExpressionInfo: { expression: '$feature["ID"]' },
          minScale: 713639.128366,
          labelPlacement: "always-horizontal",
          symbol: {
            type: "text", color: [38, 38, 38, 1], haloColor: [247, 247, 247, 1], haloSize: 1,
            font: { family: "Noto Sans", size: 11.25, weight: "bold" },
          },
        }],
      }),
    ],
  });

  const popupTemplate = {
    title: "{INCIDENT_TYPE}",
    content: [{
      type: "fields" as const,
      fieldInfos: ["INCIDENT_DATETIME", "LOCATION", "COUNTY", "STATE", "MAGNITUDE", "MEASUREMENT", "COMMENTS"]
        .map((fieldName) => ({ fieldName })),
    }],
  };
  // Both layers use the same live service; only the 24-hour layer has a rolling filter.
  const last24Hours = new FeatureLayer({
    url: stormReportsUrl,
    outFields: ["INCIDENT_TYPE", "INCIDENT_CODE", "STATE", "COUNTY"],
    title: "Storm Incidents (Past 24 Hours)",
    visible: false,
    definitionExpression: last24HoursExpression(new Date()),
    popupTemplate,
  });
  const pastWeek = new FeatureLayer({
    url: stormReportsUrl,
    outFields: ["INCIDENT_TYPE", "INCIDENT_CODE", "STATE", "COUNTY"],
    title: "Storm Incidents (Past Week)",
    refreshInterval: stormRefreshIntervalMinutes,
    popupTemplate,
  });
  const transportation = new TileLayer({
    id: transportationLayerId,
    title: "Roads and Highways",
    url: "https://services.arcgisonline.com/arcgis/rest/services/Reference/World_Transportation/MapServer",
    minScale: 800000,
    maxScale: 1874,
    legendEnabled: false,
  });
  const map = new ArcGISMap({
    basemap: new Basemap({
      title: "World Topographic Map",
      baseLayers: [
        new TileLayer({
          url: "https://services.arcgisonline.com/arcgis/rest/services/Elevation/World_Hillshade/MapServer",
          // Keep the basemap visible in the print without adding it to the legend.
          legendEnabled: false,
        }),
        new VectorTileLayer({ url: "https://www.arcgis.com/sharing/rest/content/items/27e89eb03c1e4341a1d75e597f0291e6/resources/styles/root.json" }),
      ],
    }),
    layers: [boundaries, transportation, last24Hours, pastWeek],
  });
  return { map, last24Hours, pastWeek };
}
