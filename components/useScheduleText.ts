import { useClock } from "./TimeFormat";
import { useTranslation } from "@/lib/i18n";
import type { Routine } from "@/lib/routines";

export function useScheduleText() {
  const { t: tr, locale } = useTranslation();
  const clock = useClock();
  return (r: Routine): string => {
    const dayNames = tr("routines.dayNames").split(",");

    const sc = r.schedule;
    const hm = clock.scheduled(sc.hour, sc.minute);
    switch (sc.type) {
      case "once":
        return tr("routines.sched.once", { date: sc.date ?? "", time: hm });
      case "weekdays":
        return tr("routines.sched.weekdays", { time: hm });
      case "weekly":
        return tr("routines.sched.weekly", { days: (sc.days ?? []).map((d) => dayNames[d] ?? d).join(locale === "en" ? ", " : "・"), time: hm });
      case "interval":
        return tr("routines.sched.interval", { n: sc.everyHours ?? 0 });
      default:
        return tr("routines.sched.daily", { time: hm });
    }
  };
}
