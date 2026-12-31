import React, { useEffect, useMemo, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

export type FleetMapVehicle = {
  vehicleCode: string;
  plateNumber?: string | null;
  lat: number;
  lng: number;
  statusBucket: string;
  statusLabel?: string;
  speed?: number | null;
};

const BUCKET_COLOR: Record<string, string> = {
  moving: '#16a34a',
  idle_engine: '#f59e0b',
  stopped: '#64748b',
  no_signal: '#ef4444',
};

export type FleetMapTrail = {
  id: string;
  points: Array<{ lat: number; lng: number; at?: string | null }>;
};

type Props = {
  vehicles: FleetMapVehicle[];
  selectedVehicleCode?: string | null;
  height?: number;
  onPickVehicle?: (code: string) => void;
  /** با هر بروزرسانی ناوگان یک‌بار bounds اولیه اعمال می‌شود */
  resetBoundsKey?: string | null;
  trails?: FleetMapTrail[];
  /** نقطه با زمان، بدون خط بین نقطه‌ها */
  trailAsPoints?: boolean;
};

const GpsFleetLiveMap: React.FC<Props> = ({
  vehicles,
  selectedVehicleCode,
  height = 380,
  onPickVehicle,
  resetBoundsKey,
  trails = [],
  trailAsPoints = false,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const markersRef = useRef<Map<string, L.CircleMarker>>(new Map());
  const trailsRef = useRef<L.LayerGroup | null>(null);
  const onPickRef = useRef(onPickVehicle);
  const lastBoundsKeyRef = useRef<string | null>(null);
  const lastSelectedRef = useRef<string | null>(null);

  onPickRef.current = onPickVehicle;

  const points = useMemo(
    () =>
      (vehicles || []).filter(
        (v) =>
          v.lat != null &&
          v.lng != null &&
          Number.isFinite(v.lat) &&
          Number.isFinite(v.lng) &&
          Math.abs(v.lat) <= 90 &&
          Math.abs(v.lng) <= 180
      ),
    [vehicles]
  );

  const pointsKey = useMemo(
    () =>
      points
        .map((p) => `${p.vehicleCode}:${p.lat}:${p.lng}:${p.statusBucket}`)
        .sort()
        .join('|'),
    [points]
  );

  useEffect(() => {
    if (!hostRef.current || mapRef.current) return;
    const map = L.map(hostRef.current, { zoomControl: true, attributionControl: true }).setView(
      [32.5, 53.5],
      5
    );
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap',
    }).addTo(map);
    layerRef.current = L.layerGroup().addTo(map);
    trailsRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
      markersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;

    const alive = new Set<string>();
    const bounds: L.LatLngExpression[] = [];

    for (const v of points) {
      const code = String(v.vehicleCode);
      alive.add(code);
      const color = BUCKET_COLOR[v.statusBucket] || '#64748b';
      let marker = markersRef.current.get(code);
      if (!marker) {
        marker = L.circleMarker([v.lat, v.lng], {
          radius: 8,
          color,
          weight: 2,
          fillColor: color,
          fillOpacity: 0.85,
        });
        marker.bindPopup(
          `<div dir="rtl" style="font-family:tahoma;font-size:12px;text-align:right">
            <strong>کد ${v.vehicleCode}</strong>
            ${v.plateNumber ? `<br/>پلاک ${v.plateNumber}` : ''}
            <br/>${v.statusLabel || v.statusBucket}
            <br/>سرعت: ${v.speed != null ? `${v.speed} km/h` : '—'}
          </div>`
        );
        marker.bindTooltip(String(v.vehicleCode), {
          permanent: true,
          direction: 'top',
          offset: [0, -10],
          className: 'gps-fleet-code-label',
        });
        marker.on('click', () => {
          marker?.openPopup();
          onPickRef.current?.(code);
        });
        marker.addTo(layer);
        markersRef.current.set(code, marker);
      } else {
        marker.setLatLng([v.lat, v.lng]);
        marker.setPopupContent(
          `<div dir="rtl" style="font-family:tahoma;font-size:12px;text-align:right">
            <strong>کد ${v.vehicleCode}</strong>
            ${v.plateNumber ? `<br/>پلاک ${v.plateNumber}` : ''}
            <br/>${v.statusLabel || v.statusBucket}
            <br/>سرعت: ${v.speed != null ? `${v.speed} km/h` : '—'}
          </div>`
        );
      }
      bounds.push([v.lat, v.lng]);
    }

    for (const [code, marker] of markersRef.current) {
      if (!alive.has(code)) {
        layer.removeLayer(marker);
        markersRef.current.delete(code);
      }
    }

    const trailLayer = trailsRef.current;
    if (trailLayer) {
      trailLayer.clearLayers();
      for (const trail of trails) {
        const latlngs = (trail.points || [])
          .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
          .map((p) => [p.lat, p.lng] as [number, number]);
        if (latlngs.length < 1) continue;
        if (trailAsPoints) {
          (trail.points || []).forEach((p, idx) => {
            if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return;
            const when = p.at ? new Date(p.at).toLocaleString('fa-IR') : 'زمان ثبت نشده';
            const dot = L.circleMarker([p.lat, p.lng], {
              radius: 5,
              color: '#0369a1',
              weight: 1,
              fillColor: '#38bdf8',
              fillOpacity: 0.9,
            });
            dot.bindPopup(
              `<div dir="rtl" style="font-family:tahoma;font-size:12px;text-align:right">نقطه ${idx + 1}<br/>${when}</div>`
            );
            dot.addTo(trailLayer);
          });
        } else if (latlngs.length >= 2) {
          L.polyline(latlngs, { color: '#0369a1', weight: 3, opacity: 0.8 }).addTo(trailLayer);
        }
        bounds.push(...latlngs);
      }
    }

    const boundsKey = resetBoundsKey || 'initial';
    if (bounds.length > 0 && lastBoundsKeyRef.current !== boundsKey) {
      if (bounds.length === 1) {
        map.setView(bounds[0], 10, { animate: false });
      } else {
        map.fitBounds(L.latLngBounds(bounds), { padding: [40, 40], maxZoom: 11 });
      }
      lastBoundsKeyRef.current = boundsKey;
    }
  }, [pointsKey, resetBoundsKey, points, trails, trailAsPoints]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const selCode = selectedVehicleCode ? String(selectedVehicleCode) : null;

    for (const [code, marker] of markersRef.current) {
      const v = points.find((p) => String(p.vehicleCode) === code);
      if (!v) continue;
      const color = BUCKET_COLOR[v.statusBucket] || '#64748b';
      const isSel = selCode === code;
      marker.setStyle({
        radius: isSel ? 11 : 8,
        color: isSel ? '#0369a1' : color,
        weight: isSel ? 3 : 2,
        fillColor: color,
        fillOpacity: 0.85,
      });
    }

    if (selCode && selCode !== lastSelectedRef.current) {
      const sel = points.find((p) => String(p.vehicleCode) === selCode);
      if (sel) {
        map.setView([sel.lat, sel.lng], Math.max(map.getZoom(), 10), { animate: true });
      }
      lastSelectedRef.current = selCode;
    }
    if (!selCode) {
      lastSelectedRef.current = null;
    }
  }, [selectedVehicleCode, pointsKey, points]);

  return (
    <div
      ref={hostRef}
      className="w-full rounded-lg border border-slate-200 z-0"
      style={{ height, minHeight: height }}
    />
  );
};

export default GpsFleetLiveMap;