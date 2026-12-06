import { describe, expect, it } from "vitest";
import { CAPTCHA_LOAD_FAILED, captchaErrorMessage } from "./captcha-messages";

describe("captchaErrorMessage", () => {
  it("沒通過（像機器人）：建議換瀏覽器，不說「沒載入」", () => {
    for (const code of ["600010", "300030", undefined]) {
      const msg = captchaErrorMessage(code);
      expect(msg).toContain("沒有通過");
      expect(msg).toContain("換一個瀏覽器");
      expect(msg).not.toContain("載入");
    }
  });

  it("設定錯：請使用者告訴管理員", () => {
    expect(captchaErrorMessage("110200")).toContain("管理員");
    expect(captchaErrorMessage("110100")).toContain("管理員");
  });

  it("逾時、時間不對、瀏覽器不支援各有說法", () => {
    expect(captchaErrorMessage("110600")).toContain("逾時");
    expect(captchaErrorMessage("200100")).toContain("時間");
    expect(captchaErrorMessage("110500")).toContain("不支援");
  });

  it("沒載入是另一句話", () => {
    expect(CAPTCHA_LOAD_FAILED).toContain("沒有載入");
  });
});
