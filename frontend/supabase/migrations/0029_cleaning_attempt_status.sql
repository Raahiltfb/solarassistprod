-- Migration 0029: Cleaning Attempted But Not Completed Status & Reason

ALTER TABLE public.cleaning_logs
  ADD COLUMN IF NOT EXISTS attempt_status text NOT NULL DEFAULT 'completed',
  ADD COLUMN IF NOT EXISTS not_done_reason text;

-- Update site cleaning state trigger so attempted_not_completed logs do NOT advance last_cleaned_on
CREATE OR REPLACE FUNCTION public.trg_update_site_cleaning_state()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_cycle_days int;
  v_next_date date;
BEGIN
  IF coalesce(NEW.attempt_status, 'completed') = 'attempted_not_completed' THEN
    RETURN NEW;
  END IF;

  IF coalesce(NEW.is_cycle_complete, true) = false THEN
    RETURN NEW;
  END IF;

  SELECT coalesce(cleaning_cycle_days, 30) INTO v_cycle_days FROM public.sites WHERE id = NEW.site_id;
  IF v_cycle_days IS NULL OR v_cycle_days <= 0 THEN
    v_cycle_days := 30;
  END IF;

  v_next_date := coalesce(NEW.next_due_on, (NEW.performed_at::date + (v_cycle_days || ' days')::interval)::date);

  UPDATE public.sites
  SET
    last_cleaned_on = NEW.performed_at::date,
    next_cleaning_date = v_next_date,
    cleaning_schedule_type = 'suggested',
    updated_at = now()
  WHERE id = NEW.site_id;

  RETURN NEW;
END;
$$;

NOTIFY pgrst, 'reload schema';
