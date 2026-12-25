-- ============================================================================
-- إدارة العمارة / اتحاد ملاك اليسر - قاعدة البيانات العلائقية المنظمة (Supabase)
-- شغّل هذا الملف مرة واحدة في Supabase Dashboard > SQL Editor
-- ملاحظة أمان: هذا الملف لا يمس جدول public.union_state القديم إطلاقاً.
-- ============================================================================

create extension if not exists pgcrypto;

-- دالة تحديث updated_at تلقائياً
create or replace function public.bld_set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- 1) إعدادات العمارة (صف واحد id = 1)
create table if not exists public.bld_settings (
  id integer primary key check (id = 1),
  building_name text not null default 'اتحاد ملاك اليسر',
  start_month text not null default '2026-01' check (start_month ~ '^\d{4}-\d{2}$'),
  opening_cash numeric(12,2) not null default 0,
  fee_140 numeric(10,2) not null default 700,
  fee_145 numeric(10,2) not null default 725,
  fee_160 numeric(10,2) not null default 800,
  non_resident_discount numeric(10,2) not null default 100,
  floors integer not null default 12 check (floors > 0),
  currency text not null default 'ج.م',
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);

-- 2) فئات المصروفات (قابلة للإضافة والتعديل والحذف)
create table if not exists public.bld_expense_categories (
  key text primary key,
  label text not null,
  color text not null default '#64748b',
  sort_order integer not null default 100,
  updated_at timestamptz not null default now()
);

-- 3) جدول الشقق (الترقيم الافتراضي 1 إلى 36)
create table if not exists public.bld_apartments (
  id integer primary key,
  number integer not null unique,
  floor integer not null check (floor > 0),
  area integer not null check (area > 0),
  base_fee numeric(10,2) not null default 0 check (base_fee >= 0),
  is_resident boolean not null default true,
  discount numeric(10,2) not null default 0 check (discount >= 0),
  owner_name text not null default '',
  phone text not null default '',
  opening_balance numeric(12,2) not null default 0,
  is_active boolean not null default true,
  notes text not null default '',
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now()
);

-- 4) جدول المدفوعات (يسمح بتعدد الدفعات لنفس الشقة في نفس الشهر)
create table if not exists public.bld_payments (
  id uuid primary key default gen_random_uuid(),
  apartment_id integer not null references public.bld_apartments(id) on delete cascade,
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  amount numeric(12,2) not null check (amount > 0),
  payment_date date not null default current_date,
  method text not null default 'cash',
  receipt_no text not null default '',
  note text not null default '',
  updated_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_bld_payments_month on public.bld_payments(month);
create index if not exists idx_bld_payments_apt on public.bld_payments(apartment_id);

-- 5) جدول المصروفات
create table if not exists public.bld_expenses (
  id uuid primary key default gen_random_uuid(),
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  category_key text not null references public.bld_expense_categories(key) on update cascade on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  expense_date date not null default current_date,
  receipt_no text not null default '',
  note text not null default '',
  updated_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_bld_expenses_month on public.bld_expenses(month);
create index if not exists idx_bld_expenses_cat on public.bld_expenses(category_key);

-- Triggers لـ updated_at
drop trigger if exists trg_bld_settings_updated on public.bld_settings;
create trigger trg_bld_settings_updated before update on public.bld_settings
for each row execute function public.bld_set_updated_at();

drop trigger if exists trg_bld_categories_updated on public.bld_expense_categories;
create trigger trg_bld_categories_updated before update on public.bld_expense_categories
for each row execute function public.bld_set_updated_at();

drop trigger if exists trg_bld_apartments_updated on public.bld_apartments;
create trigger trg_bld_apartments_updated before update on public.bld_apartments
for each row execute function public.bld_set_updated_at();

drop trigger if exists trg_bld_payments_updated on public.bld_payments;
create trigger trg_bld_payments_updated before update on public.bld_payments
for each row execute function public.bld_set_updated_at();

drop trigger if exists trg_bld_expenses_updated on public.bld_expenses;
create trigger trg_bld_expenses_updated before update on public.bld_expenses
for each row execute function public.bld_set_updated_at();

-- ============================================================================
-- سياسات الأمان RLS (مقصورة على البريد المصرح له فقط: mshsaad@gmail.com)
-- ============================================================================
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'bld_settings',
    'bld_expense_categories',
    'bld_apartments',
    'bld_payments',
    'bld_expenses'
  ] loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('revoke all on public.%I from anon', tbl);
    execute format('grant select, insert, update, delete on public.%I to authenticated', tbl);

    execute format('drop policy if exists "Admin full select on %I" on public.%I', tbl, tbl);
    execute format(
      'create policy "Admin full select on %I" on public.%I for select to authenticated using (lower(coalesce(auth.jwt() ->> ''email'', '''')) = ''mshsaad@gmail.com'')',
      tbl, tbl
    );

    execute format('drop policy if exists "Admin full insert on %I" on public.%I', tbl, tbl);
    execute format(
      'create policy "Admin full insert on %I" on public.%I for insert to authenticated with check (lower(coalesce(auth.jwt() ->> ''email'', '''')) = ''mshsaad@gmail.com'')',
      tbl, tbl
    );

    execute format('drop policy if exists "Admin full update on %I" on public.%I', tbl, tbl);
    execute format(
      'create policy "Admin full update on %I" on public.%I for update to authenticated using (lower(coalesce(auth.jwt() ->> ''email'', '''')) = ''mshsaad@gmail.com'') with check (lower(coalesce(auth.jwt() ->> ''email'', '''')) = ''mshsaad@gmail.com'')',
      tbl, tbl
    );

    execute format('drop policy if exists "Admin full delete on %I" on public.%I', tbl, tbl);
    execute format(
      'create policy "Admin full delete on %I" on public.%I for delete to authenticated using (lower(coalesce(auth.jwt() ->> ''email'', '''')) = ''mshsaad@gmail.com'')',
      tbl, tbl
    );
  end loop;
end $$;

-- ============================================================================
-- البيانات الأولية (لا تستبدل بياناتك إن كانت موجودة مسبقاً)
-- ============================================================================
insert into public.bld_settings (
  id, building_name, start_month, opening_cash,
  fee_140, fee_145, fee_160, non_resident_discount, floors, currency
) values (
  1, 'اتحاد ملاك اليسر', to_char(current_date, 'YYYY-01'), 0,
  700, 725, 800, 100, 12, 'ج.م'
) on conflict (id) do nothing;

insert into public.bld_expense_categories (key, label, color, sort_order) values
  ('maintenance', 'صيانة', '#0f766e', 1),
  ('elevator',    'أسانسير', '#2563eb', 2),
  ('electricity', 'كهرباء', '#d97706', 3),
  ('doorman',     'بواب وحراسة', '#475569', 4),
  ('water',       'مياه ونظافة', '#0891b2', 5),
  ('emergency',   'طوارئ', '#dc2626', 6)
on conflict (key) do nothing;

-- توليد 36 شقة افتراضية (12 دور × 3 شقق: 140م، 145م، 160م) بترقيم 1..36
insert into public.bld_apartments (id, number, floor, area, base_fee, is_resident, discount, owner_name)
select
  n as id,
  n as number,
  ((n - 1) / 3) + 1 as floor,
  case ((n - 1) % 3)
    when 0 then 140
    when 1 then 145
    else 160
  end as area,
  case ((n - 1) % 3)
    when 0 then 700
    when 1 then 725
    else 800
  end as base_fee,
  true as is_resident,
  100 as discount,
  '' as owner_name
from generate_series(1, 36) as n
on conflict (id) do nothing;
