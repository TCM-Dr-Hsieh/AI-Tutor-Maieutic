// @vitest-environment jsdom
/**
 * 休息提醒的「開始休息」（SPEC §7.4）：訊息朗讀、動畫旁白也要停（2026-11-25 SPEC 審查：原本只暫停 <video>、<audio> 與投影片，
 * 訊息朗讀與動畫旁白照樣播；用系統語音唸的時候畫面還說「已暫停」）
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { pauseAllMedia } from "./activity";
import { stopSound, takeSound } from "./soundGate";

afterEach(() => {
  stopSound();
  vi.restoreAllMocks();
});

describe("開始休息時停掉訊息朗讀、動畫旁白", () => {
  it("正在播的那一個停掉，回報有暫停到東西", () => {
    const stop = vi.fn();
    takeSound({ stop });
    expect(pauseAllMedia()).toBe(true);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("播完放開之後：不再停、不算有暫停到東西", () => {
    const stop = vi.fn();
    const release = takeSound({ stop });
    release();
    expect(pauseAllMedia()).toBe(false);
    expect(stop).not.toHaveBeenCalled();
  });

  it("停掉之後再開始休息一次：不會再停一次", () => {
    const stop = vi.fn();
    takeSound({ stop });
    pauseAllMedia();
    expect(pauseAllMedia()).toBe(false);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
