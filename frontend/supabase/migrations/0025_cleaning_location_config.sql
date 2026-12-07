-- SolarAssist Migration 0025: Custom Operational Configuration for Cleaning Location Groups
-- Allows configuring crew size (people required), multi-day duration, cycle interval, allowed weekdays,
-- preferred time window, water source notes, and equipment requirements at the location group level.

alter table public.cleaning_locations
  add column if not exists required_technicians integer not null default 2,
  add column if not exists estimated_duration_days numeric(4,1) not null default 1,
  add column if not exists cleaning_cycle_days integer not null default 15,
  add column if not exists allowed_weekdays integer[] not null default '{1,2,3,4,5,6}',
  add column if not exists preferred_time_window text,
  add column if not exists water_source_notes text,
  add column if not exists equipment_requirements text;

-- Pre-configure Omya group per operational requirements (4 people, 6 days)
update public.cleaning_locations
set
  required_technicians = 4,
  estimated_duration_days = 6,
  updated_at = now()
where lower(name) = 'omya';
