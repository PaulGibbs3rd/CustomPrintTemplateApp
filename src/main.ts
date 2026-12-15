import "./style.css";

import "@arcgis/map-components/components/arcgis-expand";
import "@arcgis/map-components/components/arcgis-layer-list";
import "@arcgis/map-components/components/arcgis-legend";
import "@arcgis/map-components/components/arcgis-map";
import "@arcgis/map-components/components/arcgis-print";
import "@arcgis/map-components/components/arcgis-search";
import "@arcgis/map-components/components/arcgis-zoom";
import "@esri/calcite-components/components/calcite-button";
import "@esri/calcite-components/components/calcite-navigation";
import "@esri/calcite-components/components/calcite-navigation-logo";
import "@esri/calcite-components/components/calcite-shell";

import esriConfig from "@arcgis/core/config.js";
import esriId from "@arcgis/core/identity/IdentityManager.js";
import Extent from "@arcgis/core/geometry/Extent.js";
import FeatureLayer from "@arcgis/core/layers/FeatureLayer.js";
import Layer from "@arcgis/core/layers/Layer.js";
import FeatureFilter from "@arcgis/core/layers/support/FeatureFilter.js";
import Portal from "@arcgis/core/portal/Portal.js";
import PortalItem from "@arcgis/core/portal/PortalItem.js";
import Viewpoint from "@arcgis/core/Viewpoint.js";
import * as reactiveUtils from "@arcgis/core/core/reactiveUtils.js";
import type ArcGISMap from "@arcgis/core/Map.js";
import type FeatureLayerView from "@arcgis/core/views/layers/FeatureLayerView.js";
import { configureOAuth } from "./auth/configureOAuth";
import { setupStormClustering } from "./map/clusterStorms";
import { createStormMap, last24HoursExpression, stormRefreshIntervalMinutes, transportationLayerId } from "./map/createMap";
import { isBoundaryLayer, preserveBoundaryVisibility } from "./print/boundaryPrint";
import { replaceClusterLayers } from "./print/clusterPrint";
import { formatCountyText, formatIncidentTextElements, isStormReportsLayer, queryIncidentCounts, type CountRow } from "./print/incidentCounts";
import { layoutTextValues, updateLayoutElements } from "./print/layoutText";
import { isMapExport, validateStatePrint } from "./print/printValidation";
import { stormTitle, visibleStormPeriod, type StormPeriod } from "./print/stateTitle";

const portalUrl = import.meta.env.VITE_PORTAL_URL?.trim().replace(/\/+$/, "");
const appId = import.meta.env.VITE_APP_ID?.trim();
const nationalLayoutName = "Storm Reports National";
const stateLayoutName = "Storm Reports State";
const printServiceUrl = import.meta.env.VITE_PRINT_SERVICE_URL?.trim();

if (portalUrl && appId) configureOAuth({ portalUrl, appId });

function required<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing application element: ${selector}`);
  return element;
}

const mapElement = required<HTMLArcgisMapElement>("#map");
const printElement = required<HTMLArcgisPrintElement>("#print");
const signIn = required<HTMLCalciteButtonElement>("#sign-in");
const signOut = required<HTMLCalciteButtonElement>("#sign-out");
const authStatus = required<HTMLElement>("#auth-status");
const countStatus = required<HTMLElement>("#count-status");
const stateStatus = required<HTMLElement>("#state-status");
const clusterStatus = required<HTMLElement>("#cluster-status");
const stateSummary = required<HTMLElement>("#state-summary");
const stateName = required<HTMLElement>("#state-name");
const stateCount = required<HTMLElement>("#state-count");
const clearStateButton = required<HTMLCalciteButtonElement>("#clear-state");
const printStatus = required<HTMLElement>("#print-status");
const table = required<HTMLTableElement>("#counts");
const tableBody = required<HTMLTableSectionElement>("#counts tbody");
const workspace = required<HTMLElement>("#workspace");
const signInScreen = required<HTMLElement>("#sign-in-screen");

const layoutItemIds = new Map<string, string>();
const titleStates = new Map<string, string>();
type StormLayerView = { layer: FeatureLayer; layerView: FeatureLayerView };
// Incremented whenever the map changes so an older asynchronous count cannot replace a newer one.
let requestVersion = 0;
let countTimer: number | undefined;
let countRequest: AbortController | undefined;
let selectingState = false;
let printText: (ReturnType<typeof formatIncidentTextElements> & { countyCount: string }) | null = null;
let printIncidentCodes: ReadonlyMap<string, ReadonlySet<string | null>> | null = null;
let selectedState: { name: string } | null = null;
let stormTimeLayers: { last24Hours: FeatureLayer; pastWeek: FeatureLayer } | undefined;
let stormPeriod: StormPeriod;
let stormClustering: Awaited<ReturnType<typeof setupStormClustering>> | undefined;

// Preserve on-screen boundary and road visibility when a layout changes the output scale.
esriConfig.request.interceptors.push({
  urls: /\/(?:submitJob|execute)$/i,
  before: async ({ requestOptions }) => {
    if (!requestOptions.query || !isMapExport(requestOptions.query)) return;
    try {
      validateStatePrint(requestOptions.query, layoutItemIds.get(stateLayoutName), stateLayoutName, !!selectedState, !!printText);
      if (!printElement.templateOptions?.scaleEnabled) {
        const view = mapElement.view;
        if (!view?.map) throw new Error("The map view is unavailable for printing.");
        const visibility = new Map<string, boolean>();
        for (const layer of view.map.allLayers) {
          if (!(layer instanceof FeatureLayer && isBoundaryLayer(layer)) && layer.id !== transportationLayerId) continue;
          let visible = true;
          for (const current of layerHierarchy(layer)) {
            if (!current.visible) {
              visible = false;
              break;
            }
            const layerView = view.allLayerViews.find((item) => item.layer === current);
            if (!layerView) throw new Error(`The layer view for "${current.title}" is unavailable for printing.`);
            visible &&= layerView.visible && layerView.visibleAtCurrentScale;
          }
          visibility.set(layer.id, visible);
        }
        preserveBoundaryVisibility(requestOptions.query, visibility);
      }
      const clusterLayers = stormClustering?.visibleLayers() ?? [];
      if (clusterLayers.length) {
        const view = mapElement.view;
        if (!view?.ready) throw new Error("The map view is unavailable for printing.");
        // Capture the selected template's advanced settings before taking the screenshot.
        const { legendEnabled, dynamicLegendEnabled } = printElement.templateOptions ?? {};
        const version = requestVersion;
        const ids = new Set(clusterLayers.map((layer) => layer.id));
        await reactiveUtils.whenOnce(
          () => view.stationary && clusterLayers.every((layer) => {
            const layerView = view.allLayerViews.find((item) => item.layer === layer);
            return !!layerView && !layerView.updating;
          }),
          { signal: AbortSignal.timeout(30_000) },
        );
        const extent = view.extent.clone().toJSON();
        const screenshot = await view.takeScreenshot({
          layers: clusterLayers,
          format: "png",
          ignoreBackground: true,
          ignorePadding: true,
        });
        const current = stormClustering?.visibleLayers() ?? [];
        if (version !== requestVersion || current.length !== ids.size || current.some((layer) => !ids.has(layer.id))) {
          throw new Error("The map changed while preparing the clustered print. Try again.");
        }
        if (!printIncidentCodes || !stormTimeLayers) throw new Error("Storm legend data is unavailable for printing.");
        const sources = (legendEnabled ? [stormTimeLayers.last24Hours, stormTimeLayers.pastWeek] : [])
          .filter((layer) => layer.visible && layer.legendEnabled)
          .map((layer) => {
            if (!layer.url || !layer.title || !layer.renderer) throw new Error(`The storm legend is unavailable.`);
            const incidentCodes = printIncidentCodes?.get(layer.id);
            if (!incidentCodes) throw new Error(`The legend for "${layer.title}" is unavailable.`);
            return { id: layer.id, title: layer.title, url: `${layer.url}/${layer.layerId}`, renderer: layer.renderer.toJSON(), incidentCodes };
          });
        replaceClusterLayers(requestOptions.query, ids, extent, screenshot.dataUrl, sources, dynamicLegendEnabled);
      }
    } catch (error) {
      stateStatus.textContent = message(error);
      console.error("Print preparation failed", error);
      throw error;
    }
  },
});

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function invalidate(text: string): void {
  // Hide printing until counts for the current view are ready, rather than reuse stale text.
  requestVersion++;
  window.clearTimeout(countTimer);
  countRequest?.abort();
  countRequest = undefined;
  if (countStatus.textContent !== text) countStatus.textContent = text;
  if (selectedState && stateCount.textContent !== text) stateCount.textContent = text;
  if (!printText && printElement.hidden) return;
  table.hidden = true;
  printText = null;
  printIncidentCodes = null;
  printElement.templateCustomTextElements = null;
  updateItemText();
  printElement.hidden = true;
}

function updateItemText(): void {
  const options = printElement.templateOptions;
  if (!options || options.state !== "ready") return;
  const itemId = options.layoutItem?.id;
  const key = itemId ?? options.layout;
  const isPortalLayout = !!itemId && [...layoutItemIds.values()].includes(itemId);
  const isServiceLayout = !itemId && [nationalLayoutName, stateLayoutName].includes(options.layout ?? "");
  if (!key || (!isPortalLayout && !isServiceLayout)) return;
  const previousState = titleStates.get(key);
  const currentState = selectedState?.name;
  if (isServiceLayout) {
    options.title = stormTitle(options.title ?? "", stormPeriod, previousState, currentState);
  } else {
    // Portal layouts expose their title and other custom elements on template options.
    const elements = options.customTextElements;
    if (!elements) return;
    const updated = updateLayoutElements(
      elements, layoutTextValues(printText, !!selectedState), stormPeriod, previousState, currentState,
    );
    if (updated !== elements) options.customTextElements = updated;
  }
  if (currentState) titleStates.set(key, currentState);
  else titleStates.delete(key);
}

function updatePrintText(typeRows: readonly CountRow[], stateRows: readonly CountRow[], countyRows: readonly CountRow[]): void {
  printText = { ...formatIncidentTextElements(typeRows, stateRows), countyCount: formatCountyText(countyRows) };
  const texts = layoutTextValues(printText, !!selectedState);
  // Service layouts use templateCustomTextElements; portal layouts also need updateItemText().
  printElement.templateCustomTextElements = {
    [nationalLayoutName]: [{ "Storm Count": texts["Storm Count"], "Storms per State": texts["Storms per State"] }],
    [stateLayoutName]: [{
      "Storm Count": texts["Storm Count"],
      "Storms per County": texts["Storms per County"],
    }],
  };
  updateItemText();
}

function scheduleCounts(stormLayers: readonly StormLayerView[]): void {
  if (selectingState) return;
  invalidate("Waiting for the map to finish updating...");
  if (!mapElement.view?.stationary) return;
  // Let the view and its layers settle before starting one count for this change.
  countTimer = window.setTimeout(() => { void updateCounts(stormLayers, true); }, 120);
}

async function updateCounts(stormLayers: readonly StormLayerView[], allowStartupDelay: boolean): Promise<void> {
  const view = mapElement.view;
  const visibleLayers = stormLayers.filter(({ layer, layerView }) =>
    visibilityState(layer).every(Boolean) && layerView.visible && layerView.visibleAtCurrentScale,
  );
  stormPeriod = visibleStormPeriod(
    visibleLayers.some(({ layer }) => layer === stormTimeLayers?.pastWeek),
    visibleLayers.some(({ layer }) => layer === stormTimeLayers?.last24Hours),
  );
  if (!view?.stationary || !view.visibleArea) return;
  if (!visibleLayers.length) {
    countStatus.textContent = "Turn on a storm reports layer in the map to calculate counts.";
    if (selectedState) stateCount.textContent = countStatus.textContent;
    return;
  }
  if (visibleLayers.some(({ layerView }) => layerView.dataUpdating)) return;
  // The first layer view can exist before its first data request has started.
  // The watcher reschedules immediately when data arrives. If it never arrives,
  // allow the normal completeness check to report a real failure.
  if (allowStartupDelay && visibleLayers.some(({ layerView }) => !layerView.hasAllFeaturesInView)) {
    countTimer = window.setTimeout(() => { void updateCounts(stormLayers, false); }, 1500);
    return;
  }

  const version = requestVersion;
  const controller = new AbortController();
  countRequest = controller;
  // Snapshot the visible polygon; discard the result if the map changes during the query.
  const geometry = view.visibleArea.clone();
  countStatus.textContent = "Counting visible incidents by storm type and state...";
  try {
    const counts = await queryIncidentCounts(visibleLayers, geometry, controller.signal);
    if (version !== requestVersion) return;
    printIncidentCodes = counts.incidentCodesByLayer;

    tableBody.replaceChildren();
    for (const [name, count] of counts.typeRows) {
      const row = tableBody.insertRow();
      row.insertCell().textContent = name;
      row.insertCell().textContent = String(count);
    }
    table.hidden = false;
    const stateTotal = counts.stateRows.length;
    countStatus.textContent = `${counts.total.toLocaleString()} visible incidents across ${stateTotal} ${stateTotal === 1 ? "state" : "states"}.`;
    if (selectedState) {
      stateCount.textContent = `${counts.total.toLocaleString()} visible incidents across ${counts.countyRows.length} counties.`;
    }
    updatePrintText(counts.typeRows, counts.stateRows, counts.countyRows);
    printElement.hidden = false;
  } catch (error) {
    if (version === requestVersion) {
      countStatus.textContent = `Unable to count incidents: ${message(error)}`;
      if (selectedState) stateCount.textContent = countStatus.textContent;
      console.error("Incident count failed", error);
    }
  } finally {
    if (countRequest === controller) countRequest = undefined;
  }
}

function layerHierarchy(layer: Layer): Layer[] {
  const layers: Layer[] = [];
  let current: Layer | null | undefined = layer;
  while (current instanceof Layer) {
    layers.push(current);
    current = current.parent instanceof Layer ? current.parent : undefined;
  }
  return layers;
}

function visibilityState(layer: Layer): boolean[] {
  // Read every ancestor's visibility so reactiveUtils also watches containing groups.
  return layerHierarchy(layer).map((current) => current.visible);
}

async function watchStormLayers(map: ArcGISMap): Promise<void> {
  const view = mapElement.view;
  if (!view) throw new Error("The map view is unavailable.");
  // Match the NOAA service layer rather than its display title.
  const layers = map.layers.toArray().filter(
    (layer): layer is FeatureLayer => layer instanceof FeatureLayer && isStormReportsLayer(layer),
  );
  if (!layers.length) {
    invalidate("This map has no storm reports layers to count.");
    return;
  }
  const stormLayers = await Promise.all(layers.map(async (layer) => {
    await layer.load();
    const layerView = await view.whenLayerView(layer);
    return { layer, layerView };
  }));
  if (!stormTimeLayers) throw new Error("Storm layers are unavailable for clustering.");
  stormClustering = setupStormClustering(
    view, stormLayers, stormTimeLayers.pastWeek,
    (error) => {
      clusterStatus.textContent = `Unable to cluster storm reports: ${message(error)}. Showing individual reports.`;
      clusterStatus.hidden = false;
      console.error("Storm clustering failed", error);
    },
    () => {
      clusterStatus.textContent = "";
      clusterStatus.hidden = true;
    },
  );
  window.setInterval(() => { void stormClustering?.refresh(); }, stormRefreshIntervalMinutes * 60_000);
  // While navigating, invalidate once. Observe scalar viewport values at rest so
  // new JSON objects for the same viewport don't trigger another count.
  reactiveUtils.watch(
    () => {
      if (!view.stationary) return null;
      const extent = view.extent;
      return [
        extent?.xmin, extent?.ymin, extent?.xmax, extent?.ymax, view.rotation, view.scale,
        !!view.visibleArea,
        ...stormLayers.flatMap(({ layer, layerView }) => {
          const visible = visibilityState(layer).every(Boolean) && layerView.visible && layerView.visibleAtCurrentScale;
          return visible
            ? [layer.id, layer.definitionExpression, layerView.dataUpdating, layerView.hasAllFeaturesInView, layerView.filter]
            : [layer.id, false];
        }),
      ];
    },
    () => scheduleCounts(stormLayers),
    { initial: true },
  );
  await setupStateSelection(map, stormLayers);
}

async function setupStateSelection(
  map: ArcGISMap,
  stormLayers: readonly StormLayerView[],
): Promise<void> {
  const view = mapElement.view;
  if (!view) throw new Error("The map view is unavailable.");
  const states = map.allLayers.toArray().find((layer): layer is FeatureLayer =>
    layer instanceof FeatureLayer && layer.layerId === 2 && isBoundaryLayer(layer),
  );
  if (!states) {
    stateStatus.textContent = "State selection is unavailable: the state boundaries layer was not found.";
    return;
  }
  await states.load();
  const statesView = await view.whenLayerView(states);
  states.popupEnabled = false;
  let selectionVersion = 0;
  let originalFilters: (FeatureFilter | null)[] | null = null;
  let highlight: { remove(): void } | null = null;
  stateStatus.textContent = "Click a visible state to filter storm reports.";

  // Keep interactions with the docked summary from becoming map clicks.
  for (const type of ["pointerdown", "pointerup", "click", "dblclick"]) {
    stateSummary.addEventListener(type, (event) => event.stopPropagation());
  }
  clearStateButton.addEventListener("click", () => {
    selectionVersion++;
    selectingState = false;
    invalidate("Clearing state selection...");
    if (originalFilters) {
      stormLayers.forEach(({ layerView }, index) => { layerView.filter = originalFilters![index]; });
      originalFilters = null;
    }
    highlight?.remove();
    highlight = null;
    selectedState = null;
    stateSummary.hidden = true;
    updateItemText();
    stateStatus.textContent = "State selection cleared. Click a visible state to select it again.";
    scheduleCounts(stormLayers);
  });

  mapElement.addEventListener("arcgisViewClick", async (event) => {
    const version = ++selectionVersion;
    // A second click supersedes any state boundary still in flight.
    let invalidated = selectingState;
    try {
      const hit = await view.hitTest(event.detail, { include: states });
      if (version !== selectionVersion) return;
      const result = hit.results.find((item) => item.type === "graphic" && item.graphic.layer === states);
      if (!result || result.type !== "graphic") {
        if (invalidated) {
          selectingState = false;
          scheduleCounts(stormLayers);
        }
        return;
      }
      const objectId = result.graphic.getObjectId();
      if (objectId == null) throw new Error("The selected state has no object ID.");
      selectingState = true;
      invalidate("Loading state boundary...");
      invalidated = true;
      const query = states.createQuery();
      query.objectIds = [objectId];
      query.outFields = [states.objectIdField, "NAME"];
      query.returnGeometry = true;
      // Avoid copying a multi-megabyte coastline into every filter and query.
      // The state layer stops drawing at 1:1,500,000 (~397 m per pixel).
      query.outSpatialReference = view.spatialReference;
      if (view.spatialReference.isWebMercator) query.maxAllowableOffset = 20;
      const response = await states.queryFeatures(query);
      if (version !== selectionVersion) return;
      const feature = response.features[0];
      if (!feature?.geometry || feature.geometry.type !== "polygon" || !feature.attributes.NAME) {
        throw new Error("The selected state's name or polygon is unavailable.");
      }

      // Preserve the original attribute/time filters; incompatible spatial filters cannot be combined safely.
      const filters = originalFilters ?? stormLayers.map(({ layerView }) => layerView.filter?.clone() ?? null);
      if (filters.some((filter) => filter?.geometry)) {
        throw new Error("A storm layer already has a spatial filter. Clear it before selecting a state.");
      }
      const stateFilters = filters.map((filter) => {
        const next = filter?.clone() ?? new FeatureFilter();
        next.geometry = feature.geometry;
        next.spatialRelationship = "intersects";
        return next;
      });
      originalFilters = filters;
      selectedState = { name: String(feature.attributes.NAME) };
      stateName.textContent = selectedState.name;
      stateSummary.hidden = false;
      updateItemText();
      highlight?.remove();
      highlight = statesView.highlight(objectId);
      stormLayers.forEach(({ layerView }, index) => { layerView.filter = stateFilters[index]; });
      stateStatus.textContent = "Showing storm reports within the selected state and map view.";
      selectingState = false;
      scheduleCounts(stormLayers);
    } catch (error) {
      if (version !== selectionVersion) return;
      stateStatus.textContent = `Unable to select state: ${message(error)}`;
      console.error("State selection failed", error);
      selectingState = false;
      if (invalidated) scheduleCounts(stormLayers);
    }
  });
}

async function openMap(): Promise<void> {
  printElement.hidden = true;
  signInScreen.hidden = true;
  workspace.hidden = false;
  signOut.hidden = false;
  let portal: Portal | undefined;
  if (printServiceUrl) {
    printElement.printServiceUrl = printServiceUrl;
    printStatus.textContent = `Select ${nationalLayoutName} or ${stateLayoutName} in the print component. Confirm the layouts and text elements exist on the print service.`;
  } else {
    portal = new Portal({ url: portalUrl, authMode: "immediate" });
    printElement.portal = portal;
    printStatus.textContent = "Loading the organization's custom layouts...";
  }

  try {
    const { map, last24Hours, pastWeek } = createStormMap();
    stormTimeLayers = { last24Hours, pastWeek };
    mapElement.map = map;
    mapElement.viewpoint = new Viewpoint({
      targetGeometry: new Extent({
        xmin: -16254658.132938305,
        ymin: 898924.2659689435,
        xmax: -5220444.265018808,
        ymax: 8633691.830245847,
        spatialReference: { wkid: 102100 },
      }),
    });
    const refreshLast24Hours = () => {
      last24Hours.definitionExpression = last24HoursExpression(new Date());
    };
    window.setInterval(refreshLast24Hours, stormRefreshIntervalMinutes * 60_000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) refreshLast24Hours();
    });
    await mapElement.viewOnReady();
    await watchStormLayers(map);
  } catch (error) {
    countStatus.textContent = `Unable to load the map: ${message(error)}`;
    console.error("Map failed to load", error);
  }

  reactiveUtils.watch(
    () => [printElement.templateOptions?.layoutItem?.id, printElement.templateOptions?.layout, printElement.templateOptions?.state],
    updateItemText,
    { initial: true },
  );
  if (portal) {
    try {
      await portal.load();
      await printElement.componentOnReady();
      const layoutErrors: string[] = [];
      for (const layoutName of [nationalLayoutName, stateLayoutName]) {
        try {
          const results = await portal.queryItems({
            query: `title:"${layoutName}" AND type:"Layout"`,
            num: 100,
          });
          // Portal search can return partial title matches; require one exact Layout item.
          const matchingItems = results.results.filter(
            (item) => item.title === layoutName && item.type === "Layout",
          );
          if (!matchingItems.length) {
            throw new Error(`No accessible Layout item named "${layoutName}" was found.`);
          }
          if (matchingItems.length > 1) {
            throw new Error(`More than one accessible Layout item is named "${layoutName}".`);
          }
          const itemId = matchingItems[0].id;
          if (!itemId) throw new Error(`The Layout item named "${layoutName}" has no item ID.`);
          const layoutItem = new PortalItem({ id: itemId, portal });
          await layoutItem.load();
          if (layoutItem.type !== "Layout") {
            throw new Error(`The portal item named "${layoutName}" is ${layoutItem.type}, not a layout.`);
          }
          await printElement.addPortalTemplate(layoutItem);
          layoutItemIds.set(layoutName, itemId);
        } catch (error) {
          layoutErrors.push(`${layoutName}: ${message(error)}`);
          console.error(`Custom layout "${layoutName}" failed to load`, error);
        }
      }
      updateItemText();
      printStatus.textContent = layoutErrors.length
        ? `Some layouts could not be loaded: ${layoutErrors.join(" ")}. Confirm each exact title is shared with your organization.`
        : "Choose Storm Reports National or Storm Reports State under My templates. Custom layout printing consumes credits.";
    } catch (error) {
      printStatus.textContent = `Unable to initialize custom layouts: ${message(error)}`;
      console.error("Custom layouts failed to initialize", error);
    }
  }
}

signIn.addEventListener("click", async () => {
  signIn.disabled = true;
  authStatus.textContent = "Signing in...";
  try {
    await esriId.getCredential(`${portalUrl}/sharing`);
    await openMap();
  } catch (error) {
    authStatus.textContent = `Sign-in failed: ${message(error)}`;
    console.error("ArcGIS sign-in failed", error);
    signIn.disabled = false;
  }
});
signOut.addEventListener("click", () => {
  esriId.destroyCredentials();
  window.location.reload();
});

async function restoreSession(): Promise<void> {
  // Reuse an existing ArcGIS session without triggering a sign-in prompt on page load.
  try {
    await esriId.checkSignInStatus(`${portalUrl}/sharing`);
  } catch {
    authStatus.textContent = "Sign in to continue.";
    return;
  }
  await openMap();
}

if (portalUrl && appId) {
  void restoreSession();
} else {
  signIn.disabled = true;
  authStatus.textContent = "Set VITE_PORTAL_URL and VITE_APP_ID in .env.local, then restart Vite. See .env.example for the settings.";
}
