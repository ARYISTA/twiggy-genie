import type { OrderStatus } from "@twiggy/contracts";

export type SimulatedOrder = {
  placedAt: Date;
  prepMinutes: number;
  travelMinutes: number;
  /** 1 is real time. 60 turns a minute into a second. */
  simulatorSpeed: number;
};

const CANCELLABLE: readonly OrderStatus[] = ["PLACED", "ACCEPTED"];
export const isCancellable = (status: OrderStatus) => CANCELLABLE.includes(status);
export const isFinal = (status: OrderStatus) => status === "DELIVERED" || status === "CANCELLED";

/** When the simulator reaches each status. Acceptance and cooking start are fixed shares of the prep time. */
export function timelineOf(order: SimulatedOrder): { status: OrderStatus; at: Date }[] {
  const { prepMinutes: prep, travelMinutes: travel } = order;
  const steps: [OrderStatus, number][] = [
    ["PLACED", 0],
    ["ACCEPTED", prep * 0.1],
    ["PREPARING", prep * 0.2],
    ["OUT_FOR_DELIVERY", prep],
    ["DELIVERED", prep + travel],
  ];
  return steps.map(([status, minutes]) => ({
    status,
    at: new Date(order.placedAt.getTime() + Math.round((minutes * 60_000) / order.simulatorSpeed)),
  }));
}

export const reachedBy = (order: SimulatedOrder, now: Date) => timelineOf(order).filter((s) => s.at <= now);

/** What the customer is told. It ignores the simulator speed on purpose. */
export const estimatedDeliveryAt = (order: SimulatedOrder) =>
  new Date(order.placedAt.getTime() + (order.prepMinutes + order.travelMinutes) * 60_000);
