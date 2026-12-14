-- 里程碑 11 PR C：收據照片。docs/milestone-11.md
--   1. entry_tax 加 receipt_path、receipt_added_at；「至少一個不是空的」把照片算進去。只有照片的交易也存一列
--   2. 私人 bucket receipts，路徑 <ledger_id>/<entry_id>/<隨機>.jpg；storage.objects 的 policy 只讓帳本擁有者讀、放、刪
--   3. receipt_trash：照片換掉、拿掉，或交易刪掉（含還原備份）時，舊檔路徑由觸發器記在這裡，
--      前端再用 Storage API 刪檔、刪這一列。Storage 不准用 SQL 直接刪檔，所以不在資料庫裡刪
--   4. expire_receipts：Y 年的收據在 Y+1 年 5 月申報，留 5 年，Y+6 年 6 月 1 日起刪除（打開平台時每天最多跑一次）
--   5. restore_ledger：備份只記有沒有照片，只有照片的那幾列不還原

-- -----------------------------------------------------------------------------
-- 1. 每筆的收據照片
-- -----------------------------------------------------------------------------
alter table public.entry_tax
  add column receipt_path text,
  add column receipt_added_at timestamptz;

comment on column public.entry_tax.receipt_path is '收據照片在 Storage bucket receipts 的路徑：<ledger_id>/<entry_id>/<隨機 uuid>.jpg；空的代表沒有照片';
comment on column public.entry_tax.receipt_added_at is '照片放上去的時間（觸發器設定，不能自己填）';

alter table public.entry_tax drop constraint entry_tax_not_empty;
alter table public.entry_tax
  add constraint entry_tax_not_empty check (kind is not null or person_id is not null or receipt_path is not null),
  -- 路徑一定在這筆交易自己的資料夾底下
  add constraint entry_tax_receipt_path_check check (
    receipt_path is null
    or receipt_path ~ ('^' || ledger_id::text || '/' || entry_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$')
  );

create or replace function public.validate_entry_tax()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (select 1 from public.entries e where e.id = new.entry_id and e.ledger_id = new.ledger_id) then
    raise exception '這筆交易不屬於這本帳本' using errcode = '23514';
  end if;
  if new.person_id is not null
     and not exists (select 1 from public.tax_people p where p.id = new.person_id and p.ledger_id = new.ledger_id) then
    raise exception '報稅對象不屬於這本帳本' using errcode = '23514';
  end if;
  -- 照片放上去的時間由這裡決定：換了照片才更新，拿掉照片就清掉
  if tg_op = 'INSERT' or new.receipt_path is distinct from old.receipt_path then
    new.receipt_added_at := case when new.receipt_path is null then null else now() end;
  else
    new.receipt_added_at := old.receipt_added_at;
  end if;
  return new;
end;
$$;
revoke execute on function public.validate_entry_tax() from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. Storage：私人 bucket 與 policy
-- -----------------------------------------------------------------------------
-- 前端會先壓到 300 KB 左右，這裡的上限只是擋意外
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 1048576, array['image/jpeg'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- 路徑格式對、而且是自己帳本的資料夾。p_need_entry：放新照片時，交易也要真的在這本帳本裡
-- 用 plpgsql 而不是 sql：格式不對時不能去轉 uuid（sql 函式被內聯後可能先算）
create or replace function public.receipt_object_ok(p_name text, p_need_entry boolean)
returns boolean
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_ledger uuid;
begin
  if p_name is null or p_name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$' then
    return false;
  end if;
  v_ledger := split_part(p_name, '/', 1)::uuid;
  if not public.is_ledger_owner(v_ledger) then
    return false;
  end if;
  return not p_need_entry
      or exists (select 1 from public.entries e where e.id = split_part(p_name, '/', 2)::uuid and e.ledger_id = v_ledger);
end;
$$;
revoke execute on function public.receipt_object_ok(text, boolean) from public, anon;
grant execute on function public.receipt_object_ok(text, boolean) to authenticated;

-- 沒有 update policy：照片不能覆蓋，換照片是放一張新的、再刪舊的
create policy "receipts: 讀自己帳本的收據" on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and public.receipt_object_ok(name, false));
create policy "receipts: 放到自己帳本的交易底下" on storage.objects for insert to authenticated
  with check (bucket_id = 'receipts' and public.receipt_object_ok(name, true));
create policy "receipts: 刪自己帳本的收據" on storage.objects for delete to authenticated
  using (bucket_id = 'receipts' and public.receipt_object_ok(name, false));

-- -----------------------------------------------------------------------------
-- 3. 待刪的照片檔
-- -----------------------------------------------------------------------------
-- 不設外鍵：整本帳本刪掉時（例如刪帳號），這裡寫入的那一刻帳本可能已經不在了
create table public.receipt_trash (
  path text primary key,
  ledger_id uuid not null,
  created_at timestamptz not null default now()
);
create index receipt_trash_ledger_idx on public.receipt_trash (ledger_id);

comment on table public.receipt_trash is '待刪的收據照片檔（里程碑 11）：觸發器寫入，前端用 Storage API 刪檔後刪掉這一列';

alter table public.receipt_trash enable row level security;
-- 只能看和刪；寫入只由下面的觸發器做
create policy "receipt_trash: 帳本擁有者讀" on public.receipt_trash for select to authenticated
  using (public.is_ledger_owner(ledger_id));
create policy "receipt_trash: 帳本擁有者刪" on public.receipt_trash for delete to authenticated
  using (public.is_ledger_owner(ledger_id));

create or replace function public.trash_entry_receipt()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.receipt_path is not null
     and (tg_op = 'DELETE' or new.receipt_path is distinct from old.receipt_path)
     and exists (select 1 from public.ledgers l where l.id = old.ledger_id) then
    insert into public.receipt_trash (path, ledger_id) values (old.receipt_path, old.ledger_id)
    on conflict (path) do nothing;
  end if;
  return null;
end;
$$;
revoke execute on function public.trash_entry_receipt() from public, anon, authenticated;

create trigger entry_tax_receipt_trash
  after update of receipt_path or delete on public.entry_tax
  for each row execute function public.trash_entry_receipt();

-- -----------------------------------------------------------------------------
-- 4. 到期的收據：Y 年的帳在 Y+6 年 6 月 1 日（台北時間）起刪除
-- -----------------------------------------------------------------------------
create or replace function public.expire_receipts(p_ledger uuid)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Taipei')::date;
  v_ids uuid[];
begin
  if not public.is_ledger_owner(p_ledger) then
    raise exception '找不到這本帳本' using errcode = '42501';
  end if;
  select array_agg(t.entry_id) into v_ids
    from public.entry_tax t
    join public.entries e on e.id = t.entry_id
   where t.ledger_id = p_ledger
     and t.receipt_path is not null
     and v_today >= make_date(extract(year from e.entry_date)::integer + 6, 6, 1);
  if v_ids is null then
    return 0;
  end if;
  -- 只有照片的那一列整列刪掉；其餘把照片拿掉。舊路徑由觸發器記進 receipt_trash
  delete from public.entry_tax where entry_id = any (v_ids) and kind is null and person_id is null;
  update public.entry_tax set receipt_path = null where entry_id = any (v_ids) and receipt_path is not null;
  return cardinality(v_ids);
end;
$$;
revoke execute on function public.expire_receipts(uuid) from public, anon;
grant execute on function public.expire_receipts(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 5. restore_ledger：只有照片的列不還原（其餘與 PR A 相同）
-- -----------------------------------------------------------------------------
create or replace function public.restore_ledger(p_ledger uuid, p_data jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ledger   jsonb := p_data -> 'ledger';
  v_accounts jsonb := coalesce(p_data -> 'accounts', '[]');
  v_entries  jsonb := coalesce(p_data -> 'entries', '[]');
  v_lines    jsonb := coalesce(p_data -> 'entry_lines', '[]');
  v_budgets  jsonb := coalesce(p_data -> 'budgets', '[]');
  v_goals    jsonb := coalesce(p_data -> 'goals', '[]');
  v_deposits jsonb := coalesce(p_data -> 'goal_deposits', '[]');
  v_recurring jsonb := coalesce(p_data -> 'recurring_rules', '[]');
  v_crules   jsonb := coalesce(p_data -> 'category_rules', '[]');
  v_people   jsonb := coalesce(p_data -> 'tax_people', '[]');
  v_etax     jsonb := coalesce(p_data -> 'entry_tax', '[]');
  v_acc_map  jsonb;
  v_ent_map  jsonb;
  v_goal_map jsonb;
  v_people_map jsonb;
begin
  if (select auth.uid()) is null then
    raise exception '需要登入' using errcode = '42501';
  end if;
  if not public.is_ledger_owner(p_ledger) then
    raise exception '找不到這本帳本' using errcode = '42501';
  end if;
  if p_data ->> 'app' is distinct from 'financial' or p_data ->> 'version' is distinct from '1' then
    raise exception '這不是本 App 的備份檔，或備份版本不支援' using errcode = '22023';
  end if;
  if jsonb_typeof(v_ledger) is distinct from 'object'
     or jsonb_typeof(v_accounts) <> 'array' or jsonb_typeof(v_entries) <> 'array' or jsonb_typeof(v_lines) <> 'array'
     or jsonb_typeof(v_budgets) <> 'array' or jsonb_typeof(v_goals) <> 'array' or jsonb_typeof(v_deposits) <> 'array'
     or jsonb_typeof(v_recurring) <> 'array' or jsonb_typeof(v_crules) <> 'array'
     or jsonb_typeof(v_people) <> 'array' or jsonb_typeof(v_etax) <> 'array' then
    raise exception '備份檔格式不正確' using errcode = '22023';
  end if;

  -- 舊 id → 新 id
  select coalesce(jsonb_object_agg(a ->> 'id', gen_random_uuid()), '{}') into v_acc_map from jsonb_array_elements(v_accounts) a;
  select coalesce(jsonb_object_agg(e ->> 'id', gen_random_uuid()), '{}') into v_ent_map from jsonb_array_elements(v_entries) e;
  select coalesce(jsonb_object_agg(g ->> 'id', gen_random_uuid()), '{}') into v_goal_map from jsonb_array_elements(v_goals) g;
  select coalesce(jsonb_object_agg(p ->> 'id', gen_random_uuid()), '{}') into v_people_map from jsonb_array_elements(v_people) p;

  if jsonb_array_length(v_accounts) <> (select count(*) from jsonb_object_keys(v_acc_map))
     or jsonb_array_length(v_entries) <> (select count(*) from jsonb_object_keys(v_ent_map))
     or jsonb_array_length(v_goals) <> (select count(*) from jsonb_object_keys(v_goal_map))
     or jsonb_array_length(v_people) <> (select count(*) from jsonb_object_keys(v_people_map))
     or jsonb_array_length(v_etax) <> (select count(distinct x ->> 'entry_id') from jsonb_array_elements(v_etax) x) then
    raise exception '備份檔裡有重複或缺少的 id' using errcode = '22023';
  end if;

  -- 所有參照都要找得到
  if exists (select 1 from jsonb_array_elements(v_accounts) a where a ->> 'parent_id' is not null and not v_acc_map ? (a ->> 'parent_id'))
     or exists (select 1 from jsonb_array_elements(v_entries) e
                 where (e ->> 'from_account_id' is not null and not v_acc_map ? (e ->> 'from_account_id'))
                    or (e ->> 'to_account_id' is not null and not v_acc_map ? (e ->> 'to_account_id'))
                    or (e ->> 'category_id' is not null and not v_acc_map ? (e ->> 'category_id')))
     or exists (select 1 from jsonb_array_elements(v_lines) l
                 where not v_ent_map ? coalesce(l ->> 'entry_id', '') or not v_acc_map ? coalesce(l ->> 'account_id', ''))
     or exists (select 1 from jsonb_array_elements(v_budgets) b where not v_acc_map ? coalesce(b ->> 'category_id', ''))
     or exists (select 1 from jsonb_array_elements(v_goals) g where g ->> 'account_id' is not null and not v_acc_map ? (g ->> 'account_id'))
     or exists (select 1 from jsonb_array_elements(v_deposits) d where not v_goal_map ? coalesce(d ->> 'goal_id', ''))
     or exists (select 1 from jsonb_array_elements(v_recurring) r
                 where (r ->> 'from_account_id' is not null and not v_acc_map ? (r ->> 'from_account_id'))
                    or (r ->> 'to_account_id' is not null and not v_acc_map ? (r ->> 'to_account_id'))
                    or (r ->> 'category_id' is not null and not v_acc_map ? (r ->> 'category_id')))
     or exists (select 1 from jsonb_array_elements(v_crules) c
                 where not v_acc_map ? coalesce(c ->> 'category_id', '')
                    or (c ->> 'account_id' is not null and not v_acc_map ? (c ->> 'account_id')))
     or exists (select 1 from jsonb_array_elements(v_etax) x
                 where not v_ent_map ? coalesce(x ->> 'entry_id', '')
                    or (x ->> 'person_id' is not null and not v_people_map ? (x ->> 'person_id'))) then
    raise exception '備份檔的參照不完整（有交易、預算或目標指到不存在的科目）' using errcode = '22023';
  end if;

  -- 以下會刪除並重建系統科目；只在這個函式裡放行
  perform set_config('app.restoring_ledger', 'on', true);

  -- 清掉目前帳本（分錄隨交易一起刪；子類別先刪，父類別才刪得掉）
  delete from public.inbox_items where ledger_id = p_ledger;
  delete from public.merchants where ledger_id = p_ledger;
  delete from public.category_rules where ledger_id = p_ledger;
  delete from public.recurring_rules where ledger_id = p_ledger;
  delete from public.goal_deposits where ledger_id = p_ledger;
  delete from public.goals where ledger_id = p_ledger;
  delete from public.budgets where ledger_id = p_ledger;
  delete from public.entries where ledger_id = p_ledger;
  delete from public.tax_people where ledger_id = p_ledger;
  delete from public.accounts where ledger_id = p_ledger and parent_id is not null;
  delete from public.accounts where ledger_id = p_ledger;

  -- 帳本設定（先改起始日，此時還沒有期初交易，不會觸發日期同步）
  update public.ledgers
     set name = coalesce(nullif(trim(v_ledger ->> 'name'), ''), name),
         start_date = coalesce((v_ledger ->> 'start_date')::date, start_date),
         cover_color = v_ledger ->> 'cover_color',
         cover_material = v_ledger ->> 'cover_material',
         monthly_spending_limit = (v_ledger ->> 'monthly_spending_limit')::numeric
   where id = p_ledger;

  -- 科目：先父後子
  insert into public.accounts (id, ledger_id, name, type, subtype, icon, color, is_system, is_archived, sort_order, parent_id, monthly_budget, tax_kind, created_at)
  select (v_acc_map ->> (a ->> 'id'))::uuid, p_ledger, a ->> 'name', (a ->> 'type')::public.account_type, a ->> 'subtype', a ->> 'icon', a ->> 'color',
         coalesce((a ->> 'is_system')::boolean, false), coalesce((a ->> 'is_archived')::boolean, false), coalesce((a ->> 'sort_order')::integer, 0),
         null, (a ->> 'monthly_budget')::numeric, a ->> 'tax_kind', coalesce((a ->> 'created_at')::timestamptz, now())
    from jsonb_array_elements(v_accounts) a
   where a ->> 'parent_id' is null;

  insert into public.accounts (id, ledger_id, name, type, subtype, icon, color, is_system, is_archived, sort_order, parent_id, monthly_budget, tax_kind, created_at)
  select (v_acc_map ->> (a ->> 'id'))::uuid, p_ledger, a ->> 'name', (a ->> 'type')::public.account_type, a ->> 'subtype', a ->> 'icon', a ->> 'color',
         coalesce((a ->> 'is_system')::boolean, false), coalesce((a ->> 'is_archived')::boolean, false), coalesce((a ->> 'sort_order')::integer, 0),
         (v_acc_map ->> (a ->> 'parent_id'))::uuid, (a ->> 'monthly_budget')::numeric, a ->> 'tax_kind', coalesce((a ->> 'created_at')::timestamptz, now())
    from jsonb_array_elements(v_accounts) a
   where a ->> 'parent_id' is not null;

  perform set_config('app.restoring_ledger', '', true);

  -- 交易與分錄
  insert into public.entries (id, ledger_id, kind, entry_date, amount, from_account_id, to_account_id, category_id, memo, created_at, updated_at)
  select (v_ent_map ->> (e ->> 'id'))::uuid, p_ledger, (e ->> 'kind')::public.entry_kind, (e ->> 'entry_date')::date, (e ->> 'amount')::numeric,
         (v_acc_map ->> (e ->> 'from_account_id'))::uuid, (v_acc_map ->> (e ->> 'to_account_id'))::uuid, (v_acc_map ->> (e ->> 'category_id'))::uuid,
         e ->> 'memo', coalesce((e ->> 'created_at')::timestamptz, now()), coalesce((e ->> 'updated_at')::timestamptz, now())
    from jsonb_array_elements(v_entries) e;

  insert into public.entry_lines (entry_id, ledger_id, account_id, debit, credit)
  select (v_ent_map ->> (l ->> 'entry_id'))::uuid, p_ledger, (v_acc_map ->> (l ->> 'account_id'))::uuid,
         coalesce((l ->> 'debit')::numeric, 0), coalesce((l ->> 'credit')::numeric, 0)
    from jsonb_array_elements(v_lines) l;

  -- 報稅對象與每筆的報稅設定（里程碑 11；舊備份沒有這兩項就是空的）
  insert into public.tax_people (id, ledger_id, name, relation, sort_order, created_at)
  select (v_people_map ->> (p ->> 'id'))::uuid, p_ledger, p ->> 'name', p ->> 'relation',
         coalesce((p ->> 'sort_order')::integer, 0), coalesce((p ->> 'created_at')::timestamptz, now())
    from jsonb_array_elements(v_people) p;

  -- 備份不含照片檔（只記 has_receipt），還原後照片欄位是空的；只有照片、沒有改項目也是本人的那幾列就不用還原
  insert into public.entry_tax (entry_id, ledger_id, kind, person_id)
  select (v_ent_map ->> (x ->> 'entry_id'))::uuid, p_ledger, x ->> 'kind', (v_people_map ->> (x ->> 'person_id'))::uuid
    from jsonb_array_elements(v_etax) x
   where x ->> 'kind' is not null or x ->> 'person_id' is not null;

  -- 預算、目標、存入
  insert into public.budgets (ledger_id, category_id, month, amount, created_at)
  select p_ledger, (v_acc_map ->> (b ->> 'category_id'))::uuid, (b ->> 'month')::date, (b ->> 'amount')::numeric, coalesce((b ->> 'created_at')::timestamptz, now())
    from jsonb_array_elements(v_budgets) b;

  insert into public.goals (id, ledger_id, name, target_amount, target_date, account_id, note, is_archived, achieved_at, sort_order, created_at)
  select (v_goal_map ->> (g ->> 'id'))::uuid, p_ledger, g ->> 'name', (g ->> 'target_amount')::numeric, (g ->> 'target_date')::date,
         (v_acc_map ->> (g ->> 'account_id'))::uuid, g ->> 'note', coalesce((g ->> 'is_archived')::boolean, false), (g ->> 'achieved_at')::date,
         coalesce((g ->> 'sort_order')::integer, 0), coalesce((g ->> 'created_at')::timestamptz, now())
    from jsonb_array_elements(v_goals) g;

  insert into public.goal_deposits (ledger_id, goal_id, amount, deposit_date, note, created_at)
  select p_ledger, (v_goal_map ->> (d ->> 'goal_id'))::uuid, (d ->> 'amount')::numeric, (d ->> 'deposit_date')::date, d ->> 'note',
         coalesce((d ->> 'created_at')::timestamptz, now())
    from jsonb_array_elements(v_deposits) d;

  -- 固定支出與自動分類規則（里程碑 7；舊備份沒有這兩項就是空的）
  insert into public.recurring_rules
    (ledger_id, name, kind, amount, amount_varies, from_account_id, to_account_id, category_id, memo,
     frequency, day_of_month, weekday, month_of_year, next_date, is_active, created_at)
  select p_ledger, r ->> 'name', (r ->> 'kind')::public.entry_kind, (r ->> 'amount')::numeric, coalesce((r ->> 'amount_varies')::boolean, false),
         (v_acc_map ->> (r ->> 'from_account_id'))::uuid, (v_acc_map ->> (r ->> 'to_account_id'))::uuid, (v_acc_map ->> (r ->> 'category_id'))::uuid,
         r ->> 'memo', r ->> 'frequency', (r ->> 'day_of_month')::integer, (r ->> 'weekday')::integer, (r ->> 'month_of_year')::integer,
         (r ->> 'next_date')::date, coalesce((r ->> 'is_active')::boolean, true), coalesce((r ->> 'created_at')::timestamptz, now())
    from jsonb_array_elements(v_recurring) r;

  insert into public.category_rules (ledger_id, pattern, category_id, account_id, sort_order, created_at)
  select p_ledger, c ->> 'pattern', (v_acc_map ->> (c ->> 'category_id'))::uuid, (v_acc_map ->> (c ->> 'account_id'))::uuid,
         coalesce((c ->> 'sort_order')::integer, 0), coalesce((c ->> 'created_at')::timestamptz, now())
    from jsonb_array_elements(v_crules) c;

  return jsonb_build_object(
    'accounts', jsonb_array_length(v_accounts),
    'entries', jsonb_array_length(v_entries),
    'entry_lines', jsonb_array_length(v_lines),
    'budgets', jsonb_array_length(v_budgets),
    'goals', jsonb_array_length(v_goals),
    'goal_deposits', jsonb_array_length(v_deposits),
    'recurring_rules', jsonb_array_length(v_recurring),
    'category_rules', jsonb_array_length(v_crules),
    'tax_people', jsonb_array_length(v_people),
    'entry_tax', (select count(*) from jsonb_array_elements(v_etax) x where x ->> 'kind' is not null or x ->> 'person_id' is not null)
  );
end;
$$;
revoke execute on function public.restore_ledger(uuid, jsonb) from public, anon;
grant execute on function public.restore_ledger(uuid, jsonb) to authenticated;
