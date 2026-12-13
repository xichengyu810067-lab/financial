-- 里程碑 12 PR C：年度回顧五張卡的順序，存在帳號（跨裝置一樣）。null 代表用預設順序。
-- 值只能是五個鍵名的一種排列：一維、剛好 5 個、五個鍵名都在（5 個裡含 5 種，所以不會重複）。
-- RLS 沿用 profiles 原本的規則：只能讀、改自己的資料。
alter table public.profiles
  add column year_review_order text[]
  constraint profiles_year_review_order_valid check (
    year_review_order is null
    or (
      cardinality(year_review_order) = 5
      and array_ndims(year_review_order) = 1
      and year_review_order @> array['total', 'top', 'categories', 'saved', 'album']
    )
  );

comment on column public.profiles.year_review_order is '年度回顧五張卡的順序（total、top、categories、saved、album 的一種排列）；為空代表預設順序';
