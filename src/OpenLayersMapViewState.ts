import {
  OpenLayersMapViewState,
  type OpenLayersMapViewStateInterface,
  type OpenLayersMapViewStateParams,
} from '@mapconductor/js-for-openlayers';

/**
 * Creates the view state for a `<OpenLayersMapView>`. The Vue counterpart of
 * react-for-openlayers's `useOpenLayersMapViewState`: call it once in `setup()`.
 *
 * The state is a plain object on purpose. Keep it out of `ref()` /
 * `reactive()` (a deep proxy would wrap the map controller it holds); to
 * follow the camera, use `@camera-move-end` or read `state.cameraPosition`
 * in a handler.
 */
export function useOpenLayersMapViewState(params: OpenLayersMapViewStateParams = {}): OpenLayersMapViewStateInterface {
  return new OpenLayersMapViewState(params);
}
