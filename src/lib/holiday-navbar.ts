// Hamburg observes CET throughout this one-off holiday season.
const start = Date.parse("2026-12-01T00:00:00+01:00");
const end = Date.parse("2027-01-07T00:00:00+01:00");

export function holidayNavbarActive(now = Date.now()): boolean {
  return start <= now && now < end;
}

export function subscribeHolidayNavbar(notify: () => void): () => void {
  let timer: number;
  function schedule() {
    const now = Date.now();
    if (now >= end) return;
    const next = now < start ? start : end;
    // Stay below the browser timeout limit for tabs open for several weeks.
    timer = window.setTimeout(() => {
      notify();
      schedule();
    }, Math.min(next - now, 86_400_000));
  }
  schedule();
  return () => window.clearTimeout(timer);
}
