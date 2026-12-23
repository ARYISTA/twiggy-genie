export type Point = { lat: number; lng: number };

const EARTH_RADIUS_KM = 6371;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** Straight-line (great-circle) distance. The dataset has no road data. */
export function distanceKm(a: Point, b: Point): number {
  const h =
    Math.sin(radians(b.lat - a.lat) / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(radians(b.lng - a.lng) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Simulated ETA: prep time plus straight-line travel at one average speed, rounded up to a whole minute. */
export function estimateDelivery(prepMinutes: number, from: Point, to: Point, speedKmph: number) {
  const distance = distanceKm(from, to);
  const travelMinutes = Math.ceil((distance / speedKmph) * 60);
  return {
    minutes: prepMinutes + travelMinutes,
    prep_minutes: prepMinutes,
    travel_minutes: travelMinutes,
    distance_km: Math.round(distance * 10) / 10,
    simulated: true as const,
  };
}
