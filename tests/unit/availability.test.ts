import { describe, expect, it } from "vitest";
import {
  availabilityOf,
  fixedServiceClock,
  isWithinHours,
  liveServiceClock,
  serviceClockFrom,
} from "../../packages/commerce/src/catalog/availability.ts";

describe("isWithinHours", () => {
  it.each([
    ["10:00-23:00", "09:59", false],
    ["10:00-23:00", "10:00", true],
    ["10:00-23:00", "22:59", true],
    ["10:00-23:00", "23:00", false],
    ["18:00-02:00", "17:59", false],
    ["18:00-02:00", "18:00", true],
    ["18:00-02:00", "00:00", true],
    ["18:00-02:00", "01:59", true],
    ["18:00-02:00", "02:00", false],
  ])("%s at %s is %s", (hours, time, expected) => {
    expect(isWithinHours(hours, fixedServiceClock(time)())).toBe(expected);
  });
  it("rejects malformed hours instead of guessing", () => {
    expect(() => isWithinHours("10am-11pm", 600)).toThrow("Invalid opening hours");
  });
});

describe("availabilityOf", () => {
  const evening = fixedServiceClock("19:00");
  it("treats is_open: false as closed at any time", () => {
    expect(availabilityOf({ isOpen: false, openHours: "10:00-23:00" }, evening)).toEqual({
      acceptsOrders: false,
      reason: "closed",
    });
  });
  it("applies posted hours when is_open is true", () => {
    const outlet = { isOpen: true, openHours: "18:00-02:00" };
    expect(availabilityOf(outlet, evening)).toEqual({ acceptsOrders: true });
    expect(availabilityOf(outlet, fixedServiceClock("12:00"))).toEqual({
      acceptsOrders: false,
      reason: "outside_hours",
    });
  });
});

describe("service clocks", () => {
  it("converts real time to IST", () => {
    expect(liveServiceClock(() => new Date("2026-12-23T13:30:00Z"))()).toBe(19 * 60);
    expect(liveServiceClock(() => new Date("2026-12-23T20:00:00Z"))()).toBe(90);
  });
  it.each(["", "7pm", "24:00", "9:00"])("rejects SERVICE_TIME %j", (value) => {
    expect(() => serviceClockFrom(value)).toThrow("Invalid service time");
  });
});
