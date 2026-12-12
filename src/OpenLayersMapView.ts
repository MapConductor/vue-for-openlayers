import {
  computed,
  defineComponent,
  h,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  toRaw,
  watch,
  watchEffect,
  type CSSProperties,
  type PropType,
} from 'vue';
import {
  MapViewScope,
  MarkerAnimationLayer,
  MapAttributionOverlay,
  InfoBubbleOverlay,
  createMapContextValue,
  mapViewBaseProps,
  provideMapContext,
  provideMapServiceRegistry,
  provideMapViewScope,
  type DefaultSlot,
  type InfoBubbleEntry,
  type MapViewBaseProps,
  type SdkComponent,
} from '@mapconductor/js-sdk-vue';
import {
  useMapViewStyle,
  useCameraRestriction,
  useMapUISettings,
  usePolylineTilingOptions,
  useCircleTilingOptions,
  useMarkerRenderingSupport,
} from '@mapconductor/js-sdk-vue/internal';
import {
  MarkerTilingOptions,
  PolylineTilingOptions,
  CircleTilingOptions,
  createDefaultIcon,
  type GeoPoint,
  type GeoRectBounds,
  type MapCameraPosition,
  type MarkerAnimationOverlayEntry,
  type OverlayCollector,
  mapViewStateInternal,
  markerIconExtentPx,
  type GeoPointInterface,
  type Offset,
} from '@mapconductor/js-sdk-core';
import {
  OpenLayersProvider,
  type OpenLayersConfig,
  type OpenLayersMapViewController,
  type OpenLayersMapViewStateInterface,
} from '@mapconductor/js-for-openlayers';
import type { MapOptions } from 'ol/Map';


/**
 * Screen position of `position`, or null before OpenLayers has drawn its first
 * frame. Until then `map.getPixelFromCoordinate()` returns null and the
 * holder's `toScreenOffset` reads index 0 of it and throws. React's view makes
 * the same call but re-renders less often at start-up, so it hits this 0-1
 * times per load; this view re-renders its camera overlays on every tick and
 * hit it on every load. Overlays without a position skip that frame (as the
 * MapKit view does for its null projections); the view redraws them on the
 * first rendered frame. The holder itself is left as it is: it is shared with
 * react-for-openlayers (VUE_PORT.md, known issues).
 */
function screenOffsetOrNull(
  holder: { toScreenOffset(position: GeoPointInterface): Offset },
  position: GeoPointInterface,
): Offset | null {
  try {
    return holder.toScreenOffset(position);
  } catch {
    return null;
  }
}

/**
 * Props of `<OpenLayersMapView>`. Same names and meaning as react-for-openlayers's
 * `OpenLayersMapViewProps`, except that `class` and `style` (attributes) go on
 * the outer element instead of `className` / `containerStyle`, and the
 * children are the default slot.
 */
export interface OpenLayersMapViewProps extends MapViewBaseProps<OpenLayersMapViewStateInterface> {
  maxZoom?: number;
  minZoom?: number;
  /** Restricts panning/zooming so the viewport cannot leave this rectangle. */
  restrictBounds?: GeoRectBounds;
  options?: Omit<MapOptions, 'target'>;
  onError?: (error: Error) => void;
  markerTilingOptions?: MarkerTilingOptions;
  /**
   * When to draw polylines as raster tiles ({@link PolylineTilingOptions.Default} if omitted).
   * Read when the map is created; a later value applies from the next time the polylines are
   * handed to the map.
   */
  polylineTilingOptions?: PolylineTilingOptions;
  /**
   * When to draw circles as raster tiles ({@link CircleTilingOptions.Default} if omitted).
   * Read when the map is created; a later value applies from the next time the circles are
   * handed to the map.
   */
  circleTilingOptions?: CircleTilingOptions;
}

/**
 * While the 2D view fakes tilt with a CSS `rotateX` on the map, native
 * OpenLayers canvas markers would be flattened against the ground, so they're
 * hidden and their upright "billboards" are drawn here instead. A single
 * `<canvas>` (redrawn on a rAF so markers stay glued to the map during
 * pans/zooms/tilts) lives in the untransformed outer container and positions
 * each icon via the tilt-aware `toScreenOffset`. Only non-tiled markers are
 * drawn; tiled markers are painted by the raster tile layer, which is part of
 * the tilted map. The canvas is draw-only (`pointer-events: none`); clicks flow
 * through the map's click handler. Port of react-for-openlayers's `OpenLayersTiltMarkerCanvas`.
 */
const OpenLayersTiltMarkerCanvas = defineComponent({
  name: 'OpenLayersTiltMarkerCanvas',
  props: {
    controller: { type: Object as PropType<OpenLayersMapViewController>, required: true },
    active: { type: Boolean, required: true },
  },
  setup(props) {
    const canvasRef = ref<HTMLCanvasElement | null>(null);

    // After render, so the canvas exists when `active` turns on.
    watchEffect((onCleanup) => {
      const active = props.active;
      const controller = props.controller;
      if (!active) return;
      const canvas = canvasRef.value;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;

      const images = new Map<string, HTMLImageElement>();
      const imageFor = (url: string): HTMLImageElement | null => {
        let img = images.get(url);
        if (!img) {
          img = new Image();
          img.src = url;
          images.set(url, img);
        }
        return img.complete && img.naturalWidth > 0 ? img : null;
      };

      let raf = 0;
      const draw = () => {
        const parent = canvas.parentElement;
        const width = parent?.clientWidth ?? 0;
        const height = parent?.clientHeight ?? 0;
        const dpr = window.devicePixelRatio || 1;
        if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
          canvas.width = Math.round(width * dpr);
          canvas.height = Math.round(height * dpr);
          canvas.style.width = `${width}px`;
          canvas.style.height = `${height}px`;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);

        const holder = controller.holder;
        const items = controller
          .getNonTiledMarkerStates()
          // Markers currently animating (Drop/Bounce) are drawn by the screen-space
          // animation overlay; drawing them here too would leave a static duplicate.
          .filter((marker) => marker.getAnimation() == null)
          .map((marker) => {
            const bitmapIcon = (marker.icon ?? createDefaultIcon()).toBitmapIcon();
            const screen = screenOffsetOrNull(holder, marker.position);
            return screen && { bitmapIcon, x: screen.x, y: screen.y, zIndex: marker.zIndex ?? 0 };
          })
          .filter((item): item is NonNullable<typeof item> => item != null)
          // A larger zIndex paints last (in front), as on the native markers; on a
          // tie, nearer markers (lower on screen) paint last so they overlap those
          // behind them, matching the tilted perspective, and on the same screen
          // row the left one does. This is markerDrawOrder's rule with the bearing
          // applied, read straight off the screen.
          .sort((a, b) => (a.zIndex - b.zIndex) || (a.y - b.y) || (b.x - a.x));

        for (const { bitmapIcon, x, y } of items) {
          const img = imageFor(bitmapIcon.url);
          if (!img) continue;
          const { width: w, height: hgt } = bitmapIcon.size;
          ctx.drawImage(img, x - bitmapIcon.anchor.x * w, y - bitmapIcon.anchor.y * hgt, w, hgt);
        }
        raf = requestAnimationFrame(draw);
      };
      raf = requestAnimationFrame(draw);
      onCleanup(() => cancelAnimationFrame(raf));
    }, { flush: 'post' });

    return () =>
      props.active
        ? h('canvas', {
            ref: canvasRef,
            style: { position: 'absolute', inset: 0, zIndex: 600, pointerEvents: 'none' },
          })
        : null;
  },
});

/**
 * Port of react-for-openlayers's `OpenLayersMapView`. The map and its controller
 * come from js-for-openlayers; this file only wires them to Vue: the same steps
 * in the same order as the React view, with effects as watchers and the
 * context as provide/inject.
 */
export const OpenLayersMapView = defineComponent({
  name: 'OpenLayersMapView',
  props: {
    ...mapViewBaseProps<OpenLayersMapViewStateInterface>(),
    maxZoom: Number,
    minZoom: Number,
    restrictBounds: Object as PropType<GeoRectBounds>,
    options: Object as PropType<Omit<MapOptions, 'target'>>,
    onError: Function as PropType<(error: Error) => void>,
    markerTilingOptions: Object as PropType<MarkerTilingOptions>,
    polylineTilingOptions: Object as PropType<PolylineTilingOptions>,
    circleTilingOptions: Object as PropType<CircleTilingOptions>,
  },
  setup(props, { slots }) {
    // The view owns its state for its lifetime, as the React view's mount
    // effect does. Unwrapped: the controller and listeners need the object.
    const state = toRaw(props.state);

    const outerContainer = ref<HTMLDivElement | null>(null);
    const container = ref<HTMLDivElement | null>(null);
    const provider = new OpenLayersProvider();
    const scope = new MapViewScope();
    const controller = shallowRef<OpenLayersMapViewController | null>(null);
    const bubbleEntries = shallowRef<InfoBubbleEntry[]>([]);
    const animationEntries = shallowRef<MarkerAnimationOverlayEntry[]>([]);
    const cameraTick = shallowRef(0);
    const bridgeUnsubs: (() => void)[] = [];
    let destroyed = false;

    const context = createMapContextValue({ controller: null, isReady: false, isLoaded: false, state });
    provideMapContext(context);
    provideMapViewScope(scope);
    provideMapServiceRegistry(state.serviceRegistry);

    // 地図の見た目。何が起きるかはこのバックエンドが宣言した能力で決まるので、
    // ここにプロバイダ固有の分岐は無い。
    useMapViewStyle(state, controller, () => props.mapStyle, () => props.onStyleDiagnostics);

    const visualTilt = shallowRef(state.cameraPosition.tilt);
    const visualBearing = shallowRef(state.cameraPosition.bearing);
    const experimentalTilt = computed(() => Math.min(60, Math.abs(visualTilt.value)));
    // The plane's transform tilts the native canvas markers flat and turns them with
    // the map, so while it tilts or rotates they're hidden and drawn as upright
    // canvas billboards instead.
    const usesBillboards = computed(() => experimentalTilt.value > 0.5 || Math.abs(visualBearing.value) > 0.01);
    // The plane has to cover the viewport whatever the angle. Undoing the tilt
    // stretches the viewport to H / cos(tilt) along the screen's vertical, and
    // undoing the rotation turns that rectangle by the bearing; a square as wide
    // as its diagonal covers it at every bearing. A fixed 200% plane does not:
    // turned 90 or 270 degrees, its height becomes the screen width, which a
    // wide viewport outgrows and shows grey bands at the sides.
    const viewportSize = shallowRef<{ width: number; height: number } | null>(null);
    let resizeObserver: ResizeObserver | null = null;
    onMounted(() => {
      const outer = outerContainer.value;
      if (!outer) return;
      const update = () => {
        const width = outer.clientWidth;
        const height = outer.clientHeight;
        const prev = viewportSize.value;
        if (prev?.width === width && prev?.height === height) return;
        viewportSize.value = { width, height };
      };
      update();
      resizeObserver = new ResizeObserver(update);
      resizeObserver.observe(outer);
    });
    onBeforeUnmount(() => resizeObserver?.disconnect());
    const planeSide = computed(() => {
      const size = viewportSize.value;
      return size
        ? Math.ceil(Math.hypot(
            size.width,
            size.height / Math.cos((experimentalTilt.value * Math.PI) / 180),
          ))
        : null;
    });
    const mapPlaneStyle = computed((): CSSProperties => ({
      position: 'absolute',
      left: '50%',
      top: '50%',
      width: planeSide.value != null ? `${planeSide.value}px` : '200%',
      height: planeSide.value != null ? `${planeSide.value}px` : '200%',
      // Transforms apply right to left: turn the map first, then tilt it about
      // the *screen* x axis. The other order tilts along the map's own axis,
      // which leans the map sideways whenever it is rotated.
      transform: `translate(-50%, -50%) rotateX(${experimentalTilt.value}deg) rotateZ(${visualBearing.value}deg)`,
      transformOrigin: '50% 50%',
      transformStyle: 'flat',
      willChange: 'transform',
      backfaceVisibility: 'hidden',
    }));

    watch([visualTilt, visualBearing, planeSide], (_value, _old, onCleanup) => {
      const frame = requestAnimationFrame(() => {
        controller.value?.getMap().updateSize();
      });
      onCleanup(() => cancelAnimationFrame(frame));
    });

    // Swap between native canvas markers (flat, north-up) and upright canvas
    // billboards (tilted or rotated): hide the native marker layer meanwhile.
    watch([controller, usesBillboards], ([ctrl, billboards]) => {
      ctrl?.setNativeMarkersVisible(!billboards);
    }, { immediate: true });

    onMounted(() => {
      if (!container.value) return;
      const outer = outerContainer.value;

      const config: OpenLayersConfig = {
        container: container.value,
        initCameraPosition: state.cameraPosition,
        mapDesignType: state.mapDesignType,
        maxZoom: props.maxZoom,
        minZoom: props.minZoom,
        restrictBounds: props.restrictBounds,
        markerTilingOptions: props.markerTilingOptions,
        polylineTilingOptions: props.polylineTilingOptions,
        circleTilingOptions: props.circleTilingOptions,
        options: props.options,
      };

      provider.initialize(config).then((rawController) => {
        if (destroyed) return;
        const ctrl = rawController as OpenLayersMapViewController;
        const controls = container.value?.querySelectorAll<HTMLElement>('.ol-control');
        controls?.forEach((control) => outer?.appendChild(control));
        mapViewStateInternal(state).setController(ctrl);
        mapViewStateInternal(state).setCameraPositionChangeListener((camera) => {
          visualTilt.value = camera.tilt;
          visualBearing.value = camera.bearing;
          cameraTick.value++;
        });
        controller.value = ctrl;
        context.controller = ctrl;
        // Overlays skipped before the first frame (see screenOffsetOrNull) are
        // drawn once it lands.
        ctrl.holder.map.once('rendercomplete', () => { cameraTick.value++; });

        ctrl.setCameraMoveStartListener((camera: MapCameraPosition) => {
          visualTilt.value = camera.tilt;
          visualBearing.value = camera.bearing;
          mapViewStateInternal(state).updateCameraPosition(camera);
          props.onCameraMoveStart?.(camera);
        });
        ctrl.setCameraMoveListener((camera: MapCameraPosition) => {
          visualTilt.value = camera.tilt;
          visualBearing.value = camera.bearing;
          mapViewStateInternal(state).updateCameraPosition(camera);
          props.onCameraMove?.(camera);
          cameraTick.value++;
        });
        ctrl.setCameraMoveEndListener((camera: MapCameraPosition) => {
          visualTilt.value = camera.tilt;
          visualBearing.value = camera.bearing;
          mapViewStateInternal(state).updateCameraPosition(camera);
          props.onCameraMoveEnd?.(camera);
          cameraTick.value++;
        });
        ctrl.setMapClickListener((point: GeoPoint) => props.onMapClick?.(point));
        ctrl.setMapLongClickListener((point: GeoPoint) => props.onMapLongClick?.(point));
        ctrl.setMapInitializedListener(() => {
          // 地図が出来た時点の実カメラ（visibleRegion 込み）を state へ流し込む。
          const initial = controller.value?.getCameraPosition() ?? null;
          if (initial) mapViewStateInternal(state).updateCameraPosition(initial);
          context.isLoaded = true;
          props.onMapLoaded?.(state);
        });

        const registry = scope.buildRegistry();
        for (const overlay of registry.getAll()) {
          bridgeUnsubs.push(overlay.subscribe((data) => {
            overlay.render(data, ctrl).catch(console.error);
          }));
        }

        bridgeUnsubs.push(scope.bubbleCollector.subscribe((entries) => {
          bubbleEntries.value = Array.from(entries.values());
        }));

        ctrl.setMarkerAnimationOverlayHost(scope.markerAnimationStore.start);
        bridgeUnsubs.push(() => ctrl.setMarkerAnimationOverlayHost(null));
        bridgeUnsubs.push(scope.markerAnimationStore.subscribe((entries) => {
          animationEntries.value = entries;
        }));

        const capable = ctrl as unknown as Record<string, (state: never) => unknown>;
        const setupUpdateHandler = <S extends { id: string }>(
          collector: OverlayCollector<S>,
          hasMethod: string,
          updateMethod: string,
          onUpdated?: () => void,
        ) => {
          collector.setUpdateHandler((nextState) => {
            if ((capable[hasMethod] as (value: S) => boolean)?.(nextState)) {
              void (capable[updateMethod] as (value: S) => Promise<void>)?.(nextState);
              onUpdated?.();
            }
          });
          bridgeUnsubs.push(() => collector.setUpdateHandler(null));
        };

        setupUpdateHandler(scope.markerCollector, 'hasMarker', 'updateMarker', () => { cameraTick.value++; });
        setupUpdateHandler(scope.circleCollector, 'hasCircle', 'updateCircle');
        setupUpdateHandler(scope.polylineCollector, 'hasPolyline', 'updatePolyline');
        setupUpdateHandler(scope.polygonCollector, 'hasPolygon', 'updatePolygon');
        setupUpdateHandler(scope.groundImageCollector, 'hasGroundImage', 'updateGroundImage');
        setupUpdateHandler(scope.rasterLayerCollector, 'hasRasterLayer', 'updateRasterLayer');
        context.isReady = true;
      }).catch((reason: unknown) => {
        if (destroyed) return;
        const error = reason instanceof Error ? reason : new Error(String(reason));
        console.error('Failed to initialize OpenLayers:', error);
        props.onError?.(error);
      });
    });

    onBeforeUnmount(() => {
      destroyed = true;
      outerContainer.value?.querySelectorAll<HTMLElement>('.ol-control').forEach((control) => control.remove());
      mapViewStateInternal(state).setCameraPositionChangeListener(null);
      mapViewStateInternal(state).setController(null);
      controller.value = null;
      bridgeUnsubs.forEach((unsubscribe) => unsubscribe());
      bridgeUnsubs.length = 0;
      provider.destroy();
      // Design changes are applied live via the controller (see the state's
      // `mapDesignType` setter), so the map is never torn down for one.
    });

    useMapUISettings(state, controller);
    usePolylineTilingOptions(controller, () => props.polylineTilingOptions);
    useCircleTilingOptions(controller, () => props.circleTilingOptions);
    // マップ生成時 config だけでなく、prop の変化にも追随させる（android-sdk 相当）。
    useCameraRestriction(controller, () => ({
      cameraRestriction: props.cameraRestriction,
      restrictBounds: props.restrictBounds,
      minZoom: props.minZoom,
      maxZoom: props.maxZoom,
    }));

    // マーカー描画 capability をこのマップのサービスレジストリへ登録する。
    // marker-clustering などの拡張がここから解決する。
    useMarkerRenderingSupport(state, scope, controller);

    // Everything that moves with the camera, in a component of its own: the
    // React view re-renders as a whole on every camera tick, children
    // included. Here only this part does, and the app's slot is left alone.
    const CameraOverlays = defineComponent({
      name: 'OpenLayersCameraOverlays',
      setup() {
        return () => {
          void cameraTick.value;
          const ctrl = controller.value;
          return [
            ctrl
              ? h('div', { style: { position: 'absolute', inset: 0, zIndex: 750, pointerEvents: 'none', overflow: 'hidden' } }, [
                  h(MapAttributionOverlay, {
                    scope,
                    camera: state.cameraPosition,
                    designAttributionRules: state.mapDesignType.attributionRules,
                  }),
                ])
              : null,
            animationEntries.value.length > 0 && ctrl
              ? h('div', { style: { position: 'absolute', inset: 0, zIndex: 650, pointerEvents: 'none' } }, [
                  h(MarkerAnimationLayer, {
                    entries: animationEntries.value,
                    resolveScreenOffset: (entry) => screenOffsetOrNull(ctrl.holder, entry.state.position),
                  }),
                ])
              : null,
            bubbleEntries.value.length > 0 && ctrl
              ? h(
                  'div',
                  { style: { position: 'absolute', inset: 0, zIndex: 750, pointerEvents: 'none', overflow: 'hidden' } },
                  bubbleEntries.value.map((entry) => {
                    const icon = entry.icon;
                    const positionOffset = screenOffsetOrNull(ctrl.holder, entry.positionProvider());
                    if (!positionOffset) return null;
                    return h(
                      InfoBubbleOverlay,
                      {
                        key: entry.id,
                        positionOffset,
                        iconSize: markerIconExtentPx(icon),
                        iconOffset: icon ? icon.anchor : { x: 0.5, y: 0.5 },
                        infoAnchorOffset: icon ? icon.infoAnchor : { x: 0.5, y: 0.5 },
                        tailOffset: entry.tailOffset,
                        bubbleStyle: { pointerEvents: 'auto' },
                      },
                      { default: () => [entry.content()] },
                    );
                  }),
                )
              : null,
          ];
        };
      },
    });

    return () =>
      h(
        'div',
        {
          ref: outerContainer,
          style: { position: 'relative', width: '100%', height: '100%', overflow: 'hidden' },
        },
        [
          h('div', { ref: container, style: mapPlaneStyle.value }),
          controller.value
            ? h(OpenLayersTiltMarkerCanvas, { controller: controller.value, active: usesBillboards.value })
            : null,
          h(CameraOverlays),
          slots.default?.(),
        ],
      );
  },
}) as unknown as SdkComponent<OpenLayersMapViewProps, DefaultSlot>;
