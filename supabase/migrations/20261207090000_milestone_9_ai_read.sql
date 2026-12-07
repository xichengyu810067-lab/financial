-- =============================================================================
-- 里程碑 9 PR A：截圖 AI 讀取
--   1. inbox_items.source 多一個 screenshot_ai。
--   2. add_inbox_ai_items：勾選後的 AI 讀取結果放進待確認匣（發票號碼可以沒有），全有或全無。
--   3. find_possible_duplicates：勾選頁用，標出「已在待確認匣」與「可能重複」（同一天、同金額）。
--   4. ai_reads：每次讀取的用量紀錄（張數、token、模型），不存截圖或讀出的文字。
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. 來源
-- -----------------------------------------------------------------------------
alter table public.inbox_items drop constraint inbox_items_source_check;
alter table public.inbox_items
  add constraint inbox_items_source_check check (source in ('recurring', 'invoice_qr', 'invoice_csv', 'screenshot_ai'));

-- -----------------------------------------------------------------------------
-- 2. 放進待確認匣
-- -----------------------------------------------------------------------------
create function public.add_inbox_ai_items(p_ledger uuid, p_items jsonb)
returns setof public.inbox_items
language plpgsql
security invoker
set search_path = ''
as $$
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
comment on function public.add_inbox_ai_items(uuid, jsonb) is '截圖 AI 讀取的結果放進待確認匣：發票號碼可空；有號碼的去重；依規則或店家記憶預選類別與帳戶';
revoke execute on function public.add_inbox_ai_items(uuid, jsonb) from public, anon;
grant execute on function public.add_inbox_ai_items(uuid, jsonb) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. 重複提示
-- -----------------------------------------------------------------------------
create function public.find_possible_duplicates(p_ledger uuid, p_items jsonb)
returns table (idx integer, reason text)
language plpgsql
stable
security invoker
set search_path = ''
as $$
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
comment on function public.find_possible_duplicates(uuid, jsonb) is '截圖 AI 讀取的勾選頁用：哪些項目已在待確認匣（發票號碼相同）或可能重複（同一天同金額）';
revoke execute on function public.find_possible_duplicates(uuid, jsonb) from public, anon;
grant execute on function public.find_possible_duplicates(uuid, jsonb) to authenticated;

-- -----------------------------------------------------------------------------
-- 4. 用量紀錄
-- -----------------------------------------------------------------------------
create table public.ai_reads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  images integer not null check (images between 1 and 5),
  input_tokens integer not null default 0 check (input_tokens between 0 and 10000000),
  output_tokens integer not null default 0 check (output_tokens between 0 and 10000000),
  model text not null check (char_length(model) between 1 and 100),
  ok boolean not null
);
comment on table public.ai_reads is '截圖 AI 讀取的用量紀錄（每次一筆）；不存截圖或讀出的文字';
create index ai_reads_user_created_idx on public.ai_reads (user_id, created_at);

alter table public.ai_reads enable row level security;
create policy "ai_reads: 讀自己的" on public.ai_reads for select to authenticated
  using (user_id = (select auth.uid()));
create policy "ai_reads: 新增自己的" on public.ai_reads for insert to authenticated
  with check (user_id = (select auth.uid()));
revoke all on public.ai_reads from anon;
revoke update, delete, truncate, references, trigger on public.ai_reads from authenticated;

-- 建立時間一律是現在（不能從 REST 偽造）；每人每天最多 2000 筆紀錄，防止灌資料，正常使用遠遠用不到
create or replace function public.enforce_ai_reads_cap()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.created_at := now();
  if (select count(*) from public.ai_reads
       where user_id = new.user_id and created_at >= now() - interval '1 day') >= 2000 then
    raise exception '今天的讀取紀錄太多了' using errcode = '54000';
  end if;
  return new;
end;
$$;
revoke execute on function public.enforce_ai_reads_cap() from public, anon, authenticated;

create trigger ai_reads_cap
  before insert on public.ai_reads
  for each row execute function public.enforce_ai_reads_cap();
