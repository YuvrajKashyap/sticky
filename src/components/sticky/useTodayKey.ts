import { useEffect, useState } from "react";
import { addDays, format, startOfDay } from "date-fns";

/** The local date, kept current across midnight and after the tab wakes up. */
export function useTodayKey() {
  const [todayKey, setTodayKey] = useState(() => format(new Date(), "yyyy-MM-dd"));
  useEffect(() => {
    let timer = 0;
    const sync = () => {
      window.clearTimeout(timer);
      const now = new Date();
      setTodayKey(format(now, "yyyy-MM-dd"));
      timer = window.setTimeout(sync, startOfDay(addDays(now, 1)).getTime() - now.getTime() + 50);
    };
    timer = window.setTimeout(sync, 0);
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  return todayKey;
}
