# 註冊與登入的人機驗證（Cloudflare Turnstile）與密碼設定

2026-12-06 決定開啟。程式在 `src/components/auth/captcha.tsx`，CSP 在 `next.config.ts`。

## 上線順序（不要顛倒）

Supabase 一開 CAPTCHA，沒帶 token 的註冊、登入、忘記密碼、重寄確認信都會被拒絕。所以要先讓畫面有人機驗證，再開後台。

1. **合併程式**：沒設定 site key 時畫面不顯示人機驗證，行為跟以前一樣。
2. **Cloudflare 建立 Turnstile widget**（dash.cloudflare.com → Turnstile → Add widget）
   - Hostname：`financial-xicheng.vercel.app`；要讓預覽站也能登入再加 `vercel.app`；本機開發連正式 Supabase 再加 `localhost`
   - Widget mode：Managed
   - 拿到 **Site Key**（公開值）與 **Secret Key**（秘密）
3. **Vercel 設定 site key**：環境變數 `NEXT_PUBLIC_TURNSTILE_SITE_KEY`（Production 與 Preview），重新部署。`NEXT_PUBLIC_` 開頭的值是建置時寫進去的，改了一定要重新部署。
4. **確認正式站註冊、登入頁看得到人機驗證**，而且能正常登入（這時 Supabase 還沒開，token 會被忽略）。
5. **Supabase 後台**（Authentication → Attack Protection）
   - Enable CAPTCHA protection → Turnstile → 貼上 **Secret Key**
6. **再登入一次確認**；登不進去就先把第 5 步關掉，再查原因。

本機開發要連正式 Supabase 時，`.env.local` 也要加 `NEXT_PUBLIC_TURNSTILE_SITE_KEY`。
CI 與本機 Supabase 沒開 CAPTCHA，也不設 site key，E2E 不受影響。

## 密碼設定（Supabase 後台 → Authentication → Providers → Email）

- **Minimum password length**：8（畫面本來就要求 8 碼，後台原本是 6）
- **Secure password change**：開。登入超過 24 小時的人不能直接改密碼，要從「忘記密碼」的信重新進來；錯誤訊息已翻成中文。
- 本機的 `supabase/config.toml` 也改成同樣設定。

## 不開的

- **Leaked password protection**（擋外洩過的密碼）：Supabase Pro 方案才有，免費方案開不了，advisors 的這條警告先不處理。
