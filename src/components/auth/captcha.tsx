"use client";

import { useEffect, useRef, useState } from "react";
import { CAPTCHA_LOAD_FAILED, captchaErrorMessage } from "./captcha-messages";

/**
 * Cloudflare Turnstile 人機驗證（註冊、登入、忘記密碼、重寄確認信）。
 * Supabase 後台開了 CAPTCHA 之後，這幾個 Auth 呼叫都要帶 captchaToken，否則會被拒絕。
 *
 * - 沒設定 NEXT_PUBLIC_TURNSTILE_SITE_KEY 就什麼都不畫（本機與 CI 的 Supabase 沒開 CAPTCHA）。
 * - 驗證通過後把 token 放進隱藏欄位 captchaToken，跟表單一起送到 Server Action。
 * - token 只能用一次：表單送出後（resetKey 換了）就重新驗證一次。
 * - 只在需要時才載入 Cloudflare 的 script，CSP 在 next.config.ts 放行 challenges.cloudflare.com。
 */
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";
const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface TurnstileApi {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let loading: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile 沒有載入")));
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error("Turnstile 沒有載入"));
    };
    document.head.appendChild(script);
  });
  return loading;
}

export const captchaEnabled = SITE_KEY !== "";

export function Captcha({ resetKey }: { resetKey?: unknown }) {
  const box = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const [token, setToken] = useState("");
  // 失敗時要給使用者看的話；null 表示沒事
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!captchaEnabled) return;
    let cancelled = false;
    loadTurnstile().then(
      (turnstile) => {
        if (cancelled || !box.current) return;
        widgetId.current = turnstile.render(box.current, {
          sitekey: SITE_KEY,
          language: "zh-tw",
          theme: "auto",
          size: "flexible",
          callback: (value: string) => {
            setToken(value);
            setProblem(null);
          },
          "expired-callback": () => setToken(""),
          "error-callback": (code?: string) => {
            setToken("");
            setProblem(captchaErrorMessage(code));
          },
        });
      },
      () => {
        if (!cancelled) setProblem(CAPTCHA_LOAD_FAILED);
      },
    );
    return () => {
      cancelled = true;
      if (widgetId.current) window.turnstile?.remove(widgetId.current);
      widgetId.current = null;
    };
  }, []);

  // 表單送出後 token 已經用掉，換一個新的
  const lastResetKey = useRef(resetKey);
  useEffect(() => {
    if (lastResetKey.current === resetKey) return;
    lastResetKey.current = resetKey;
    if (widgetId.current) {
      window.turnstile?.reset(widgetId.current);
      setToken("");
    }
  }, [resetKey]);

  if (!captchaEnabled) return null;
  return (
    <div className="grid gap-1">
      <div ref={box} className="min-h-[65px]" />
      <input type="hidden" name="captchaToken" value={token} />
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
    </div>
  );
}
