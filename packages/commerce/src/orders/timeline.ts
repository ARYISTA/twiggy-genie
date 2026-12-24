import type { OrderStatus } from "@twiggy/contracts";

export type SimulatedOrder = {
  placedAt: Date;
  prepMinutes: number;
  travelMinutes: number;
  /** 1 is real time. 60 turns a minute into a second. */
  simulatorSpeed: number;
  /** The user's demo speed. It applies on top of `simulatorSpeed`, from `demoSince` on. */
  demoSpeed?: number;
  demoSince?: Date | null;
  /** Simulated minutes that had passed at `demoSince`. */
  demoMinutes?: number;
};

const CANCELLABLE: readonly OrderStatus[] = ["PLACED", "ACCEPTED"];
export const isCancellable = (status: OrderStatus) => CANCELLABLE.includes(status);
export const isFinal = (status: OrderStatus) => status === "DELIVERED" || status === "CANCELLED";

/** The moment from which the current speed applies, and how far the simulation was then. */
const clockOf = (order: SimulatedOrder) => ({
  since: (order.demoSince ?? order.placedAt).getTime(),
  minutes: order.demoSince ? (order.demoMinutes ?? 0) : 0,
  speed: order.simulatorSpeed * (order.demoSpeed ?? 1),
});

/** Simulated minutes since the order was placed. They never run backwards. */
export function minutesBy(order: SimulatedOrder, now: Date): number {
  const { since, minutes, speed } = clockOf(order);
  return minutes + (Math.max(0, now.getTime() - since) * speed) / 60_000;
}

/** Each status with the simulated minute at which it starts. */
const stepsOf = ({ prepMinutes: prep, travelMinutes: travel }: SimulatedOrder): [OrderStatus, number][] => [
  ["PLACED", 0],
  ["ACCEPTED", prep * 0.1],
  ["PREPARING", prep * 0.2],
  ["OUT_FOR_DELIVERY", prep],
  ["DELIVERED", prep + travel],
];

/** The simulated minute at which the status after this one starts, or null when nothing follows it. */
export function nextStepMinutes(order: SimulatedOrder, status: OrderStatus): number | null {
  const steps = stepsOf(order);
  const i = steps.findIndex(([s]) => s === status);
  return (i >= 0 && steps[i + 1]?.[1]) || null;
}

/**
 * When the simulator reaches each status. Acceptance and cooking start are fixed shares of the prep time. After a change
 * of speed this holds for statuses still to come; those reached before it keep the time in the order's history.
 */
export function timelineOf(order: SimulatedOrder): { status: OrderStatus; at: Date }[] {
  const { since, minutes: passed, speed } = clockOf(order);
  return stepsOf(order).map(([status, minutes]) => ({
    status,
    at: new Date(since + Math.round(((minutes - passed) * 60_000) / speed)),
  }));
}

export const reachedBy = (order: SimulatedOrder, now: Date) => timelineOf(order).filter((s) => s.at <= now);

/** The time span of a status at the current speed, or null when nothing follows it. */
export function stageOf(order: SimulatedOrder, status: OrderStatus): { from: Date; to: Date } | null {
  const timeline = timelineOf(order);
  const i = timeline.findIndex((s) => s.status === status);
  const [current, next] = [timeline[i], timeline[i + 1]];
  return current && next ? { from: current.at, to: next.at } : null;
}

/** What the customer is told. It ignores the simulator speed and the demo speed on purpose. */
export const estimatedDeliveryAt = (order: SimulatedOrder) =>
  new Date(order.placedAt.getTime() + (order.prepMinutes + order.travelMinutes) * 60_000);
