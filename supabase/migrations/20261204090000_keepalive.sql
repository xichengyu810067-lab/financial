-- =============================================================================
-- 保持喚醒排程用的函式
--
-- 里程碑 8 PR B 收回 anon 的所有權限後，keepalive.yml 以 anon 查 ledgers 變成 401，
-- 每天的查詢都失敗，專案在 2026-11-26～27 之間被暫停。改呼叫這個函式：只回傳 1、不碰任何資料表，
-- 是唯一開放給 anon 的函式（rls.sql 的目錄檢查只放行這一個）。
-- =============================================================================
create function public.keepalive()
returns integer
language sql
stable
security invoker
set search_path = ''
as $$ select 1 $$;

comment on function public.keepalive() is '保持喚醒排程用：只回傳 1，不碰資料表；唯一開放給 anon 的函式';

revoke execute on function public.keepalive() from public;
grant execute on function public.keepalive() to anon;
