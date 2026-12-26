-- Gestionale "Conti": spese, costi fissi, tasse, media social. Separato dal Diario (tabella records), stesso login.
-- Già applicato al progetto diario-di-posa il 2026-12-26. Usa le funzioni _gestore e _gestore_cartella del Diario (supabase/accessi.sql).
create table if not exists public.conti_records (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null,          -- spese, fissi, smista (categoria/cantiere delle spese del Diario), media, cfg
  id text not null,
  data jsonb not null default '{}'::jsonb,
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, kind, id)
);
alter table public.conti_records enable row level security;
create policy "conti: titolare" on public.conti_records for all
  using (public._gestore(user_id)) with check (public._gestore(user_id));
create index if not exists conti_records_kind on public.conti_records (user_id, kind);

-- spazio file per foto e video dei contenuti social (privato, 50 MB per file)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('social', 'social', false, 52428800, array['image/*','video/*'])
on conflict (id) do nothing;

create policy "social: lettura" on storage.objects for select
  using (bucket_id = 'social' and public._gestore_cartella((storage.foldername(name))[1]));
create policy "social: caricamento" on storage.objects for insert
  with check (bucket_id = 'social' and public._gestore_cartella((storage.foldername(name))[1]));
create policy "social: modifica" on storage.objects for update
  using (bucket_id = 'social' and public._gestore_cartella((storage.foldername(name))[1]));
create policy "social: eliminazione" on storage.objects for delete
  using (bucket_id = 'social' and public._gestore_cartella((storage.foldername(name))[1]));
