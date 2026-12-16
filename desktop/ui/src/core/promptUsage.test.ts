import { expect, test, vi } from "vitest";
import { watchMeter, readPrompt, promptReader, mergeTerminalReadings } from "./promptUsage";
const now = new Date(2026,11,14,6).getTime()/1000;

test("Claude terminal reads its own usage panel", () => {
 const q = readPrompt("Claude", ["Current session", "13% used", "Resets 9:30am (America/New_York)", "Current week (all models)", "93% used", "Resets Dec 15, 10am (America/New_York)"],now);
 expect(q?.weekly?.remaining).toBe(7);
 expect(q?.five_hour?.remaining).toBe(87);
 expect(q?.five_hour?.reset).toBe(new Date(2026,11,14,9,30).getTime()/1000);
});
test("no replay refresh, no prompt writes, no shell parsing", () => {
 const panel = ["Weekly limit: 90% left (resets 07:00 20 Dec)"];
 const feed = promptReader("Codex");
 expect(feed(panel,false)).toBeNull();
 expect(feed(panel,true)).toBeNull();
 expect(readPrompt("PowerShell",panel,now)).toBeNull();
 expect(feed(["Weekly limit: 87% left (resets 07:00 20 Dec)"],true)?.weekly?.remaining).toBe(87);
 expect(mergeTerminalReadings({} as never).quotas.codex.weekly?.remaining).toBe(87);
});
test("Gemini window and Grok report are distinct", () => {
 expect(readPrompt("Gemini Studio 5", ["Gemini Models Weekly Limit Remaining 0% 2026-12-14T17:03:12Z"],now)?.weekly?.reset).toBe(1797267792);
 expect(readPrompt("Grok",["Weekly limit (SuperGrok) 22% Resets: December 18, 09:04"],now)?.weekly?.reported).toBe(true);
});

test("meter retries on cadence, never overlaps, and ignores detached results", async () => {
  vi.useFakeTimers();
  try {
    let complete!: (value: string) => void;
    const read = vi.fn(() => new Promise<string>(resolve => { complete = resolve; }));
    const receive = vi.fn(), failed = vi.fn();
    const meter = watchMeter(read, receive, failed, false);
    await vi.advanceTimersByTimeAsync(30_000);
    await meter.refresh();
    expect(read).toHaveBeenCalledTimes(1);
    complete("first");
    await vi.advanceTimersByTimeAsync(899_999);
    expect(read).toHaveBeenCalledTimes(1);
    expect(receive).toHaveBeenCalledWith("first");
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(2);
    meter.dispose();
    complete("ignored");
    await vi.advanceTimersByTimeAsync(900_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(receive).toHaveBeenCalledTimes(1);
    expect(failed).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});
