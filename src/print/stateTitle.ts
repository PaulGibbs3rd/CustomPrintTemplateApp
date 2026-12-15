export type StormPeriod = "week" | "24-hours" | undefined;

/** Replace only the suffix added by the app, preserving the user's title. */
export function stateTitle(title: string, previousState: string | undefined, state: string | undefined): string {
  const previousSuffix = previousState ? ` - ${previousState}` : "";
  const base = previousSuffix && title.endsWith(previousSuffix)
    ? title.slice(0, -previousSuffix.length)
    : title;
  const suffix = state ? ` - ${state}` : "";
  return suffix && !base.endsWith(suffix) ? `${base}${suffix}` : base;
}

export function visibleStormPeriod(weekVisible: boolean, last24HoursVisible: boolean): StormPeriod {
  return weekVisible ? "week" : last24HoursVisible ? "24-hours" : undefined;
}

export function stormTitle(
  title: string,
  period: StormPeriod,
  previousState: string | undefined,
  state: string | undefined,
): string {
  let base = stateTitle(title, previousState, undefined);
  if (period) {
    const label = period === "week" ? "Past Week" : "Past 24 Hours";
    const existingPeriod = /\bpast (?:week|24 hours)\b/i;
    base = existingPeriod.test(base)
      ? base.replace(existingPeriod, label)
      : base ? `${base} - ${label}` : `NOAA Storms Reported in the ${label}`;
  }
  return stateTitle(base, undefined, state);
}

