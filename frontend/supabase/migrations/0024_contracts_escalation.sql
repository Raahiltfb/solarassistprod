-- Add annual escalation percentage to AMC contracts
ALTER TABLE public.contracts
  ADD COLUMN IF NOT EXISTS annual_escalation_pct numeric(5,2) NOT NULL DEFAULT 0.00;
