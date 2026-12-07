-- =========================================================
-- Tabungan Nikah Bersama — Supabase schema & RLS
-- Jalankan di Supabase Dashboard > SQL Editor (satu kali).
-- Aman dijalankan ulang (idempotent) berkat IF NOT EXISTS /
-- CREATE OR REPLACE / DROP POLICY IF EXISTS.
--
-- Skema ini untuk instalasi BARU. Jika project Supabase Anda
-- sudah berisi data lama, jalankan supabase/migration-goals.sql
-- terlebih dahulu agar data target & transaksi tidak hilang.
-- =========================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------
-- TABLE: goals  (daftar target/tujuan tabungan — bisa banyak)
-- ---------------------------------------------------------
create table if not exists public.goals (
  id            uuid primary key default gen_random_uuid(),
  title         text not null check (char_length(trim(title)) > 0),
  target_amount numeric(14,2) not null default 0 check (target_amount >= 0),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- ---------------------------------------------------------
-- TABLE: transactions
-- Semua transaksi adalah pemasukan (pendapatan); tidak ada
-- kolom "jenis" lagi. Setiap transaksi wajib punya tujuan.
-- ---------------------------------------------------------
create table if not exists public.transactions (
  id           uuid primary key default gen_random_uuid(),
  goal_id      uuid not null references public.goals(id) on delete restrict,
  penabung     text not null check (penabung in ('pria', 'wanita')),
  kategori     text not null check (char_length(trim(kategori)) > 0),
  nominal      numeric(14,2) not null check (nominal > 0),
  tanggal      date not null,
  keterangan   text,
  created_by   uuid references auth.users(id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists transactions_tanggal_idx on public.transactions (tanggal desc);
create index if not exists transactions_penabung_idx on public.transactions (penabung);
create index if not exists transactions_goal_idx on public.transactions (goal_id);

-- ---------------------------------------------------------
-- Trigger: auto-update updated_at
-- ---------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_goals_updated_at on public.goals;
create trigger trg_goals_updated_at
  before update on public.goals
  for each row execute function public.set_updated_at();

drop trigger if exists trg_transactions_updated_at on public.transactions;
create trigger trg_transactions_updated_at
  before update on public.transactions
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------
-- ROW LEVEL SECURITY
-- Hanya user yang sudah login (authenticated) di project Supabase
-- ini yang boleh membaca/menulis. Karena hanya Anda & pasangan yang
-- akan dibuatkan akun secara manual di Supabase Dashboard, kebijakan
-- "authenticated" sudah cukup untuk data bersama — tidak terbuka publik.
-- ---------------------------------------------------------
alter table public.goals enable row level security;
alter table public.transactions enable row level security;

-- goals policies
drop policy if exists "goals_select_authenticated" on public.goals;
create policy "goals_select_authenticated"
  on public.goals for select
  to authenticated
  using (true);

drop policy if exists "goals_insert_authenticated" on public.goals;
create policy "goals_insert_authenticated"
  on public.goals for insert
  to authenticated
  with check (true);

drop policy if exists "goals_update_authenticated" on public.goals;
create policy "goals_update_authenticated"
  on public.goals for update
  to authenticated
  using (true)
  with check (true);

drop policy if exists "goals_delete_authenticated" on public.goals;
create policy "goals_delete_authenticated"
  on public.goals for delete
  to authenticated
  using (true);

-- transactions policies
drop policy if exists "transactions_select_authenticated" on public.transactions;
create policy "transactions_select_authenticated"
  on public.transactions for select
  to authenticated
  using (true);

drop policy if exists "transactions_insert_authenticated" on public.transactions;
create policy "transactions_insert_authenticated"
  on public.transactions for insert
  to authenticated
  with check (true);

drop policy if exists "transactions_update_authenticated" on public.transactions;
create policy "transactions_update_authenticated"
  on public.transactions for update
  to authenticated
  using (true)
  with check (true);

drop policy if exists "transactions_delete_authenticated" on public.transactions;
create policy "transactions_delete_authenticated"
  on public.transactions for delete
  to authenticated
  using (true);

-- Catatan: tidak ada policy untuk role "anon" sama sekali, sehingga
-- siapa pun yang belum login (termasuk lewat anon key) tidak bisa
-- membaca maupun menulis data. Ini yang mencegah database "terbuka
-- untuk publik".

-- ---------------------------------------------------------
-- Realtime: pastikan tabel ini termasuk dalam publication supabase_realtime
-- (biasanya sudah default di project baru; baris di bawah aman dijalankan ulang)
-- ---------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'goals'
  ) then
    execute 'alter publication supabase_realtime add table public.goals';
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'transactions'
  ) then
    execute 'alter publication supabase_realtime add table public.transactions';
  end if;
end $$;

-- ---------------------------------------------------------
-- SEED DATA CONTOH (OPSIONAL — TIDAK DIJALANKAN OTOMATIS OLEH APLIKASI)
-- Uncomment & jalankan manual di SQL Editor jika ingin data contoh.
-- Pastikan sudah ada minimal satu baris di public.goals, lalu ganti
-- '<GOAL_ID>' dengan id target yang dituju.
-- ---------------------------------------------------------
-- insert into public.transactions (goal_id, penabung, kategori, nominal, tanggal, keterangan)
-- values
--   ('<GOAL_ID>', 'pria',   'Gaji Bulanan', 5000000, current_date, 'Contoh data — silakan hapus'),
--   ('<GOAL_ID>', 'wanita', 'Bonus Kerja',  3500000, current_date, 'Contoh data — silakan hapus');
