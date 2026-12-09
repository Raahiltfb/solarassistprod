-- Migration 0031: Allow Senior Technicians to submit cleaning logs alongside Admins and Field Technicians

DROP POLICY IF EXISTS cln_insert ON public.cleaning_logs;
CREATE POLICY cln_insert ON public.cleaning_logs FOR INSERT WITH CHECK (
  public.is_super_admin()
  OR (
    public.current_role() IN ('epc_admin', 'senior_technician', 'technician')
    AND EXISTS (
      SELECT 1 FROM public.sites s
      WHERE s.id = site_id AND s.org_id = public.current_org()
    )
  )
);

NOTIFY pgrst, 'reload schema';
