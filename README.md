# Custom print templates for ArcGIS Online

This sample uses the ArcGIS Maps SDK for JavaScript Print component to populate two custom layouts with live NOAA storm reports. Choose the national layout for a table of reports by state, or click a state and use the state layout for a county breakdown.

## Run locally

1. Use Node.js 24 and run `npm ci` in the repository root.
2. Register an OAuth application in your ArcGIS Online organization. Add `http://127.0.0.1:5173/` as a redirect URI. If you change the host or port, register the exact URL you use.
3. Copy `.env.example` to `.env.local`. In PowerShell, run `Copy-Item .env.example .env.local`. Set `VITE_PORTAL_URL` to your organization URL (for example, `https://your-org.maps.arcgis.com`) and `VITE_APP_ID` to your OAuth app ID. Leave `VITE_PRINT_SERVICE_URL` blank to use the organization's print service.
4. Run `npm run dev -- --host 127.0.0.1 --port 5173 --strictPort` and sign in with an account that can access your layouts. See [Printing](#printing) for the required layout and text element names.

Git ignores `.env.local`. Vite embeds the configured values in the browser bundle. Never put a client secret, password, or access token in these settings. Restart Vite after editing them.

## Map and counts

The map uses the NOAA storm reports service layer 4 directly rather than loading a web map. Both the past-week layer and the initially hidden past-24-hour layer reference this live service. The 24-hour layer filters `INCIDENT_DATETIME` to a rolling UTC window, updated every 15 minutes and when the page becomes visible; the past-week layer refreshes every 15 minutes. The browser's clock must be accurate. The app automatically counts storm reports within the current map view from visible storm-report layers, respecting layer visibility, scale and filters. Overlapping layers of the same service are deduplicated by object ID. It retrieves their `INCIDENT_TYPE`, `INCIDENT_CODE`, `STATE` and `COUNTY` attributes in batches for counts and the print legend. Counts update as the view or layer visibility changes. If the view has not loaded all relevant features, the app reports an error instead of printing incomplete counts.

At scales of 1:20 million and farther out, nearby reports of the same event type are clustered using their existing symbol. Cluster symbols grow with the number of reports. Click a cluster to see its count. Event types are refreshed from the live service every 15 minutes. Zoom in to see individual reports.

For clustered prints, the app captures the symbols as an image. With **Advanced options → Dynamic legend** on, the app builds a legend for each visible storm layer from the incident codes in the current map view, using the same filters as the counts. Turning it off keeps the full set of storm symbols. Turning **Legend** off omits the legend. For unclustered views the print service handles the setting directly.

Use the map search to find addresses and places. Search uses the ArcGIS World Geocoding Service and the signed-in account's access.

Click a visible state polygon to select it. The app loads its boundary, filters the storm layer views to incidents inside it, and shows a docked summary of incidents in both the state and the current map view. The clear button restores the original layer-view filters. If the state boundaries layer is hidden or outside its visible scale range, make it visible and zoom out before selecting. Existing spatial layer-view filters must be cleared before selecting a state.

## Map performance

The app waits for navigation to stop, groups rapid changes into one recount, and cancels outdated queries. It reads summary attributes from the loaded layer views in batches of up to 500 records. Missing fields or incomplete batches fall back to the NOAA service. Printing stays unavailable until the app has verified the counts.

Cluster layers load together in the background at national scales. The app creates them only for visible time periods and reuses them on later zooms. Selecting a state updates the cluster filters only when needed.

Run `node --test tests/*.test.ts` in Node.js 24 to check the cached and fallback paths, cancellation, clustering, and print behavior.

## Printing

The app finds the organization's `Storm Reports National` and `Storm Reports State` Layout items by exact title and adds each to **My templates**. Each must be shared with the organization and accessible to the signed-in user. Both layouts receive `Storm Count`; the national layout receives `Storms per State`, and the state layout receives `Storms per County`. Select a state before exporting the state layout. With a selection, its name is appended to the print title, and counts and displayed storm layers are restricted to that state's boundary and the current map view; clear it to return to the national view. Tables are sorted by descending count, with bold column headings. The national state table uses one column for up to 26 states and two columns for more. ArcGIS Online custom layout printing requires the appropriate privileges and consumes credits; the component displays the cost before export. No shared data is edited. Printing is hidden while counts are unavailable or updating.

The print title follows the visible storm layers: past 24 hours or past week. If both are visible, it says past week because that layer includes the 24-hour reports. Custom title text and the selected-state suffix are retained. World Hillshade remains visible on the map but is excluded from the legend.

At ZIP-code scales, an Esri World Transportation overlay shows roads and highways; it can also include railroads and airports. When preserving map extent (the default), the print request preserves the on-screen visibility of this overlay and the state, county, and ZIP boundary layers even when the layout changes the output scale. Other scale-dependent layers, and prints using a manually set scale, use their configured print scales.

To use a compatible custom print service, set the optional override in `.env.local`.

```text
VITE_PRINT_SERVICE_URL=https://your-server.example.com/arcgis/rest/services/YourPrintService/GPServer/Export%20Web%20Map%20Task
```

For a custom print service, publish the same template and custom-text names described above. Restart Vite after changing configuration. The printed map's extent can differ from the on-screen extent depending on layout aspect ratio or print options.

## Code organization

- `src/map/createMap.ts` configures the service layers, basemap, and rolling 24-hour filter.
- `src/main.ts` connects the map, state selection, counts, and print component.
- `src/print/` contains the count queries, layout text and title formatting, and print validation.
