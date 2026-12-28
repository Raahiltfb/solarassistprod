-- Migration 0037: Technician feedback override for asymmetric / custom string designs
-- Allows technicians/admins to mark uniquely wired strings (shorter series strings, 1P vs 2P,
-- different roof tilt/azimuth) as normal baseline configurations with locked expected ratios.

BEGIN;

ALTER TABLE public.strings
  ADD COLUMN IF NOT EXISTS design_baseline_override boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS expected_current_ratio numeric,
  ADD COLUMN IF NOT EXISTS expected_voltage_ratio numeric,
  ADD COLUMN IF NOT EXISTS design_override_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS design_override_at timestamptz;

COMMENT ON COLUMN public.strings.design_baseline_override IS
  'When true, Technical Intelligence treats this string''s asymmetric peer ratio as normal physical design and only flags >=20% self-baseline drops or disconnects.';
COMMENT ON COLUMN public.strings.expected_current_ratio IS
  'Locked healthy ratio of this string''s raw current to sibling peer median current (e.g. 0.50 for 1P among 2P, 0.70 for shorter/shaded orientation).';
COMMENT ON COLUMN public.strings.expected_voltage_ratio IS
  'Locked healthy ratio of this string''s operating voltage to sibling peer median voltage (e.g. 0.70 for an 11-panel string beside 16-panel strings).';

COMMIT;
