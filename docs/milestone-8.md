# 里程碑 8：資安強化與架構整理 — 規格（草稿）

討論日期：2026-11-20。背景：使用者向財政部確認，**一般消費者不能申請電子發票 API，平台只能查看、不能匯出**。所以載具自動同步不做，新功能開發與里程碑 7 的實際驗收先暫停，這個里程碑只做資安與架構，不新增功能。

完成定義：已知的資安缺口都修掉或記成已知風險；資料庫對單一帳號的寫入量有上限；頁面出錯時看得到錯誤、可以重試；報表明細不會被 1000 列上限截斷；E2E 改在 CI 的本機 Supabase 上跑，不再寫正式資料庫。

## 審查結果摘要（2026-11-20，唯讀審查）

- **跨使用者讀寫**：沒有找到。12 張表都開了 RLS，`with check` 擋住把資料搬到別人帳本；三個 `SECURITY DEFINER` 函式都固定 `search_path` 且不開放呼叫；唯一的檢視 `account_balances` 是 `security_invoker`。
- **確認的問題**（依嚴重度）：

| # | 嚴重度 | 問題 | 位置 |
|---|---|---|---|
| 1 | 中 | 登入後的 `next` 開放式重導向：`/\evil.com` 會通過檢查，瀏覽器解析成 `https://evil.com/`（已用 Node 的 URL 解析驗證） | `src/lib/auth/actions.ts` `safeNext` |
| 2 | 中 | 沒有任何安全標頭（CSP、防嵌入、HSTS、Referrer-Policy、Permissions-Policy、nosniff），刪除、還原這類操作可能被點擊劫持 | `next.config.ts` |
| 3 | 中 | 單一帳號寫入量沒有上限：文字欄位不限長度、帳本可透過 REST 無限新增、`restore_ledger` 與拆分不限筆數；免費方案 500 MB 一旦被灌滿，全站變成唯讀 | migrations |
| 4 | 中 | 報表明細的 `useEntriesInRange` 沒有分頁，期間超過 1000 筆時明細與合計會悄悄少算 | `src/lib/ledger/reports.ts` |
| 5 | 低 | 註冊會告訴人「此信箱已註冊」，可以拿來試出別人有沒有帳號 | `actions.ts`、`errors.ts` |
| 6 | 低 | 登出時沒有清掉前端快取，同一台瀏覽器換人登入的 30 秒內，會短暫看到上一位的名稱與帳本名稱 | `providers.tsx` |
| 7 | 低 | `/api/merchants` 查統編沒有快取也沒有頻率限制，可能被拿來大量打經濟部 API | `src/app/api/merchants/route.ts` |
| 8 | 低 | 確認待確認匣時，拆分金額在四捨五入前比對（50.005＋49.995 會通過，存進去變 100.01） | `confirm_inbox_item` |
| 9 | 低 | `net_worth_by_month` 不限日期區間，可以被拿來空耗 CPU | migrations |
| 10 | 低 | CI 沒有設 `permissions`、`supabase/setup-cli` 用 `latest`、`shadcn` 放在正式相依（害 `npm audit --omit=dev` 有 6 條） | `.github/workflows`、`package.json` |
| 11 | 資訊 | 同一使用者能弄亂自己的帳：REST 可改 `inbox_items.status` 讓同張發票再確認一次、刪系統科目、偽造 `entries.created_by` | migrations |
| 12 | 資訊 | anon 仍保有預設的資料表權限（RLS 擋住資料，但結構看得到） | migrations |

- **要到 Supabase 後台確認的設定**（repo 看不到正式值）：Secure password change（改密碼要先重新驗證）、伺服器端密碼最短長度（預設 6，前端是 8）、Email 寄送的 CAPTCHA。
- **架構**：tsc、lint、172 項單元測試、build 都通過。沒有 `error.tsx`，查詢失敗時畫面會一直停在載入骨架；unwrap 輔助函式複製了 5 份，query key 分散在 7 個檔案，寫入後的快取失效規則也分散；每一頁都要等 `useLedger()` 才開始查（今天這一頁約 15 個請求，其中 3 次完整的資產負債表只為了拿 3 個淨資產數字）；發票匯入每家店各打一次 RPC；E2E 寫正式資料庫、只能手動跑。
- **保留的好設計**：純函式的 `*-model.ts` 都有測試、SQL 是規則的唯一來源、SQL 測試在 CI 跑、重的套件（zxing、jsbarcode、recharts）都是動態載入。

## 建議的 PR 切分（待確認）

| # | 分支 | 內容 | 驗收 |
|---|---|---|---|
| A | `m8-app-security` | 修開放式重導向（改成用 URL 解析、比對 origin，加單元測試）；安全標頭（CSP 用 hash，因為 nonce 跟 `cacheComponents` 不相容；`camera=(self)` 給掃發票用；`wasm-unsafe-eval` 給 zxing 用）；註冊不再透露信箱已存在；登出清快取；查統編加快取與頻率限制；對外 fetch 加逾時；`SITE_URL` 取代信任 `x-forwarded-host`；CI 加 `permissions`、固定 CLI 版本；`shadcn` 移到 devDependencies | 重導向測試全擋；正式站標頭檢查通過，掃發票、Google 登入、圖表都正常；`npm audit --omit=dev` 0 條 |
| B | `m8-db-limits` | 文字與 jsonb 欄位加長度上限（套用前先查正式資料有沒有超過）；帳本 policy 拆開，不能從 REST 新增帳本；`restore_ledger`／拆分／固定支出加筆數上限；拆分金額限兩位小數；報表日期區間加上限；`inbox_items.status`、`entry_ids` 只能經由 RPC 改；系統科目不能刪；`created_by` 唯讀；收回 anon 的預設權限。`rls.sql` 補上 `with check`、更新路徑、anon 寫入的測試，並加一個「目錄檢查」：之後新表沒開 RLS、函式沒固定 `search_path` 或開放給 anon，CI 就會失敗 | SQL 測試全過；advisors 沒有新警告；正式資料不受影響 |
| C | `m8-data-layer` | 統一 `keys.ts`（query key）與 `db.ts`（unwrap、分頁抓取、數字轉換）；報表明細改成分頁或用 RPC 依科目查；寫入後要刷新哪些查詢整理成一張表（順便修：刪帳戶沒刷新待確認匣、還原後固定支出當天不會重產）；`error.tsx`、`global-error.tsx`、共用的錯誤與重試元件；`instrumentation.ts` 把伺服器錯誤記到 Vercel 日誌 | 刻意讓查詢失敗會看到錯誤與重試；超過 1000 筆的期間明細合計正確 |
| D | `m8-perf` | 伺服器端先把帳本與個人資料放進快取，省掉每頁等 `useLedger()`；`net_worth_at` 一次算多個日期；`add_inbox_invoices` 一次處理去重、分類建議、寫入（掃描與匯入共用，匯入變成全有或全無） | 今天這一頁請求數明顯減少；匯入、掃描的 E2E 照常通過 |
| E | `m8-ci-e2e` | `supabase/seed.sql` 建測試使用者與帳本；E2E 改在 CI 的本機 Supabase 跑、擋 PR；CI 比對 `supabase gen types` 與提交的型別檔；提交 schema 快照，看得到每個函式目前的定義 | PR 上 E2E 綠燈；正式資料庫不再被測試寫入 |

建議順序：A → B → C → E → D。A、B 是資安，先做；C 修掉真的 bug；E 讓後面的改動有 E2E 保護；D 是效能，最後做。

## 待使用者決定

1. PR 切分與順序照上表？
2. Supabase 後台三項設定（Secure password change、最短密碼 8 碼、CAPTCHA）要開嗎？CAPTCHA 要另外申請 hCaptcha 或 Cloudflare Turnstile 的金鑰，前端也要加元件。
3. 錯誤監控：只用 Vercel 日誌（免費、不用新帳號），還是接 Sentry（要註冊、錯誤資料會送到第三方）？
4. E2E 改到 CI 之後，還要保留本機連正式資料庫跑的選項嗎？

## 不在此里程碑

新功能（含雲端發票替代方案：網頁複製貼上匯入、信用卡對帳單匯入、截圖 AI 讀取）、里程碑 7 的實際發票驗收、多帳本、MFA。

## 實作備註

### PR A 應用程式資安（2026-11-20 實作、已合併 #20）

- **開放式重導向**：新增 `src/lib/auth/safe-next.ts` 的 `sanitizeNext`（純函式）：拒絕反斜線與控制字元、用 URL 解析後確認來源不變、限長 2048。登入、Google 登入與 `/auth/callback` 都改用它；原本的 `safeNext` 移除。17 項單元測試（`/\evil.com`、`/\t/evil.com`、`//`、`javascript:`、百分比編碼等）；E2E 用 `/login?next=%2F%5Cevil.example` 登入，確認回到 `/cover`。
- **安全標頭**（`next.config.ts` 的 `headers()`，全站）：CSP、`X-Frame-Options: DENY`、`nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`、`Permissions-Policy`（相機只給自己）、`Cross-Origin-Opener-Policy: same-origin`、正式環境加 HSTS；關掉 `X-Powered-By`。
  - CSP 的 `script-src` 仍有 `'unsafe-inline'`：開了 `cacheComponents`／`partialPrefetching`，靜態外殼沒辦法每次請求換 nonce（Next 文件明載與 PPR 不相容），RSC 的 inline script 內容會變也不能用 hash。這版 CSP 擋的是點擊劫持、資料送到陌生網域（`connect-src` 只有自己與 Supabase）、外部 script、`<base>` 竄改與表單外送。**記為已知限制**：如果哪天出現 XSS，CSP 擋不住 inline script。
  - `'wasm-unsafe-eval'` 給 zxing；開發模式多 `'unsafe-eval'`；Vercel 預覽站放行 `vercel.live`（意見回饋工具列）。
  - `bluetooth` 會讓 Chrome 在主控台警告「不認得的功能」，所以拿掉。
- **註冊不再透露信箱是否已註冊**：重複註冊跟新註冊顯示同一個「確認信已寄出」畫面，畫面上提醒「之前註冊過的請直接登入或用忘記密碼」。
- **登出清快取**：`signOut` server action 只清 session；新的 `useSignOut` 接著 `queryClient.clear()` 並整頁導到 `/login`（連同模組層級狀態一起重置）。使用者選單與設定頁都改用它。
- **查統編**（`/api/merchants`）：同統編的結果用 `"use cache"` + `cacheLife("weeks")` 快取（公開資料，不分使用者；對方出錯或逾時會丟例外，不會把暫時失敗快取起來）；每位使用者每分鐘 30 次（`src/lib/rate-limit.ts`，記憶體內、每個執行個體各自計數，是減速帶不是精確配額；3 項單元測試）；回應加 `Cache-Control: private, no-store`；店名截到 100 字。
- **對外請求逾時**：Google 啟用檢查 `/auth/v1/settings` 加 5 秒逾時。
- **沒有做 `SITE_URL`**：Vercel 上 `x-forwarded-host` 由平台設定、使用者改不了，信件裡的回跳網址又受 Supabase 的 Redirect URLs 清單限制；只有自架時才需要，記在這裡。
- **CI**：兩個 workflow 都加 `permissions: contents: read`；actions 固定到 commit SHA（註解標版本）；Supabase CLI 從 `latest` 改成固定 `3.2.0`。
- **`shadcn` 移到 devDependencies**（只有 CLI 與 `globals.css` 的 `@import`，建置時才用到）。重裝時順帶升到 4.23.0，不再相依 express／hono；`npm audit --omit=dev` 從 6 條變 0 條。lockfile 裡 23 個各平台的 `@unrs/resolver-binding-*` 都還在（里程碑 6 踩過的坑）。
- **驗證**：lint、tsc、單元測試 192 項、build 都通過；E2E 全套 15 項本機通過（新增「安全標頭」一項，登出情境加上重導向檢查；掃發票情境確認 zxing 在 CSP 下正常），跑完測試帳號回到原樣。正式建置在本機開 `/today`、`/reports`、`/scan`，主控台沒有 CSP 違規，資料正常從 Supabase 載入。

### PR B 資料庫寫入上限與權限收斂（2026-11-20 實作、已合併 #21）

Migration `20261120090000_milestone_8_db_limits.sql`。套用前在正式資料庫唯讀查過：2 位使用者、15 筆交易、資料庫 12 MB，所有欄位都遠低於新上限。

- **權限**：anon 收回所有表、序列、函式的權限（原本有包含 TRUNCATE 在內的全部表權限，還能呼叫 `is_ledger_owner` 與里程碑 7 的 4 個觸發器函式）；authenticated 收回 TRUNCATE／REFERENCES／TRIGGER；觸發器函式一律不給直接呼叫。`alter default privileges` 讓之後新建的表與函式也不會自動開給 anon、函式不再預設開給 PUBLIC（新函式要明確 `grant ... to authenticated`，以前的 migration 本來就這樣寫）。Supabase 內部角色 `supabase_admin` 的預設權限 migration 改不到，靠下面的目錄檢查把關。
- **帳本與個人資料**：policy 拆成讀取、修改兩條，並收回 INSERT／DELETE。帳本只由註冊 trigger 建立；之後做多帳本再開專用 RPC 並加數量上限。
- **長度上限**（資料庫比前端寬一點）：名稱 50 字（帳本、科目、目標）、備註 200 字（交易、目標、存入）、顯示名稱與標語 60 字、店名 200 字、發票明細最多 500 項且 64 KB；`entries.invoice_no`、`merchants.seller_ban` 加格式檢查。
- **筆數上限**（每本帳本，statement 層級 trigger，一次批次只算一次）：交易 10 萬、分錄 30 萬、科目 300、預算 5000、目標 100、存入 1 萬、固定支出 100、分類規則 200、店家記憶 5000、待確認項目 2 萬。以每天 20 筆記 10 年約 7 萬筆估，單一帳本約 100 MB 內。還原備份也受同樣上限。每次新增交易會多一次該帳本的計數（走索引，一般用量在毫秒內）。
- **系統科目**：自己不能新增、刪除、改 `is_system`／型別／層級（名稱、排序可以改）；每本帳本只能有一個，而且一定是權益科目。`restore_ledger` 重建時放行。
- **待確認匣**：新項目一定是未處理；確認入帳只能經由 `confirm_inbox_item`；已確認或已略過的項目不能再改（原本可以改回未處理再確認一次，產生重複交易）；來源、發票號碼、固定支出、到期日建立後不能改。前端的「略過」照舊直接更新，不用改前端。
- **只有 RPC 能做的事**：RPC 用 `set_config(..., true)` 設一個只在這個交易有效的旗標（`app.confirming_inbox`、`app.restoring_ledger`），觸發器看到旗標才放行；PostgREST 只開放 public 的函式，使用者設不了這個旗標。觸發器只管 `authenticated` 角色，註冊建帳本（SECURITY DEFINER）、service_role、刪除使用者時的 cascade 都不受影響。
- **`entries.created_by`**：新增時一律是寫入者本人，之後改不掉。
- **`confirm_inbox_item`**：最多拆 50 筆、每筆最多兩位小數（50.005＋49.995 不再通過）。
- **`net_worth_by_month`**：日期區間最多 10 年、起訖顛倒會報錯（前端只查 12 個月）。其他報表只是依日期篩選，成本跟資料量成正比，不另外限制。
- **測試**：`rls.sql` 從 62 項增加到 150 項：
  - 目錄檢查 9 項：public 的表都開 RLS 且有 policy、檢視是 `security_invoker`、函式都固定 `search_path`、anon 沒有任何表或函式權限、觸發器與 SECURITY DEFINER 函式不能直接呼叫、登入者沒有 TRUNCATE、不能直接新增或刪除帳本。之後新表、新函式忘了這些，CI 就會失敗。
  - with check：自己的資料不能搬到別人的帳本。
  - 新增的各項限制，每項都有測試。
  - anon 對 12 張表的新增、修改、刪除都被擋。

  `restore.sql` 的測試輔助函式補上明確授權。
- **驗證**：本機沒有 Docker，改用 PGlite（WebAssembly 版 Postgres 17）模擬 Supabase 的角色、auth schema 與預設權限：
  - 三個 SQL 測試都 `ALL_OK`（rls 150、restore 12、inbox 28）。
  - 拿掉這個 migration 後，新測試會失敗，目錄檢查列出的正好是正式資料庫查到的那 5 個 anon 可呼叫函式。
  - CI 的 `rls` job 用真的 Supabase 映像再跑一次。
- **套用到正式資料庫**（2026-11-20，PR #21 的 CI 綠燈後；正式版本號 `20261120141412`）：
  - 套用前再查一次正式資料，沒有任何一列違反新的長度、格式或系統科目限制。
  - 三個 SQL 測試在正式資料庫以回滾方式跑過，都 `ALL_OK`（rls 150、restore 12、inbox 28），沒有留下測試使用者。
  - Security advisors 只剩原本就有的「Leaked password protection 未開啟」，這屬於 Auth 後台設定，跟上面待確認的後台設定一起處理。

### PR C 資料層與錯誤處理（2026-11-20 實作、已合併 #22）

- **集中管理**：
  - `src/lib/ledger/keys.ts`：全部查詢鍵。交易列表、報表明細都放在 `["entries", 帳本]` 底下；報表、圖表、一天一頁的統計、目標進度放在 `["reports", 帳本]`；待確認匣、固定支出、分類規則放在 `["inbox", 帳本]`。
  - `src/lib/ledger/db.ts`：`unwrap`／`unwrapOne`／`unwrapRows`、分頁抓取 `fetchAllRows`、`withNumericAmount`、`throwIfFailed`。取代原本散在 5 個檔案的 unwrap／check。
  - `src/lib/ledger/invalidate.ts`：寫入後要刷新哪些查詢，整理成一張對照表 `affectedKeys`。所有帳本相關的 mutation 都改走 `invalidateAfter`，並有單元測試。
- **修掉的 bug**：
  - 報表明細（`useEntriesInRange`）、交易列表（`useEntries`）、待確認匣分頁抓完，排序最後加 `id`。期間超過 1000 筆時，明細與合計不會再被 PostgREST 悄悄截斷。
  - 刪除或修改科目後，待確認匣、固定支出、分類規則也會刷新。外鍵會連帶刪掉固定支出與分類規則、清空待確認項目上的帳戶，以前畫面要等 30 秒或重新整理才更新。
  - 還原備份後，允許當天再產生到期的固定支出。還原會清掉待確認匣，以前要隔天才補回來。
  - 改帳本起始日後，交易列表也會刷新（期初交易的日期會跟著改）。
- **錯誤畫面**：
  - `app/(app)/error.tsx`：筆記本內頁出錯時，頂部分頁與記帳按鈕都還在，只有這一頁換成錯誤與重試。
  - `app/error.tsx`：封面、登入、引導等頁面。
  - `app/global-error.tsx`：根版面本身出錯。
  - 共用的 `components/load-error.tsx`：顯示 `translateDbError` 轉過的訊息，不直接顯示英文資料庫錯誤；伺服器錯誤附上 digest。
  - 各頁的主要資料在載入骨架前呼叫 `throwIfFailed(...)`：自動重試後仍失敗、也沒有舊資料時交給 `error.tsx`，不會再一直停在骨架。用在今天、本月、交易、待確認、固定支出、帳戶、類別、報表、掃描、設定、封面。餘額與期初也算在內，失敗時不會把金額顯示成 0。
  - 報表、明細面板、目標卡片照舊在原地顯示錯誤，加上「重試」按鈕，只重抓失敗的查詢。
- **重試**：
  - TanStack Query 改成重試 2 次（約 3 秒）。
  - 瀏覽器端 Supabase client 關掉 postgrest-js 內建的重試（`db: { retry: false }`）。它會對 GET 斷線自己再送 3 次，兩層疊起來要等二十幾秒才看得到錯誤畫面。
- **伺服器錯誤記錄**：
  - `src/instrumentation.ts` 的 `onRequestError` 把錯誤寫成一行 JSON（`level: "error"`、digest、訊息、前 8 行 stack、方法、路徑、路由）到 Vercel 日誌。畫面上的錯誤代碼就是 digest。
  - 不記 query string（登入回呼的 `code`、`next`）、標頭與請求內容。
  - 決定事項 3 先採用 Vercel 日誌，不接 Sentry。瀏覽器端的查詢錯誤不會進日誌，只出現在使用者的主控台與錯誤畫面。
- **測試**：
  - 單元測試新增 `db.test.ts`（2345 筆分頁抓取的合計、剛好 1000 筆、出錯）與 `invalidate.test.ts`（每種寫入刷新的範圍、不動別本帳本）。
  - E2E 新增 `08-load-errors.spec.ts`，只攔截瀏覽器請求、不寫資料庫：
    - 帳戶頁的餘額查詢斷線時出現錯誤與重試，頂部分頁還在，恢復後重試就載入。
    - 損益表斷線時就地顯示錯誤，重試後恢復。
    - 明細查詢帶 `limit=1000&offset=0`，排序最後是 `id`。
- **驗證**：lint、tsc、單元測試 205 項、build 都通過；E2E 全套 18 項本機通過（含新增的 3 項）。

### 喚醒排程修正（2026-12-04、已合併 #23）

- **經過**：PR B 收回 anon 權限後，`keepalive.yml` 以 anon 查 `ledgers`，從 2026-11-21 起每天得到 401。2026-11-26～27 之間專案被 Supabase 暫停，之後排程連主機名稱都解析不到，正式站讀不到資料。2026-12-04 發現並恢復專案。
- **原因**：PR B 沒有檢查排程用的查詢。官方文件說免費專案一週內查詢太少會被暫停，通常每天幾次查詢就夠；原本每天只有一次，失敗後等於沒有。失敗的 401 是否算活動，官方沒有說明。
- **修正**：
  - Migration `20261204090000_keepalive.sql`：新增 `public.keepalive()`，只回傳 1、不碰資料表、`security invoker`，是唯一開放給 anon 的函式。
  - `rls.sql`：目錄檢查只放行這一個函式，並確認 anon 呼叫得到（共 151 項）。之後再收回權限，CI 會先失敗。
  - `keepalive.yml`：改成每 6 小時呼叫三次，確認回應是 200 且內容是 1；失敗時寫明可能已被暫停。
- **套用**：2026-12-04 套用到正式資料庫（版本號 `20261203170809`，UTC），確認 anon 只能呼叫這一個函式、沒有新的安全警告；PR #23 合併後手動觸發排程，三次都回 200。

### PR E E2E 移到 CI（2026-12-04 實作、已合併 #24）

- **CI 的 `e2e` job**：`supabase start`（只留資料庫、Auth、REST）→ `supabase/seed.sql` 建一位測試使用者，以本人身分呼叫 `complete_onboarding`、`save_entry` → `next dev` 跑全套 Playwright。不重試，偶發失敗要看得到；失敗時上傳報告與 trace。
- **不碰正式資料庫**：`e2e/support.ts` 預設拒絕遠端網址，要明確設 `E2E_ALLOW_REMOTE=1` 才放行（2026-12-06 決定拿掉，見 PR F）。
- **不依賴外部服務**：`/api/merchants` 在瀏覽器端攔截、回固定店名。代價是 E2E 不再驗證經濟部 API 的實際回應。
- **型別與 schema 快照**：`scripts/gen-db-artifacts.sh` 產生 `database.types.ts` 與 `supabase/schema.sql`；`rls` job 每次重新產生並比對，忘了更新就失敗。
- **固定支出偶發失敗的原因**：打開今天這一頁時，同時抓待確認清單、又呼叫 `generate_recurring_items`。產生後用 `invalidateQueries` 刷新，但 TanStack Query 對第一次還沒抓完的查詢不會重抓，而是沿用進行中的那一次；若那一次在產生之前就讀完，提醒就不會出現。改用 `refetchFresh`（先取消再重抓），單元測試重現了這個情況，拿掉修正就會失敗。
- **還沒做**：在 GitHub 設定「必須通過 CI 才能合併」的分支保護，這是 repo 設定，要由使用者決定。

### PR D 效能整理（2026-12-05 實作、已合併 #25，migration 已套用正式資料庫）

- **伺服器端預載帳本與個人資料**：`src/lib/auth/session.ts` 的 `getSession()` 一次抓登入者、個人資料、帳本（React `cache`，同一次請求只查一次），`SessionHydration` 把結果交給 TanStack Query。`(app)`、`(book)` 外框的守門改用它，頁面、頂欄的帳本名稱與使用者選單、記帳面板都在預載之後才掛上，不會在資料送到前搶先自己查。
  - 記帳面板改由 `<EntrySheetHost />` 畫，放在守門裡；`EntrySheetProvider` 只負責狀態。
  - 頂欄是靜態外殼，帳本名稱與使用者選單由外框傳進去（`session-widgets.tsx`），各包一層 Suspense。
  - 預載失敗（帳本查詢出錯）時不帶給瀏覽器，頁面照舊自己查並顯示錯誤。
- **`net_worth_at(p_ledger, p_dates date[])`**：一次算多個日期的淨資產（最多 31 個）。今天這一頁原本為了上週、昨天、今天各算一次資產負債表，改成一次。
- **`add_inbox_invoices(p_ledger, p_source, p_invoices jsonb)`**：去重（已在帳本裡的、同一批重複的）、分類建議、寫入在同一個交易裡完成，回傳新增的項目。掃描與匯入共用；匯入變成全有或全無，一次最多 2000 張。
- **測試**：`inbox.sql` 驗證去重、分類建議、全有或全無、來源檢查，以及 `net_worth_at` 跟資產負債表一致；`rls.sql` 驗證別人的帳本查不到也寫不進、數量上限、anon 不能呼叫。
- **請求數**：`e2e/08-requests.spec.ts` 記錄打開今天這一頁時對 Supabase 的請求數（排在登出測試之前）。CI 實測從 16 個降到 11 個：瀏覽器不再查登入者、個人資料、帳本（-3），資產負債表 3 次改成 `net_worth_at` 1 次（-2）。

### PR F Auth 設定與 CAPTCHA（2026-12-06 實作、已合併 #26）

2026-12-06 使用者決定：分支保護開（連管理者也擋）、改密碼要重新驗證、最短密碼 8 碼、註冊登入加 Cloudflare Turnstile、拿掉 `E2E_ALLOW_REMOTE`。

- **人機驗證**：`Captcha` 元件放在登入、註冊、重寄確認信、忘記密碼四個表單；token 經 Server Action 傳給 Supabase。沒設 `NEXT_PUBLIC_TURNSTILE_SITE_KEY` 時不顯示。CSP 只在有 site key 時放行 `challenges.cloudflare.com`。用 Cloudflare 測試金鑰在本機確認過：元件會出現、拿得到 token、送出後會換新 token。
- **錯誤訊息**：`captcha_failed`、`reauthentication_needed` 翻成中文（`errors.test.ts`）。
- **本機設定**：`config.toml` 最短密碼 8、`secure_password_change = true`。
- **E2E**：只能連本機 Supabase，拿掉 `E2E_ALLOW_REMOTE` 開關。
- **後台設定與上線順序**：見 [setup-captcha.md](setup-captcha.md)。
- **分支保護**：2026-12-06 已開。main 必須通過 `check`、`rls`、`e2e`，管理者也擋、禁止強制推送與刪除；之後文件更新也要走 PR。
- **密碼外洩檢查**：Pro 方案才有，不開。
- **上線（2026-12-06）**：Turnstile widget `financial`（網域 `financial-xicheng.vercel.app`、`vercel.app`）、Vercel 設好 site key 並重新部署、Supabase 開 CAPTCHA；直接呼叫登入 API 不帶 token 會被拒（`captcha_failed`）。Claude App 內建瀏覽器會被判成自動化（600010）過不了，一般 Chrome 會自動通過。
- **失敗訊息分三種**（`captcha-messages.ts`）：沒載入、沒通過（建議換瀏覽器）、設定錯（請告訴管理員）。
- **Supabase 後台密碼設定（2026-12-08 使用者確認已改）**：Secure password change 開、Minimum password length 8，跟本機 `config.toml` 一致。
