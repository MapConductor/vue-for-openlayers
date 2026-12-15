import { useObservedMapViewState } from '@mapconductor/js-sdk-vue/internal';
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
 * `reactive()` (a deep proxy would wrap the map controller it holds).
 * `state.cameraPosition`, `state.mapDesignType` and `state.uiSettings` are
 * reactive reads all the same: a template that reads one follows the map.
 */
export function useOpenLayersMapViewState(params: OpenLayersMapViewStateParams = {}): OpenLayersMapViewStateInterface {
  return useObservedMapViewState(new OpenLayersMapViewState(params));
}
