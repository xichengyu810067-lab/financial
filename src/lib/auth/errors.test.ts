import { describe, expect, it } from "vitest";
import { translateAuthError } from "./errors";

describe("translateAuthError", () => {
  it("人機驗證沒通過", () => {
    expect(translateAuthError({ code: "captcha_failed", message: "captcha protection: request disallowed" })).toContain("人機驗證");
  });

  it("改密碼要重新驗證時，請使用者走重設密碼信", () => {
    for (const code of ["reauthentication_needed", "reauthentication_not_valid"]) {
      expect(translateAuthError({ code, message: "Password update requires reauthentication" })).toContain("忘記密碼");
    }
  });

  it("其他既有訊息不受影響", () => {
    expect(translateAuthError({ code: "invalid_credentials", message: "Invalid login credentials" })).toBe("帳號或密碼錯誤");
    expect(translateAuthError({ code: "weak_password", message: "weak" })).toContain("8 碼");
    expect(translateAuthError({ message: "something else" })).toBe("發生錯誤，請稍後再試");
  });
});
