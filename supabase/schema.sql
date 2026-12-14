-- 由 scripts/gen-db-artifacts.sh 產生的快照，只供閱讀與比對，不會被執行；真正的來源是 supabase/migrations。



SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


CREATE SCHEMA IF NOT EXISTS "public";


ALTER SCHEMA "public" OWNER TO "pg_database_owner";


COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE TYPE "public"."account_type" AS ENUM (
    'asset',
    'liability',
    'equity',
    'revenue',
    'expense'
);


ALTER TYPE "public"."account_type" OWNER TO "postgres";


CREATE TYPE "public"."entry_kind" AS ENUM (
    'income',
    'expense',
    'transfer',
    'opening',
    'adjustment'
);


ALTER TYPE "public"."entry_kind" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."account_in_ledger"("p_account" "uuid", "p_ledger" "uuid", "p_types" "public"."account_type"[]) RETURNS boolean
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select p_account is null
      or exists (select 1 from public.accounts a where a.id = p_account and a.ledger_id = p_ledger and a.type = any (p_types));
$$;


ALTER FUNCTION "public"."account_in_ledger"("p_account" "uuid", "p_ledger" "uuid", "p_types" "public"."account_type"[]) OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."inbox_items" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "ledger_id" "uuid" NOT NULL,
    "source" "text" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "kind" "public"."entry_kind" DEFAULT 'expense'::"public"."entry_kind" NOT NULL,
    "entry_date" "date" NOT NULL,
    "amount" numeric(14,2) NOT NULL,
    "from_account_id" "uuid",
    "to_account_id" "uuid",
    "category_id" "uuid",
    "memo" "text",
    "merchant_name" "text",
    "seller_ban" "text",
    "invoice_no" "text",
    "items" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "recurring_rule_id" "uuid",
    "due_date" "date",
    "entry_ids" "uuid"[] DEFAULT '{}'::"uuid"[] NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "resolved_at" timestamp with time zone,
    CONSTRAINT "inbox_items_amount_check" CHECK (("amount" > (0)::numeric)),
    CONSTRAINT "inbox_items_invoice_no_check" CHECK ((("invoice_no" IS NULL) OR ("invoice_no" ~ '^[A-Z]{2}[0-9]{8}$'::"text"))),
    CONSTRAINT "inbox_items_items_check" CHECK (("jsonb_typeof"("items") = 'array'::"text")),
    CONSTRAINT "inbox_items_items_size" CHECK ((("jsonb_array_length"("items") <= 500) AND ("octet_length"(("items")::"text") <= 65536))),
    CONSTRAINT "inbox_items_kind_check" CHECK (("kind" = ANY (ARRAY['expense'::"public"."entry_kind", 'income'::"public"."entry_kind", 'transfer'::"public"."entry_kind"]))),
    CONSTRAINT "inbox_items_memo_check" CHECK ((("memo" IS NULL) OR ("char_length"("memo") <= 100))),
    CONSTRAINT "inbox_items_merchant_name_length" CHECK ((("merchant_name" IS NULL) OR ("char_length"("merchant_name") <= 200))),
    CONSTRAINT "inbox_items_seller_ban_check" CHECK ((("seller_ban" IS NULL) OR ("seller_ban" ~ '^[0-9]{8}$'::"text"))),
    CONSTRAINT "inbox_items_source_check" CHECK (("source" = ANY (ARRAY['recurring'::"text", 'invoice_qr'::"text", 'invoice_csv'::"text", 'screenshot_ai'::"text"]))),
    CONSTRAINT "inbox_items_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'confirmed'::"text", 'dismissed'::"text"])))
);


ALTER TABLE "public"."inbox_items" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."add_inbox_ai_items"("p_ledger" "uuid", "p_items" "jsonb") RETURNS SETOF "public"."inbox_items"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception '資料格式不正確' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) = 0 then
    return;
  end if;
  if jsonb_array_length(p_items) > 200 then
    raise exception '一次最多放進 200 筆' using errcode = '22023';
  end if;
  if not public.is_ledger_owner(p_ledger) then
    raise exception '找不到這本帳本' using errcode = '42501';
  end if;

  -- 有發票號碼的：同一批重複只取第一筆，已經在待確認匣（含已確認、已略過）的由 unique 略過。
  -- 沒有號碼的：照使用者勾選的全部寫入（可能重複已經在勾選頁提醒過）。
  -- 一筆不合格（日期、金額、號碼格式、店名或品項過長…）整批都不寫入。
  return query
  with incoming as (
    select distinct on (coalesce(nullif(trim(x ->> 'invoice_no'), ''), t.ord::text))
           nullif(trim(x ->> 'invoice_no'), '') as invoice_no,
           (x ->> 'entry_date')::date as entry_date,
           (x ->> 'amount')::numeric as amount,
           nullif(trim(x ->> 'merchant_name'), '') as merchant_name,
           nullif(trim(x ->> 'seller_ban'), '') as seller_ban,
           coalesce(x -> 'items', '[]'::jsonb) as items,
           t.ord
      from jsonb_array_elements(p_items) with ordinality as t(x, ord)
     order by coalesce(nullif(trim(x ->> 'invoice_no'), ''), t.ord::text), t.ord
  ),
  inserted as (
    insert into public.inbox_items
      (ledger_id, source, kind, entry_date, amount, merchant_name, seller_ban, invoice_no, items, category_id, from_account_id)
    select p_ledger, 'screenshot_ai', 'expense', i.entry_date, i.amount, i.merchant_name, i.seller_ban, i.invoice_no, i.items,
           s.category_id, s.account_id
      from incoming i
      left join lateral public.suggest_category(p_ledger, coalesce(i.merchant_name, ''), coalesce(i.seller_ban, '')) s on true
     order by i.ord
    on conflict (ledger_id, invoice_no) do nothing
    returning *
  )
  select * from inserted;
end;
$$;


ALTER FUNCTION "public"."add_inbox_ai_items"("p_ledger" "uuid", "p_items" "jsonb") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."add_inbox_ai_items"("p_ledger" "uuid", "p_items" "jsonb") IS '截圖 AI 讀取的結果放進待確認匣：發票號碼可空；有號碼的去重；依規則或店家記憶預選類別與帳戶';



CREATE OR REPLACE FUNCTION "public"."add_inbox_invoices"("p_ledger" "uuid", "p_source" "text", "p_invoices" "jsonb") RETURNS SETOF "public"."inbox_items"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if p_source is null or p_source not in ('invoice_qr', 'invoice_csv') then
    raise exception '來源不正確' using errcode = '22023';
  end if;
  if p_invoices is null or jsonb_typeof(p_invoices) <> 'array' then
    raise exception '發票資料格式不正確' using errcode = '22023';
  end if;
  if jsonb_array_length(p_invoices) > 2000 then
    raise exception '一次最多放進 2000 張發票，請把檔案分開匯入' using errcode = '22023';
  end if;
  if not public.is_ledger_owner(p_ledger) then
    raise exception '找不到這本帳本' using errcode = '42501';
  end if;
  if exists (select 1 from jsonb_array_elements(p_invoices) x where nullif(x ->> 'invoice_no', '') is null) then
    raise exception '每張發票都要有發票號碼' using errcode = '22023';
  end if;

  -- 同一個檔案裡重複的發票只取第一張；已經在待確認匣（含已確認、已略過）的由 unique 略過。
  -- 一張不合格（日期、金額、號碼格式、品項過多…）整批都不寫入。
  return query
  with incoming as (
    select distinct on (x ->> 'invoice_no')
           x ->> 'invoice_no' as invoice_no,
           (x ->> 'entry_date')::date as entry_date,
           (x ->> 'amount')::numeric as amount,
           nullif(trim(x ->> 'merchant_name'), '') as merchant_name,
           nullif(trim(x ->> 'seller_ban'), '') as seller_ban,
           coalesce(x -> 'items', '[]'::jsonb) as items,
           t.ord
      from jsonb_array_elements(p_invoices) with ordinality as t(x, ord)
     order by x ->> 'invoice_no', t.ord
  ),
  inserted as (
    insert into public.inbox_items
      (ledger_id, source, kind, entry_date, amount, merchant_name, seller_ban, invoice_no, items, category_id, from_account_id)
    select p_ledger, p_source, 'expense', i.entry_date, i.amount, i.merchant_name, i.seller_ban, i.invoice_no, i.items,
           s.category_id, s.account_id
      from incoming i
      left join lateral public.suggest_category(p_ledger, coalesce(i.merchant_name, ''), coalesce(i.seller_ban, '')) s on true
     order by i.ord
    on conflict (ledger_id, invoice_no) do nothing
    returning *
  )
  select * from inserted;
end;
$$;


ALTER FUNCTION "public"."add_inbox_invoices"("p_ledger" "uuid", "p_source" "text", "p_invoices" "jsonb") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."add_inbox_invoices"("p_ledger" "uuid", "p_source" "text", "p_invoices" "jsonb") IS '發票放進待確認匣：去重、依規則或店家記憶預選類別與帳戶；回傳新放進去的項目，已存在的略過';



CREATE OR REPLACE FUNCTION "public"."assert_entry_balanced"("p_entry_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_debit  numeric;
  v_credit numeric;
  v_count  integer;
begin
  -- 交易已被刪除（cascade）時不需檢查
  if not exists (select 1 from public.entries where id = p_entry_id) then
    return;
  end if;

  select coalesce(sum(debit), 0), coalesce(sum(credit), 0), count(*)
    into v_debit, v_credit, v_count
    from public.entry_lines
   where entry_id = p_entry_id;

  if v_count < 2 then
    raise exception '分錄至少需要兩行（entry %）', p_entry_id using errcode = '23514';
  end if;
  if v_debit <> v_credit then
    raise exception '借貸不平衡：借方 % ≠ 貸方 %（entry %）', v_debit, v_credit, p_entry_id using errcode = '23514';
  end if;
end;
$$;


ALTER FUNCTION "public"."assert_entry_balanced"("p_entry_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."category_spending_stats"("p_ledger" "uuid", "p_as_of" "date") RETURNS TABLE("account_id" "uuid", "parent_id" "uuid", "name" "text", "icon" "text", "color" "text", "is_archived" boolean, "sort_order" integer, "monthly_budget" numeric, "month_budget" numeric, "month_to_date" numeric, "month_count" integer, "prev3_avg" numeric, "prev3_months" integer, "recent_avg_entry" numeric, "recent_count" integer)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  with bounds as (
    select date_trunc('month', p_as_of)::date as month_start,
           (date_trunc('month', p_as_of) - interval '3 months')::date as prev_start,
           (p_as_of - interval '90 days')::date as recent_start
  ),
  ex as (
    select e.category_id, e.entry_date, e.amount
      from public.entries e
     where e.ledger_id = p_ledger
       and e.kind = 'expense'
       and e.category_id is not null
       and e.entry_date >= (select least(prev_start, recent_start) from bounds)
       and e.entry_date <= p_as_of
  )
  select a.id,
         a.parent_id,
         a.name,
         a.icon,
         a.color,
         a.is_archived,
         a.sort_order,
         a.monthly_budget,
         mb.amount,
         coalesce(sum(ex.amount) filter (where ex.entry_date >= bo.month_start), 0)::numeric(14, 2),
         (count(ex.amount) filter (where ex.entry_date >= bo.month_start))::integer,
         (coalesce(sum(ex.amount) filter (where ex.entry_date >= bo.prev_start and ex.entry_date < bo.month_start), 0) / 3)::numeric(14, 2),
         (count(distinct date_trunc('month', ex.entry_date)) filter (where ex.entry_date >= bo.prev_start and ex.entry_date < bo.month_start))::integer,
         coalesce(avg(ex.amount) filter (where ex.entry_date >= bo.recent_start and ex.entry_date < p_as_of), 0)::numeric(14, 2),
         (count(ex.amount) filter (where ex.entry_date >= bo.recent_start and ex.entry_date < p_as_of))::integer
    from public.accounts a
    cross join bounds bo
    left join ex on ex.category_id = a.id
    left join public.budgets mb on mb.ledger_id = p_ledger and mb.category_id = a.id and mb.month = bo.month_start
   where a.ledger_id = p_ledger
     and a.type = 'expense'
   group by a.id, bo.month_start, bo.prev_start, bo.recent_start, mb.amount
$$;


ALTER FUNCTION "public"."category_spending_stats"("p_ledger" "uuid", "p_as_of" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."check_account_parent"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_parent public.accounts%rowtype;
begin
  if new.parent_id is null then
    return new;
  end if;
  if new.parent_id = new.id then
    raise exception '類別不能以自己為父類別' using errcode = '23514';
  end if;
  if new.type not in ('revenue', 'expense') then
    raise exception '只有收入或費用類別可以設定父類別' using errcode = '23514';
  end if;

  select * into v_parent from public.accounts where id = new.parent_id;
  if not found or v_parent.ledger_id <> new.ledger_id then
    raise exception '父類別不屬於此帳本' using errcode = '23514';
  end if;
  if v_parent.type <> new.type then
    raise exception '父類別必須與子類別同為收入或同為費用' using errcode = '23514';
  end if;
  if v_parent.parent_id is not null then
    raise exception '類別最多兩層' using errcode = '23514';
  end if;
  if exists (select 1 from public.accounts where parent_id = new.id) then
    raise exception '已有子類別的類別不能再設定父類別' using errcode = '23514';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."check_account_parent"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."check_entry_refs"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_from_ledger uuid;
  v_to_ledger   uuid;
  v_cat_ledger  uuid;
  v_cat_type    public.account_type;
begin
  if new.from_account_id is not null then
    select ledger_id into v_from_ledger from public.accounts where id = new.from_account_id;
    if v_from_ledger is distinct from new.ledger_id then
      raise exception '來源帳戶不屬於此帳本' using errcode = '23514';
    end if;
  end if;

  if new.to_account_id is not null then
    select ledger_id into v_to_ledger from public.accounts where id = new.to_account_id;
    if v_to_ledger is distinct from new.ledger_id then
      raise exception '去向帳戶不屬於此帳本' using errcode = '23514';
    end if;
  end if;

  if new.category_id is not null then
    select ledger_id, type into v_cat_ledger, v_cat_type from public.accounts where id = new.category_id;
    if v_cat_ledger is distinct from new.ledger_id then
      raise exception '類別不屬於此帳本' using errcode = '23514';
    end if;
    if v_cat_type not in ('revenue', 'expense') then
      raise exception '類別必須是收入或費用科目' using errcode = '23514';
    end if;
  end if;

  case new.kind
    when 'expense' then
      if new.from_account_id is null or new.category_id is null then
        raise exception '支出需要來源帳戶與費用類別' using errcode = '23514';
      end if;
    when 'income' then
      if new.to_account_id is null or new.category_id is null then
        raise exception '收入需要去向帳戶與收入類別' using errcode = '23514';
      end if;
    when 'transfer' then
      if new.from_account_id is null or new.to_account_id is null then
        raise exception '轉帳需要來源與去向帳戶' using errcode = '23514';
      end if;
      if new.from_account_id = new.to_account_id then
        raise exception '轉帳的來源與去向帳戶不能相同' using errcode = '23514';
      end if;
    when 'opening' then
      if new.to_account_id is null then
        raise exception '期初餘額需要指定帳戶' using errcode = '23514';
      end if;
    else
      null;  -- adjustment：手動分錄，不限制欄位
  end case;

  return new;
end;
$$;


ALTER FUNCTION "public"."check_entry_refs"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."check_line_refs"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_acc_ledger   uuid;
  v_entry_ledger uuid;
begin
  select ledger_id into v_acc_ledger from public.accounts where id = new.account_id;
  if v_acc_ledger is distinct from new.ledger_id then
    raise exception '分錄科目不屬於此帳本' using errcode = '23514';
  end if;
  select ledger_id into v_entry_ledger from public.entries where id = new.entry_id;
  if v_entry_ledger is distinct from new.ledger_id then
    raise exception '分錄行與交易不屬於同一帳本' using errcode = '23514';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."check_line_refs"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."complete_onboarding"("p_name" "text", "p_start_date" "date", "p_accounts" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_ledger uuid;
  r record;
begin
  select id into v_ledger
    from public.ledgers
   where owner_id = (select auth.uid())
   order by created_at limit 1;
  if v_ledger is null then
    raise exception '找不到帳本' using errcode = 'P0002';
  end if;

  update public.ledgers
     set name       = coalesce(nullif(trim(p_name), ''), name),
         start_date = coalesce(p_start_date, start_date)
   where id = v_ledger;

  for r in
    select (x ->> 'id')::uuid                          as id,
           x ->> 'name'                                as name,
           coalesce((x ->> 'keep')::boolean, true)     as keep,
           coalesce((x ->> 'opening_amount')::numeric, 0) as opening
      from jsonb_array_elements(coalesce(p_accounts, '[]'::jsonb)) x
  loop
    if not r.keep then
      delete from public.accounts
       where id = r.id and ledger_id = v_ledger and type in ('asset', 'liability') and not is_system;
    else
      if nullif(trim(r.name), '') is not null then
        update public.accounts set name = trim(r.name) where id = r.id and ledger_id = v_ledger;
      end if;
      if r.opening > 0 then
        perform public.set_opening_balance(r.id, r.opening);
      end if;
    end if;
  end loop;

  update public.profiles set onboarded_at = now() where id = (select auth.uid());
end;
$$;


ALTER FUNCTION "public"."complete_onboarding"("p_name" "text", "p_start_date" "date", "p_accounts" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."confirm_inbox_item"("p_item" "uuid", "p_entry" "jsonb") RETURNS "uuid"[]
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_item public.inbox_items%rowtype;
  v_date date;
  v_from uuid := nullif(p_entry ->> 'from_account_id', '')::uuid;
  v_to uuid := nullif(p_entry ->> 'to_account_id', '')::uuid;
  v_splits jsonb := p_entry -> 'splits';
  v_split jsonb;
  v_amount numeric;
  v_cat uuid;
  v_first_cat uuid;
  v_total numeric := 0;
  v_lines jsonb;
  v_id uuid;
  v_ids uuid[] := '{}';
begin
  select * into v_item from public.inbox_items where id = p_item for update;
  if not found then
    raise exception '找不到待確認項目' using errcode = 'P0002';
  end if;
  if v_item.status <> 'pending' then
    raise exception '這筆已經處理過了' using errcode = '22023';
  end if;
  v_date := coalesce(nullif(p_entry ->> 'entry_date', '')::date, v_item.entry_date);

  if jsonb_typeof(v_splits) is distinct from 'array' or jsonb_array_length(v_splits) = 0 then
    raise exception '至少要有一筆' using errcode = '22023';
  end if;
  if jsonb_array_length(v_splits) > 50 then
    raise exception '最多拆成 50 筆' using errcode = '22023';
  end if;
  if v_item.kind = 'transfer' and jsonb_array_length(v_splits) <> 1 then
    raise exception '轉帳不能拆成多筆' using errcode = '22023';
  end if;
  if v_item.kind in ('expense', 'transfer') and v_from is null then
    raise exception '請選擇付款帳戶' using errcode = '22023';
  end if;
  if v_item.kind in ('income', 'transfer') and v_to is null then
    raise exception '請選擇存入帳戶' using errcode = '22023';
  end if;

  for v_split in select * from jsonb_array_elements(v_splits) loop
    v_amount := nullif(v_split ->> 'amount', '')::numeric;
    if v_amount is null or v_amount <= 0 then
      raise exception '每一筆的金額都要大於 0' using errcode = '22023';
    end if;
    if v_amount <> round(v_amount, 2) then
      raise exception '金額最多到小數點後兩位' using errcode = '22023';
    end if;
    if v_item.kind <> 'transfer' and nullif(v_split ->> 'category_id', '') is null then
      raise exception '每一筆都要選類別' using errcode = '22023';
    end if;
    v_total := v_total + v_amount;
  end loop;
  if v_item.source <> 'recurring' and v_total <> v_item.amount then
    raise exception '拆開的金額合計 % 要等於發票金額 %', v_total, v_item.amount using errcode = '22023';
  end if;

  for v_split in select * from jsonb_array_elements(v_splits) loop
    v_amount := (v_split ->> 'amount')::numeric;
    v_cat := nullif(v_split ->> 'category_id', '')::uuid;
    v_first_cat := coalesce(v_first_cat, v_cat);
    v_lines := case v_item.kind
      when 'expense' then jsonb_build_array(
        jsonb_build_object('account_id', v_cat, 'debit', v_amount, 'credit', 0),
        jsonb_build_object('account_id', v_from, 'debit', 0, 'credit', v_amount))
      when 'income' then jsonb_build_array(
        jsonb_build_object('account_id', v_to, 'debit', v_amount, 'credit', 0),
        jsonb_build_object('account_id', v_cat, 'debit', 0, 'credit', v_amount))
      else jsonb_build_array(
        jsonb_build_object('account_id', v_to, 'debit', v_amount, 'credit', 0),
        jsonb_build_object('account_id', v_from, 'debit', 0, 'credit', v_amount))
    end;
    v_id := public.save_entry(
      jsonb_build_object(
        'ledger_id', v_item.ledger_id,
        'kind', v_item.kind,
        'entry_date', v_date,
        'amount', v_amount,
        'from_account_id', case when v_item.kind in ('expense', 'transfer') then v_from end,
        'to_account_id', case when v_item.kind in ('income', 'transfer') then v_to end,
        'category_id', case when v_item.kind <> 'transfer' then v_cat end,
        'memo', coalesce(nullif(trim(v_split ->> 'memo'), ''), v_item.memo)),
      v_lines);
    if v_item.invoice_no is not null then
      update public.entries set invoice_no = v_item.invoice_no where id = v_id;
    end if;
    v_ids := v_ids || v_id;
  end loop;

  perform set_config('app.confirming_inbox', 'on', true);
  update public.inbox_items
     set status = 'confirmed', entry_ids = v_ids, resolved_at = now(), entry_date = v_date, amount = v_total,
         from_account_id = v_from, to_account_id = v_to, category_id = v_first_cat
   where id = p_item;
  perform set_config('app.confirming_inbox', '', true);

  if public.merchant_key(v_item.merchant_name, v_item.seller_ban) is not null then
    insert into public.merchants as m (ledger_id, merchant_key, name, seller_ban, last_category_id, last_account_id, updated_at)
    values (v_item.ledger_id, public.merchant_key(v_item.merchant_name, v_item.seller_ban), v_item.merchant_name, v_item.seller_ban,
            v_first_cat, coalesce(v_from, v_to), now())
    on conflict (ledger_id, merchant_key) do update
      set name = coalesce(excluded.name, m.name),
          seller_ban = coalesce(excluded.seller_ban, m.seller_ban),
          last_category_id = excluded.last_category_id,
          last_account_id = excluded.last_account_id,
          updated_at = now();
  end if;

  return v_ids;
end;
$$;


ALTER FUNCTION "public"."confirm_inbox_item"("p_item" "uuid", "p_entry" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."create_ledger_with_defaults"("p_name" "text" DEFAULT '我的帳本'::"text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  if (select auth.uid()) is null then
    raise exception '需要登入' using errcode = '42501';
  end if;
  return public.seed_ledger((select auth.uid()), p_name);
end;
$$;


ALTER FUNCTION "public"."create_ledger_with_defaults"("p_name" "text") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."create_ledger_with_defaults"("p_name" "text") IS '保留給未來的多帳本功能；目前不開放呼叫（里程碑 6 收回權限）';



CREATE OR REPLACE FUNCTION "public"."daily_summary"("p_ledger" "uuid", "p_from" "date", "p_to" "date") RETURNS TABLE("day" "date", "income" numeric, "expense" numeric, "entry_count" integer)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select e.entry_date,
         coalesce(sum(case when e.kind = 'income' then e.amount end), 0)::numeric(14, 2),
         coalesce(sum(case when e.kind = 'expense' then e.amount end), 0)::numeric(14, 2),
         (count(*) filter (where e.kind <> 'opening'))::integer
    from public.entries e
   where e.ledger_id = p_ledger
     and e.entry_date between p_from and p_to
   group by e.entry_date
   order by e.entry_date
$$;


ALTER FUNCTION "public"."daily_summary"("p_ledger" "uuid", "p_from" "date", "p_to" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."default_sort_order"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if new.sort_order = 0 then
    select coalesce(max(sort_order), 0) + 10
      into new.sort_order
      from public.accounts
     where ledger_id = new.ledger_id
       and type = new.type
       and parent_id is not distinct from new.parent_id;
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."default_sort_order"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."enforce_ai_reads_cap"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  new.created_at := now();
  if (select count(*) from public.ai_reads
       where user_id = new.user_id and created_at >= now() - interval '1 day') >= 2000 then
    raise exception '今天的讀取紀錄太多了' using errcode = '54000';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."enforce_ai_reads_cap"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."enforce_ledger_row_cap"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $_$
declare
  v_max integer := tg_argv[0]::integer;
  v_ledger uuid;
begin
  execute format(
    'select t.ledger_id from public.%I t
      where t.ledger_id in (select distinct i.ledger_id from inserted i)
      group by t.ledger_id
     having count(*) > $1
      limit 1', tg_table_name)
    into v_ledger
    using v_max;
  if v_ledger is not null then
    raise exception '超過上限：每本帳本最多 % 筆%', v_max, tg_argv[1] using errcode = '54000';
  end if;
  return null;
end;
$_$;


ALTER FUNCTION "public"."enforce_ledger_row_cap"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."expire_receipts"("p_ledger" "uuid") RETURNS integer
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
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


ALTER FUNCTION "public"."expire_receipts"("p_ledger" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."find_possible_duplicates"("p_ledger" "uuid", "p_items" "jsonb") RETURNS TABLE("idx" integer, "reason" "text")
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception '資料格式不正確' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 200 then
    raise exception '一次最多檢查 200 筆' using errcode = '22023';
  end if;
  if not public.is_ledger_owner(p_ledger) then
    raise exception '找不到這本帳本' using errcode = '42501';
  end if;

  -- idx 從 0 起算，對應 p_items 的位置。
  -- in_inbox：發票號碼已經在待確認匣（任何狀態）或已記過的交易裡。
  -- possible：沒有號碼相符，但同一天、同金額的待處理／已確認項目或支出交易已經存在。
  return query
  with incoming as (
    select (t.ord - 1)::integer as idx,
           nullif(trim(x ->> 'invoice_no'), '') as invoice_no,
           (x ->> 'entry_date')::date as entry_date,
           (x ->> 'amount')::numeric as amount
      from jsonb_array_elements(p_items) with ordinality as t(x, ord)
  )
  select i.idx,
         case
           when i.invoice_no is not null and (
                  exists (select 1 from public.inbox_items b where b.ledger_id = p_ledger and b.invoice_no = i.invoice_no)
               or exists (select 1 from public.entries e where e.ledger_id = p_ledger and e.invoice_no = i.invoice_no))
             then 'in_inbox'
           else 'possible'
         end
    from incoming i
   where (i.invoice_no is not null and (
            exists (select 1 from public.inbox_items b where b.ledger_id = p_ledger and b.invoice_no = i.invoice_no)
         or exists (select 1 from public.entries e where e.ledger_id = p_ledger and e.invoice_no = i.invoice_no)))
      or exists (select 1 from public.inbox_items b
                  where b.ledger_id = p_ledger and b.status in ('pending', 'confirmed') and b.kind = 'expense'
                    and b.entry_date = i.entry_date and b.amount = i.amount)
      or exists (select 1 from public.entries e
                  where e.ledger_id = p_ledger and e.kind = 'expense'
                    and e.entry_date = i.entry_date and e.amount = i.amount)
   order by i.idx;
end;
$$;


ALTER FUNCTION "public"."find_possible_duplicates"("p_ledger" "uuid", "p_items" "jsonb") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."find_possible_duplicates"("p_ledger" "uuid", "p_items" "jsonb") IS '截圖 AI 讀取的勾選頁用：哪些項目已在待確認匣（發票號碼相同）或可能重複（同一天同金額）';



CREATE OR REPLACE FUNCTION "public"."generate_recurring_items"("p_ledger" "uuid", "p_until" "date") RETURNS integer
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  r public.recurring_rules%rowtype;
  v_due date;
  v_guard integer;
  v_count integer := 0;
begin
  if not public.is_ledger_owner(p_ledger) then
    raise exception '找不到這本帳本' using errcode = '42501';
  end if;

  for r in
    select * from public.recurring_rules
     where ledger_id = p_ledger and is_active and next_date <= p_until
     for update
  loop
    v_due := r.next_date;
    v_guard := 0;
    while v_due <= p_until and v_guard < 120 loop
      insert into public.inbox_items
        (ledger_id, source, kind, entry_date, amount, from_account_id, to_account_id, category_id, memo, recurring_rule_id, due_date)
      values
        (p_ledger, 'recurring', r.kind, v_due, r.amount, r.from_account_id, r.to_account_id, r.category_id,
         coalesce(nullif(trim(r.memo), ''), r.name), r.id, v_due)
      on conflict (recurring_rule_id, due_date) do nothing;
      if found then
        v_count := v_count + 1;
      end if;
      v_due := public.recurrence_on_or_after(r.frequency, r.day_of_month, r.weekday, r.month_of_year, v_due + 1);
      v_guard := v_guard + 1;
    end loop;
    update public.recurring_rules set next_date = v_due where id = r.id;
  end loop;

  return v_count;
end;
$$;


ALTER FUNCTION "public"."generate_recurring_items"("p_ledger" "uuid", "p_until" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."goal_progress"("p_ledger" "uuid", "p_as_of" "date") RETURNS TABLE("goal_id" "uuid", "saved" numeric, "saved_90d" numeric)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  with g as (
    select id, account_id from public.goals where ledger_id = p_ledger
  ),
  acct as (
    select l.account_id,
           coalesce(sum(l.debit - l.credit), 0) as bal_now,
           coalesce(sum(l.debit - l.credit) filter (where e.entry_date <= p_as_of - 90), 0) as bal_then
      from public.entry_lines l
      join public.entries e on e.id = l.entry_id
     where l.ledger_id = p_ledger
       and e.entry_date <= p_as_of
       and l.account_id in (select account_id from g where account_id is not null)
     group by l.account_id
  ),
  dep as (
    select d.goal_id,
           sum(d.amount) as total,
           coalesce(sum(d.amount) filter (where d.deposit_date > p_as_of - 90), 0) as recent
      from public.goal_deposits d
     where d.ledger_id = p_ledger
       and d.deposit_date <= p_as_of
     group by d.goal_id
  )
  select g.id,
         (case when g.account_id is null then coalesce(dep.total, 0) else coalesce(acct.bal_now, 0) end)::numeric(14, 2),
         (case when g.account_id is null then coalesce(dep.recent, 0) else coalesce(acct.bal_now, 0) - coalesce(acct.bal_then, 0) end)::numeric(14, 2)
    from g
    left join acct on acct.account_id = g.account_id
    left join dep on dep.goal_id = g.id
$$;


ALTER FUNCTION "public"."goal_progress"("p_ledger" "uuid", "p_as_of" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."guard_inbox_item"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if current_user <> 'authenticated' or current_setting('app.confirming_inbox', true) = 'on' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'pending' or cardinality(new.entry_ids) > 0 or new.resolved_at is not null then
      raise exception '新的待確認項目必須是未處理狀態' using errcode = '42501';
    end if;
  else
    if old.status <> 'pending' then
      raise exception '這筆已經處理過了，不能再修改' using errcode = '42501';
    end if;
    if new.status = 'confirmed' or new.entry_ids is distinct from old.entry_ids then
      raise exception '確認入帳請從待確認匣操作' using errcode = '42501';
    end if;
    if (new.ledger_id, new.source, new.invoice_no, new.recurring_rule_id, new.due_date)
       is distinct from (old.ledger_id, old.source, old.invoice_no, old.recurring_rule_id, old.due_date) then
      raise exception '待確認項目的來源不能修改' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."guard_inbox_item"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."guard_system_account"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if current_user <> 'authenticated' or current_setting('app.restoring_ledger', true) = 'on' then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' and new.is_system then
    raise exception '系統科目由系統建立，不能自己新增' using errcode = '42501';
  elsif tg_op = 'UPDATE' and (
          new.is_system is distinct from old.is_system
          or (old.is_system and (new.type, new.subtype, new.parent_id, new.ledger_id)
                                is distinct from (old.type, old.subtype, old.parent_id, old.ledger_id))) then
    raise exception '系統科目不能修改型別或層級' using errcode = '42501';
  elsif tg_op = 'DELETE' and old.is_system then
    raise exception '系統科目不能刪除' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;


ALTER FUNCTION "public"."guard_system_account"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."handle_new_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    left(
      coalesce(
        nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
        nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
        nullif(trim(new.raw_user_meta_data ->> 'name'), ''),
        split_part(new.email, '@', 1)
      ),
      40
    )
  )
  on conflict (id) do nothing;

  if not exists (select 1 from public.ledgers where owner_id = new.id) then
    perform public.seed_ledger(new.id, '我的帳本');
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."handle_new_user"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."is_ledger_owner"("p_ledger_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select exists (
    select 1 from public.ledgers l
     where l.id = p_ledger_id
       and l.owner_id = (select auth.uid())
  );
$$;


ALTER FUNCTION "public"."is_ledger_owner"("p_ledger_id" "uuid") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."keepalive"() RETURNS integer
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$ select 1 $$;


ALTER FUNCTION "public"."keepalive"() OWNER TO "postgres";


COMMENT ON FUNCTION "public"."keepalive"() IS '保持喚醒排程用：只回傳 1，不碰資料表；唯一開放給 anon 的函式';



CREATE OR REPLACE FUNCTION "public"."merchant_key"("p_name" "text", "p_seller_ban" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  select coalesce(nullif(trim(p_seller_ban), ''), nullif(lower(trim(p_name)), ''));
$$;


ALTER FUNCTION "public"."merchant_key"("p_name" "text", "p_seller_ban" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."month_day"("p_year" integer, "p_month" integer, "p_day" integer) RETURNS "date"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  select make_date(p_year, p_month,
    least(p_day, extract(day from (make_date(p_year, p_month, 1) + interval '1 month - 1 day'))::integer));
$$;


ALTER FUNCTION "public"."month_day"("p_year" integer, "p_month" integer, "p_day" integer) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."monthly_summary"("p_ledger" "uuid", "p_from" "date", "p_to" "date") RETURNS TABLE("month" "text", "income" numeric, "expense" numeric)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select to_char(date_trunc('month', e.entry_date), 'YYYY-MM') as month,
         coalesce(sum(case when a.type = 'revenue' then l.credit - l.debit else 0 end), 0)::numeric(14, 2) as income,
         coalesce(sum(case when a.type = 'expense' then l.debit - l.credit else 0 end), 0)::numeric(14, 2) as expense
    from public.entry_lines l
    join public.entries e on e.id = l.entry_id
    join public.accounts a on a.id = l.account_id
   where l.ledger_id = p_ledger
     and a.type in ('revenue', 'expense')
     and e.entry_date between p_from and p_to
   group by 1
   order by 1
$$;


ALTER FUNCTION "public"."monthly_summary"("p_ledger" "uuid", "p_from" "date", "p_to" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."move_account"("p_account_id" "uuid", "p_direction" "text") RETURNS "void"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_acc public.accounts%rowtype;
  v_sib public.accounts%rowtype;
begin
  if p_direction not in ('up', 'down') then
    raise exception '方向必須是 up 或 down' using errcode = '22023';
  end if;

  select * into v_acc from public.accounts where id = p_account_id;
  if not found then
    raise exception '找不到科目' using errcode = 'P0002';
  end if;

  -- 先把同層重新編號（10, 20, 30…），避免重複的 sort_order
  with ranked as (
    select id, (row_number() over (order by sort_order, created_at) * 10)::integer as so
      from public.accounts
     where ledger_id = v_acc.ledger_id
       and type = v_acc.type
       and parent_id is not distinct from v_acc.parent_id
  )
  update public.accounts a
     set sort_order = ranked.so
    from ranked
   where a.id = ranked.id and a.sort_order <> ranked.so;

  select * into v_acc from public.accounts where id = p_account_id;

  if p_direction = 'up' then
    select * into v_sib
      from public.accounts
     where ledger_id = v_acc.ledger_id
       and type = v_acc.type
       and parent_id is not distinct from v_acc.parent_id
       and not is_archived
       and sort_order < v_acc.sort_order
     order by sort_order desc limit 1;
  else
    select * into v_sib
      from public.accounts
     where ledger_id = v_acc.ledger_id
       and type = v_acc.type
       and parent_id is not distinct from v_acc.parent_id
       and not is_archived
       and sort_order > v_acc.sort_order
     order by sort_order asc limit 1;
  end if;

  if not found then
    return;  -- 已在最前／最後
  end if;

  update public.accounts set sort_order = v_sib.sort_order where id = v_acc.id;
  update public.accounts set sort_order = v_acc.sort_order where id = v_sib.id;
end;
$$;


ALTER FUNCTION "public"."move_account"("p_account_id" "uuid", "p_direction" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."net_worth_at"("p_ledger" "uuid", "p_dates" "date"[]) RETURNS TABLE("as_of" "date", "net_worth" numeric)
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
#variable_conflict use_column
begin
  if p_dates is null or cardinality(p_dates) = 0 or array_position(p_dates, null) is not null then
    raise exception '日期不正確' using errcode = '22023';
  end if;
  if cardinality(p_dates) > 31 then
    raise exception '一次最多查 31 個日期' using errcode = '22023';
  end if;

  return query
  select d.as_of, coalesce(sum(b.delta), 0)::numeric(14, 2)
    from (select distinct x as as_of from unnest(p_dates) x) d
    left join (
      select e.entry_date, l.debit - l.credit as delta
        from public.entry_lines l
        join public.entries e on e.id = l.entry_id
        join public.accounts a on a.id = l.account_id
       where l.ledger_id = p_ledger
         and a.type in ('asset', 'liability')
    ) b on b.entry_date <= d.as_of
   group by d.as_of
   order by d.as_of;
end;
$$;


ALTER FUNCTION "public"."net_worth_at"("p_ledger" "uuid", "p_dates" "date"[]) OWNER TO "postgres";


COMMENT ON FUNCTION "public"."net_worth_at"("p_ledger" "uuid", "p_dates" "date"[]) IS '指定日期（最多 31 個）當天結束時的淨資產；與資產負債表的資產減負債相同';



CREATE OR REPLACE FUNCTION "public"."net_worth_by_month"("p_ledger" "uuid", "p_from" "date", "p_to" "date") RETURNS TABLE("month" "text", "net_worth" numeric)
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
#variable_conflict use_column
begin
  if p_from is null or p_to is null or p_from > p_to then
    raise exception '日期區間不正確' using errcode = '22023';
  end if;
  if p_to - p_from > 3660 then
    raise exception '淨值走勢最多查 10 年' using errcode = '22023';
  end if;

  return query
  with months as (
    select generate_series(date_trunc('month', p_from)::date, date_trunc('month', p_to)::date, interval '1 month')::date as month_start
  ),
  ends as (
    select m.month_start, (m.month_start + interval '1 month' - interval '1 day')::date as month_end from months m
  ),
  balances as (
    select e.entry_date,
           case when a.type in ('asset', 'liability') then l.debit - l.credit else 0 end as delta
      from public.entry_lines l
      join public.entries e on e.id = l.entry_id
      join public.accounts a on a.id = l.account_id
     where l.ledger_id = p_ledger
       and a.type in ('asset', 'liability')
  )
  select to_char(ends.month_start, 'YYYY-MM'),
         coalesce(sum(b.delta), 0)::numeric(14, 2)
    from ends
    left join balances b on b.entry_date <= ends.month_end
   group by ends.month_start
   order by ends.month_start;
end;
$$;


ALTER FUNCTION "public"."net_worth_by_month"("p_ledger" "uuid", "p_from" "date", "p_to" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."receipt_object_ok"("p_name" "text", "p_need_entry" boolean) RETURNS boolean
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $_$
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
$_$;


ALTER FUNCTION "public"."receipt_object_ok"("p_name" "text", "p_need_entry" boolean) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."recurrence_on_or_after"("p_frequency" "text", "p_day" integer, "p_weekday" integer, "p_month" integer, "p_from" "date") RETURNS "date"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
declare
  v date;
  v_next date;
begin
  if p_frequency = 'weekly' then
    return p_from + ((p_weekday - extract(dow from p_from)::integer + 7) % 7);
  elsif p_frequency = 'monthly' then
    v := public.month_day(extract(year from p_from)::integer, extract(month from p_from)::integer, p_day);
    if v >= p_from then
      return v;
    end if;
    v_next := (date_trunc('month', p_from) + interval '1 month')::date;
    return public.month_day(extract(year from v_next)::integer, extract(month from v_next)::integer, p_day);
  elsif p_frequency = 'yearly' then
    v := public.month_day(extract(year from p_from)::integer, p_month, p_day);
    if v >= p_from then
      return v;
    end if;
    return public.month_day(extract(year from p_from)::integer + 1, p_month, p_day);
  end if;
  raise exception '不支援的週期：%', p_frequency using errcode = '22023';
end;
$$;


ALTER FUNCTION "public"."recurrence_on_or_after"("p_frequency" "text", "p_day" integer, "p_weekday" integer, "p_month" integer, "p_from" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."report_balance_sheet"("p_ledger" "uuid", "p_as_of" "date") RETURNS TABLE("account_id" "uuid", "name" "text", "type" "public"."account_type", "subtype" "text", "icon" "text", "color" "text", "is_system" boolean, "is_archived" boolean, "sort_order" integer, "balance" numeric)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  with bal as (
    select l.account_id, sum(l.debit) as d, sum(l.credit) as c
      from public.entry_lines l
      join public.entries e on e.id = l.entry_id
     where l.ledger_id = p_ledger
       and e.entry_date <= p_as_of
     group by l.account_id
  )
  select a.id,
         a.name,
         a.type,
         a.subtype,
         a.icon,
         a.color,
         a.is_system,
         a.is_archived,
         a.sort_order,
         coalesce(case when a.type = 'asset' then bal.d - bal.c else bal.c - bal.d end, 0)::numeric(14, 2)
    from public.accounts a
    left join bal on bal.account_id = a.id
   where a.ledger_id = p_ledger
     and a.type in ('asset', 'liability', 'equity')
  union all
  select null::uuid,
         '累積損益'::text,
         'equity'::public.account_type,
         'retained_earnings'::text,
         null::text,
         null::text,
         true,
         false,
         9999,
         coalesce(sum(case when a.type = 'revenue' then l.credit - l.debit else l.credit - l.debit end), 0)::numeric(14, 2)
    from public.accounts a
    join public.entry_lines l on l.account_id = a.id
    join public.entries e on e.id = l.entry_id
   where a.ledger_id = p_ledger
     and a.type in ('revenue', 'expense')
     and e.entry_date <= p_as_of
$$;


ALTER FUNCTION "public"."report_balance_sheet"("p_ledger" "uuid", "p_as_of" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."report_cash_flow"("p_ledger" "uuid", "p_from" "date", "p_to" "date") RETURNS TABLE("section" "text", "activity" "text", "account_id" "uuid", "name" "text", "icon" "text", "color" "text", "inflow" numeric, "outflow" numeric)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  with cash as (
    select id from public.accounts
     where ledger_id = p_ledger and type = 'asset' and subtype in ('cash', 'bank', 'ewallet')
  ),
  period_entries as (
    select e.id from public.entries e
     where e.ledger_id = p_ledger and e.entry_date between p_from and p_to
  ),
  cash_delta as (
    select l.entry_id, sum(l.debit - l.credit) as delta
      from public.entry_lines l
      join period_entries e on e.id = l.entry_id
     where l.account_id in (select id from cash)
     group by l.entry_id
  ),
  counterpart as (
    select l.entry_id, l.account_id, (l.debit - l.credit) as net
      from public.entry_lines l
      join period_entries e on e.id = l.entry_id
     where l.account_id not in (select id from cash)
  ),
  alloc as (
    select c.entry_id,
           c.account_id,
           cd.delta * (abs(c.net) / nullif(sum(abs(c.net)) over (partition by c.entry_id), 0)) as cash_change
      from counterpart c
      join cash_delta cd on cd.entry_id = c.entry_id
     where cd.delta <> 0
  )
  select 'flow'::text,
         case when a.type in ('revenue', 'expense') then 'operating'
              when a.type = 'asset' then 'investing'
              else 'financing' end,
         a.id,
         a.name,
         a.icon,
         a.color,
         coalesce(sum(case when alloc.cash_change > 0 then alloc.cash_change else 0 end), 0)::numeric(14, 2),
         coalesce(sum(case when alloc.cash_change < 0 then -alloc.cash_change else 0 end), 0)::numeric(14, 2)
    from alloc
    join public.accounts a on a.id = alloc.account_id
   group by a.id
  union all
  select 'opening'::text, null::text, null::uuid, '期初現金'::text, null::text, null::text,
         coalesce((select sum(l.debit - l.credit)
                     from public.entry_lines l
                     join public.entries e on e.id = l.entry_id
                    where l.account_id in (select id from cash) and e.entry_date < p_from), 0)::numeric(14, 2),
         0::numeric
  union all
  select 'closing'::text, null::text, null::uuid, '期末現金'::text, null::text, null::text,
         coalesce((select sum(l.debit - l.credit)
                     from public.entry_lines l
                     join public.entries e on e.id = l.entry_id
                    where l.account_id in (select id from cash) and e.entry_date <= p_to), 0)::numeric(14, 2),
         0::numeric
$$;


ALTER FUNCTION "public"."report_cash_flow"("p_ledger" "uuid", "p_from" "date", "p_to" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."report_income_statement"("p_ledger" "uuid", "p_from" "date", "p_to" "date") RETURNS TABLE("account_id" "uuid", "parent_id" "uuid", "name" "text", "type" "public"."account_type", "icon" "text", "color" "text", "sort_order" integer, "amount" numeric)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select a.id,
         a.parent_id,
         a.name,
         a.type,
         a.icon,
         a.color,
         a.sort_order,
         coalesce(sum(case when a.type = 'revenue' then l.credit - l.debit else l.debit - l.credit end), 0)::numeric(14, 2)
    from public.accounts a
    join public.entry_lines l on l.account_id = a.id
    join public.entries e on e.id = l.entry_id
   where a.ledger_id = p_ledger
     and a.type in ('revenue', 'expense')
     and e.entry_date between p_from and p_to
   group by a.id
$$;


ALTER FUNCTION "public"."report_income_statement"("p_ledger" "uuid", "p_from" "date", "p_to" "date") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."restore_ledger"("p_ledger" "uuid", "p_data" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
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


ALTER FUNCTION "public"."restore_ledger"("p_ledger" "uuid", "p_data" "jsonb") OWNER TO "postgres";


COMMENT ON FUNCTION "public"."restore_ledger"("p_ledger" "uuid", "p_data" "jsonb") IS '從 JSON 備份還原整本帳本（覆蓋目前內容、id 重新產生）；里程碑 6';



CREATE OR REPLACE FUNCTION "public"."save_entry"("p_entry" "jsonb", "p_lines" "jsonb") RETURNS "uuid"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_id     uuid;
  v_ledger uuid := (p_entry ->> 'ledger_id')::uuid;
begin
  if v_ledger is null then
    raise exception 'ledger_id 必填' using errcode = '22023';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) < 2 then
    raise exception '分錄至少需要兩行' using errcode = '22023';
  end if;

  if nullif(p_entry ->> 'id', '') is not null then
    v_id := (p_entry ->> 'id')::uuid;
    update public.entries set
      kind            = (p_entry ->> 'kind')::public.entry_kind,
      entry_date      = (p_entry ->> 'entry_date')::date,
      amount          = (p_entry ->> 'amount')::numeric,
      from_account_id = nullif(p_entry ->> 'from_account_id', '')::uuid,
      to_account_id   = nullif(p_entry ->> 'to_account_id', '')::uuid,
      category_id     = nullif(p_entry ->> 'category_id', '')::uuid,
      memo            = p_entry ->> 'memo'
    where id = v_id and ledger_id = v_ledger;
    if not found then
      raise exception '找不到交易 %', v_id using errcode = 'P0002';
    end if;
    delete from public.entry_lines where entry_id = v_id;
  else
    insert into public.entries
      (ledger_id, kind, entry_date, amount, from_account_id, to_account_id, category_id, memo)
    values
      (v_ledger,
       (p_entry ->> 'kind')::public.entry_kind,
       (p_entry ->> 'entry_date')::date,
       (p_entry ->> 'amount')::numeric,
       nullif(p_entry ->> 'from_account_id', '')::uuid,
       nullif(p_entry ->> 'to_account_id', '')::uuid,
       nullif(p_entry ->> 'category_id', '')::uuid,
       p_entry ->> 'memo')
    returning id into v_id;
  end if;

  insert into public.entry_lines (entry_id, ledger_id, account_id, debit, credit)
  select v_id,
         v_ledger,
         (l ->> 'account_id')::uuid,
         coalesce((l ->> 'debit')::numeric, 0),
         coalesce((l ->> 'credit')::numeric, 0)
    from jsonb_array_elements(p_lines) as l;

  -- 立即檢查平衡；constraint trigger 於 commit 時會再檢查一次
  perform public.assert_entry_balanced(v_id);

  return v_id;
end;
$$;


ALTER FUNCTION "public"."save_entry"("p_entry" "jsonb", "p_lines" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."seed_ledger"("p_owner" "uuid", "p_name" "text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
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


ALTER FUNCTION "public"."seed_ledger"("p_owner" "uuid", "p_name" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_entry_created_by"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if tg_op = 'UPDATE' then
    new.created_by := old.created_by;
  elsif (select auth.uid()) is not null then
    new.created_by := (select auth.uid());
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."set_entry_created_by"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_opening_balance"("p_account_id" "uuid", "p_amount" numeric) RETURNS "uuid"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  v_acc    public.accounts%rowtype;
  v_ledger public.ledgers%rowtype;
  v_equity uuid;
  v_entry  uuid;
  v_amount numeric := coalesce(p_amount, 0);
  v_lines  jsonb;
begin
  select * into v_acc from public.accounts where id = p_account_id;
  if not found then
    raise exception '找不到帳戶' using errcode = 'P0002';
  end if;
  if v_acc.type not in ('asset', 'liability') then
    raise exception '只有資產或負債帳戶能設定期初餘額' using errcode = '23514';
  end if;
  if v_amount < 0 then
    raise exception '期初餘額不能是負數；負債請建立在負債帳戶' using errcode = '23514';
  end if;

  select * into v_ledger from public.ledgers where id = v_acc.ledger_id;
  select id into v_equity
    from public.accounts
   where ledger_id = v_acc.ledger_id and type = 'equity' and is_system
   order by sort_order limit 1;
  if v_equity is null then
    raise exception '帳本缺少「期初餘額」系統科目' using errcode = 'P0002';
  end if;

  select id into v_entry
    from public.entries
   where ledger_id = v_acc.ledger_id and kind = 'opening' and to_account_id = p_account_id
   order by created_at limit 1;

  if v_amount = 0 then
    if v_entry is not null then
      delete from public.entries where id = v_entry;
    end if;
    return null;
  end if;

  -- 資產：借 帳戶 / 貸 期初餘額；負債：借 期初餘額 / 貸 帳戶
  v_lines := case when v_acc.type = 'asset' then
    jsonb_build_array(
      jsonb_build_object('account_id', p_account_id, 'debit', v_amount, 'credit', 0),
      jsonb_build_object('account_id', v_equity,     'debit', 0,        'credit', v_amount))
  else
    jsonb_build_array(
      jsonb_build_object('account_id', v_equity,     'debit', v_amount, 'credit', 0),
      jsonb_build_object('account_id', p_account_id, 'debit', 0,        'credit', v_amount))
  end;

  return public.save_entry(
    jsonb_build_object(
      'id', v_entry,
      'ledger_id', v_acc.ledger_id,
      'kind', 'opening',
      'entry_date', v_ledger.start_date,
      'amount', v_amount,
      'to_account_id', p_account_id,
      'memo', '期初餘額'),
    v_lines);
end;
$$;


ALTER FUNCTION "public"."set_opening_balance"("p_account_id" "uuid", "p_amount" numeric) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  new.updated_at = now();
  return new;
end;
$$;


ALTER FUNCTION "public"."set_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."suggest_category"("p_ledger" "uuid", "p_merchant" "text", "p_seller_ban" "text") RETURNS TABLE("category_id" "uuid", "account_id" "uuid", "source" "text")
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  select s.category_id, s.account_id, s.source
    from (
      (select r.category_id, r.account_id, 'rule'::text as source, 1 as priority, r.sort_order, r.created_at
         from public.category_rules r
        where r.ledger_id = p_ledger
          and nullif(trim(p_merchant), '') is not null
          and position(lower(trim(r.pattern)) in lower(p_merchant)) > 0)
      union all
      (select m.last_category_id, m.last_account_id, 'history'::text, 2, 0, m.updated_at
         from public.merchants m
        where m.ledger_id = p_ledger
          and m.merchant_key = public.merchant_key(p_merchant, p_seller_ban)
          and m.last_category_id is not null)
    ) s
   order by s.priority, s.sort_order, s.created_at
   limit 1;
$$;


ALTER FUNCTION "public"."suggest_category"("p_ledger" "uuid", "p_merchant" "text", "p_seller_ban" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."sync_opening_dates"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if new.start_date is distinct from old.start_date then
    update public.entries
       set entry_date = new.start_date
     where ledger_id = new.id and kind = 'opening';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."sync_opening_dates"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."trash_entry_receipt"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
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


ALTER FUNCTION "public"."trash_entry_receipt"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."trg_entry_balanced"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  perform public.assert_entry_balanced(new.id);
  return null;
end;
$$;


ALTER FUNCTION "public"."trg_entry_balanced"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."trg_lines_balanced"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  perform public.assert_entry_balanced(coalesce(new.entry_id, old.entry_id));
  return null;
end;
$$;


ALTER FUNCTION "public"."trg_lines_balanced"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_budget_category"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if not exists (
    select 1 from public.accounts a
     where a.id = new.category_id and a.ledger_id = new.ledger_id and a.type = 'expense'
  ) then
    raise exception '預算只能設定在這本帳本的費用類別' using errcode = '23514';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."validate_budget_category"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_category_rule"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if not public.account_in_ledger(new.category_id, new.ledger_id, array['revenue', 'expense']::public.account_type[])
     or not public.account_in_ledger(new.account_id, new.ledger_id, array['asset', 'liability']::public.account_type[]) then
    raise exception '規則的類別或帳戶不屬於這本帳本' using errcode = '23514';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."validate_category_rule"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_entry_tax"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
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


ALTER FUNCTION "public"."validate_entry_tax"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_goal_account"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if new.account_id is not null and not exists (
    select 1 from public.accounts a
     where a.id = new.account_id and a.ledger_id = new.ledger_id and a.type = 'asset'
  ) then
    raise exception '目標只能綁定這本帳本的資產帳戶' using errcode = '23514';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."validate_goal_account"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_goal_deposit"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if exists (select 1 from public.goals g where g.id = new.goal_id and g.account_id is not null) then
    raise exception '這個目標綁定了帳戶，進度看帳戶餘額，不能手動存入' using errcode = '23514';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."validate_goal_deposit"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_inbox_item"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if not public.account_in_ledger(new.from_account_id, new.ledger_id, array['asset', 'liability']::public.account_type[])
     or not public.account_in_ledger(new.to_account_id, new.ledger_id, array['asset', 'liability']::public.account_type[])
     or not public.account_in_ledger(new.category_id, new.ledger_id, array['revenue', 'expense']::public.account_type[]) then
    raise exception '待確認項目的帳戶或類別不屬於這本帳本' using errcode = '23514';
  end if;
  if new.recurring_rule_id is not null
     and not exists (select 1 from public.recurring_rules r where r.id = new.recurring_rule_id and r.ledger_id = new.ledger_id) then
    raise exception '固定支出不屬於這本帳本' using errcode = '23514';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."validate_inbox_item"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_merchant"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if not public.account_in_ledger(new.last_category_id, new.ledger_id, array['revenue', 'expense']::public.account_type[])
     or not public.account_in_ledger(new.last_account_id, new.ledger_id, array['asset', 'liability']::public.account_type[]) then
    raise exception '店家記憶的類別或帳戶不屬於這本帳本' using errcode = '23514';
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."validate_merchant"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."validate_recurring_rule"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  if new.kind = 'expense' and (new.from_account_id is null or new.category_id is null) then
    raise exception '固定支出需要付款帳戶與類別' using errcode = '23514';
  elsif new.kind = 'income' and (new.to_account_id is null or new.category_id is null) then
    raise exception '固定收入需要存入帳戶與類別' using errcode = '23514';
  elsif new.kind = 'transfer' and (new.from_account_id is null or new.to_account_id is null or new.from_account_id = new.to_account_id) then
    raise exception '固定轉帳需要兩個不同的帳戶' using errcode = '23514';
  end if;
  if new.kind = 'expense' then new.to_account_id := null; end if;
  if new.kind = 'income' then new.from_account_id := null; end if;
  if new.kind = 'transfer' then new.category_id := null; end if;

  if not public.account_in_ledger(new.from_account_id, new.ledger_id, array['asset', 'liability']::public.account_type[])
     or not public.account_in_ledger(new.to_account_id, new.ledger_id, array['asset', 'liability']::public.account_type[])
     or not public.account_in_ledger(new.category_id, new.ledger_id,
          case when new.kind = 'income' then array['revenue']::public.account_type[] else array['expense']::public.account_type[] end) then
    raise exception '固定支出的帳戶或類別不屬於這本帳本' using errcode = '23514';
  end if;

  -- 新增或改了週期時，下次日期對齊到週期上
  if tg_op = 'INSERT'
     or new.frequency is distinct from old.frequency or new.day_of_month is distinct from old.day_of_month
     or new.weekday is distinct from old.weekday or new.month_of_year is distinct from old.month_of_year
     or new.next_date is distinct from old.next_date then
    new.next_date := public.recurrence_on_or_after(new.frequency, new.day_of_month, new.weekday, new.month_of_year, new.next_date);
  end if;
  return new;
end;
$$;


ALTER FUNCTION "public"."validate_recurring_rule"() OWNER TO "postgres";


CREATE OR REPLACE VIEW "public"."account_balances" AS
SELECT
    NULL::"uuid" AS "account_id",
    NULL::"uuid" AS "ledger_id",
    NULL::"public"."account_type" AS "type",
    NULL::numeric(14,2) AS "balance",
    NULL::integer AS "line_count";


ALTER VIEW "public"."account_balances" OWNER TO "postgres";


COMMENT ON VIEW "public"."account_balances" IS '每個科目的目前餘額與分錄行數；line_count > 0 的科目只能封存不能刪除';



CREATE TABLE IF NOT EXISTS "public"."accounts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "ledger_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "type" "public"."account_type" NOT NULL,
    "subtype" "text",
    "icon" "text",
    "color" "text",
    "is_system" boolean DEFAULT false NOT NULL,
    "is_archived" boolean DEFAULT false NOT NULL,
    "sort_order" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "parent_id" "uuid",
    "monthly_budget" numeric(14,2),
    "tax_kind" "text",
    CONSTRAINT "accounts_color_length" CHECK ((("color" IS NULL) OR ("char_length"("color") <= 30))),
    CONSTRAINT "accounts_icon_length" CHECK ((("icon" IS NULL) OR ("char_length"("icon") <= 40))),
    CONSTRAINT "accounts_monthly_budget_check" CHECK ((("monthly_budget" IS NULL) OR ("monthly_budget" >= (0)::numeric))),
    CONSTRAINT "accounts_name_length" CHECK ((("char_length"(TRIM(BOTH FROM "name")) >= 1) AND ("char_length"(TRIM(BOTH FROM "name")) <= 50))),
    CONSTRAINT "accounts_subtype_length" CHECK ((("subtype" IS NULL) OR ("char_length"("subtype") <= 30))),
    CONSTRAINT "accounts_system_is_equity" CHECK (((NOT "is_system") OR ("type" = 'equity'::"public"."account_type"))),
    CONSTRAINT "accounts_tax_kind_check" CHECK ((("tax_kind" IS NULL) OR (("type" = 'expense'::"public"."account_type") AND ("tax_kind" = ANY (ARRAY['medical'::"text", 'insurance'::"text", 'nhi'::"text", 'donation'::"text", 'mortgage_interest'::"text", 'disaster'::"text"])))))
);


ALTER TABLE "public"."accounts" OWNER TO "postgres";


COMMENT ON TABLE "public"."accounts" IS '會計科目：asset/liability = 帳戶；revenue/expense = 類別；equity = 權益';



COMMENT ON COLUMN "public"."accounts"."parent_id" IS '父類別；只有收入／費用類別可用，最多兩層';



COMMENT ON COLUMN "public"."accounts"."monthly_budget" IS '費用類別的每月基準線（花過頭警示的尺）；null = 未設定';



COMMENT ON COLUMN "public"."accounts"."tax_kind" IS '報稅項目（只有支出類別能設）：medical 醫藥及生育費、insurance 人身保險費、nhi 健保費、donation 捐贈、mortgage_interest 購屋借款利息、disaster 災害損失';



CREATE TABLE IF NOT EXISTS "public"."ai_reads" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "images" integer NOT NULL,
    "input_tokens" integer DEFAULT 0 NOT NULL,
    "output_tokens" integer DEFAULT 0 NOT NULL,
    "model" "text" NOT NULL,
    "ok" boolean NOT NULL,
    CONSTRAINT "ai_reads_images_check" CHECK ((("images" >= 1) AND ("images" <= 5))),
    CONSTRAINT "ai_reads_input_tokens_check" CHECK ((("input_tokens" >= 0) AND ("input_tokens" <= 10000000))),
    CONSTRAINT "ai_reads_model_check" CHECK ((("char_length"("model") >= 1) AND ("char_length"("model") <= 100))),
    CONSTRAINT "ai_reads_output_tokens_check" CHECK ((("output_tokens" >= 0) AND ("output_tokens" <= 10000000)))
);


ALTER TABLE "public"."ai_reads" OWNER TO "postgres";


COMMENT ON TABLE "public"."ai_reads" IS '截圖 AI 讀取的用量紀錄（每次一筆）；不存截圖或讀出的文字';



CREATE TABLE IF NOT EXISTS "public"."budgets" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "ledger_id" "uuid" NOT NULL,
    "category_id" "uuid" NOT NULL,
    "month" "date" NOT NULL,
    "amount" numeric(14,2) NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "budgets_amount_check" CHECK (("amount" >= (0)::numeric)),
    CONSTRAINT "budgets_month_check" CHECK ((EXTRACT("day" FROM "month") = (1)::numeric))
);


ALTER TABLE "public"."budgets" OWNER TO "postgres";


COMMENT ON TABLE "public"."budgets" IS '每月類別預算';



CREATE TABLE IF NOT EXISTS "public"."category_rules" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "ledger_id" "uuid" NOT NULL,
    "pattern" "text" NOT NULL,
    "category_id" "uuid" NOT NULL,
    "account_id" "uuid",
    "sort_order" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "category_rules_pattern_check" CHECK ((("char_length"(TRIM(BOTH FROM "pattern")) >= 1) AND ("char_length"(TRIM(BOTH FROM "pattern")) <= 30)))
);


ALTER TABLE "public"."category_rules" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."entries" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "ledger_id" "uuid" NOT NULL,
    "kind" "public"."entry_kind" NOT NULL,
    "entry_date" "date" NOT NULL,
    "amount" numeric(14,2) NOT NULL,
    "from_account_id" "uuid",
    "to_account_id" "uuid",
    "category_id" "uuid",
    "memo" "text",
    "created_by" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "invoice_no" "text",
    CONSTRAINT "entries_amount_check" CHECK (("amount" > (0)::numeric)),
    CONSTRAINT "entries_invoice_no_format" CHECK ((("invoice_no" IS NULL) OR ("invoice_no" ~ '^[A-Z]{2}[0-9]{8}$'::"text"))),
    CONSTRAINT "entries_memo_length" CHECK ((("memo" IS NULL) OR ("char_length"("memo") <= 200)))
);


ALTER TABLE "public"."entries" OWNER TO "postgres";


COMMENT ON TABLE "public"."entries" IS '交易；每筆交易對應一組借貸平衡的 entry_lines';



CREATE TABLE IF NOT EXISTS "public"."entry_lines" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "entry_id" "uuid" NOT NULL,
    "ledger_id" "uuid" NOT NULL,
    "account_id" "uuid" NOT NULL,
    "debit" numeric(14,2) DEFAULT 0 NOT NULL,
    "credit" numeric(14,2) DEFAULT 0 NOT NULL,
    CONSTRAINT "entry_lines_check" CHECK ((("debit" = (0)::numeric) OR ("credit" = (0)::numeric))),
    CONSTRAINT "entry_lines_check1" CHECK ((("debit" > (0)::numeric) OR ("credit" > (0)::numeric))),
    CONSTRAINT "entry_lines_credit_check" CHECK (("credit" >= (0)::numeric)),
    CONSTRAINT "entry_lines_debit_check" CHECK (("debit" >= (0)::numeric))
);


ALTER TABLE "public"."entry_lines" OWNER TO "postgres";


COMMENT ON TABLE "public"."entry_lines" IS '分錄明細；同一 entry 的 Σdebit 必須等於 Σcredit';



CREATE TABLE IF NOT EXISTS "public"."entry_tax" (
    "entry_id" "uuid" NOT NULL,
    "ledger_id" "uuid" NOT NULL,
    "kind" "text",
    "person_id" "uuid",
    "receipt_path" "text",
    "receipt_added_at" timestamp with time zone,
    CONSTRAINT "entry_tax_kind_check" CHECK (("kind" = ANY (ARRAY['none'::"text", 'medical'::"text", 'insurance'::"text", 'nhi'::"text", 'donation'::"text", 'mortgage_interest'::"text", 'disaster'::"text"]))),
    CONSTRAINT "entry_tax_not_empty" CHECK ((("kind" IS NOT NULL) OR ("person_id" IS NOT NULL) OR ("receipt_path" IS NOT NULL))),
    CONSTRAINT "entry_tax_receipt_path_check" CHECK ((("receipt_path" IS NULL) OR ("receipt_path" ~ (((('^'::"text" || ("ledger_id")::"text") || '/'::"text") || ("entry_id")::"text") || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$'::"text"))))
);


ALTER TABLE "public"."entry_tax" OWNER TO "postgres";


COMMENT ON TABLE "public"."entry_tax" IS '每筆交易的報稅設定（里程碑 11）：kind 為空代表跟類別、none 代表不算；person_id 為空代表本人';



COMMENT ON COLUMN "public"."entry_tax"."receipt_path" IS '收據照片在 Storage bucket receipts 的路徑：<ledger_id>/<entry_id>/<隨機 uuid>.jpg；空的代表沒有照片';



COMMENT ON COLUMN "public"."entry_tax"."receipt_added_at" IS '照片放上去的時間（觸發器設定，不能自己填）';



CREATE TABLE IF NOT EXISTS "public"."goal_deposits" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "ledger_id" "uuid" NOT NULL,
    "goal_id" "uuid" NOT NULL,
    "amount" numeric(14,2) NOT NULL,
    "deposit_date" "date" DEFAULT CURRENT_DATE NOT NULL,
    "note" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "goal_deposits_amount_check" CHECK (("amount" > (0)::numeric)),
    CONSTRAINT "goal_deposits_note_length" CHECK ((("note" IS NULL) OR ("char_length"("note") <= 200)))
);


ALTER TABLE "public"."goal_deposits" OWNER TO "postgres";


COMMENT ON TABLE "public"."goal_deposits" IS '手動儲蓄目標的存入紀錄；綁帳戶的目標不能手動存入';



CREATE TABLE IF NOT EXISTS "public"."goals" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "ledger_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "target_amount" numeric(14,2) NOT NULL,
    "target_date" "date",
    "account_id" "uuid",
    "note" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "is_archived" boolean DEFAULT false NOT NULL,
    "achieved_at" "date",
    "sort_order" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "goals_name_length" CHECK ((("char_length"(TRIM(BOTH FROM "name")) >= 1) AND ("char_length"(TRIM(BOTH FROM "name")) <= 50))),
    CONSTRAINT "goals_note_length" CHECK ((("note" IS NULL) OR ("char_length"("note") <= 200))),
    CONSTRAINT "goals_target_amount_check" CHECK (("target_amount" > (0)::numeric))
);


ALTER TABLE "public"."goals" OWNER TO "postgres";


COMMENT ON TABLE "public"."goals" IS '儲蓄目標';



COMMENT ON COLUMN "public"."goals"."is_archived" IS '封存後不在今天這一頁與封面出現';



COMMENT ON COLUMN "public"."goals"."achieved_at" IS '第一次達到目標金額的日期；之後餘額變動也不清掉';



CREATE TABLE IF NOT EXISTS "public"."ledgers" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "owner_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "name" "text" NOT NULL,
    "currency" character(3) DEFAULT 'TWD'::"bpchar" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "start_date" "date" DEFAULT CURRENT_DATE NOT NULL,
    "cover_color" "text",
    "cover_material" "text",
    "monthly_spending_limit" numeric(14,2),
    CONSTRAINT "ledgers_cover_color_length" CHECK ((("cover_color" IS NULL) OR ("char_length"("cover_color") <= 30))),
    CONSTRAINT "ledgers_cover_material_length" CHECK ((("cover_material" IS NULL) OR ("char_length"("cover_material") <= 20))),
    CONSTRAINT "ledgers_monthly_spending_limit_check" CHECK ((("monthly_spending_limit" IS NULL) OR ("monthly_spending_limit" >= (0)::numeric))),
    CONSTRAINT "ledgers_name_length" CHECK ((("char_length"(TRIM(BOTH FROM "name")) >= 1) AND ("char_length"(TRIM(BOTH FROM "name")) <= 50)))
);


ALTER TABLE "public"."ledgers" OWNER TO "postgres";


COMMENT ON TABLE "public"."ledgers" IS '帳本；一個使用者可擁有多個帳本（例如個人、家庭）';



COMMENT ON COLUMN "public"."ledgers"."start_date" IS '帳本起始日；所有期初餘額交易都記在這一天';



COMMENT ON COLUMN "public"."ledgers"."cover_color" IS '封面顏色（主題色 id 或自訂 hex；null = 跟隨主題色）';



COMMENT ON COLUMN "public"."ledgers"."cover_material" IS '封面材質：linen / leather / kraft；null = linen';



COMMENT ON COLUMN "public"."ledgers"."monthly_spending_limit" IS '每月總支出上限（跨類別）；null = 未設定';



CREATE TABLE IF NOT EXISTS "public"."merchants" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "ledger_id" "uuid" NOT NULL,
    "merchant_key" "text" NOT NULL,
    "name" "text",
    "seller_ban" "text",
    "last_category_id" "uuid",
    "last_account_id" "uuid",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "merchants_key_length" CHECK ((("char_length"("merchant_key") >= 1) AND ("char_length"("merchant_key") <= 200))),
    CONSTRAINT "merchants_name_length" CHECK ((("name" IS NULL) OR ("char_length"("name") <= 200))),
    CONSTRAINT "merchants_seller_ban_format" CHECK ((("seller_ban" IS NULL) OR ("seller_ban" ~ '^[0-9]{8}$'::"text")))
);


ALTER TABLE "public"."merchants" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."profiles" (
    "id" "uuid" NOT NULL,
    "display_name" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "onboarded_at" timestamp with time zone,
    "slogan" "text",
    "animations_enabled" boolean DEFAULT true NOT NULL,
    "carrier_barcode" "text",
    "year_review_order" "text"[],
    CONSTRAINT "profiles_carrier_barcode_format" CHECK ((("carrier_barcode" IS NULL) OR ("carrier_barcode" ~ '^/[0-9A-Z.+-]{7}$'::"text"))),
    CONSTRAINT "profiles_display_name_length" CHECK ((("display_name" IS NULL) OR ("char_length"("display_name") <= 60))),
    CONSTRAINT "profiles_slogan_length" CHECK ((("slogan" IS NULL) OR ("char_length"("slogan") <= 60))),
    CONSTRAINT "profiles_year_review_order_valid" CHECK ((("year_review_order" IS NULL) OR (("cardinality"("year_review_order") = 5) AND ("array_ndims"("year_review_order") = 1) AND ("year_review_order" @> ARRAY['total'::"text", 'top'::"text", 'categories'::"text", 'saved'::"text", 'album'::"text"]))))
);


ALTER TABLE "public"."profiles" OWNER TO "postgres";


COMMENT ON TABLE "public"."profiles" IS '使用者基本資料，id 對應 auth.users.id';



COMMENT ON COLUMN "public"."profiles"."onboarded_at" IS '完成引導頁的時間；為空代表尚未完成引導';



COMMENT ON COLUMN "public"."profiles"."slogan" IS '使用者自訂的小標語，顯示在儀表板歡迎語下方';



COMMENT ON COLUMN "public"."profiles"."animations_enabled" IS '記帳後是否播放回饋動畫（撲滿、印章、紙鈔）';



COMMENT ON COLUMN "public"."profiles"."year_review_order" IS '年度回顧五張卡的順序（total、top、categories、saved、album 的一種排列）；為空代表預設順序';



CREATE TABLE IF NOT EXISTS "public"."receipt_trash" (
    "path" "text" NOT NULL,
    "ledger_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);


ALTER TABLE "public"."receipt_trash" OWNER TO "postgres";


COMMENT ON TABLE "public"."receipt_trash" IS '待刪的收據照片檔（里程碑 11）：觸發器寫入，前端用 Storage API 刪檔後刪掉這一列';



CREATE TABLE IF NOT EXISTS "public"."recurring_rules" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "ledger_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "kind" "public"."entry_kind" DEFAULT 'expense'::"public"."entry_kind" NOT NULL,
    "amount" numeric(14,2) NOT NULL,
    "amount_varies" boolean DEFAULT false NOT NULL,
    "from_account_id" "uuid",
    "to_account_id" "uuid",
    "category_id" "uuid",
    "memo" "text",
    "frequency" "text" NOT NULL,
    "day_of_month" integer,
    "weekday" integer,
    "month_of_year" integer,
    "next_date" "date" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "recurring_rules_amount_check" CHECK (("amount" > (0)::numeric)),
    CONSTRAINT "recurring_rules_day_of_month_check" CHECK ((("day_of_month" >= 1) AND ("day_of_month" <= 31))),
    CONSTRAINT "recurring_rules_frequency_check" CHECK (("frequency" = ANY (ARRAY['monthly'::"text", 'weekly'::"text", 'yearly'::"text"]))),
    CONSTRAINT "recurring_rules_kind_check" CHECK (("kind" = ANY (ARRAY['expense'::"public"."entry_kind", 'income'::"public"."entry_kind", 'transfer'::"public"."entry_kind"]))),
    CONSTRAINT "recurring_rules_memo_check" CHECK ((("memo" IS NULL) OR ("char_length"("memo") <= 100))),
    CONSTRAINT "recurring_rules_month_of_year_check" CHECK ((("month_of_year" >= 1) AND ("month_of_year" <= 12))),
    CONSTRAINT "recurring_rules_name_check" CHECK ((("char_length"(TRIM(BOTH FROM "name")) >= 1) AND ("char_length"(TRIM(BOTH FROM "name")) <= 30))),
    CONSTRAINT "recurring_rules_schedule" CHECK (((("frequency" = 'weekly'::"text") AND ("weekday" IS NOT NULL)) OR (("frequency" = 'monthly'::"text") AND ("day_of_month" IS NOT NULL)) OR (("frequency" = 'yearly'::"text") AND ("day_of_month" IS NOT NULL) AND ("month_of_year" IS NOT NULL)))),
    CONSTRAINT "recurring_rules_weekday_check" CHECK ((("weekday" >= 0) AND ("weekday" <= 6)))
);


ALTER TABLE "public"."recurring_rules" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."tax_people" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "ledger_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "relation" "text" NOT NULL,
    "sort_order" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "tax_people_name_length" CHECK ((("char_length"(TRIM(BOTH FROM "name")) >= 1) AND ("char_length"(TRIM(BOTH FROM "name")) <= 20))),
    CONSTRAINT "tax_people_relation_check" CHECK (("relation" = ANY (ARRAY['spouse'::"text", 'family'::"text"])))
);


ALTER TABLE "public"."tax_people" OWNER TO "postgres";


COMMENT ON TABLE "public"."tax_people" IS '報稅對象（里程碑 11）：配偶與家人；本人不存列';



ALTER TABLE ONLY "public"."accounts"
    ADD CONSTRAINT "accounts_ledger_parent_name_key" UNIQUE NULLS NOT DISTINCT ("ledger_id", "parent_id", "name");



ALTER TABLE ONLY "public"."accounts"
    ADD CONSTRAINT "accounts_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."ai_reads"
    ADD CONSTRAINT "ai_reads_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."budgets"
    ADD CONSTRAINT "budgets_ledger_id_category_id_month_key" UNIQUE ("ledger_id", "category_id", "month");



ALTER TABLE ONLY "public"."budgets"
    ADD CONSTRAINT "budgets_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."category_rules"
    ADD CONSTRAINT "category_rules_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."entries"
    ADD CONSTRAINT "entries_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."entry_lines"
    ADD CONSTRAINT "entry_lines_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."entry_tax"
    ADD CONSTRAINT "entry_tax_pkey" PRIMARY KEY ("entry_id");



ALTER TABLE ONLY "public"."goal_deposits"
    ADD CONSTRAINT "goal_deposits_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."goals"
    ADD CONSTRAINT "goals_id_ledger_key" UNIQUE ("id", "ledger_id");



ALTER TABLE ONLY "public"."goals"
    ADD CONSTRAINT "goals_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."inbox_items"
    ADD CONSTRAINT "inbox_items_ledger_id_invoice_no_key" UNIQUE ("ledger_id", "invoice_no");



ALTER TABLE ONLY "public"."inbox_items"
    ADD CONSTRAINT "inbox_items_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."inbox_items"
    ADD CONSTRAINT "inbox_items_recurring_rule_id_due_date_key" UNIQUE ("recurring_rule_id", "due_date");



ALTER TABLE ONLY "public"."ledgers"
    ADD CONSTRAINT "ledgers_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."merchants"
    ADD CONSTRAINT "merchants_ledger_id_merchant_key_key" UNIQUE ("ledger_id", "merchant_key");



ALTER TABLE ONLY "public"."merchants"
    ADD CONSTRAINT "merchants_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."receipt_trash"
    ADD CONSTRAINT "receipt_trash_pkey" PRIMARY KEY ("path");



ALTER TABLE ONLY "public"."recurring_rules"
    ADD CONSTRAINT "recurring_rules_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."tax_people"
    ADD CONSTRAINT "tax_people_pkey" PRIMARY KEY ("id");



CREATE INDEX "accounts_ledger_idx" ON "public"."accounts" USING "btree" ("ledger_id");



CREATE UNIQUE INDEX "accounts_one_system_per_ledger" ON "public"."accounts" USING "btree" ("ledger_id") WHERE "is_system";



CREATE INDEX "accounts_parent_idx" ON "public"."accounts" USING "btree" ("parent_id");



CREATE INDEX "ai_reads_user_created_idx" ON "public"."ai_reads" USING "btree" ("user_id", "created_at");



CREATE INDEX "category_rules_ledger_idx" ON "public"."category_rules" USING "btree" ("ledger_id", "sort_order");



CREATE INDEX "entries_invoice_no_idx" ON "public"."entries" USING "btree" ("ledger_id", "invoice_no") WHERE ("invoice_no" IS NOT NULL);



CREATE INDEX "entries_ledger_date_idx" ON "public"."entries" USING "btree" ("ledger_id", "entry_date" DESC);



CREATE INDEX "entry_lines_entry_idx" ON "public"."entry_lines" USING "btree" ("entry_id");



CREATE INDEX "entry_lines_ledger_account_idx" ON "public"."entry_lines" USING "btree" ("ledger_id", "account_id");



CREATE INDEX "entry_tax_ledger_idx" ON "public"."entry_tax" USING "btree" ("ledger_id");



CREATE INDEX "entry_tax_person_idx" ON "public"."entry_tax" USING "btree" ("person_id") WHERE ("person_id" IS NOT NULL);



CREATE INDEX "goal_deposits_goal_date_idx" ON "public"."goal_deposits" USING "btree" ("goal_id", "deposit_date");



CREATE INDEX "goal_deposits_ledger_idx" ON "public"."goal_deposits" USING "btree" ("ledger_id");



CREATE INDEX "inbox_items_pending_idx" ON "public"."inbox_items" USING "btree" ("ledger_id", "entry_date") WHERE ("status" = 'pending'::"text");



CREATE INDEX "ledgers_owner_idx" ON "public"."ledgers" USING "btree" ("owner_id");



CREATE INDEX "receipt_trash_ledger_idx" ON "public"."receipt_trash" USING "btree" ("ledger_id");



CREATE INDEX "recurring_rules_due_idx" ON "public"."recurring_rules" USING "btree" ("ledger_id", "next_date") WHERE "is_active";



CREATE INDEX "tax_people_ledger_idx" ON "public"."tax_people" USING "btree" ("ledger_id", "sort_order");



CREATE UNIQUE INDEX "tax_people_one_spouse" ON "public"."tax_people" USING "btree" ("ledger_id") WHERE ("relation" = 'spouse'::"text");



CREATE OR REPLACE VIEW "public"."account_balances" WITH ("security_invoker"='true') AS
 SELECT "a"."id" AS "account_id",
    "a"."ledger_id",
    "a"."type",
    (COALESCE("sum"(
        CASE
            WHEN ("a"."type" = ANY (ARRAY['asset'::"public"."account_type", 'expense'::"public"."account_type"])) THEN ("l"."debit" - "l"."credit")
            ELSE ("l"."credit" - "l"."debit")
        END), (0)::numeric))::numeric(14,2) AS "balance",
    ("count"("l"."id"))::integer AS "line_count"
   FROM ("public"."accounts" "a"
     LEFT JOIN "public"."entry_lines" "l" ON (("l"."account_id" = "a"."id")))
  GROUP BY "a"."id";



CREATE OR REPLACE TRIGGER "accounts_check_parent" BEFORE INSERT OR UPDATE OF "parent_id", "type", "ledger_id" ON "public"."accounts" FOR EACH ROW EXECUTE FUNCTION "public"."check_account_parent"();



CREATE OR REPLACE TRIGGER "accounts_default_sort_order" BEFORE INSERT ON "public"."accounts" FOR EACH ROW EXECUTE FUNCTION "public"."default_sort_order"();



CREATE OR REPLACE TRIGGER "accounts_guard_system" BEFORE INSERT OR DELETE OR UPDATE ON "public"."accounts" FOR EACH ROW EXECUTE FUNCTION "public"."guard_system_account"();



CREATE OR REPLACE TRIGGER "accounts_row_cap" AFTER INSERT ON "public"."accounts" REFERENCING NEW TABLE AS "inserted" FOR EACH STATEMENT EXECUTE FUNCTION "public"."enforce_ledger_row_cap"('300', '科目');



CREATE OR REPLACE TRIGGER "ai_reads_cap" BEFORE INSERT ON "public"."ai_reads" FOR EACH ROW EXECUTE FUNCTION "public"."enforce_ai_reads_cap"();



CREATE OR REPLACE TRIGGER "budgets_row_cap" AFTER INSERT ON "public"."budgets" REFERENCING NEW TABLE AS "inserted" FOR EACH STATEMENT EXECUTE FUNCTION "public"."enforce_ledger_row_cap"('5000', '預算');



CREATE OR REPLACE TRIGGER "budgets_validate_category" BEFORE INSERT OR UPDATE OF "category_id", "ledger_id" ON "public"."budgets" FOR EACH ROW EXECUTE FUNCTION "public"."validate_budget_category"();



CREATE OR REPLACE TRIGGER "category_rules_row_cap" AFTER INSERT ON "public"."category_rules" REFERENCING NEW TABLE AS "inserted" FOR EACH STATEMENT EXECUTE FUNCTION "public"."enforce_ledger_row_cap"('200', '自動分類規則');



CREATE OR REPLACE TRIGGER "category_rules_validate" BEFORE INSERT OR UPDATE ON "public"."category_rules" FOR EACH ROW EXECUTE FUNCTION "public"."validate_category_rule"();



CREATE CONSTRAINT TRIGGER "entries_balanced" AFTER INSERT ON "public"."entries" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "public"."trg_entry_balanced"();



CREATE OR REPLACE TRIGGER "entries_check_refs" BEFORE INSERT OR UPDATE ON "public"."entries" FOR EACH ROW EXECUTE FUNCTION "public"."check_entry_refs"();



CREATE OR REPLACE TRIGGER "entries_row_cap" AFTER INSERT ON "public"."entries" REFERENCING NEW TABLE AS "inserted" FOR EACH STATEMENT EXECUTE FUNCTION "public"."enforce_ledger_row_cap"('100000', '交易');



CREATE OR REPLACE TRIGGER "entries_set_created_by" BEFORE INSERT OR UPDATE ON "public"."entries" FOR EACH ROW EXECUTE FUNCTION "public"."set_entry_created_by"();



CREATE OR REPLACE TRIGGER "entries_set_updated_at" BEFORE UPDATE ON "public"."entries" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();



CREATE CONSTRAINT TRIGGER "entry_lines_balanced" AFTER INSERT OR DELETE OR UPDATE ON "public"."entry_lines" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "public"."trg_lines_balanced"();



CREATE OR REPLACE TRIGGER "entry_lines_check_refs" BEFORE INSERT OR UPDATE ON "public"."entry_lines" FOR EACH ROW EXECUTE FUNCTION "public"."check_line_refs"();



CREATE OR REPLACE TRIGGER "entry_lines_row_cap" AFTER INSERT ON "public"."entry_lines" REFERENCING NEW TABLE AS "inserted" FOR EACH STATEMENT EXECUTE FUNCTION "public"."enforce_ledger_row_cap"('300000', '分錄');



CREATE OR REPLACE TRIGGER "entry_tax_receipt_trash" AFTER DELETE OR UPDATE OF "receipt_path" ON "public"."entry_tax" FOR EACH ROW EXECUTE FUNCTION "public"."trash_entry_receipt"();



CREATE OR REPLACE TRIGGER "entry_tax_row_cap" AFTER INSERT ON "public"."entry_tax" REFERENCING NEW TABLE AS "inserted" FOR EACH STATEMENT EXECUTE FUNCTION "public"."enforce_ledger_row_cap"('100000', '報稅設定');



CREATE OR REPLACE TRIGGER "entry_tax_validate" BEFORE INSERT OR UPDATE ON "public"."entry_tax" FOR EACH ROW EXECUTE FUNCTION "public"."validate_entry_tax"();



CREATE OR REPLACE TRIGGER "goal_deposits_row_cap" AFTER INSERT ON "public"."goal_deposits" REFERENCING NEW TABLE AS "inserted" FOR EACH STATEMENT EXECUTE FUNCTION "public"."enforce_ledger_row_cap"('10000', '存入紀錄');



CREATE OR REPLACE TRIGGER "goal_deposits_validate" BEFORE INSERT OR UPDATE OF "goal_id" ON "public"."goal_deposits" FOR EACH ROW EXECUTE FUNCTION "public"."validate_goal_deposit"();



CREATE OR REPLACE TRIGGER "goals_row_cap" AFTER INSERT ON "public"."goals" REFERENCING NEW TABLE AS "inserted" FOR EACH STATEMENT EXECUTE FUNCTION "public"."enforce_ledger_row_cap"('100', '目標');



CREATE OR REPLACE TRIGGER "goals_validate_account" BEFORE INSERT OR UPDATE OF "account_id", "ledger_id" ON "public"."goals" FOR EACH ROW EXECUTE FUNCTION "public"."validate_goal_account"();



CREATE OR REPLACE TRIGGER "inbox_items_guard" BEFORE INSERT OR UPDATE ON "public"."inbox_items" FOR EACH ROW EXECUTE FUNCTION "public"."guard_inbox_item"();



CREATE OR REPLACE TRIGGER "inbox_items_row_cap" AFTER INSERT ON "public"."inbox_items" REFERENCING NEW TABLE AS "inserted" FOR EACH STATEMENT EXECUTE FUNCTION "public"."enforce_ledger_row_cap"('20000', '待確認項目');



CREATE OR REPLACE TRIGGER "inbox_items_validate" BEFORE INSERT OR UPDATE ON "public"."inbox_items" FOR EACH ROW EXECUTE FUNCTION "public"."validate_inbox_item"();



CREATE OR REPLACE TRIGGER "ledgers_sync_opening_dates" AFTER UPDATE OF "start_date" ON "public"."ledgers" FOR EACH ROW EXECUTE FUNCTION "public"."sync_opening_dates"();



CREATE OR REPLACE TRIGGER "merchants_row_cap" AFTER INSERT ON "public"."merchants" REFERENCING NEW TABLE AS "inserted" FOR EACH STATEMENT EXECUTE FUNCTION "public"."enforce_ledger_row_cap"('5000', '店家記憶');



CREATE OR REPLACE TRIGGER "merchants_validate" BEFORE INSERT OR UPDATE ON "public"."merchants" FOR EACH ROW EXECUTE FUNCTION "public"."validate_merchant"();



CREATE OR REPLACE TRIGGER "recurring_rules_row_cap" AFTER INSERT ON "public"."recurring_rules" REFERENCING NEW TABLE AS "inserted" FOR EACH STATEMENT EXECUTE FUNCTION "public"."enforce_ledger_row_cap"('100', '固定支出');



CREATE OR REPLACE TRIGGER "recurring_rules_validate" BEFORE INSERT OR UPDATE ON "public"."recurring_rules" FOR EACH ROW EXECUTE FUNCTION "public"."validate_recurring_rule"();



CREATE OR REPLACE TRIGGER "tax_people_row_cap" AFTER INSERT ON "public"."tax_people" REFERENCING NEW TABLE AS "inserted" FOR EACH STATEMENT EXECUTE FUNCTION "public"."enforce_ledger_row_cap"('20', '報稅對象');



ALTER TABLE ONLY "public"."accounts"
    ADD CONSTRAINT "accounts_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "public"."ledgers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."accounts"
    ADD CONSTRAINT "accounts_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "public"."accounts"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."ai_reads"
    ADD CONSTRAINT "ai_reads_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."budgets"
    ADD CONSTRAINT "budgets_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."accounts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."budgets"
    ADD CONSTRAINT "budgets_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "public"."ledgers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."category_rules"
    ADD CONSTRAINT "category_rules_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."category_rules"
    ADD CONSTRAINT "category_rules_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."accounts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."category_rules"
    ADD CONSTRAINT "category_rules_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "public"."ledgers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."entries"
    ADD CONSTRAINT "entries_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."accounts"("id");



ALTER TABLE ONLY "public"."entries"
    ADD CONSTRAINT "entries_from_account_id_fkey" FOREIGN KEY ("from_account_id") REFERENCES "public"."accounts"("id");



ALTER TABLE ONLY "public"."entries"
    ADD CONSTRAINT "entries_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "public"."ledgers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."entries"
    ADD CONSTRAINT "entries_to_account_id_fkey" FOREIGN KEY ("to_account_id") REFERENCES "public"."accounts"("id");



ALTER TABLE ONLY "public"."entry_lines"
    ADD CONSTRAINT "entry_lines_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id");



ALTER TABLE ONLY "public"."entry_lines"
    ADD CONSTRAINT "entry_lines_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "public"."entries"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."entry_lines"
    ADD CONSTRAINT "entry_lines_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "public"."ledgers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."entry_tax"
    ADD CONSTRAINT "entry_tax_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "public"."entries"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."entry_tax"
    ADD CONSTRAINT "entry_tax_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "public"."ledgers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."entry_tax"
    ADD CONSTRAINT "entry_tax_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."tax_people"("id") ON DELETE RESTRICT;



ALTER TABLE ONLY "public"."goal_deposits"
    ADD CONSTRAINT "goal_deposits_goal_id_ledger_id_fkey" FOREIGN KEY ("goal_id", "ledger_id") REFERENCES "public"."goals"("id", "ledger_id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."goal_deposits"
    ADD CONSTRAINT "goal_deposits_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "public"."ledgers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."goals"
    ADD CONSTRAINT "goals_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."goals"
    ADD CONSTRAINT "goals_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "public"."ledgers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."inbox_items"
    ADD CONSTRAINT "inbox_items_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."accounts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."inbox_items"
    ADD CONSTRAINT "inbox_items_from_account_id_fkey" FOREIGN KEY ("from_account_id") REFERENCES "public"."accounts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."inbox_items"
    ADD CONSTRAINT "inbox_items_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "public"."ledgers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."inbox_items"
    ADD CONSTRAINT "inbox_items_recurring_rule_id_fkey" FOREIGN KEY ("recurring_rule_id") REFERENCES "public"."recurring_rules"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."inbox_items"
    ADD CONSTRAINT "inbox_items_to_account_id_fkey" FOREIGN KEY ("to_account_id") REFERENCES "public"."accounts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."ledgers"
    ADD CONSTRAINT "ledgers_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."merchants"
    ADD CONSTRAINT "merchants_last_account_id_fkey" FOREIGN KEY ("last_account_id") REFERENCES "public"."accounts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."merchants"
    ADD CONSTRAINT "merchants_last_category_id_fkey" FOREIGN KEY ("last_category_id") REFERENCES "public"."accounts"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."merchants"
    ADD CONSTRAINT "merchants_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "public"."ledgers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."recurring_rules"
    ADD CONSTRAINT "recurring_rules_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "public"."accounts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."recurring_rules"
    ADD CONSTRAINT "recurring_rules_from_account_id_fkey" FOREIGN KEY ("from_account_id") REFERENCES "public"."accounts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."recurring_rules"
    ADD CONSTRAINT "recurring_rules_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "public"."ledgers"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."recurring_rules"
    ADD CONSTRAINT "recurring_rules_to_account_id_fkey" FOREIGN KEY ("to_account_id") REFERENCES "public"."accounts"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."tax_people"
    ADD CONSTRAINT "tax_people_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "public"."ledgers"("id") ON DELETE CASCADE;



ALTER TABLE "public"."accounts" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "accounts: 帳本擁有者" ON "public"."accounts" TO "authenticated" USING ("public"."is_ledger_owner"("ledger_id")) WITH CHECK ("public"."is_ledger_owner"("ledger_id"));



ALTER TABLE "public"."ai_reads" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "ai_reads: 新增自己的" ON "public"."ai_reads" FOR INSERT TO "authenticated" WITH CHECK (("user_id" = ( SELECT "auth"."uid"() AS "uid")));



CREATE POLICY "ai_reads: 讀自己的" ON "public"."ai_reads" FOR SELECT TO "authenticated" USING (("user_id" = ( SELECT "auth"."uid"() AS "uid")));



ALTER TABLE "public"."budgets" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "budgets: 帳本擁有者" ON "public"."budgets" TO "authenticated" USING ("public"."is_ledger_owner"("ledger_id")) WITH CHECK ("public"."is_ledger_owner"("ledger_id"));



ALTER TABLE "public"."category_rules" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "category_rules: 帳本擁有者" ON "public"."category_rules" TO "authenticated" USING ("public"."is_ledger_owner"("ledger_id")) WITH CHECK ("public"."is_ledger_owner"("ledger_id"));



ALTER TABLE "public"."entries" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "entries: 帳本擁有者" ON "public"."entries" TO "authenticated" USING ("public"."is_ledger_owner"("ledger_id")) WITH CHECK ("public"."is_ledger_owner"("ledger_id"));



ALTER TABLE "public"."entry_lines" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "entry_lines: 帳本擁有者" ON "public"."entry_lines" TO "authenticated" USING ("public"."is_ledger_owner"("ledger_id")) WITH CHECK ("public"."is_ledger_owner"("ledger_id"));



ALTER TABLE "public"."entry_tax" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "entry_tax: 帳本擁有者" ON "public"."entry_tax" TO "authenticated" USING ("public"."is_ledger_owner"("ledger_id")) WITH CHECK ("public"."is_ledger_owner"("ledger_id"));



ALTER TABLE "public"."goal_deposits" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "goal_deposits: 帳本擁有者" ON "public"."goal_deposits" TO "authenticated" USING ("public"."is_ledger_owner"("ledger_id")) WITH CHECK ("public"."is_ledger_owner"("ledger_id"));



ALTER TABLE "public"."goals" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "goals: 帳本擁有者" ON "public"."goals" TO "authenticated" USING ("public"."is_ledger_owner"("ledger_id")) WITH CHECK ("public"."is_ledger_owner"("ledger_id"));



ALTER TABLE "public"."inbox_items" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "inbox_items: 帳本擁有者" ON "public"."inbox_items" TO "authenticated" USING ("public"."is_ledger_owner"("ledger_id")) WITH CHECK ("public"."is_ledger_owner"("ledger_id"));



ALTER TABLE "public"."ledgers" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "ledgers: 擁有者修改" ON "public"."ledgers" FOR UPDATE TO "authenticated" USING (("owner_id" = ( SELECT "auth"."uid"() AS "uid"))) WITH CHECK (("owner_id" = ( SELECT "auth"."uid"() AS "uid")));



CREATE POLICY "ledgers: 擁有者讀取" ON "public"."ledgers" FOR SELECT TO "authenticated" USING (("owner_id" = ( SELECT "auth"."uid"() AS "uid")));



ALTER TABLE "public"."merchants" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "merchants: 帳本擁有者" ON "public"."merchants" TO "authenticated" USING ("public"."is_ledger_owner"("ledger_id")) WITH CHECK ("public"."is_ledger_owner"("ledger_id"));



ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "profiles: 本人修改" ON "public"."profiles" FOR UPDATE TO "authenticated" USING (("id" = ( SELECT "auth"."uid"() AS "uid"))) WITH CHECK (("id" = ( SELECT "auth"."uid"() AS "uid")));



CREATE POLICY "profiles: 本人讀取" ON "public"."profiles" FOR SELECT TO "authenticated" USING (("id" = ( SELECT "auth"."uid"() AS "uid")));



ALTER TABLE "public"."receipt_trash" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "receipt_trash: 帳本擁有者刪" ON "public"."receipt_trash" FOR DELETE TO "authenticated" USING ("public"."is_ledger_owner"("ledger_id"));



CREATE POLICY "receipt_trash: 帳本擁有者讀" ON "public"."receipt_trash" FOR SELECT TO "authenticated" USING ("public"."is_ledger_owner"("ledger_id"));



ALTER TABLE "public"."recurring_rules" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "recurring_rules: 帳本擁有者" ON "public"."recurring_rules" TO "authenticated" USING ("public"."is_ledger_owner"("ledger_id")) WITH CHECK ("public"."is_ledger_owner"("ledger_id"));



ALTER TABLE "public"."tax_people" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "tax_people: 帳本擁有者" ON "public"."tax_people" TO "authenticated" USING ("public"."is_ledger_owner"("ledger_id")) WITH CHECK ("public"."is_ledger_owner"("ledger_id"));



GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";



REVOKE ALL ON FUNCTION "public"."account_in_ledger"("p_account" "uuid", "p_ledger" "uuid", "p_types" "public"."account_type"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."account_in_ledger"("p_account" "uuid", "p_ledger" "uuid", "p_types" "public"."account_type"[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."account_in_ledger"("p_account" "uuid", "p_ledger" "uuid", "p_types" "public"."account_type"[]) TO "service_role";



GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."inbox_items" TO "authenticated";
GRANT ALL ON TABLE "public"."inbox_items" TO "service_role";



REVOKE ALL ON FUNCTION "public"."add_inbox_ai_items"("p_ledger" "uuid", "p_items" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."add_inbox_ai_items"("p_ledger" "uuid", "p_items" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."add_inbox_ai_items"("p_ledger" "uuid", "p_items" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."add_inbox_invoices"("p_ledger" "uuid", "p_source" "text", "p_invoices" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."add_inbox_invoices"("p_ledger" "uuid", "p_source" "text", "p_invoices" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."add_inbox_invoices"("p_ledger" "uuid", "p_source" "text", "p_invoices" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."assert_entry_balanced"("p_entry_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."assert_entry_balanced"("p_entry_id" "uuid") TO "service_role";
GRANT ALL ON FUNCTION "public"."assert_entry_balanced"("p_entry_id" "uuid") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."category_spending_stats"("p_ledger" "uuid", "p_as_of" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."category_spending_stats"("p_ledger" "uuid", "p_as_of" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."category_spending_stats"("p_ledger" "uuid", "p_as_of" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."check_account_parent"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."check_account_parent"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."check_entry_refs"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."check_entry_refs"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."check_line_refs"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."check_line_refs"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."complete_onboarding"("p_name" "text", "p_start_date" "date", "p_accounts" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."complete_onboarding"("p_name" "text", "p_start_date" "date", "p_accounts" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."complete_onboarding"("p_name" "text", "p_start_date" "date", "p_accounts" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."confirm_inbox_item"("p_item" "uuid", "p_entry" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."confirm_inbox_item"("p_item" "uuid", "p_entry" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."confirm_inbox_item"("p_item" "uuid", "p_entry" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."create_ledger_with_defaults"("p_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."create_ledger_with_defaults"("p_name" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."daily_summary"("p_ledger" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."daily_summary"("p_ledger" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."daily_summary"("p_ledger" "uuid", "p_from" "date", "p_to" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."default_sort_order"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."default_sort_order"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."enforce_ai_reads_cap"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."enforce_ai_reads_cap"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."enforce_ledger_row_cap"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."enforce_ledger_row_cap"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."expire_receipts"("p_ledger" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."expire_receipts"("p_ledger" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."expire_receipts"("p_ledger" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."find_possible_duplicates"("p_ledger" "uuid", "p_items" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."find_possible_duplicates"("p_ledger" "uuid", "p_items" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."find_possible_duplicates"("p_ledger" "uuid", "p_items" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."generate_recurring_items"("p_ledger" "uuid", "p_until" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."generate_recurring_items"("p_ledger" "uuid", "p_until" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."generate_recurring_items"("p_ledger" "uuid", "p_until" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."goal_progress"("p_ledger" "uuid", "p_as_of" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."goal_progress"("p_ledger" "uuid", "p_as_of" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."goal_progress"("p_ledger" "uuid", "p_as_of" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."guard_inbox_item"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."guard_inbox_item"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."guard_system_account"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."guard_system_account"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."handle_new_user"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."is_ledger_owner"("p_ledger_id" "uuid") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."is_ledger_owner"("p_ledger_id" "uuid") TO "authenticated";
GRANT ALL ON FUNCTION "public"."is_ledger_owner"("p_ledger_id" "uuid") TO "service_role";



REVOKE ALL ON FUNCTION "public"."keepalive"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."keepalive"() TO "authenticated";
GRANT ALL ON FUNCTION "public"."keepalive"() TO "service_role";
GRANT ALL ON FUNCTION "public"."keepalive"() TO "anon";



REVOKE ALL ON FUNCTION "public"."merchant_key"("p_name" "text", "p_seller_ban" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."merchant_key"("p_name" "text", "p_seller_ban" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."merchant_key"("p_name" "text", "p_seller_ban" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."month_day"("p_year" integer, "p_month" integer, "p_day" integer) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."month_day"("p_year" integer, "p_month" integer, "p_day" integer) TO "authenticated";
GRANT ALL ON FUNCTION "public"."month_day"("p_year" integer, "p_month" integer, "p_day" integer) TO "service_role";



REVOKE ALL ON FUNCTION "public"."monthly_summary"("p_ledger" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."monthly_summary"("p_ledger" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."monthly_summary"("p_ledger" "uuid", "p_from" "date", "p_to" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."move_account"("p_account_id" "uuid", "p_direction" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."move_account"("p_account_id" "uuid", "p_direction" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."move_account"("p_account_id" "uuid", "p_direction" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."net_worth_at"("p_ledger" "uuid", "p_dates" "date"[]) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."net_worth_at"("p_ledger" "uuid", "p_dates" "date"[]) TO "authenticated";
GRANT ALL ON FUNCTION "public"."net_worth_at"("p_ledger" "uuid", "p_dates" "date"[]) TO "service_role";



REVOKE ALL ON FUNCTION "public"."net_worth_by_month"("p_ledger" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."net_worth_by_month"("p_ledger" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."net_worth_by_month"("p_ledger" "uuid", "p_from" "date", "p_to" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."receipt_object_ok"("p_name" "text", "p_need_entry" boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."receipt_object_ok"("p_name" "text", "p_need_entry" boolean) TO "authenticated";
GRANT ALL ON FUNCTION "public"."receipt_object_ok"("p_name" "text", "p_need_entry" boolean) TO "service_role";



REVOKE ALL ON FUNCTION "public"."recurrence_on_or_after"("p_frequency" "text", "p_day" integer, "p_weekday" integer, "p_month" integer, "p_from" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."recurrence_on_or_after"("p_frequency" "text", "p_day" integer, "p_weekday" integer, "p_month" integer, "p_from" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."recurrence_on_or_after"("p_frequency" "text", "p_day" integer, "p_weekday" integer, "p_month" integer, "p_from" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."report_balance_sheet"("p_ledger" "uuid", "p_as_of" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."report_balance_sheet"("p_ledger" "uuid", "p_as_of" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."report_balance_sheet"("p_ledger" "uuid", "p_as_of" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."report_cash_flow"("p_ledger" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."report_cash_flow"("p_ledger" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."report_cash_flow"("p_ledger" "uuid", "p_from" "date", "p_to" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."report_income_statement"("p_ledger" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."report_income_statement"("p_ledger" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";
GRANT ALL ON FUNCTION "public"."report_income_statement"("p_ledger" "uuid", "p_from" "date", "p_to" "date") TO "service_role";



REVOKE ALL ON FUNCTION "public"."restore_ledger"("p_ledger" "uuid", "p_data" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."restore_ledger"("p_ledger" "uuid", "p_data" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."restore_ledger"("p_ledger" "uuid", "p_data" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."save_entry"("p_entry" "jsonb", "p_lines" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."save_entry"("p_entry" "jsonb", "p_lines" "jsonb") TO "authenticated";
GRANT ALL ON FUNCTION "public"."save_entry"("p_entry" "jsonb", "p_lines" "jsonb") TO "service_role";



REVOKE ALL ON FUNCTION "public"."seed_ledger"("p_owner" "uuid", "p_name" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."seed_ledger"("p_owner" "uuid", "p_name" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."set_entry_created_by"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."set_entry_created_by"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."set_opening_balance"("p_account_id" "uuid", "p_amount" numeric) FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."set_opening_balance"("p_account_id" "uuid", "p_amount" numeric) TO "authenticated";
GRANT ALL ON FUNCTION "public"."set_opening_balance"("p_account_id" "uuid", "p_amount" numeric) TO "service_role";



REVOKE ALL ON FUNCTION "public"."set_updated_at"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."suggest_category"("p_ledger" "uuid", "p_merchant" "text", "p_seller_ban" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."suggest_category"("p_ledger" "uuid", "p_merchant" "text", "p_seller_ban" "text") TO "authenticated";
GRANT ALL ON FUNCTION "public"."suggest_category"("p_ledger" "uuid", "p_merchant" "text", "p_seller_ban" "text") TO "service_role";



REVOKE ALL ON FUNCTION "public"."sync_opening_dates"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."sync_opening_dates"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."trash_entry_receipt"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."trash_entry_receipt"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."trg_entry_balanced"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."trg_entry_balanced"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."trg_lines_balanced"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."trg_lines_balanced"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."validate_budget_category"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."validate_budget_category"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."validate_category_rule"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."validate_category_rule"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."validate_entry_tax"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."validate_entry_tax"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."validate_goal_account"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."validate_goal_account"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."validate_goal_deposit"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."validate_goal_deposit"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."validate_inbox_item"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."validate_inbox_item"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."validate_merchant"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."validate_merchant"() TO "service_role";



REVOKE ALL ON FUNCTION "public"."validate_recurring_rule"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."validate_recurring_rule"() TO "service_role";



GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."account_balances" TO "authenticated";
GRANT ALL ON TABLE "public"."account_balances" TO "service_role";



GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."accounts" TO "authenticated";
GRANT ALL ON TABLE "public"."accounts" TO "service_role";



GRANT SELECT,INSERT,MAINTAIN ON TABLE "public"."ai_reads" TO "authenticated";
GRANT ALL ON TABLE "public"."ai_reads" TO "service_role";



GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."budgets" TO "authenticated";
GRANT ALL ON TABLE "public"."budgets" TO "service_role";



GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."category_rules" TO "authenticated";
GRANT ALL ON TABLE "public"."category_rules" TO "service_role";



GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."entries" TO "authenticated";
GRANT ALL ON TABLE "public"."entries" TO "service_role";



GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."entry_lines" TO "authenticated";
GRANT ALL ON TABLE "public"."entry_lines" TO "service_role";



GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."entry_tax" TO "authenticated";
GRANT ALL ON TABLE "public"."entry_tax" TO "service_role";



GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."goal_deposits" TO "authenticated";
GRANT ALL ON TABLE "public"."goal_deposits" TO "service_role";



GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."goals" TO "authenticated";
GRANT ALL ON TABLE "public"."goals" TO "service_role";



GRANT SELECT,MAINTAIN,UPDATE ON TABLE "public"."ledgers" TO "authenticated";
GRANT ALL ON TABLE "public"."ledgers" TO "service_role";



GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."merchants" TO "authenticated";
GRANT ALL ON TABLE "public"."merchants" TO "service_role";



GRANT SELECT,MAINTAIN,UPDATE ON TABLE "public"."profiles" TO "authenticated";
GRANT ALL ON TABLE "public"."profiles" TO "service_role";



GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."receipt_trash" TO "authenticated";
GRANT ALL ON TABLE "public"."receipt_trash" TO "service_role";



GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."recurring_rules" TO "authenticated";
GRANT ALL ON TABLE "public"."recurring_rules" TO "service_role";



GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLE "public"."tax_people" TO "authenticated";
GRANT ALL ON TABLE "public"."tax_people" TO "service_role";



ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "service_role";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT SELECT,INSERT,DELETE,MAINTAIN,UPDATE ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "service_role";







