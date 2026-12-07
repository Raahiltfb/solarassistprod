-- Migration 0027: Location Group Governance Modes (consolidated_owner vs society_multi_resident)
-- Separates Society-level Cleaning Permission/Approval from Per-Resident Informational Notices & Evidence Logs.

-- 1. Add governance_mode & approver_client_id to cleaning_locations
alter table public.cleaning_locations
  add column if not exists governance_mode text not null default 'consolidated_owner'
    check (governance_mode in ('consolidated_owner', 'society_multi_resident')),
  add column if not exists approver_client_id uuid references public.profiles(id) on delete set null;

create index if not exists idx_cleaning_locations_approver on public.cleaning_locations(approver_client_id);

-- 2. Add society approval tracking on cleaning_visits (separate from individual resident notice reads)
alter table public.cleaning_visits
  add column if not exists society_approved_at timestamptz,
  add column if not exists society_approved_by uuid references public.profiles(id) on delete set null;

-- 3. Create per-user informational notice read-receipts table
-- Allows individual residents in a society_multi_resident group (e.g. Majestica's 25 flat owners)
-- to independently view & dismiss scheduled cleaning notices and completed cleaning evidence logs
-- without affecting other residents or requiring 25 separate approvals.
create table if not exists public.client_notice_reads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  entity_type text not null check (entity_type in ('cleaning_visit', 'cleaning_log', 'work_order', 'site_schedule')),
  entity_id text not null,
  read_at timestamptz not null default now(),
  unique(user_id, entity_type, entity_id)
);

create index if not exists idx_client_notice_reads_user on public.client_notice_reads(user_id);

alter table public.client_notice_reads enable row level security;

drop policy if exists cnr_select on public.client_notice_reads;
create policy cnr_select on public.client_notice_reads for select using (
  user_id = auth.uid() or public.is_super_admin() or public.current_role() in ('epc_admin', 'super_admin')
);

drop policy if exists cnr_manage on public.client_notice_reads;
create policy cnr_manage on public.client_notice_reads for all using (
  user_id = auth.uid() or public.is_super_admin()
) with check (
  user_id = auth.uid() or public.is_super_admin()
);

-- 4. Configure Majestica as society_multi_resident (with `majestica` login as Society Approver);
--    all other location groups remain consolidated_owner.
update public.cleaning_locations
set governance_mode = 'consolidated_owner'
where lower(name) <> 'majestica';

update public.cleaning_locations cl
set
  governance_mode = 'society_multi_resident',
  approver_client_id = (select id from public.profiles where lower(username) = 'majestica' and role = 'client' limit 1)
where lower(cl.name) = 'majestica';

-- Also link primary approver_client_id on consolidated_owner groups where a single client owns member sites
update public.cleaning_locations cl
set approver_client_id = (
  select s.client_id
  from public.sites s
  where s.cleaning_location_id = cl.id and s.client_id is not null
  group by s.client_id
  order by count(*) desc
  limit 1
)
where cl.governance_mode = 'consolidated_owner'
  and cl.approver_client_id is null;

notify pgrst, 'reload schema';
