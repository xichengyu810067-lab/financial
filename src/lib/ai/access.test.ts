import { describe, expect, it } from "vitest";
import { aiReadAllowed, parseAllowList } from "./access";

const A = "0b6f2c1e-1d2a-4c3b-9e8f-1a2b3c4d5e6f";
const B = "7c9d8e7f-6a5b-4c3d-8e2f-0a1b2c3d4e5f";

describe("aiReadAllowed", () => {
  it("名單內才可以用；大小寫與空白不影響", () => {
    expect(aiReadAllowed(A, ` ${A.toUpperCase()} , ${B}`)).toBe(true);
    expect(aiReadAllowed(B, A)).toBe(false);
  });
  it("沒設名單、沒登入、名單格式錯：一律不行", () => {
    expect(aiReadAllowed(A, undefined)).toBe(false);
    expect(aiReadAllowed(A, "")).toBe(false);
    expect(aiReadAllowed(null, A)).toBe(false);
    expect(aiReadAllowed("*", "*")).toBe(false);
    expect(parseAllowList("*, ,abc").size).toBe(0);
  });
});
