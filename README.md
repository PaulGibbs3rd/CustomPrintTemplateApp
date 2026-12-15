# Storm incident print prototype

Generated with `@arcgis/create` using the `js-maps-sdk-vite` template. The app uses ArcGIS Maps SDK for JavaScript map components, Calcite, TypeScript, and Vite.

## Run locally

1. Run `npm install` and `npm run dev -- --host 127.0.0.1 --port 5173 --strictPort`.
2. Register `http://127.0.0.1:5173/` as an OAuth redirect URI for the supplied ArcGIS Online application ID. If you use another host or port, register that exact URL instead.
3. Sign in with an account authorized for the shared print layouts and the configured services.

The map uses the NOAA storm reports service layer 4 directly rather than loading a web map. Both the past-week layer and the initially hidden past-24-hour layer reference this live service. The 24-hour layer filters `INCIDENT_DATETIME` to a rolling UTC window, updated every 15 minutes and when the page becomes visible; the past-week layer refreshes every 15 minutes. The browser's clock must be accurate. The app automatically counts storm reports within the current map view from visible storm-report layers, respecting layer visibility, scale and filters. Overlapping layers of the same service are deduplicated by object ID. It retrieves their `INCIDENT_TYPE`, `INCIDENT_CODE`, `STATE` and `COUNTY` attributes in batches for counts and the print legend. Counts update as the view or layer visibility changes. If the view has not loaded all relevant features, the app reports an error instead of printing incomplete counts.

At scales of 1:20 million and farther out, nearby reports of the same event type are clustered using their existing symbol. Cluster symbols grow with the number of reports, with sizing adjusted for each event type and map scale; click a cluster to see its count. Event types are refreshed from the live service every 15 minutes. Zoom in to see individual reports. When printing a clustered view, the cluster symbols are captured from the map and the legend shows the visible incident symbols.

Use the map search to find addresses and places. Search uses the ArcGIS World Geocoding Service and the signed-in account's access.

Click a visible state polygon to select it. The app loads its boundary, filters the storm layer views to incidents inside it, and shows a docked summary of incidents in both the state and the current map view. The clear button restores the original layer-view filters. If the state boundaries layer is hidden or outside its visible scale range, make it visible and zoom out before selecting. Existing spatial layer-view filters must be cleared before selecting a state.

## Printing

The app finds the organization's `Storm Reports National` and `Storm Reports State` Layout items by exact title and adds each to **My templates**. Each must be shared with the organization and accessible to the signed-in user. Both layouts receive `Storm Count`; the national layout receives `Storms per State`, and the state layout receives `Storms per County`. Select a state before exporting the state layout. With a selection, its name is appended to the print title, and counts and displayed storm layers are restricted to that state's boundary and the current map view; clear it to return to the national view. Tables are sorted by descending count, with bold column headings. The national state table uses one column for up to 26 states and two columns for more. ArcGIS Online custom layout printing requires the appropriate privileges and consumes credits; the component displays the cost before export. No shared data is edited. Printing is hidden while counts are unavailable or updating.

The print title follows the visible storm layers: past 24 hours or past week. If both are visible, it says past week because that layer includes the 24-hour reports. Custom title text and the selected-state suffix are retained. World Hillshade remains visible on the map but is excluded from the legend.

At ZIP-code scales, an Esri World Transportation overlay shows roads and highways; it can also include railroads and airports. When preserving map extent (the default), the print request preserves the on-screen visibility of this overlay and the state, county, and ZIP boundary layers even when the layout changes the output scale. Other scale-dependent layers, and prints using a manually set scale, use their configured print scales.

To use a specific compatible custom print service instead of the organization's settings, create a local `.env.local` file:

```text
VITE_PRINT_SERVICE_URL=https://your-server.example.com/arcgis/rest/services/YourPrintService/GPServer/Export%20Web%20Map%20Task
```

For a custom print service, publish the same template and custom-text names described above. Restart Vite after changing configuration. The printed map's extent can differ from the on-screen extent depending on layout aspect ratio or print options.

Do not put client secrets, passwords, or tokens in environment files or frontend code. The OAuth client ID is public; access is controlled by the signed-in user's privileges and resource sharing.

## Code organization

- `src/map/createMap.ts` configures the service layers, basemap, and rolling 24-hour filter.
- `src/main.ts` connects the map, state selection, counts, and print component.
- `src/print/` contains the count queries, layout text and title formatting, and print validation.
