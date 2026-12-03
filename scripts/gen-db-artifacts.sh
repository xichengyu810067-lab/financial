#!/usr/bin/env bash
# 從本機 Supabase（supabase start 或 supabase db start）重新產生：
#   src/lib/supabase/database.types.ts  前端用的型別
#   supabase/schema.sql                 public schema 快照，看得到每個函式目前的定義
# CI 會跑一次並比對；不一致時把 CI 產物 db-artifacts 的檔案放回來提交即可。
set -euo pipefail
cd "$(dirname "$0")/.."

{
  echo "// 由 scripts/gen-db-artifacts.sh 產生，不要手動修改。資料表或函式變更後要重新產生，CI 會比對。"
  supabase gen types typescript --local --schema public
} > database.types.tmp
mv database.types.tmp src/lib/supabase/database.types.ts

{
  echo "-- 由 scripts/gen-db-artifacts.sh 產生的快照，只供閱讀與比對，不會被執行；真正的來源是 supabase/migrations。"
  # 新版 pg_dump 的 \restrict／\unrestrict 帶隨機字串，拿掉才比對得起來
  supabase db dump --local --schema public | grep -vE '^\\(un)?restrict '
} > schema.tmp
mv schema.tmp supabase/schema.sql
