-- Migration 0030: Contract Cleaning Quota & Client Technician/Visit Requests

ALTER TABLE public.contracts
  ADD COLUMN IF NOT EXISTS contracted_cleanings_count integer NOT NULL DEFAULT 24;

ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS request_source text NOT NULL DEFAULT 'internal',
  ADD COLUMN IF NOT EXISTS requested_visit_type text,
  ADD COLUMN IF NOT EXISTS requested_preferred_date date,
  ADD COLUMN IF NOT EXISTS requester_phone text;

CREATE INDEX IF NOT EXISTS idx_tickets_request_source
  ON public.tickets(request_source)
  WHERE request_source = 'client_portal';

DROP POLICY IF EXISTS isolate_demo_org_contracts ON public.contracts;
CREATE POLICY isolate_demo_org_contracts ON public.contracts
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = contracts.site_id
        AND (
          (s.org_id = 'd0000000-0000-4000-a000-000000000001'::uuid
            AND (SELECT p.org_id FROM public.profiles p WHERE p.id = auth.uid()) = 'd0000000-0000-4000-a000-000000000001'::uuid)
          OR
          (s.org_id IS DISTINCT FROM 'd0000000-0000-4000-a000-000000000001'::uuid
            AND (SELECT p.org_id FROM public.profiles p WHERE p.id = auth.uid()) IS DISTINCT FROM 'd0000000-0000-4000-a000-000000000001'::uuid)
        )
    )
  );

NOTIFY pgrst, 'reload schema';
