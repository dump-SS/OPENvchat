// Clock：她的时间。所有调度判断用角色时区（GOAL 6.1/③）。
// 时区常量唯一出口：她 UTC+9（东京），他 UTC+8（北京），她恒比他快一小时。
export const TZ_HER = 'Asia/Tokyo';
export const TZ_USER = 'Asia/Shanghai';

export interface HerNow {
  ms: number; // epoch
  dateStr: string; // yyyy-mm-dd（她那边）
  timeStr: string; // HH:mm
  minutes: number; // 当天分钟数
  weekday: number; // 0=周日 … 6=周六
  hour: number;
}

export function herNow(timezone = "Asia/Tokyo", at?: number): HerNow {
  const ms = at ?? Date.now();
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  });
  const parts: Record<string, string> = {};
  for (const p of fmt.formatToParts(new Date(ms))) parts[p.type] = p.value;
  const hour = parseInt(parts.hour === "24" ? "0" : parts.hour, 10);
  const minutes = hour * 60 + parseInt(parts.minute, 10);
  const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    ms,
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    timeStr: `${String(hour).padStart(2, "0")}:${parts.minute}`,
    minutes,
    weekday: wdMap[parts.weekday] ?? 1,
    hour,
  };
}

// 用户时区的展示时间（气泡时间戳用，6.5）
export function userNow(): number {
  return Date.now();
}

// 她那边的日期字符串 -> 该日期某时刻对应的 epoch（用于补发历史时间戳）。
// 时区换算用「偏移差」法：她的时刻 = 用户时刻 + (UTC+9 - 用户偏移)。取近似即可，误差±1分钟无碍。
export function herTimeToEpoch(dateStr: string, hh: number, mm: number, timezone = "Asia/Tokyo"): number {
  // 先猜一个 epoch：把它当成 UTC 的该时刻，再用格式化探测差值
  const guess = Date.parse(`${dateStr}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00Z`);
  const probe = herNow(timezone, guess);
  // probe 与目标的分钟差 = 需要加上的毫秒
  const [ph, pm] = probe.timeStr.split(":").map(Number);
  const target = hh * 60 + mm;
  let diffMin = target - (ph * 60 + pm);
  if (diffMin > 720) diffMin -= 1440;
  if (diffMin < -720) diffMin += 1440;
  return guess + diffMin * 60_000;
}
