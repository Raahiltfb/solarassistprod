export interface ContractCleaningQuota {
  contractId: string;
  contractNumber: string;
  siteId: string;
  siteName?: string;
  startDate: string;
  endDate: string;
  contracted: number;
  completed: number;
  pending: number;
  pct: number;
}

export function computeContractCleaningQuota(
  contract: {
    id: string;
    contract_number: string;
    site_id: string;
    start_date: string;
    end_date: string;
    contracted_cleanings_count?: number | null;
    sites?: { name?: string | null } | null;
  },
  cleaningLogs: Array<{
    site_id: string;
    performed_at: string;
    attempt_status?: string | null;
    is_cycle_complete?: boolean | null;
  }>
): ContractCleaningQuota {
  const contracted = Math.max(0, Number(contract.contracted_cleanings_count ?? 24));
  const startStr = String(contract.start_date || "").slice(0, 10);
  const endStr = String(contract.end_date || "").slice(0, 10);

  const completed = cleaningLogs.filter((log) => {
    if (log.site_id !== contract.site_id) return false;
    if (log.attempt_status === "attempted_not_completed") return false;
    if (log.is_cycle_complete === false) return false;
    const d = String(log.performed_at || "").slice(0, 10);
    if (!d) return false;
    if (startStr && d < startStr) return false;
    if (endStr && d > endStr) return false;
    return true;
  }).length;

  const pending = Math.max(0, contracted - completed);
  const pct = contracted > 0 ? Math.min(100, Math.round((completed / contracted) * 100)) : 0;

  return {
    contractId: contract.id,
    contractNumber: contract.contract_number,
    siteId: contract.site_id,
    siteName: contract.sites?.name ?? undefined,
    startDate: startStr,
    endDate: endStr,
    contracted,
    completed,
    pending,
    pct,
  };
}
