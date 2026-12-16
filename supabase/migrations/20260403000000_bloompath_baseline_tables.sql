-- Idempotent baseline tables required before 20260404000000_bloompath_schema.sql.
-- Safe to run on an empty database or an existing database that already has these tables.

begin;

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  account_role text,
  created_at timestamptz not null default now()
);

alter table public.profiles
  add column if not exists full_name text not null default '',
  add column if not exists account_role text,
  add column if not exists created_at timestamptz not null default now();

create table if not exists public.students (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete restrict,
  name text not null,
  avatar text not null default '🌱',
  is_active boolean not null default true,
  difficulty text not null default 'easy',
  desk_number smallint,
  daily_time_limit_minutes integer,
  created_at timestamptz not null default now()
);

alter table public.students
  add column if not exists is_active boolean not null default true,
  add column if not exists difficulty text not null default 'easy',
  add column if not exists desk_number smallint,
  add column if not exists daily_time_limit_minutes integer,
  add column if not exists created_at timestamptz not null default now();

create table if not exists public.student_access (
  id uuid primary key default gen_random_uuid(),
  adult_id uuid not null references public.profiles(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  access_role text not null,
  created_at timestamptz not null default now()
);

alter table public.student_access
  add column if not exists created_at timestamptz not null default now();

create table if not exists public.progress (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  activity_id text not null,
  category text not null default 'academics',
  score integer,
  attempts integer not null default 1,
  completed_at timestamptz not null default now()
);

alter table public.progress
  add column if not exists category text not null default 'academics',
  add column if not exists attempts integer not null default 1,
  add column if not exists completed_at timestamptz not null default now();

create table if not exists public.invite_codes (
  id uuid primary key default gen_random_uuid(),
  code text,
  student_id uuid not null references public.students(id) on delete cascade,
  created_by uuid not null references public.profiles(id) on delete cascade,
  code_hash text,
  expires_at timestamptz not null,
  redeemed_by uuid references public.profiles(id) on delete set null,
  redeemed_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.invite_codes
  add column if not exists id uuid default gen_random_uuid(),
  add column if not exists code text,
  add column if not exists code_hash text,
  add column if not exists created_at timestamptz not null default now();

alter table public.profiles enable row level security;
alter table public.students enable row level security;
alter table public.student_access enable row level security;
alter table public.progress enable row level security;
alter table public.invite_codes enable row level security;

commit;
