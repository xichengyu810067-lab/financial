-- =============================================================================
-- 里程碑 8 PR D：效能
--
--   1. net_worth_at：一次算多個日期的淨資產（資產＋負債帳戶的借方減貸方）。
--      今天這一頁原本為了三個數字叫三次完整的資產負債表。
--   2. add_inbox_invoices：發票放進待確認匣，一次做完去重、分類建議、寫入。
--      掃描與匯入共用；匯入變成全有或全無（原本每家店一次 RPC、每 100 張一批）。
-- =============================================================================

create function public.net_worth_at(p_ledger uuid, p_dates date[])
returns table (as_of date, net_worth numeric)
language plpgsql
stable
security invoker
set search_path = ''
as $$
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
comment on function public.net_worth_at(uuid, date[]) is '指定日期（最多 31 個）當天結束時的淨資產；與資產負債表的資產減負債相同';
revoke execute on function public.net_worth_at(uuid, date[]) from public, anon;
grant execute on function public.net_worth_at(uuid, date[]) to authenticated;

create function public.add_inbox_invoices(p_ledger uuid, p_source text, p_invoices jsonb)
returns setof public.inbox_items
language plpgsql
security invoker
set search_path = ''
as $$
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
comment on function public.add_inbox_invoices(uuid, text, jsonb) is '發票放進待確認匣：去重、依規則或店家記憶預選類別與帳戶；回傳新放進去的項目，已存在的略過';
revoke execute on function public.add_inbox_invoices(uuid, text, jsonb) from public, anon;
grant execute on function public.add_inbox_invoices(uuid, text, jsonb) to authenticated;
