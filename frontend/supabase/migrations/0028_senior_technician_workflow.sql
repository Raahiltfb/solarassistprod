-- SolarAssist Migration 0028: Senior Technician Role, Troubleshooting Workflow, Delegation & Read-Only Cleaning RBAC
-- Strictly additive & backward-compatible. Preserves all existing records, cleaning workflows, and OEM integrations.

-- 1. Add 'senior_technician' to user_role enum
alter type public.user_role add value if not exists 'senior_technician';

-- 2. Helper function for RLS
create or replace function public.is_senior_technician()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select role = 'senior_technician' from public.profiles where id = auth.uid()), false);
$$;

-- 3. Additive troubleshooting & delegation fields on public.tickets (no parallel ticketing table)
alter table public.tickets
  add column if not exists senior_owner_id uuid references public.profiles(id) on delete set null,
  add column if not exists delegated_technician_id uuid references public.profiles(id) on delete set null,
  add column if not exists delegated_by uuid references public.profiles(id) on delete set null,
  add column if not exists delegated_at timestamptz,
  add column if not exists delegation_instructions text,
  add column if not exists delegation_reason text,
  add column if not exists expected_visit_date date,
  add column if not exists troubleshooting_stage text not null default 'new',
  add column if not exists requires_physical_inspection boolean not null default false,
  add column if not exists resolution_mode text,
  add column if not exists diagnostic_notes text,
  add column if not exists acknowledged_at timestamptz,
  add column if not exists acknowledged_by uuid references public.profiles(id) on delete set null,
  add column if not exists diagnosis_started_at timestamptz,
  add column if not exists escalated_at timestamptz,
  add column if not exists escalation_reason text,
  add column if not exists verified_by uuid references public.profiles(id) on delete set null;

create index if not exists idx_tickets_senior_owner on public.tickets(senior_owner_id);
create index if not exists idx_tickets_delegated_tech on public.tickets(delegated_technician_id);
create index if not exists idx_tickets_stage on public.tickets(troubleshooting_stage);

-- 4. Additive execution, evidence & Senior Technician review fields on public.work_orders
alter table public.work_orders
  add column if not exists delegated_by uuid references public.profiles(id) on delete set null,
  add column if not exists delegation_instructions text,
  add column if not exists execution_findings text,
  add column if not exists measurements_json jsonb not null default '{}'::jsonb,
  add column if not exists equipment_observations text,
  add column if not exists incomplete_reason text,
  add column if not exists follow_up_recommendation text,
  add column if not exists evidence_photos jsonb not null default '[]'::jsonb,
  add column if not exists accepted_at timestamptz,
  add column if not exists submitted_for_review_at timestamptz,
  add column if not exists senior_reviewed_at timestamptz,
  add column if not exists senior_reviewed_by uuid references public.profiles(id) on delete set null,
  add column if not exists senior_review_outcome text,
  add column if not exists senior_review_notes text;

create index if not exists idx_work_orders_delegated_by on public.work_orders(delegated_by);

-- 5. Enrich ticket_activity for complete actor-attributed auditability
alter table public.ticket_activity
  add column if not exists actor_name text,
  add column if not exists actor_role text,
  add column if not exists metadata jsonb not null default '{}'::jsonb;

create index if not exists idx_ticket_activity_ticket_created on public.ticket_activity(ticket_id, created_at desc);

alter table public.ticket_activity enable row level security;

drop policy if exists ticket_activity_select on public.ticket_activity;
create policy ticket_activity_select on public.ticket_activity for select using (
  public.is_super_admin()
  or exists (
    select 1 from public.tickets t
    where t.id = ticket_id
      and (
        (t.org_id = public.current_org() and public.current_role() in ('epc_admin', 'senior_technician'))
        or (public.current_role() = 'technician' and (
          t.delegated_technician_id = auth.uid()
          or t.assignee_id = auth.uid()
          or exists (select 1 from public.work_orders wo where wo.ticket_id = t.id and wo.technician_id = auth.uid())
        ))
      )
  )
);

drop policy if exists ticket_activity_insert on public.ticket_activity;
create policy ticket_activity_insert on public.ticket_activity for insert with check (
  public.is_super_admin()
  or exists (
    select 1 from public.tickets t
    where t.id = ticket_id
      and (
        (t.org_id = public.current_org() and public.current_role() in ('epc_admin', 'senior_technician'))
        or (public.current_role() = 'technician' and (
          t.delegated_technician_id = auth.uid()
          or exists (select 1 from public.work_orders wo where wo.ticket_id = t.id and wo.technician_id = auth.uid())
        ))
      )
  )
);

-- 6. In-app operational notifications (delegation & Senior Tech review alerts)
create table if not exists public.user_notifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  ticket_id uuid references public.tickets(id) on delete cascade,
  work_order_id uuid references public.work_orders(id) on delete cascade,
  event_type text not null,
  title text not null,
  message text not null,
  is_read boolean not null default false,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_user_notifications_recipient on public.user_notifications(recipient_id, is_read, created_at desc);

alter table public.user_notifications enable row level security;

drop policy if exists user_notifications_select on public.user_notifications;
create policy user_notifications_select on public.user_notifications for select using (
  public.is_super_admin() or recipient_id = auth.uid()
);

drop policy if exists user_notifications_update on public.user_notifications;
create policy user_notifications_update on public.user_notifications for update using (
  public.is_super_admin() or recipient_id = auth.uid()
) with check (
  public.is_super_admin() or recipient_id = auth.uid()
);

drop policy if exists user_notifications_insert on public.user_notifications;
create policy user_notifications_insert on public.user_notifications for insert with check (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() in ('epc_admin', 'senior_technician', 'technician'))
);

-- 7. Automatic Senior Technician Routing Safeguard (OEM-agnostic, DB-enforced)
-- Ensures every newly created technical ticket enters the org's Senior Technician queue and is NEVER auto-assigned to a junior technician.
create or replace function public.trg_auto_assign_senior_technician()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_senior_id uuid;
  v_assignee_role public.user_role;
begin
  if NEW.senior_owner_id is null then
    select id into v_senior_id
    from public.profiles
    where role = 'senior_technician'
      and org_id = NEW.org_id
    order by created_at asc
    limit 1;

    if v_senior_id is not null then
      NEW.senior_owner_id := v_senior_id;
    end if;
  end if;

  -- Prevent accidental auto-assignment to a standard site technician at ticket creation
  if NEW.assignee_id is not null and NEW.delegated_technician_id is null then
    select role into v_assignee_role from public.profiles where id = NEW.assignee_id;
    if v_assignee_role = 'technician' and NEW.senior_owner_id is not null then
      NEW.assignee_id := NEW.senior_owner_id;
    end if;
  elsif NEW.assignee_id is null and NEW.senior_owner_id is not null then
    NEW.assignee_id := NEW.senior_owner_id;
  end if;

  if NEW.troubleshooting_stage is null or NEW.troubleshooting_stage = '' then
    NEW.troubleshooting_stage := 'new';
  end if;

  return NEW;
end;
$$;

drop trigger if exists trg_tickets_auto_assign_senior on public.tickets;
create trigger trg_tickets_auto_assign_senior
before insert on public.tickets
for each row execute function public.trg_auto_assign_senior_technician();

-- 8. DB-level RBAC & Workflow Integrity Guards on tickets & work_orders
create or replace function public.trg_enforce_ticket_role_guards()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role public.user_role;
  v_has_physical_wo boolean;
begin
  -- Service-role / system background calls have auth.uid() IS NULL; allow them while enforcing resolution integrity
  if auth.uid() is not null then
    select role into v_role from public.profiles where id = auth.uid();

    -- Junior/site technicians CANNOT close or resolve technical issues, nor reassign/change priority/delegation
    if v_role = 'technician' then
      if NEW.status in ('resolved', 'closed') and OLD.status is distinct from NEW.status then
        raise exception 'Junior technicians cannot resolve or close technical issues; Senior Technician review is required.';
      end if;
      if NEW.troubleshooting_stage in ('resolved', 'closed') and OLD.troubleshooting_stage is distinct from NEW.troubleshooting_stage then
        raise exception 'Junior technicians cannot mark technical issues resolved or closed.';
      end if;
      if NEW.senior_owner_id is distinct from OLD.senior_owner_id
         or NEW.delegated_technician_id is distinct from OLD.delegated_technician_id
         or NEW.priority is distinct from OLD.priority then
        raise exception 'Junior technicians cannot modify ticket ownership, delegation, or priority.';
      end if;
    end if;
  end if;

  -- Prevent false physical-resolution claims when no completed physical work order or evidence exists
  if NEW.resolution_mode = 'physically_resolved' and OLD.resolution_mode is distinct from 'physically_resolved' then
    select exists (
      select 1 from public.work_orders wo
      where wo.ticket_id = NEW.id
        and wo.type <> 'cleaning'
        and wo.status = 'completed'
    ) into v_has_physical_wo;

    if not v_has_physical_wo and NEW.after_photo_url is null and NEW.before_photo_url is null then
      raise exception 'Cannot mark issue as physically resolved without a completed physical site visit or physical evidence.';
    end if;
  end if;

  return NEW;
end;
$$;

drop trigger if exists trg_tickets_role_guards on public.tickets;
create trigger trg_tickets_role_guards
before update on public.tickets
for each row execute function public.trg_enforce_ticket_role_guards();

create or replace function public.trg_enforce_work_order_role_guards()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role public.user_role;
begin
  if auth.uid() is not null then
    select role into v_role from public.profiles where id = auth.uid();

    -- Senior Technician has strictly READ-ONLY access to cleaning work orders
    if v_role = 'senior_technician' and (NEW.type = 'cleaning' or (TG_OP = 'UPDATE' and OLD.type = 'cleaning')) then
      raise exception 'Senior Technicians have read-only access to cleaning schedules and visits.';
    end if;

    -- Junior Technician cannot reassign work orders to other technicians
    if v_role = 'technician' and TG_OP = 'UPDATE' and NEW.technician_id is distinct from OLD.technician_id then
      raise exception 'Site technicians cannot reassign work orders.';
    end if;
  end if;
  return NEW;
end;
$$;

drop trigger if exists trg_work_orders_role_guards on public.work_orders;
create trigger trg_work_orders_role_guards
before insert or update on public.work_orders
for each row execute function public.trg_enforce_work_order_role_guards();

-- 9. Enforce strict DB RLS Policies for Senior Technician, Junior Technician, Admin, Super Admin, and Client

-- Alerts: Senior Technician can view & acknowledge/manage within org
drop policy if exists alert_manage on public.alerts;
create policy alert_manage on public.alerts for update using (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() in ('epc_admin', 'senior_technician'))
) with check (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() in ('epc_admin', 'senior_technician'))
);

-- Tickets: Senior Technician & Admins see org queue; Junior Technicians see ONLY delegated/assigned tickets; Clients see own site tickets
drop policy if exists ticket_select on public.tickets;
create policy ticket_select on public.tickets for select using (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() in ('epc_admin', 'senior_technician'))
  or (
    org_id = public.current_org()
    and public.current_role() = 'technician'
    and (
      delegated_technician_id = auth.uid()
      or assignee_id = auth.uid()
      or exists (select 1 from public.work_orders wo where wo.ticket_id = tickets.id and wo.technician_id = auth.uid())
    )
  )
  or exists (
    select 1 from public.sites s where s.id = site_id and s.client_id = auth.uid()
  )
);

drop policy if exists ticket_manage on public.tickets;
drop policy if exists ticket_insert on public.tickets;
create policy ticket_insert on public.tickets for insert with check (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() in ('epc_admin', 'senior_technician'))
);

drop policy if exists ticket_update on public.tickets;
create policy ticket_update on public.tickets for update using (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() in ('epc_admin', 'senior_technician'))
  or (
    org_id = public.current_org()
    and public.current_role() = 'technician'
    and (
      delegated_technician_id = auth.uid()
      or exists (select 1 from public.work_orders wo where wo.ticket_id = tickets.id and wo.technician_id = auth.uid())
    )
  )
) with check (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() in ('epc_admin', 'senior_technician'))
  or (
    org_id = public.current_org()
    and public.current_role() = 'technician'
    and (
      delegated_technician_id = auth.uid()
      or exists (select 1 from public.work_orders wo where wo.ticket_id = tickets.id and wo.technician_id = auth.uid())
    )
  )
);

drop policy if exists ticket_delete on public.tickets;
create policy ticket_delete on public.tickets for delete using (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() = 'epc_admin')
);

-- Work Orders: Senior Tech can manage non-cleaning WOs only; Junior Tech sees/updates only own/team WOs
drop policy if exists wo_select on public.work_orders;
create policy wo_select on public.work_orders for select using (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() in ('epc_admin', 'senior_technician'))
  or (
    org_id = public.current_org()
    and public.current_role() = 'technician'
    and (
      technician_id = auth.uid()
      or team_id in (select team_id from public.technician_team_members where technician_id = auth.uid())
    )
  )
  or exists (
    select 1 from public.sites s
    where s.id = site_id and s.client_id = auth.uid()
  )
);

drop policy if exists wo_manage on public.work_orders;
drop policy if exists wo_insert on public.work_orders;
create policy wo_insert on public.work_orders for insert with check (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() = 'epc_admin')
  or (org_id = public.current_org() and public.current_role() = 'senior_technician' and type <> 'cleaning')
);

drop policy if exists wo_update on public.work_orders;
create policy wo_update on public.work_orders for update using (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() = 'epc_admin')
  or (org_id = public.current_org() and public.current_role() = 'senior_technician' and type <> 'cleaning')
  or (
    org_id = public.current_org()
    and public.current_role() = 'technician'
    and (
      technician_id = auth.uid()
      or team_id in (select team_id from public.technician_team_members where technician_id = auth.uid())
    )
  )
) with check (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() = 'epc_admin')
  or (org_id = public.current_org() and public.current_role() = 'senior_technician' and type <> 'cleaning')
  or (
    org_id = public.current_org()
    and public.current_role() = 'technician'
    and (
      technician_id = auth.uid()
      or team_id in (select team_id from public.technician_team_members where technician_id = auth.uid())
    )
  )
);

drop policy if exists wo_delete on public.work_orders;
create policy wo_delete on public.work_orders for delete using (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() = 'epc_admin')
);

-- Explicitly verify Senior Technician CANNOT insert/update/delete cleaning_logs (read-only via existing cln_select)
drop policy if exists cln_insert on public.cleaning_logs;
create policy cln_insert on public.cleaning_logs for insert with check (
  public.is_super_admin()
  or (
    public.current_role() in ('epc_admin', 'technician')
    and exists (select 1 from public.sites s where s.id = site_id and s.org_id = public.current_org())
  )
);

-- Tighten cleaning_locations & cleaning_visit_items write policies so Senior Technician is strictly READ-ONLY
drop policy if exists cl_loc_all on public.cleaning_locations;
create policy cl_loc_all on public.cleaning_locations for all using (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() in ('epc_admin', 'super_admin'))
) with check (
  public.is_super_admin()
  or (org_id = public.current_org() and public.current_role() in ('epc_admin', 'super_admin'))
);

drop policy if exists cvi_all on public.cleaning_visit_items;
create policy cvi_all on public.cleaning_visit_items for all using (
  public.is_super_admin()
  or exists (
    select 1 from public.cleaning_visits v
    where v.id = cleaning_visit_items.cleaning_visit_id
      and v.org_id = public.current_org()
      and public.current_role() in ('epc_admin', 'technician', 'super_admin')
  )
) with check (
  public.is_super_admin()
  or exists (
    select 1 from public.cleaning_visits v
    where v.id = cleaning_visit_items.cleaning_visit_id
      and v.org_id = public.current_org()
      and public.current_role() in ('epc_admin', 'technician', 'super_admin')
  )
);

