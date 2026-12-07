import type { OemAdapter, NormalizedDevice, NormalizedTelemetry, NormalizedAlert } from "../types";

const API_URL = process.env.SURYALOGIX_API_URL || "https://cloud.suryalog.ae/api/get_datalog_v7.php";
const SECRET = process.env.SURYALOGIX_SECRET || "cd8ae85e44e2ca7d997904893f8fb7fe";

async function fetchLatestPlantSnapshot(plantId: string): Promise<Record<string, any> | null> {
  const now = Math.floor(Date.now() / 1000);
  for (const lookbackSecs of [2100, 3600, 7200, 14400]) {
    let stime = now - lookbackSecs;
    const merged: Record<string, any> = {};

    for (let page = 0; page < 4; page++) {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          secret: SECRET,
          plant: plantId,
          format: "std",
          for: "data",
          stime: String(stime),
          etime: String(now),
        }),
      });
      if (!res.ok) break;
      const json = await res.json();
      if (json.result !== 0 || !json.data || typeof json.data !== "object") break;

      const keys = Object.keys(json.data).sort((a, b) => Number(a) - Number(b));
      if (keys.length === 0) break;

      for (const k of keys) merged[k] = json.data[k];
      const newestTs = Number(keys[keys.length - 1]);
      if (keys.length < 12 || (now - newestTs) <= 900) break;
      stime = newestTs + 1;
    }

    if (Object.keys(merged).length > 0) return merged;
  }
  return null;
}

export const suryalogixAdapter: OemAdapter = {
  provider: "suryalogix",
  async listDevices(plantId: string): Promise<NormalizedDevice[]> {
    const data = await fetchLatestPlantSnapshot(plantId);
    if (!data) return [];

    const timestamps = Object.keys(data).sort((a, b) => Number(a) - Number(b));
    if (timestamps.length === 0) return [];
    const latestTs = timestamps[timestamps.length - 1];
    const inverters = data[latestTs]?.inverter || {};

    return Object.entries<any>(inverters).map(([invId, inv]) => ({
      oem_device_id: `${plantId}#${invId}`,
      model: String(inv.inverter_type || invId),
      serial_number: String(inv.SL_NO || `${plantId}_${invId}`),
      capacity_kw: Number(inv.AC_CAP || 50),
      string_count: 4,
      installed_on: "2024-01-01",
    }));
  },
  async fetchTelemetry(deviceId: string): Promise<NormalizedTelemetry[]> {
    const parts = deviceId.split("#");
    const plantId = parts[0];
    const invId = parts[1] || "I1";

    const data = await fetchLatestPlantSnapshot(plantId);
    if (!data) return [];

    const timestamps = Object.keys(data).sort((a, b) => Number(a) - Number(b));
    if (timestamps.length === 0) return [];
    const latestTs = timestamps[timestamps.length - 1];
    const inv = data[latestTs]?.inverter?.[invId];
    if (!inv) return [];

    const acPower = (Number(inv.WT) || 0) / 1000.0;
    const dcPower = (Number(inv.DC_W) || 0) / 1000.0;
    const isOnline = inv.inverter_status === 4 || acPower > 0 || dcPower > 0;

    return [{
      oem_device_id: deviceId,
      timestamp: new Date(parseInt(latestTs, 10) * 1000).toISOString(),
      ac_power_kw: acPower,
      dc_power_kw: dcPower,
      energy_kwh: Number(inv.KWH_Day || 0),
      efficiency_pct: dcPower > 0 ? Math.min(100, Math.max(0, (acPower / dcPower) * 100)) : 97,
      temperature_c: Number(inv.TEMP_HS || inv.TEMP_INT || 35),
      status: isOnline ? "online" : (inv.inverter_status === 5 ? "fault" : "offline"),
      fault_codes: [],
    }];
  },
  async fetchAlerts(): Promise<NormalizedAlert[]> {
    return [];
  },
};

