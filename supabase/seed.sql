-- =============================================================================
-- 本機／CI 的測試資料（E2E 用）。只有 `supabase start`、`supabase db reset` 會執行；
-- 不要套用到正式資料庫：這裡的帳密是公開的。
--
-- 一位已確認信箱、完成引導的測試使用者，帳本由註冊 trigger 建立，
-- 再以本人身分呼叫 complete_onboarding、save_entry，走跟前端一樣的路徑。
-- =============================================================================
do $seed$
declare
  uid uuid := '00000000-0000-4000-8000-000000000e2e';
  l uuid; cash uuid; bank uuid; salary uuid; traffic uuid;
  today date := (now() at time zone 'Asia/Taipei')::date;
begin
  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    -- GoTrue 讀到 null 會出錯，要給空字串
    confirmation_token, recovery_token, email_change, email_change_token_new
  ) values (
    uid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'e2e@financial.test',
    extensions.crypt('e2e-local-only', extensions.gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}', '{"display_name":"開發測試"}', now(), now(),
    '', '', '', ''
  );
  insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (uid::text, uid, jsonb_build_object('sub', uid::text, 'email', 'e2e@financial.test', 'email_verified', true),
          'email', now(), now(), now());

  select id into strict l from public.ledgers where owner_id = uid;
  select id into strict cash from public.accounts where ledger_id = l and name = '現金';
  select id into strict bank from public.accounts where ledger_id = l and name = '銀行存款';
  select id into strict salary from public.accounts where ledger_id = l and name = '薪資';
  select id into strict traffic from public.accounts where ledger_id = l and name = '交通';

  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);

  perform public.complete_onboarding('我的帳本', date_trunc('year', today)::date, jsonb_build_array(
    jsonb_build_object('id', cash, 'name', '現金', 'keep', true, 'opening_amount', 5000),
    jsonb_build_object('id', bank, 'name', '銀行存款', 'keep', true, 'opening_amount', 100000)));
  -- 本月頁只列有基準線或有支出的類別
  update public.accounts set monthly_budget = 3000 where ledger_id = l and name = '購物';

  -- 今年有收入與支出，報表的圖才畫得出來
  perform public.save_entry(
    jsonb_build_object('ledger_id', l, 'kind', 'income', 'entry_date', today, 'amount', 40000, 'to_account_id', bank, 'category_id', salary, 'memo', '薪水'),
    jsonb_build_array(jsonb_build_object('account_id', bank, 'debit', 40000), jsonb_build_object('account_id', salary, 'credit', 40000)));
  perform public.save_entry(
    jsonb_build_object('ledger_id', l, 'kind', 'expense', 'entry_date', today, 'amount', 60, 'from_account_id', cash, 'category_id', traffic, 'memo', '捷運'),
    jsonb_build_array(jsonb_build_object('account_id', traffic, 'debit', 60), jsonb_build_object('account_id', cash, 'credit', 60)));

  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
end
$seed$;
