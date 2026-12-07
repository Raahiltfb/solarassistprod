-- SolarAssist Migration 0026: Multi-Day Cleaning Daily Progress Logs
-- Allows technicians to submit daily mandatory photo proof (Safety/Before/After + GPS) for multi-day sites/groups
-- (e.g., Omya 6 days) while keeping the cycle in progress until the final day completes.

alter table public.cleaning_logs
  add column if not exists day_number integer,
  add column if not exists total_days integer,
  add column if not exists is_cycle_complete boolean not null default true;

-- Update trigger so sites.last_cleaned_on / next_cleaning_date only advance when is_cycle_complete is true
create or replace function public.trg_update_site_cleaning_state()
returns trigger
language plpgsql
security definer
as $$
declare
  v_cycle_days int;
  v_next_date date;
  v_existing_last date;
begin
  -- Do not mark the site fully cleaned on intermediate multi-day progress logs
  if coalesce(NEW.is_cycle_complete, true) = false then
    return NEW;
  end if;

  select coalesce(cleaning_cycle_days, 15), last_cleaned_on
    into v_cycle_days, v_existing_last
    from public.sites
   where id = NEW.site_id;

  if v_cycle_days is null or v_cycle_days <= 0 then
    v_cycle_days := 15;
  end if;

  if v_existing_last is null or NEW.performed_at::date >= v_existing_last then
    v_next_date := coalesce(NEW.next_due_on, (NEW.performed_at::date + v_cycle_days));
    update public.sites
    set
      last_cleaned_on = NEW.performed_at::date,
      next_cleaning_date = v_next_date,
      cleaning_schedule_type = 'suggested'
    where id = NEW.site_id;
  end if;

  return NEW;
end;
$$;
