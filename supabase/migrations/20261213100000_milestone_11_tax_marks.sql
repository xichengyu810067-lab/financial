-- 里程碑 11 PR A：報稅標記。docs/milestone-11.md
--   1. 支出類別的報稅項目 accounts.tax_kind（子類別沒設就跟著上層）；既有與新帳本的「醫療」「保險」給預設值
--   2. 報稅對象 tax_people：配偶（最多一位）與家人。「本人」不存列，交易的 person_id 為空就是本人
--   3. 每筆交易的報稅設定 entry_tax：改項目（kind；none = 不算）或改成別人的。跟類別、本人時不存列
--   4. restore_ledger 帶上以上三項

-- -----------------------------------------------------------------------------
-- 1. 類別的報稅項目
-- -----------------------------------------------------------------------------
alter table public.accounts
  add column tax_kind text
  constraint accounts_tax_kind_check check (
    tax_kind is null
    or (type = 'expense' and tax_kind in ('medical', 'insurance', 'nhi', 'donation', 'mortgage_interest', 'disaster'))
  );

comment on column public.accounts.tax_kind is '報稅項目（只有支出類別能設）：medical 醫藥及生育費、insurance 人身保險費、nhi 健保費、donation 捐贈、mortgage_interest 購屋借款利息、disaster 災害損失';

-- 既有帳本：第一層的「醫療」「保險」給預設值（使用者之後可以在類別頁改）
update public.accounts set tax_kind = 'medical'
 where type = 'expense' and parent_id is null and name = '醫療' and tax_kind is null;
update public.accounts set tax_kind = 'insurance'
 where type = 'expense' and parent_id is null and name = '保險' and tax_kind is null;

-- 新帳本的預設類別也一樣（其餘與里程碑 1 相同）
create or replace function public.seed_ledger(p_owner uuid, p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ledger_id uuid;
begin
  insert into public.ledgers (owner_id, name)
  values (p_owner, coalesce(nullif(trim(p_name), ''), '我的帳本'))
  returning id into v_ledger_id;

  insert into public.accounts (ledger_id, name, type, subtype, icon, color, is_system, sort_order, tax_kind) values
    -- 資產（帳戶）
    (v_ledger_id, '現金',     'asset',     'cash',            'banknote',       'emerald', false, 10,  null),
    (v_ledger_id, '銀行存款', 'asset',     'bank',            'landmark',       'sky',     false, 20,  null),
    (v_ledger_id, '電子支付', 'asset',     'ewallet',         'smartphone',     'violet',  false, 30,  null),
    (v_ledger_id, '投資',     'asset',     'investment',      'trending-up',    'amber',   false, 40,  null),
    -- 負債（帳戶）
    (v_ledger_id, '信用卡',   'liability', 'credit_card',     'credit-card',    'rose',    false, 50,  null),
    -- 權益（系統）
    (v_ledger_id, '期初餘額', 'equity',    'opening_balance', null,             null,      true,  60,  null),
    -- 收入（類別）
    (v_ledger_id, '薪資',     'revenue',   null, 'briefcase',      'emerald', false, 100, null),
    (v_ledger_id, '獎金',     'revenue',   null, 'gift',           'amber',   false, 110, null),
    (v_ledger_id, '投資收益', 'revenue',   null, 'trending-up',    'sky',     false, 120, null),
    (v_ledger_id, '其他收入', 'revenue',   null, 'circle-plus',    'slate',   false, 190, null),
    -- 費用（類別）
    (v_ledger_id, '飲食',     'expense',   null, 'utensils',       'orange',  false, 200, null),
    (v_ledger_id, '交通',     'expense',   null, 'bus',            'sky',     false, 210, null),
    (v_ledger_id, '居住',     'expense',   null, 'house',          'amber',   false, 220, null),
    (v_ledger_id, '水電網路', 'expense',   null, 'zap',            'yellow',  false, 230, null),
    (v_ledger_id, '購物',     'expense',   null, 'shopping-bag',   'pink',    false, 240, null),
    (v_ledger_id, '娛樂',     'expense',   null, 'gamepad-2',      'violet',  false, 250, null),
    (v_ledger_id, '醫療',     'expense',   null, 'heart-pulse',    'rose',    false, 260, 'medical'),
    (v_ledger_id, '教育',     'expense',   null, 'graduation-cap', 'indigo',  false, 270, null),
    (v_ledger_id, '保險',     'expense',   null, 'shield',         'teal',    false, 280, 'insurance'),
    (v_ledger_id, '其他支出', 'expense',   null, 'ellipsis',       'slate',   false, 290, null);

  return v_ledger_id;
end;
$$;
revoke execute on function public.seed_ledger(uuid, text) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. 報稅對象：配偶最多一位、家人不限（每本帳本最多 20 位）
-- -----------------------------------------------------------------------------
create table public.tax_people (
  id uuid primary key default gen_random_uuid(),
  ledger_id uuid not null references public.ledgers (id) on delete cascade,
  name text not null constraint tax_people_name_length check (char_length(trim(name)) between 1 and 20),
  relation text not null constraint tax_people_relation_check check (relation in ('spouse', 'family')),
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
create index tax_people_ledger_idx on public.tax_people (ledger_id, sort_order);
create unique index tax_people_one_spouse on public.tax_people (ledger_id) where relation = 'spouse';

comment on table public.tax_people is '報稅對象（里程碑 11）：配偶與家人；本人不存列';

-- -----------------------------------------------------------------------------
-- 3. 每筆交易的報稅設定：只有改過項目或不是本人時才有一列
-- -----------------------------------------------------------------------------
create table public.entry_tax (
  entry_id uuid primary key references public.entries (id) on delete cascade,
  ledger_id uuid not null references public.ledgers (id) on delete cascade,
  kind text constraint entry_tax_kind_check check (kind in ('none', 'medical', 'insurance', 'nhi', 'donation', 'mortgage_interest', 'disaster')),
  -- 已經有交易用到的對象不能刪（只能改名）
  person_id uuid references public.tax_people (id) on delete restrict,
  constraint entry_tax_not_empty check (kind is not null or person_id is not null)
);
create index entry_tax_ledger_idx on public.entry_tax (ledger_id);
create index entry_tax_person_idx on public.entry_tax (person_id) where person_id is not null;

comment on table public.entry_tax is '每筆交易的報稅設定（里程碑 11）：kind 為空代表跟類別、none 代表不算；person_id 為空代表本人';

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
  return new;
end;
$$;
revoke execute on function public.validate_entry_tax() from public, anon, authenticated;

create trigger entry_tax_validate
  before insert or update on public.entry_tax
  for each row execute function public.validate_entry_tax();

-- RLS：帳本擁有者才能讀寫
alter table public.tax_people enable row level security;
alter table public.entry_tax enable row level security;

create policy "tax_people: 帳本擁有者" on public.tax_people for all to authenticated
  using (public.is_ledger_owner(ledger_id)) with check (public.is_ledger_owner(ledger_id));
create policy "entry_tax: 帳本擁有者" on public.entry_tax for all to authenticated
  using (public.is_ledger_owner(ledger_id)) with check (public.is_ledger_owner(ledger_id));

-- 筆數上限（里程碑 8 的做法）
create trigger tax_people_row_cap after insert on public.tax_people
  referencing new table as inserted for each statement execute function public.enforce_ledger_row_cap('20', '報稅對象');
create trigger entry_tax_row_cap after insert on public.entry_tax
  referencing new table as inserted for each statement execute function public.enforce_ledger_row_cap('100000', '報稅設定');

-- -----------------------------------------------------------------------------
-- 4. restore_ledger：帶上類別的報稅項目、報稅對象、每筆的報稅設定（其餘與里程碑 8 相同）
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

  insert into public.entry_tax (entry_id, ledger_id, kind, person_id)
  select (v_ent_map ->> (x ->> 'entry_id'))::uuid, p_ledger, x ->> 'kind', (v_people_map ->> (x ->> 'person_id'))::uuid
    from jsonb_array_elements(v_etax) x;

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
    'entry_tax', jsonb_array_length(v_etax)
  );
end;
$$;
revoke execute on function public.restore_ledger(uuid, jsonb) from public, anon;
grant execute on function public.restore_ledger(uuid, jsonb) to authenticated;
