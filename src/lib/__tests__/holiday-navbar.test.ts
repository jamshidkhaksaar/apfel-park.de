import { expect, it } from "vitest";

import { holidayNavbarActive } from "../holiday-navbar";

it.each([
  ["2026-11-30T22:59:59.999Z", false],
  ["2026-11-30T23:00:00.000Z", true],
  ["2027-01-06T22:59:59.999Z", true],
  ["2027-01-06T23:00:00.000Z", false],
  ["2027-12-25T12:00:00.000Z", false],
] as const)("applies the Berlin holiday window at %s", (instant, expected) => {
  expect(holidayNavbarActive(Date.parse(instant))).toBe(expected);
});
