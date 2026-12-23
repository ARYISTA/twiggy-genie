import { describe, expect, it } from "vitest";
import { distanceKm, estimateDelivery } from "../../packages/commerce/src/delivery/eta.ts";
import {
  estimatedDeliveryAt,
  isCancellable,
  reachedBy,
  timelineOf,
} from "../../packages/commerce/src/orders/timeline.ts";

const origin = { lat: 12.97, lng: 77.59 };

describe("ETA", () => {
  it("measures one degree of latitude as about 111.2 km", () => {
    expect(distanceKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.19, 1);
  });
  it("is only prep time at the restaurant's door", () => {
    expect(estimateDelivery(18, origin, origin, 25)).toMatchObject({ minutes: 18, travel_minutes: 0 });
  });
  it("adds travel at the configured speed, rounded up", () => {
    const fiveKmNorth = { lat: origin.lat + 5 / 111.19, lng: origin.lng };
    expect(estimateDelivery(10, origin, fiveKmNorth, 25)).toMatchObject({ distance_km: 5, simulated: true });
    expect(estimateDelivery(10, origin, fiveKmNorth, 24).travel_minutes).toBe(13);
    expect(estimateDelivery(10, origin, fiveKmNorth, 50).travel_minutes).toBeLessThan(8);
  });
});

describe("order simulator", () => {
  const placedAt = new Date("2026-12-23T13:30:00Z");
  const order = { placedAt, prepMinutes: 20, travelMinutes: 10, simulatorSpeed: 1 };
  const after = (minutes: number) => new Date(placedAt.getTime() + minutes * 60_000);
  const statusAfter = (minutes: number, speed = 1) =>
    reachedBy({ ...order, simulatorSpeed: speed }, after(minutes)).at(-1)?.status;

  it.each([
    [0, "PLACED"],
    [2, "ACCEPTED"],
    [4, "PREPARING"],
    [19.9, "PREPARING"],
    [20, "OUT_FOR_DELIVERY"],
    [29.9, "OUT_FOR_DELIVERY"],
    [30, "DELIVERED"],
  ])("after %d minutes the order is %s", (minutes, status) => expect(statusAfter(minutes)).toBe(status));

  it("runs faster for demos without changing the customer's estimate", () => {
    expect(statusAfter(0.5, 60)).toBe("DELIVERED");
    expect(estimatedDeliveryAt({ ...order, simulatorSpeed: 60 })).toEqual(after(30));
    expect(timelineOf({ ...order, simulatorSpeed: 60 }).at(-1)?.at).toEqual(after(0.5));
  });
  it("can be cancelled only before cooking starts", () => {
    expect(
      (["PLACED", "ACCEPTED", "PREPARING", "DELIVERED", "CANCELLED"] as const).map(isCancellable),
    ).toEqual([true, true, false, false, false]);
  });
});
