import type { Quota } from "../machine";

// Only consume the visible screen of the user's own terminal. No command, IPC,
// focus, clipboard or disk access. Keep only the latest counters in memory.
const samples = new Map<string, Quota>();
type Limit = NonNullable<Quota["weekly"]>;

export function mergeTerminalReadings(overview: import("../machine").Overview) {
  const quotas = { ...overview.quotas };
  for (const [id, sample] of samples) {
    if ((quotas[id]?.checked ?? 0) < sample.checked) quotas[id] = sample;
  }
  return { ...overview, quotas };
}

function resetAt(raw: string, now: number): number | null {
  const t = raw.trim();
  if (/^\d{4}-\d\d-\d\dT/.test(t)) {
    const ms = Date.parse(t);
    return Number.isFinite(ms) ? ms / 1000 : null;
  }
  const m = /^(?:(\w{3,9}) (\d{1,2}),? )?(\d{1,2})(?::(\d\d))?\s*(am|pm)?(?: (\d{1,2}) (\w{3,9}))?$/i.exec(t);
  if (!m) return null;
  const month = m[1] ?? m[7];
  const day = m[2] ?? m[6];
  let hour = Number(m[3]);
  if (hour > 23 || Number(m[4] || 0) > 59) return null;
  if (m[5]) hour = hour % 12 + (m[5].toLowerCase() === "pm" ? 12 : 0);
  const d = new Date(now * 1000);
  if (month) {
    const idx = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(month.toLowerCase().slice(0, 3));
    if (idx < 0) return null;
    d.setMonth(idx, Number(day));
    if (d.getMonth() !== idx) return null;
  }
  d.setHours(hour, Number(m[4] || 0), 0, 0);
  if (d.getTime() < now * 1000 - 120000) {
    if (!month) d.setDate(d.getDate()+1);
    else if (d.getTime() < now * 1000 - 180 * 86400000) d.setFullYear(d.getFullYear()+1);
  }
  return d.getTime() / 1000;
}

export function readPrompt(profile: string, lines: string[], now: number): Quota | null {
  const text = (profile.startsWith("Gemini") ? lines.join(" ").replace(/\\[tnr]/g, " ") : lines.join(" ")).replace(/\s+/g, " ");
  const q: Quota = { checked: now, weekly:null, five_hour:null, unavailable:false };
  function limit(match: RegExpExecArray | null, used=false, reported=false): Limit | null {
    if (!match || Number(match[1]) > 100) return null;
    const reset = resetAt(match[2], now);
    return { remaining: used ? 100 - Number(match[1]) : Number(match[1]), reset, reported };
  }
  if (profile === "Claude") {
    q.weekly = limit(/Current week \(all models\)[^%]{0,125}?\b(\d{1,3})% used Resets ([^(]{1,28})\(/i.exec(text),true);
    q.five_hour = limit(/Current session[^%]{0,125}?\b(\d{1,3})% used Resets ([^(]{1,28})\(/i.exec(text),true);
  } else if (profile === "Codex") {
    q.weekly = limit(/Weekly limit:?[^\d%]{0,100}(\d{1,3})% left \(resets ([^)]+)\)/i.exec(text));
    q.five_hour = limit(/5h limit:?[^\d%]{0,100}(\d{1,3})% left \(resets ([^)]+)\)/i.exec(text));
  } else if (profile === "Grok") {
    q.weekly = limit(/Weekly limit \([^)]+\)[^%]{0,110}?\b(\d{1,3})%.{0,90}?Resets:\s*(\w+ \d+, \d\d?:\d\d)/i.exec(text),false,true);
  } else if (profile.startsWith("Gemini")) {
    q.weekly = limit(/Weekly Limit Remaining\s+(\d{1,3})%\s+(\d{4}-\d\d-\d\dT[\d:.+-]+Z?)/i.exec(text));
    q.five_hour = limit(/Five Hour Limit Remaining\s+(\d{1,3})%\s+(\d{4}-\d\d-\d\dT[\d:.+-]+Z?)/i.exec(text));
  }
  return q.weekly || q.five_hour ? q : null;
}

export function promptReader(profile: string) {
  let previous = "";
  return (lines: string[], fresh: boolean) => {
    const q = readPrompt(profile, lines, Math.floor(Date.now()/1000));
    const signature = q ? JSON.stringify([q.weekly,q.five_hour]) : "";
    if (signature === previous && !profile.startsWith("Gemini ")) return null;
    previous = signature;
    if (!q || !fresh) return null;
    const id = profile === "Gemini Beast" ? "antigravity-beast" :
      /^Gemini Studio [5-8]$/.test(profile) ? "agy-studio-" + profile.slice(-1) : profile.toLowerCase();
    samples.set(id, q);
    return q;
  };
}

// One timer per mounted read-only pane. Wait for completion before rescheduling.
export function watchMeter(read: () => Promise<string>, receive: (value: string) => void,
                           failed: () => void, restored: boolean) {
  let alive = true, running = false;
  let timer: ReturnType<typeof setTimeout>;
  const refresh = async () => {
    if (!alive || running) return;
    clearTimeout(timer);
    running = true;
    try {
      const value = await read();
      if (alive) receive(value);
    } catch { if (alive) failed(); }
    finally {
      running = false;
      if (alive) timer = setTimeout(refresh, 900_000);
    }
  };
  timer = setTimeout(refresh, restored ? 5000 : 30_000);
  return { refresh, dispose() { alive = false; clearTimeout(timer); } };
}
