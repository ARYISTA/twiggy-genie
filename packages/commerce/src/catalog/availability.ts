import { OPEN_HOURS_PATTERN } from "@twiggy/contracts";

const IST_OFFSET_MINUTES = 330;
const DAY = 24 * 60;

/** Minutes since midnight in IST. Injected so availability never depends on when a test runs. */
export type ServiceClock = () => number;

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export const fixedServiceClock = (hhmm: string): ServiceClock => {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm))
    throw new Error(`Invalid service time "${hhmm}", expected HH:MM.`);
  const minutes = toMinutes(hhmm);
  return () => minutes;
};

export const liveServiceClock =
  (now: () => Date = () => new Date()): ServiceClock =>
  () =>
    (Math.floor(now().getTime() / 60_000) + IST_OFFSET_MINUTES) % DAY;

/** SERVICE_TIME: "live" or HH:MM. */
export const serviceClockFrom = (setting: string): ServiceClock =>
  setting === "live" ? liveServiceClock() : fixedServiceClock(setting);

/** Opening minute included, closing minute excluded. A range such as 18:00-02:00 runs past midnight. */
export function isWithinHours(openHours: string, minute: number): boolean {
  if (!OPEN_HOURS_PATTERN.test(openHours)) throw new Error(`Invalid opening hours "${openHours}".`);
  const opens = toMinutes(openHours);
  const closes = toMinutes(openHours.slice(6));
  return opens < closes ? minute >= opens && minute < closes : minute >= opens || minute < closes;
}

export type Availability =
  { acceptsOrders: true } | { acceptsOrders: false; reason: "closed" | "outside_hours" };

/** `isOpen: false` always wins, whatever the time. */
export function availabilityOf(
  restaurant: { isOpen: boolean; openHours: string },
  clock: ServiceClock,
): Availability {
  if (!restaurant.isOpen) return { acceptsOrders: false, reason: "closed" };
  if (!isWithinHours(restaurant.openHours, clock())) return { acceptsOrders: false, reason: "outside_hours" };
  return { acceptsOrders: true };
}
