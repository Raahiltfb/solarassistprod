-- SolarAssist Migration 0029: DB-Level Safeguard Against Legacy Auto-Dispatched Technical Work Orders
-- Prevents any un-restarted external/legacy automation service (auth.uid() IS NULL, delegated_by IS NULL, created_by IS NULL)
-- from automatically assigning a standard site technician to a non-cleaning technical work order.
-- Manual delegations (delegated_by IS NOT NULL) and manual Admin dispatches (created_by IS NOT NULL) continue working unchanged.

create or replace function public.trg_block_auto_junior_technical_wo()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tech_role public.user_role;
begin
  -- Only applies to automated system inserts of non-cleaning technical work orders without manual delegation/creator
  if TG_OP = 'INSERT'
     and auth.uid() is null
     and NEW.type <> 'cleaning'
     and NEW.delegated_by is null
     and NEW.created_by is null
     and NEW.technician_id is not null then
    select role into v_tech_role from public.profiles where id = NEW.technician_id;
    if v_tech_role = 'technician' then
      NEW.technician_id := null;
      NEW.status := 'draft';
    end if;
  end if;
  return NEW;
end;
$$;

drop trigger if exists trg_work_orders_block_auto_junior on public.work_orders;
create trigger trg_work_orders_block_auto_junior
before insert on public.work_orders
for each row execute function public.trg_block_auto_junior_technical_wo();
