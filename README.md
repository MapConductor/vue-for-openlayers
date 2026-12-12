# @mapconductor/vue-for-openlayers

OpenLayers provider for the MapConductor Vue SDK. The map logic is
`@mapconductor/js-for-openlayers`; this package adds `<OpenLayersMapView>` and
`useOpenLayersMapViewState()`.

```vue
<script setup lang="ts">
import { createGeoPoint, createMapCameraPosition } from '@mapconductor/js-sdk-core';
import { Marker } from '@mapconductor/js-sdk-vue';
import { OpenLayersDesign, OpenLayersMapView, useOpenLayersMapViewState } from '@mapconductor/vue-for-openlayers';
import '@mapconductor/vue-for-openlayers/style.css';

const tokyo = createGeoPoint({ latitude: 35.681, longitude: 139.767 });
const state = useOpenLayersMapViewState({
  mapDesignType: OpenLayersDesign.OpenStreetMap,
  cameraPosition: createMapCameraPosition({ position: tokyo, zoom: 12 }),
});
</script>

<template>
  <OpenLayersMapView :state="state" style="height: 400px">
    <Marker :position="tokyo" />
  </OpenLayersMapView>
</template>
```

Same props as react-for-openlayers's `OpenLayersMapView`, except: `class` / `style`
go on the outer element (no `className` / `containerStyle`; React puts
`className` on the inner, tilted map plane), callbacks can be written as
`@map-click`, `@camera-move-end`, ..., and the children are the default slot.
A full example is in `../examples/basic` (`?provider=openlayers`).
