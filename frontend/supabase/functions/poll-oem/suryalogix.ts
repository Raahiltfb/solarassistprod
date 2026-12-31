import {
  NormalizedStation,
  NormalizedDevice,
  NormalizedTelemetry,
  NormalizedStringTelemetry,
  NormalizedAlert,
  OemAdapter
} from "./types.ts";
import { translateAlert } from "./alarm_mappings.ts";

export interface SuryalogixPlantConfig {
  name: string;
  token: string;
  capacity_kwp: number;
}

export const KNOWN_SURYALOGIX_PLANTS: Record<string, SuryalogixPlantConfig> = {
  "VlpaWHZFU2ZtWE00YlFJMDZHQTlVdXUvdkMvWjM4c2oxNFlXVWJ3MnV4Yz0=": {
    name: "OMYA Inoj Car Port",
    token: "VlpaWHZFU2ZtWE00YlFJMDZHQTlVdXUvdkMvWjM4c2oxNFlXVWJ3MnV4Yz0=",
    capacity_kwp: 100.0
  },
  "RG9SK3RPbC8yV0o1ODR4U3kzZ2ZIaGF3ZDdPUTdhODF5d2xkL3ZJYW4rcz0=": {
    name: "OMYA Inoj Stockpile",
    token: "RG9SK3RPbC8yV0o1ODR4U3kzZ2ZIaGF3ZDdPUTdhODF5d2xkL3ZJYW4rcz0=",
    capacity_kwp: 500.0
  },
  "dHVSQWF5TVZoUHF3UmlZS2trUTk5b2YzN2Y2VGcyN2dvQktTMGU0SU5xQT0=": {
    name: "OMYA Inoj Warehouse",
    token: "dHVSQWF5TVZoUHF3UmlZS2trUTk5b2YzN2Y2VGcyN2dvQktTMGU0SU5xQT0=",
    capacity_kwp: 300.0
  }
};

export class SuryalogixAdapter implements OemAdapter {
  private secret: string;
  private apiUrl: string;
  private plantTokens: string[];
  private cache: Map<string, { timestamp: number; data: any }> = new Map();
  private lastCallTime: number = 0;
  private requestQueue: Promise<any> = Promise.resolve();

  constructor(options: {
    secret?: string;
    apiUrl?: string;
    plants?: Array<{ plant_id?: string; token?: string; name?: string }>;
  } = {}) {
    const getEnv = (k: string) => typeof Deno !== "undefined" ? Deno.env.get(k) : undefined;
    this.secret = options.secret || getEnv("SURYALOGIX_SECRET") || "cd8ae85e44e2ca7d997904893f8fb7fe";
    this.apiUrl = options.apiUrl || getEnv("SURYALOGIX_API_URL") || "https://cloud.suryalog.ae/api/get_datalog_v7.php";

    if (options.plants && options.plants.length > 0) {
      this.plantTokens = options.plants.map(p => p.token || p.plant_id || "").filter(Boolean);
    } else {
      this.plantTokens = Object.keys(KNOWN_SURYALOGIX_PLANTS);
    }
  }

  private async ratePacedFetch(url: string, payload: any): Promise<any> {
    const executeFetch = async () => {
      const minInterval = 6500; // 6.5s pacing to safely clear Suryalogix Result 8 rate limit
      for (let attempt = 0; attempt < 3; attempt++) {
        const elapsed = Date.now() - this.lastCallTime;
        if (elapsed < minInterval) {
          await new Promise(r => setTimeout(r, minInterval - elapsed));
        }
        this.lastCallTime = Date.now();

        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });

        if (!res.ok) {
          throw new Error(`Suryalogix HTTP error ${res.status}: ${res.statusText}`);
        }

        const json = await res.json();
        if (json?.result === 8 && attempt < 2) {
          console.warn(`Suryalogix rate limit (code 8) hit, retrying after 7.5s backoff...`);
          await new Promise(r => setTimeout(r, 7500));
          continue;
        }
        return json;
      }
      return { result: 8, cmsg: "Max retries exceeded" };
    };

    const next = this.requestQueue.then(executeFetch, executeFetch);
    this.requestQueue = next.catch(() => {});
    return next;
  }

  private async fetchPlantData(plantToken: string): Promise<any> {
    const cached = this.cache.get(plantToken);
    if (cached && Date.now() - cached.timestamp < 60000) {
      return cached.data;
    }

    const now = Math.floor(Date.now() / 1000);
    // Suryalogix get_datalog_v7 caps responses at 12 records (~1 hour at 5-min cadence) ascending from stime.
    // Query at most 2 windows (1h, then 3h) with max 2 pages so an offline plant never stalls poll-oem for 120s+.
    let latestData: Record<string, any> | null = null;
    for (const lookbackSecs of [3600, 10800]) {
      let stime = now - lookbackSecs;
      const merged: Record<string, any> = {};
      let hitRateLimit = false;

      for (let page = 0; page < 2; page++) {
        const payload = {
          secret: this.secret,
          plant: plantToken,
          format: "std",
          for: "data",
          stime: String(stime),
          etime: String(now)
        };

        const res = await this.ratePacedFetch(this.apiUrl, payload);
        if (res.result !== 0) {
          console.warn(`Suryalogix warning for plant ${plantToken}: ${res.cmsg} (code: ${res.result})`);
          if (res.result === 8) hitRateLimit = true;
          break;
        }

        const candidate = res.data;
        if (!candidate || typeof candidate !== "object") {
          break;
        }

        const keys = Object.keys(candidate).sort((a, b) => Number(a) - Number(b));
        if (keys.length === 0) {
          break;
        }

        for (const k of keys) {
          merged[k] = candidate[k];
        }

        const newestTs = Number(keys[keys.length - 1]);
        // Stop paging if we did not hit the 12-record cap OR we are already within 15 minutes of now
        if (keys.length < 12 || (now - newestTs) <= 900) {
          break;
        }
        stime = newestTs + 1;
      }

      if (Object.keys(merged).length > 0 || hitRateLimit) {
        latestData = Object.keys(merged).length > 0 ? merged : null;
        break;
      }
    }

    if (latestData) {
      this.cache.set(plantToken, { timestamp: Date.now(), data: latestData });
    }
    return latestData;
  }

  async listStations(): Promise<NormalizedStation[]> {
    return this.plantTokens.map(token => {
      const known = KNOWN_SURYALOGIX_PLANTS[token];
      return {
        plant_id: token,
        name: known ? known.name : `Suryalogix Plant ${token.slice(0, 8)}`,
        capacity_kwp: known ? known.capacity_kwp : 100.0,
        location: "India",
        timezone: "Asia/Kolkata",
        commissioned_on: "2024-01-01"
      };
    });
  }

  private getLatestInverterEntry(
    data: Record<string, any>
  ): { latestTs: string; entry: any } | null {
    const timestamps = Object.keys(data).sort((a, b) => Number(a) - Number(b));
    if (timestamps.length === 0) return null;
    for (let i = timestamps.length - 1; i >= 0; i--) {
      const ts = timestamps[i];
      const entry = data[ts];
      if (entry?.inverter && Object.keys(entry.inverter).length > 0) {
        return { latestTs: ts, entry };
      }
    }
    const fallbackTs = timestamps[timestamps.length - 1];
    return { latestTs: fallbackTs, entry: data[fallbackTs] };
  }

  async listDevices(plantId: string): Promise<NormalizedDevice[]> {
    const data = await this.fetchPlantData(plantId);
    if (!data || typeof data !== "object") return [];

    const resolved = this.getLatestInverterEntry(data);
    if (!resolved) return [];
    const { latestTs, entry } = resolved;
    const inverters = entry?.inverter || {};

    const devices: NormalizedDevice[] = [];
    for (const [invId, inv] of Object.entries<any>(inverters)) {
      const acCap = parseFloat(inv.AC_CAP) || 50.0;
      const serialNumber = inv.SL_NO || `${plantId}_${invId}`;
      const acPower = (parseFloat(inv.WT) || 0) / 1000.0;
      const dcPower = (parseFloat(inv.DC_W) || 0) / 1000.0;
      const isOnline = inv.inverter_status === 4 || acPower > 0 || dcPower > 0;

      // Count hardware channels based on this inverter's own MPPT registers first
      let stringCount = 0;
      const mppData = typeof inv.MPP_DATA === "string" ? (() => { try { return JSON.parse(inv.MPP_DATA); } catch { return {}; } })() : (inv.MPP_DATA || {});
      let mppSumW = 0;
      for (let i = 1; i <= 18; i++) {
        const mv = parseFloat(inv[`MPP_V${i}`]) || parseFloat(mppData[`v${i}`]) || 0;
        const mi = parseFloat(inv[`MPP_I${i}`]) || parseFloat(mppData[`i${i}`]) || 0;
        const mw = parseFloat(inv[`MPP_W${i}`]) || (mv * mi);
        if (mv > 0 || mi > 0) {
          stringCount = Math.max(stringCount, i);
          mppSumW += mw;
        }
      }

      // Only attribute an SMB box to THIS inverter if the SMB physically feeds THIS inverter
      // (i.e., inverter's own MPPT sum does not already account for its DC_W, and SMB matches inv index or DC_I)
      const invDcW = parseFloat(inv.DC_W) || 0;
      const invDcI = parseFloat(inv.DC_I) || 0;
      const matchedSmb = this.findMatchingSmb(entry?.smb, invId, invDcW, invDcI, mppSumW);
      if (matchedSmb) {
        for (let s = 1; s <= 20; s++) {
          if (parseFloat(matchedSmb.smb[`I${s}`]) > 0.05) {
            stringCount = Math.max(stringCount, s);
          }
        }
      }

      if (stringCount === 0) {
        stringCount = 2;
      }

      const deviceIsoTime = new Date(parseInt(latestTs, 10) * 1000).toISOString();
      const diffMins = (Date.now() - parseInt(latestTs, 10) * 1000) / 60000;
      const istHours = (new Date().getUTCHours() + 5.5 + new Date().getUTCMinutes() / 60) % 24;
      const isNighttime = istHours >= 17.5 || istHours < 6.0;

      const isGenerating = acPower > 0.05 || dcPower > 0.05;
      const isOnlineCode = inv.inverter_status === 4 || inv.inverter_status === "4" || inv.inverter_status === 8 || inv.inverter_status === "8";
      const isFault = inv.inverter_status === 5 || inv.inverter_status === "5";

      let effectiveStatus = "offline";
      if (diffMins >= 14 * 60) {
        effectiveStatus = "offline";
      } else if (isFault) {
        effectiveStatus = "fault";
      } else if (isGenerating) {
        effectiveStatus = "online";
      } else if (isNighttime) {
        effectiveStatus = "standby";
      } else if (diffMins > 120) {
        effectiveStatus = "offline";
      } else if (isOnlineCode) {
        effectiveStatus = "online";
      } else {
        effectiveStatus = "standby";
      }

      devices.push({
        oem_device_id: `${plantId}#${invId}`,
        model: inv.inverter_type || invId,
        serial_number: serialNumber,
        capacity_kw: acCap,
        string_count: stringCount,
        status: effectiveStatus,
        last_seen_at: deviceIsoTime,
        installed_on: "2024-01-01",
        modules_count: Math.round((acCap * 1000) / 540)
      });
    }

    return devices;
  }

  /**
   * Match an SMB (String Monitoring Box) in entry.smb exclusively to its true parent inverter.
   * Never attach an SMB box to inverters whose own MPPT registers already reconcile ~100% of DC_W
   * (e.g. Omya Warehouse I2..I5 are 50kW MPPT inverters, while S1 physically feeds 100kW I1).
   */
  private findMatchingSmb(
    smbMap: Record<string, any> | undefined,
    invId: string,
    invDcW: number,
    invDcI: number,
    mppSumW: number
  ): { key: string; smb: any } | null {
    if (!smbMap || typeof smbMap !== "object") return null;
    // If this inverter's own MPPT channels already account for >= 75% of its total DC power,
    // it has direct MPPT sensing and does NOT belong to a separate SMB combiner box.
    if (invDcW > 500 && mppSumW >= invDcW * 0.75) {
      return null;
    }

    const invNumMatch = invId.match(/(\d+)/);
    const invNum = invNumMatch ? invNumMatch[1] : null;

    for (const [smbKey, smb] of Object.entries<any>(smbMap)) {
      const smbV = parseFloat(smb?.V) || 0;
      const smbItot = parseFloat(smb?.ITOT) || 0;
      if (smbV <= 50 && smbItot <= 0.5) continue;

      const smbNumMatch = smbKey.match(/(\d+)/);
      const smbNum = smbNumMatch ? smbNumMatch[1] : null;
      const indexMatches = Boolean(invNum && smbNum && invNum === smbNum);
      const currentMatches =
        invDcI > 2.0 && smbItot > 2.0 && Math.abs(smbItot - invDcI) / Math.max(invDcI, smbItot) <= 0.30;

      if (indexMatches || currentMatches) {
        return { key: smbKey, smb };
      }
    }
    return null;
  }

  async fetchTelemetry(deviceId: string): Promise<[NormalizedTelemetry | null, NormalizedStringTelemetry[]]> {
    // deviceId format: `${plantId}#${invId}`
    const parts = deviceId.split("#");
    const plantId = parts[0];
    const invId = parts[1] || "I1";

    const data = await this.fetchPlantData(plantId);
    if (!data || typeof data !== "object") return [null, []];

    const resolved = this.getLatestInverterEntry(data);
    if (!resolved) return [null, []];
    const { latestTs, entry } = resolved;
    const inv = entry?.inverter?.[invId];

    if (!inv) return [null, []];

    const acPowerKw = (parseFloat(inv.WT) || 0) / 1000.0;
    const dcPowerKw = (parseFloat(inv.DC_W) || 0) / 1000.0;
    const acCap = parseFloat(inv.AC_CAP) || 50.0;
    const dailyKwhRaw = parseFloat(inv.KWH_Day) || (parseFloat(inv.WHDay) ? parseFloat(inv.WHDay) / 1000.0 : 0);
    // Solar sanity check: daily generation cannot exceed 12 kWh/kWp (e.g. 600 kWh for a 50 kW inverter)
    const dailyKwh = (dailyKwhRaw > 0 && dailyKwhRaw <= acCap * 12.0) ? dailyKwhRaw : (dailyKwhRaw > 0 && dailyKwhRaw <= 600 ? dailyKwhRaw : 0);
    const totalKwh = parseFloat(inv.WHTot) || 0;
    const specificYield = acCap > 0 ? dailyKwh / acCap : 0;
    const tempC = parseFloat(inv.TEMP_HS) || parseFloat(inv.TEMP_INT) || 35.0;
    const diffMins = (Date.now() - parseInt(latestTs, 10) * 1000) / 60000;
    const istHours = (new Date().getUTCHours() + 5.5 + new Date().getUTCMinutes() / 60) % 24;
    const isNighttime = istHours >= 17.5 || istHours < 6.0;
    const isGenerating = acPowerKw > 0.05 || dcPowerKw > 0.05;
    const isOnlineCode = inv.inverter_status === 4 || inv.inverter_status === "4" || inv.inverter_status === 8 || inv.inverter_status === "8";
    const isFault = inv.inverter_status === 5 || inv.inverter_status === "5";
    const isFresh = diffMins <= 120;
    const isOnline = !isFault && (isGenerating || (isFresh && isOnlineCode));
    const efficiency = dcPowerKw > 0 ? Math.min(100, Math.max(0, (acPowerKw / dcPowerKw) * 100)) : (isOnline ? 97.0 : 0);
    const isoTime = new Date(parseInt(latestTs, 10) * 1000).toISOString();

    const addon = typeof inv.ADDON_DATA === "object" ? inv.ADDON_DATA : {};

    const telemetry: NormalizedTelemetry = {
      timestamp: isoTime,
      ac_power_kw: acPowerKw,
      dc_power_kw: dcPowerKw,
      energy_kwh: totalKwh,
      efficiency_pct: efficiency,
      temperature_c: tempC,
      daily_generation_kwh: dailyKwh,
      total_generation_kwh: totalKwh,
      specific_yield: specificYield,
      online_status: isOnline,
      last_update: isoTime,
      frequency_hz: parseFloat(inv.FREQ) || 50.0,
      power_factor: parseFloat(inv.PFT) || 1.0,
      reactive_power_kvar: (parseFloat(inv.VART) || 0) / 1000.0,
      apparent_power_kva: (parseFloat(inv.VAT) || 0) / 1000.0,
      voltage_r_v: parseFloat(addon.V1) || parseFloat(inv.VT) || null,
      voltage_s_v: parseFloat(addon.V2) || parseFloat(inv.VT) || null,
      voltage_t_v: parseFloat(addon.V3) || parseFloat(inv.VT) || null,
      current_r_a: parseFloat(addon.I1) || (parseFloat(inv.IT) ? parseFloat(inv.IT) / 3.0 : null),
      current_s_a: parseFloat(addon.I2) || (parseFloat(inv.IT) ? parseFloat(inv.IT) / 3.0 : null),
      current_t_a: parseFloat(addon.I3) || (parseFloat(inv.IT) ? parseFloat(inv.IT) / 3.0 : null),
      metrics: {
        raw_suryalog_status: inv.suryalog_status,
        raw_inverter_status: inv.inverter_status,
        run_hours: inv.RUN_HOURS,
        temp_int: inv.TEMP_INT,
        temp_hs: inv.TEMP_HS,
        day_pr: inv.Day_PR,
        w1: inv.W1,
        w2: inv.W2,
        w3: inv.W3
      }
    };

    // Extract individual string/MPPT metrics preserving exact hardware channel indices.
    // CRITICAL: Always emit 0V/0A readings for channels 1..18 (or SMB 1..20) so sync.ts records
    // genuine disconnects/blown fuses on already-registered strings (while ignoring never-active slots).
    const stringTelemetries: NormalizedStringTelemetry[] = [];
    const mppData = typeof inv.MPP_DATA === "string" ? (() => { try { return JSON.parse(inv.MPP_DATA); } catch { return {}; } })() : (inv.MPP_DATA || {});

    const invDcW = parseFloat(inv.DC_W) || 0;
    const invDcI = parseFloat(inv.DC_I) || 0;
    let mppSumW = 0;
    const mppCandidates: NormalizedStringTelemetry[] = [];

    for (let i = 1; i <= 18; i++) {
      const v = parseFloat(inv[`MPP_V${i}`]) || parseFloat(mppData[`v${i}`]) || 0;
      const c = parseFloat(inv[`MPP_I${i}`]) || parseFloat(mppData[`i${i}`]) || 0;
      const w = parseFloat(inv[`MPP_W${i}`]) || (v * c);
      mppSumW += w;
      const pKw = Math.round((w / 1000.0) * 1000) / 1000;
      mppCandidates.push({
        string_index: i,
        voltage_v: Math.round(v * 100) / 100,
        current_a: Math.round(c * 100) / 100,
        power_kw: pKw,
        status: pKw > 0.05 ? "normal" : (v > 20.0 ? "low_current" : "offline"),
        metrics: { mppt_channel: i, raw_w: w }
      });
    }

    // Check if an SMB (String Monitoring Box) physically feeds THIS specific inverter (e.g. Omya Warehouse S1 -> I1).
    // If matched, report the SMB's 20 clean individual string channels exclusively (never mixing 2x combined MPPTs
    // with 1x SMB strings, and NEVER overwriting a dead MPPT or copying S1 onto unrelated inverters I2..I5!).
    const matchedSmb = this.findMatchingSmb(entry?.smb, invId, invDcW, invDcI, mppSumW);
    if (matchedSmb) {
      const smbV = Math.round((parseFloat(matchedSmb.smb.V) || parseFloat(inv.DC_V) || 0) * 100) / 100;
      for (let s = 1; s <= 20; s++) {
        const sI = Math.round((parseFloat(matchedSmb.smb[`I${s}`]) || 0) * 100) / 100;
        const sKw = Math.round(((smbV * sI) / 1000.0) * 1000) / 1000;
        stringTelemetries.push({
          string_index: s,
          voltage_v: smbV,
          current_a: sI,
          power_kw: sKw,
          status: sKw > 0.05 ? "normal" : (smbV > 20.0 ? "low_current" : "offline"),
          metrics: { smb_channel: s, smb_box: matchedSmb.key }
        });
      }
    } else {
      stringTelemetries.push(...mppCandidates);
    }

    return [telemetry, stringTelemetries];
  }

  async fetchAlerts(plantId: string): Promise<NormalizedAlert[]> {
    const data = await this.fetchPlantData(plantId);
    if (!data || typeof data !== "object") return [];

    const resolved = this.getLatestInverterEntry(data);
    if (!resolved) return [];
    const { latestTs, entry } = resolved;
    const inverters = entry?.inverter || {};
    const isoTime = new Date(parseInt(latestTs, 10) * 1000).toISOString();

    const alerts: NormalizedAlert[] = [];

    for (const [invId, inv] of Object.entries<any>(inverters)) {
      const invStatus = parseInt(inv.inverter_status, 10);
      const suryalogStatus = parseInt(inv.suryalog_status, 10);
      const tempHs = parseFloat(inv.TEMP_HS) || 0;

      if (suryalogStatus === 0) {
        const tr = translateAlert("suryalogix", "ERR_COMM_DOWN", "Inverter Communication Lost");
        alerts.push({
          code: "ERR_COMM_DOWN",
          title: tr.title,
          description: `Inverter ${invId} lost communication with logger.`,
          severity: tr.severity,
          triggered_at: isoTime,
          alarm_code: "ERR_COMM_DOWN",
          oem: "suryalogix",
          category: tr.category,
          is_auto_resolvable: tr.is_auto_resolvable,
          requires_technician: tr.requires_technician,
          recommended_action: tr.recommended_action
        });
      }

      if (invStatus === 5) {
        const tr = translateAlert("suryalogix", "INV_STATUS_FAULT", "Inverter General Fault");
        alerts.push({
          code: "INV_STATUS_FAULT",
          title: tr.title,
          description: `Inverter ${invId} tripped into fault state (status code 5).`,
          severity: tr.severity,
          triggered_at: isoTime,
          alarm_code: "INV_STATUS_FAULT",
          oem: "suryalogix",
          category: tr.category,
          is_auto_resolvable: tr.is_auto_resolvable,
          requires_technician: tr.requires_technician,
          recommended_action: tr.recommended_action
        });
      }

      if (invStatus === 6) {
        const tr = translateAlert("suryalogix", "INV_STATUS_DERATING", "Inverter Thermal or Power Derating");
        alerts.push({
          code: "INV_STATUS_DERATING",
          title: tr.title,
          description: `Inverter ${invId} operating under active power derating.`,
          severity: tr.severity,
          triggered_at: isoTime,
          alarm_code: "INV_STATUS_DERATING",
          oem: "suryalogix",
          category: tr.category,
          is_auto_resolvable: tr.is_auto_resolvable,
          requires_technician: tr.requires_technician,
          recommended_action: tr.recommended_action
        });
      }

      if (tempHs > 80) {
        const tr = translateAlert("suryalogix", "OVER_TEMP", "Heatsink / Cabinet Over Temperature");
        alerts.push({
          code: "OVER_TEMP",
          title: tr.title,
          description: `Inverter ${invId} heatsink temperature is ${tempHs}°C (> 80°C threshold).`,
          severity: tr.severity,
          triggered_at: isoTime,
          alarm_code: "OVER_TEMP",
          oem: "suryalogix",
          category: tr.category,
          is_auto_resolvable: tr.is_auto_resolvable,
          requires_technician: tr.requires_technician,
          recommended_action: tr.recommended_action
        });
      }
    }

    return alerts;
  }
}

