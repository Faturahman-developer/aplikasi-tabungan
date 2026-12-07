-- =========================================================
-- Tabungan Nikah Bersama — MIGRASI ke skema multi-target
-- =========================================================
-- Jalankan SEKALI di Supabase Dashboard > SQL Editor SEBELUM
-- memakai index.html/app.js versi baru.
--
-- Yang dilakukan migrasi ini:
--   1. Membuat tabel public.goals (banyak target dengan judul).
--   2. Menyalin target lama (settings.target_amount) menjadi
--      goal pertama "Target Dana Nikah".
--   3. Menambah kolom transactions.goal_id.
--   4. Mengarahkan semua transaksi lama ke goal pertama.
--   5. MENGHAPUS PERMANEN semua transaksi pengeluaran.
--   6. Menghapus kolom transactions.jenis.
--   7. Memasang RLS, trigger, dan realtime untuk goals.
--   8. Menghapus tabel settings yang sudah tidak dipakai.
--
-- PERINGATAN: langkah 5 & 8 bersifat destruktif. Disarankan
-- melakukan backup/export database terlebih dahulu.
--
-- Aman dijalankan ulang (idempotent).
-- =========================================================

begin;

create extension if not exists pgcrypto;

-- ---------------------------------------------------------
-- 1. Tabel goals
-- ---------------------------------------------------------
create table if not exists public.goals (
  id            uuid primary key default gen_random_uuid(),
  title         text not null check (char_length(trim(title)) > 0),
  target_amount numeric(14,2) not null default 0 check (target_amount >= 0),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- ---------------------------------------------------------
-- 2. Seed goal pertama dari settings lama (jika goals masih kosong)
-- ---------------------------------------------------------
do $$
declare
  v_target numeric := 0;
begin
  if not exists (select 1 from public.goals) then
    if to_regclass('public.settings') is not null then
      execute 'select coalesce(target_amount, 0) from public.settings where id = 1'
        into v_target;
    end if;
    insert into public.goals (title, target_amount)
    values ('Target Dana Nikah', coalesce(v_target, 0));
  end if;
end $$;

-- ---------------------------------------------------------
-- 3. Tambah kolom goal_id ke transactions
-- ---------------------------------------------------------
alter table public.transactions
  add column if not exists goal_id uuid
  references public.goals(id) on delete restrict;

-- ---------------------------------------------------------
-- 4. Arahkan transaksi lama tanpa tujuan ke goal pertama
-- ---------------------------------------------------------
update public.transactions
set goal_id = (
  select id from public.goals order by created_at asc, id asc limit 1
)
where goal_id is null;

-- ---------------------------------------------------------
-- 5 & 6. Hapus transaksi pengeluaran, lalu hapus kolom jenis
-- ---------------------------------------------------------
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'transactions'
      and column_name = 'jenis'
  ) then
    execute 'delete from public.transactions where jenis is distinct from ''pendapatan''';
    execute 'alter table public.transactions drop column jenis';
  end if;
end $$;

-- ---------------------------------------------------------
-- 7. Wajibkan goal_id (setelah semua baris terisi)
-- ---------------------------------------------------------
alter table public.transactions alter column goal_id set not null;

create index if not exists transactions_tanggal_idx on public.transactions (tanggal desc);
create index if not exists transactions_penabung_idx on public.transactions (penabung);
create index if not exists transactions_goal_idx on public.transactions (goal_id);

-- ---------------------------------------------------------
-- 8. Trigger updated_at untuk goals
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

-- ---------------------------------------------------------
-- 9. RLS untuk goals
-- ---------------------------------------------------------
alter table public.goals enable row level security;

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

-- ---------------------------------------------------------
-- 10. Realtime untuk goals
-- ---------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'goals'
  ) then
    execute 'alter publication supabase_realtime add table public.goals';
  end if;
end $$;

-- ---------------------------------------------------------
-- 11. Hapus tabel settings lama (data target sudah tersalin)
-- ---------------------------------------------------------
drop table if exists public.settings cascade;

commit;
