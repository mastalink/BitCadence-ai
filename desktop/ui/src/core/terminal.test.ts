import { expect, test, vi } from "vitest";
import { chunks, connect, type Native, type Screen } from "./terminal";

const screen: Screen = { columns: () => 80, rows: () => 24, write: async () => undefined };

function native(over: Partial<Native> = {}) {
  const calls = {
    open: vi.fn<Native["open"]>(async () => 7),
    read: vi.fn<Native["read"]>(() => new Promise<Uint8Array>(() => undefined)),
    write: vi.fn<Native["write"]>(async () => undefined),
    resize: vi.fn<Native["resize"]>(async () => undefined),
    close: vi.fn<Native["close"]>(async () => undefined),
  };
  return Object.assign(calls, over);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a long paste is split in order without breaking a character", () => {
  expect(chunks("abcdef", 4)).toEqual(["abcd", "ef"]);
  expect(chunks("abc\u{1f600}d", 4)).toEqual(["abc", "\u{1f600}d"]);
  expect(chunks("")).toEqual([]);
});

test("leaving closes the client once, and later input goes nowhere", async () => {
  const calls = native();
  const link = connect(calls, screen, () => undefined);
  await settle();
  link.send("a");
  await settle();
  link.stop();
  link.stop();
  link.send("b");
  await settle();
  expect(calls.write.mock.calls).toEqual([[7, "a"]]);
  expect(calls.close.mock.calls).toEqual([[7]]);
});

test("leaving while the client is still starting closes it as soon as it exists", async () => {
  let started!: (session: number) => void;
  const calls = native({ open: vi.fn(() => new Promise<number>((resolve) => (started = resolve))) });
  const link = connect(calls, screen, () => undefined);
  link.stop();
  started(9);
  await settle();
  expect(calls.close.mock.calls).toEqual([[9]]);
  expect(calls.read).not.toHaveBeenCalled();
});

test("an exit and a failure to start are told apart", async () => {
  const exit = vi.fn();
  connect(native({ read: vi.fn(() => Promise.reject("closed")) }), screen, exit);
  const failure = vi.fn();
  connect(native({ open: vi.fn(() => Promise.reject("failed")) }), screen, failure);
  await settle();
  expect(exit.mock.calls).toEqual([[false]]);
  expect(failure.mock.calls).toEqual([[true]]);
});
