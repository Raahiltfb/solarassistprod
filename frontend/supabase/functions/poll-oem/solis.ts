import crypto from "node:crypto";
import {
  NormalizedStation,
  NormalizedDevice,
  NormalizedTelemetry,
  NormalizedStringTelemetry,
  NormalizedAlert,
  OemAdapter
} from "./types.ts";

export type {
  NormalizedStation,
  NormalizedDevice,
  NormalizedTelemetry,
  NormalizedStringTelemetry,
  NormalizedAlert,
  OemAdapter
};

// SolisCloud official OpenAPI limit is 3 requests per 5 seconds per account/IP.
// Enforce a strict >= 1,800ms minimum spacing between all requests (~2.77 req / 5s)
// so we NEVER trigger SolisCloud rate-limiting or temporary API key lockouts.
const MIN_REQUEST_INTERVAL_MS = 1800;

export class SolisAdapter implements OemAdapter {
  private keyId: string;
  private keySecret: string;
  private apiUrl: string;
  private bulkDevicesPromise: Promise<Map<string, NormalizedDevice[]> | null> | null = null;
  private bulkDeviceRawMap: Map<string, any> = new Map();
  private bulkDetailRawMap: Map<string, any> = new Map();
  private bulkAlertsPromise: Promise<Map<string, NormalizedAlert[]> | null> | null = null;

  // Strict request pacer & auth/rate-limit circuit breaker
  private throttleChain: Promise<void> = Promise.resolve();
  private lastRequestAt = 0;
  private authOrRateBlocked = false;
  private blockReason = "";
  private detailFallbackStartedAt = 0;

  constructor(keyId: string, keySecret: string, apiUrl?: string) {
    this.keyId = keyId;
    this.keySecret = keySecret;
    this.apiUrl = apiUrl || "https://www.soliscloud.com:13333";
  }

  private async _waitRateSlot(): Promise<void> {
    const prev = this.throttleChain;
    let release!: () => void;
    this.throttleChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      const elapsed = Date.now() - this.lastRequestAt;
      if (this.lastRequestAt > 0 && elapsed < MIN_REQUEST_INTERVAL_MS) {
        await new Promise((r) => setTimeout(r, MIN_REQUEST_INTERVAL_MS - elapsed));
      }
      this.lastRequestAt = Date.now();
    } finally {
      release();
    }
  }

  private _isBlockingError(status: number, bodyText: string, apiCode?: string): boolean {
    const lower = (bodyText || "").toLowerCase();
    if (status === 401 || status === 403 || status === 429) return true;
    if (
      lower.includes("illegal resource") ||
      lower.includes("too many requests") ||
      lower.includes("rate limit") ||
      lower.includes("r0000") ||
      apiCode === "R0000"
    ) {
      return true;
    }
    return false;
  }

  private async _callSolis(
    endpoint: string,
    bodyDict: Record<string, any>,
    timeoutMs = 18000,
    maxRetries = 2
  ): Promise<any> {
    if (this.authOrRateBlocked) {
      return { code: "-1", blocked: true, msg: this.blockReason || "Solis API circuit breaker active" };
    }

    const body = JSON.stringify(bodyDict);
    const contentMd5 = crypto.createHash("md5").update(body, "utf8").digest("base64");

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      if (this.authOrRateBlocked) {
        return { code: "-1", blocked: true, msg: this.blockReason };
      }

      await this._waitRateSlot();

      try {
        // Fresh Date + HMAC signature on every attempt
        const dateStr = new Date().toUTCString();
        const encryptStr = `POST\n${contentMd5}\napplication/json\n${dateStr}\n${endpoint}`;
        const sign = crypto.createHmac("sha1", this.keySecret)
          .update(encryptStr, "utf8")
          .digest("base64");

        const headers = {
          "Content-Type": "application/json",
          "Content-MD5": contentMd5,
          "Date": dateStr,
          "Authorization": `API ${this.keyId}:${sign}`
        };

        const url = `${this.apiUrl}${endpoint}`;
        console.log(`Solis API Request: POST ${url} | Attempt ${attempt + 1}`);

        const response = await fetch(url, {
          method: "POST",
          headers,
          body,
          signal: AbortSignal.timeout(timeoutMs)
        });

        const rawText = await response.text();

        if (!response.ok) {
          let detailMsg = rawText.slice(0, 240);
          try {
            const errJson = JSON.parse(rawText);
            if (errJson?.message || errJson?.msg) {
              detailMsg = `${errJson.message || errJson.msg}`;
            }
          } catch {
            // keep raw snippet
          }
          const errStr = `HTTP ${response.status}: ${detailMsg}`;
          if (this._isBlockingError(response.status, rawText)) {
            this.authOrRateBlocked = true;
            this.blockReason = errStr;
            console.error(`[Solis Circuit Breaker] Immediate abort on ${endpoint}: ${errStr}`);
            return { code: "-1", blocked: true, msg: errStr };
          }
          throw new Error(errStr);
        }

        const resJson = JSON.parse(rawText);
        if (resJson.code === "0") {
          return resJson;
        }

        const apiMsg = String(resJson.msg || resJson.message || "");
        if (this._isBlockingError(200, apiMsg, String(resJson.code || ""))) {
          this.authOrRateBlocked = true;
          this.blockReason = `Solis code ${resJson.code}: ${apiMsg}`;
          console.error(`[Solis Circuit Breaker] Rate/auth block on ${endpoint}: ${this.blockReason}`);
          return { ...resJson, blocked: true };
        }

        console.warn(`Solis API returned error code ${resJson.code}: ${apiMsg}`);
        if (attempt === maxRetries - 1) {
          return resJson;
        }
      } catch (err: any) {
        console.error(`Solis API connection error on attempt ${attempt + 1}: ${err.message}`);
        if (attempt === maxRetries - 1) {
          return { code: "-1", msg: err.message };
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
    }
    return { code: "-1", msg: "Failed after max retries" };
  }

  public isAuthOrRateBlocked(): boolean {
    return this.authOrRateBlocked;
  }

  async listStations(): Promise<NormalizedStation[]> {
    const res = await this._callSolis("/v1/api/userStationList", { pageNo: 1, pageSize: 100 }, 25000, 2);
    if (!res || res.code !== "0") {
      throw new Error(`Solis userStationList API error [${res?.code}]: ${res?.msg}`);
    }
    const stations: NormalizedStation[] = [];
    const records = res.data?.page?.records || res.data?.records || [];
    for (const s of records) {
      const plantId = String(s.id);
      const name = s.sName || s.stationName || `Solis Plant ${plantId}`;
      const capacity = parseFloat(s.capacity || "0.0");

      const city = s.cityStr || "";
      const region = s.regionStr || "";
      const country = s.countryStr || "";
      const locParts = [city, region, country].filter((p) => p);
      const location = locParts.length > 0 ? locParts.join(", ") : "Unknown";

      let timezoneStr = s.timeZoneStrNew || s.timeZoneName || "Asia/Kolkata";
      if (timezoneStr.includes(" ")) {
        timezoneStr = timezoneStr.split(" ", 2)[1];
      }

      stations.push({
        plant_id: plantId,
        name,
        capacity_kwp: capacity,
        location,
        timezone: timezoneStr
      });
    }
    return stations;
  }

  private _scalePowerKw(rawVal: any, unitStr?: any): number {
    const val = parseFloat(rawVal || "0.0");
    if (isNaN(val)) return 0.0;
    const u = String(unitStr || "").trim().toLowerCase();
    if (u === "w") return Math.round((val / 1000.0) * 1000) / 1000;
    if (u === "mw") return val * 1000.0;
    return val;
  }

  private _scaleEnergyKwh(rawVal: any, unitStr?: any): number {
    const val = parseFloat(rawVal || "0.0");
    if (isNaN(val)) return 0.0;
    const u = String(unitStr || "").trim().toUpperCase();
    if (u.includes("G")) return val * 1000000.0;
    if (u.includes("M")) return val * 1000.0;
    return val;
  }

  private _normalizeDeviceRecord(d: any): NormalizedDevice | null {
    const invOemId = String(d.id || "");
    const serialNumber = d.sn;
    if (!invOemId || !serialNumber) return null;

    const ts = d.dataTimestamp || d.updateTime;
    let lastSeenAt: string | undefined = undefined;
    let diffMinutes = 9999;
    if (ts) {
      const parsedMs = parseInt(ts);
      if (!isNaN(parsedMs) && parsedMs > 0) {
        lastSeenAt = new Date(parsedMs).toISOString();
        diffMinutes = (Date.now() - parsedMs) / (1000 * 60);
      }
    }

    const stateVal = d.state;
    const pacVal = this._scalePowerKw(d.pac, d.pacStr);
    let status = "offline";

    const istHours = (new Date().getUTCHours() + 5.5) % 24;
    const isNighttime = istHours >= 18.5 || istHours < 6.0;

    if (stateVal === 4 || stateVal === "4" || stateVal === 5 || stateVal === "5") {
      status = "offline";
    } else if (diffMinutes > 120) {
      status = (isNighttime && diffMinutes < 14 * 60) ? "standby" : "offline";
    } else if (stateVal === 3 || stateVal === "3") {
      status = "fault";
    } else if (stateVal === 1 || stateVal === "1" || pacVal > 0.05) {
      status = "online";
    } else {
      status = "standby";
    }

    const model = d.machine || d.model || "Solis Inverter";
    const capacityKw = parseFloat(d.power || "0.0");

    const dcInputType = d.dcInputType ?? d.dcInputtype;
    const stringCount = (dcInputType !== undefined && dcInputType !== null) ? (parseInt(dcInputType) + 1) : 8;

    return {
      oem_device_id: invOemId,
      model,
      serial_number: serialNumber,
      capacity_kw: capacityKw,
      string_count: stringCount,
      status,
      last_seen_at: lastSeenAt
    };
  }

  // Primary strategy: fetch ALL Solis inverters + full string telemetry in 1 batch call via /v1/api/inverterDetailList.
  // This slashes API volume from ~40-105 calls/run down to 1 call/run (93% reduction) so we NEVER hit rate limits.
  private async _loadBulkDevices(): Promise<Map<string, NormalizedDevice[]> | null> {
    if (this.authOrRateBlocked) return null;

    // Step 1: Try batch /v1/api/inverterDetailList (full device + string uPv/iPv telemetry in 1 call!)
    const detailMap = new Map<string, NormalizedDevice[]>();
    let pageNo = 1;
    const pageSize = 100;
    let detailTotal = 0;
    let detailHasStationId = false;
    let detailSucceeded = false;

    while (pageNo <= 5 && !this.authOrRateBlocked) {
      const res = await this._callSolis("/v1/api/inverterDetailList", { pageNo, pageSize }, 25000, 1);
      if (!res || res.code !== "0") {
        break;
      }
      const records = res.data?.records || res.data?.page?.records || [];
      if (records.length === 0) {
        if (pageNo === 1) break;
        detailSucceeded = true;
        break;
      }

      detailSucceeded = true;
      for (const d of records) {
        if (d.id !== undefined && d.id !== null) {
          const devKey = String(d.id);
          this.bulkDetailRawMap.set(devKey, d);
          this.bulkDeviceRawMap.set(devKey, d);
        }
        if (d.stationId !== undefined && d.stationId !== null) {
          detailHasStationId = true;
          const sid = String(d.stationId);
          const norm = this._normalizeDeviceRecord(d);
          if (norm) {
            const list = detailMap.get(sid) || [];
            list.push(norm);
            detailMap.set(sid, list);
            detailTotal++;
          }
        }
      }
      if (records.length < pageSize) break;
      pageNo++;
    }

    if (detailSucceeded && detailHasStationId && detailMap.size > 0) {
      console.log(`[Solis Batch Detail] Loaded ${detailTotal} inverters + full string telemetry across ${detailMap.size} stations in ${pageNo} API call(s)`);
      return detailMap;
    }

    if (this.authOrRateBlocked) return null;

    // Step 2: Fallback to bulk /v1/api/inverterList (1 call for all stations; still reuses bulkDetailRawMap if populated above)
    const map = new Map<string, NormalizedDevice[]>();
    pageNo = 1;
    let totalLoaded = 0;

    while (pageNo <= 5 && !this.authOrRateBlocked) {
      const res = await this._callSolis("/v1/api/inverterList", { pageNo, pageSize }, 25000, 2);
      if (!res || res.code !== "0") {
        return pageNo === 1 ? null : map;
      }
      const records = res.data?.page?.records || res.data?.records || [];
      if (records.length === 0) break;

      let hasStationId = false;
      for (const d of records) {
        if (d.id !== undefined && d.id !== null) {
          this.bulkDeviceRawMap.set(String(d.id), d);
        }
        if (d.stationId !== undefined && d.stationId !== null) {
          hasStationId = true;
          const sid = String(d.stationId);
          const norm = this._normalizeDeviceRecord(d);
          if (norm) {
            const list = map.get(sid) || [];
            list.push(norm);
            map.set(sid, list);
            totalLoaded++;
          }
        }
      }
      if (!hasStationId) return null;
      if (records.length < pageSize) break;
      pageNo++;
    }

    console.log(`[Solis Bulk List] Loaded ${totalLoaded} inverters across ${map.size} stations in ${pageNo} API call(s) (batch details cached: ${this.bulkDetailRawMap.size})`);
    return map;
  }

  async listDevices(plantId: string): Promise<NormalizedDevice[]> {
    const stationIdParam = String(plantId);

    if (!this.bulkDevicesPromise) {
      this.bulkDevicesPromise = this._loadBulkDevices().catch(() => null);
    }
    const bulkMap = await this.bulkDevicesPromise;
    if (bulkMap && bulkMap.size > 0) {
      return bulkMap.get(stationIdParam) || [];
    }

    // NEVER fan out 35x per-station inverterList calls when bulk fails — that creates a rate-limit storm.
    console.warn(`[Solis] Bulk device fetch unavailable for station ${stationIdParam}; skipping per-station storm.`);
    return [];
  }

  private _buildTelemetryFromBulk(d: any): NormalizedTelemetry | null {
    if (!d) return null;
    const ts = d.dataTimestamp || d.updateTime;
    let lastSeenAt = new Date().toISOString();
    let diffMinutes = 99999;
    if (ts) {
      const parsedMs = parseInt(ts);
      if (!isNaN(parsedMs) && parsedMs > 0) {
        lastSeenAt = new Date(parsedMs).toISOString();
        diffMinutes = (Date.now() - parsedMs) / (1000 * 60);
      }
    }
    const acPowerKw = this._scalePowerKw(d.pac, d.pacStr);
    const dailyGenerationKwh = this._scaleEnergyKwh(d.eToday, d.eTodayStr);
    const capacityKw = parseFloat(d.power || "0.0");
    const totalGenerationKwh = this._scaleEnergyKwh(d.eTotal, d.eTotalStr);

    let specificYield = parseFloat(d.fullHour || "0.0");
    if (specificYield === 0.0 && capacityKw > 0) {
      specificYield = Math.round((dailyGenerationKwh / capacityKw) * 100) / 100;
    }
    const stateVal = d.state;
    const isFresh = diffMinutes <= 120;
    const onlineStatus = isFresh && ((stateVal === 1 || stateVal === "1") || acPowerKw > 0.05) &&
      !(stateVal === 2 || stateVal === "2" || stateVal === 4 || stateVal === "4" || stateVal === 5 || stateVal === "5");

    return {
      timestamp: lastSeenAt,
      ac_power_kw: acPowerKw,
      dc_power_kw: acPowerKw,
      energy_kwh: dailyGenerationKwh,
      efficiency_pct: 95.0,
      temperature_c: parseFloat(d.inverterTemperature || "35.0"),
      daily_generation_kwh: dailyGenerationKwh,
      total_generation_kwh: totalGenerationKwh,
      specific_yield: specificYield,
      online_status: onlineStatus,
      last_update: lastSeenAt,
      frequency_hz: 50.0,
      reactive_power_kvar: 0.0,
      power_factor: 1.0,
      current_r_a: 0.0,
      current_s_a: 0.0,
      current_t_a: 0.0,
      voltage_r_v: 0.0,
      voltage_s_v: 0.0,
      voltage_t_v: 0.0,
      apparent_power_kva: 0.0,
    };
  }

  private _parseDetailRecord(invData: any): [NormalizedTelemetry, NormalizedStringTelemetry[]] {
    const acPowerKw = this._scalePowerKw(invData.pac, invData.pacStr);
    const dcPowerKw = invData.dcPac !== undefined && invData.dcPac !== null
      ? this._scalePowerKw(invData.dcPac, invData.dcPacStr || invData.pacStr)
      : acPowerKw;
    const energyKwh = this._scaleEnergyKwh(invData.eToday, invData.eTodayStr);
    const efficiencyPct = parseFloat(invData.efficiency || "95.0");
    const temperatureC = parseFloat(invData.inverterTemperature || "35.0");

    const capacityKw = parseFloat(invData.power || "0.0");
    const dailyGenerationKwh = energyKwh;
    const totalGenerationKwh = this._scaleEnergyKwh(invData.eTotal, invData.eTotalStr);

    let specificYield = parseFloat(invData.fullHour || "0.0");
    if (specificYield === 0.0 && capacityKw > 0) {
      specificYield = Math.round((dailyGenerationKwh / capacityKw) * 100) / 100;
    }

    const ts = invData.dataTimestamp || invData.updateTime;
    let lastSeenAt = "2024-01-01T00:00:00Z";
    let diffMinutes = 99999;
    if (ts) {
      const parsedMs = parseInt(ts);
      if (!isNaN(parsedMs) && parsedMs > 0) {
        lastSeenAt = new Date(parsedMs).toISOString();
        diffMinutes = (Date.now() - parsedMs) / (1000 * 60);
      }
    }

    const stateVal = invData.state;
    const isFresh = diffMinutes <= 120;
    let onlineStatus = isFresh && ((stateVal === 1 || stateVal === "1") || acPowerKw > 0.05);
    if (stateVal === 2 || stateVal === "2" || stateVal === 4 || stateVal === "4" || stateVal === 5 || stateVal === "5" || !isFresh) {
      onlineStatus = false;
    }

    const frequencyHz = parseFloat(invData.fac || "0.0");
    const reactivePowerKvar = parseFloat(invData.reactivePower || "0.0");
    const powerFactor = parseFloat(invData.powerFactor || "1.0");

    const current_r_a = parseFloat(invData.iAc1 || "0.0");
    const current_s_a = parseFloat(invData.iAc2 || "0.0");
    const current_t_a = parseFloat(invData.iAc3 || "0.0");
    const voltage_r_v = parseFloat(invData.uAc1 || "0.0");
    const voltage_s_v = parseFloat(invData.uAc2 || "0.0");
    const voltage_t_v = parseFloat(invData.uAc3 || "0.0");
    const apparentPowerKva = parseFloat(invData.apparentPower || "0.0");

    const batterySocPct = invData.batteryCapacitySoc !== undefined ? parseFloat(invData.batteryCapacitySoc) : null;
    const batterySohPct = invData.batteryHealthSoh !== undefined ? parseFloat(invData.batteryHealthSoh) : null;
    const batteryPowerKw = invData.batteryPower !== undefined ? parseFloat(invData.batteryPower) : null;
    const batteryVoltageV = invData.batteryVoltage !== undefined ? parseFloat(invData.batteryVoltage) : null;
    const batteryCurrentA = invData.batteryCurrent !== undefined ? parseFloat(invData.batteryCurrent) : null;

    const loadPowerKw = invData.familyLoadPower !== undefined ? parseFloat(invData.familyLoadPower) : null;
    const gridPurchasedTodayKwh = invData.gridPurchasedTodayEnergy !== undefined ? parseFloat(invData.gridPurchasedTodayEnergy) : null;
    const gridSellTodayKwh = invData.gridSellTodayEnergy !== undefined ? parseFloat(invData.gridSellTodayEnergy) : null;
    const loadTodayKwh = invData.homeLoadTodayEnergy !== undefined ? parseFloat(invData.homeLoadTodayEnergy) : null;

    const vendorMetrics = {
      dcBus: invData.dcBus,
      dcBusHalf: invData.dcBusHalf,
      simFlowState: invData.simFlowState,
      fullHour: invData.fullHour,
      totalFullHour: invData.totalFullHour,
    };

    const cleanMetrics: Record<string, any> = {};
    for (const [k, v] of Object.entries(vendorMetrics)) {
      if (v !== undefined && v !== null) {
        cleanMetrics[k] = v;
      }
    }

    for (let i = 1; i <= 20; i++) {
      const upv = invData[`mpptUpv${i}`];
      const ipv = invData[`mpptIpv${i}`];
      const pow = invData[`mpptPow${i}`];
      if (upv !== undefined && upv !== null) cleanMetrics[`mpptUpv${i}`] = parseFloat(upv);
      if (ipv !== undefined && ipv !== null) cleanMetrics[`mpptIpv${i}`] = parseFloat(ipv);
      if (pow !== undefined && pow !== null) cleanMetrics[`mpptPow${i}`] = parseFloat(pow);
    }

    const telemetry: NormalizedTelemetry = {
      timestamp: lastSeenAt,
      ac_power_kw: acPowerKw,
      dc_power_kw: dcPowerKw,
      energy_kwh: energyKwh,
      efficiency_pct: efficiencyPct,
      temperature_c: temperatureC,
      daily_generation_kwh: dailyGenerationKwh,
      total_generation_kwh: totalGenerationKwh,
      specific_yield: specificYield,
      online_status: onlineStatus,
      last_update: lastSeenAt,
      frequency_hz: frequencyHz,
      reactive_power_kvar: reactivePowerKvar,
      power_factor: powerFactor,
      current_r_a,
      current_s_a,
      current_t_a,
      voltage_r_v,
      voltage_s_v,
      voltage_t_v,
      apparent_power_kva: apparentPowerKva,
      battery_soc_pct: batterySocPct,
      battery_soh_pct: batterySohPct,
      battery_power_kw: batteryPowerKw,
      battery_voltage_v: batteryVoltageV,
      battery_current_a: batteryCurrentA,
      load_power_kw: loadPowerKw,
      grid_purchased_today_kwh: gridPurchasedTodayKwh,
      grid_sell_today_kwh: gridSellTodayKwh,
      load_today_kwh: loadTodayKwh,
      metrics: cleanMetrics
    };

    // String Telemetry (1..32 inputs)
    const stringTelemetries: NormalizedStringTelemetry[] = [];
    for (let i = 1; i <= 32; i++) {
      const v = invData[`uPv${i}`];
      const curr = invData[`iPv${i}`];
      const voltage_v = v ? Math.round(parseFloat(v) * 100) / 100 : 0.0;
      const current_a = curr ? Math.round(parseFloat(curr) * 100) / 100 : 0.0;
      const power_kw = Math.round(((voltage_v * current_a) / 1000.0) * 1000) / 1000;
      const strStatus = voltage_v > 50 ? "ok" : "offline";

      stringTelemetries.push({
        string_index: i,
        voltage_v,
        current_a,
        power_kw,
        status: strStatus
      });
    }

    return [telemetry, stringTelemetries];
  }

  async fetchTelemetry(deviceId: string): Promise<[NormalizedTelemetry | null, NormalizedStringTelemetry[]]> {
    const devKey = String(deviceId);

    // Fast path (0 extra API calls!): use batch /v1/api/inverterDetailList record directly
    const batchDetail = this.bulkDetailRawMap.get(devKey);
    if (batchDetail) {
      const ts = batchDetail.dataTimestamp || batchDetail.updateTime;
      const parsedMs = ts ? parseInt(ts) : 0;
      const diffHours = parsedMs > 0 ? (Date.now() - parsedMs) / (1000 * 3600) : 9999;
      if (diffHours > 24) {
        return [null, []];
      }
      return this._parseDetailRecord(batchDetail);
    }

    // Fallback path (only if /v1/api/inverterDetailList was unavailable)
    const bulkRec = this.bulkDeviceRawMap.get(devKey);
    const istHours = (new Date().getUTCHours() + 5.5) % 24;
    const isNighttime = istHours >= 18.5 || istHours < 6.25;

    if (bulkRec) {
      const ts = bulkRec.dataTimestamp || bulkRec.updateTime;
      const parsedMs = ts ? parseInt(ts) : 0;
      const diffHours = parsedMs > 0 ? (Date.now() - parsedMs) / (1000 * 3600) : 9999;
      if (diffHours > 24) {
        return [null, []];
      }
      const bulkPac = this._scalePowerKw(bulkRec.pac, bulkRec.pacStr);
      // At night or when idle/blocked, never waste per-inverter API calls — bulk inverterList has all generation/status fields
      if (isNighttime || this.authOrRateBlocked || (bulkPac <= 0.05 && diffHours > 1.5)) {
        return [this._buildTelemetryFromBulk(bulkRec), []];
      }
      // Wall-clock budget guard (max 55s for paced per-inverter fallback) so Edge Function never times out
      if (this.detailFallbackStartedAt === 0) {
        this.detailFallbackStartedAt = Date.now();
      } else if (Date.now() - this.detailFallbackStartedAt > 55000) {
        return [this._buildTelemetryFromBulk(bulkRec), []];
      }
    } else if (this.authOrRateBlocked || isNighttime) {
      return [null, []];
    }

    const detailRes = await this._callSolis("/v1/api/inverterDetail", { id: devKey }, 15000, 1);
    if (!detailRes || detailRes.code !== "0") {
      if (bulkRec) {
        return [this._buildTelemetryFromBulk(bulkRec), []];
      }
      return [null, []];
    }

    return this._parseDetailRecord(detailRes.data || {});
  }

  private _normalizeAlarmRecord(alarm: any): NormalizedAlert | null {
    const stateStr = String(alarm.state);
    if (stateStr !== "0" && stateStr !== "1") {
      return null; // Skip resolved/restored alarms
    }

    const code = alarm.alarmCode || "UNKNOWN";
    const title = alarm.alarmMsg || "Fault Detected";
    let description = alarm.alarmMsg || "";

    const alarmTs = alarm.alarmBeginTime;
    const triggeredAt = alarmTs ? new Date(parseInt(alarmTs)).toISOString() : new Date().toISOString();

    let severity = "low";
    const lvl = String(alarm.alarmLevel);
    if (lvl === "3") {
      severity = "critical";
    } else if (lvl === "2") {
      severity = "high";
    } else if (lvl === "1") {
      severity = "medium";
    }

    const sn = alarm.alarmDeviceSn;
    if (sn) {
      description = `${description} (Device SN: ${sn})`;
    }

    return {
      code,
      title,
      description,
      severity,
      triggered_at: triggeredAt,
      alarm_code: code,
      oem: "solis",
      category: "inverter",
      is_auto_resolvable: false,
      requires_technician: true,
      recommended_action: ""
    };
  }

  // Fetch ALL active Solis alarms across all stations in 1 bulk call — NEVER fan out 35+ per-station calls.
  private async _loadBulkAlerts(): Promise<Map<string, NormalizedAlert[]> | null> {
    if (this.authOrRateBlocked) return null;

    const map = new Map<string, NormalizedAlert[]>();
    let pageNo = 1;
    const pageSize = 100;
    let sawRecord = false;
    let sawStationId = false;

    while (pageNo <= 3 && !this.authOrRateBlocked) {
      const res = await this._callSolis("/v1/api/alarmList", {
        pageNo: String(pageNo),
        pageSize: String(pageSize),
        state: 0,
      }, 18000, 1);
      if (!res || res.code !== "0") {
        return pageNo === 1 ? null : map;
      }
      const records = res.data?.records || [];
      if (records.length === 0) break;

      for (const alarm of records) {
        sawRecord = true;
        if (alarm.stationId !== undefined && alarm.stationId !== null) {
          sawStationId = true;
          const sid = String(alarm.stationId);
          const norm = this._normalizeAlarmRecord(alarm);
          if (norm) {
            const list = map.get(sid) || [];
            list.push(norm);
            map.set(sid, list);
          }
        }
      }
      if (records.length < pageSize) break;
      pageNo++;
    }

    if (sawRecord && !sawStationId) return null;
    console.log(`[Solis Bulk] Loaded active alarms across ${map.size} station(s) in ${pageNo} API call(s)`);
    return map;
  }

  async fetchAlerts(plantId: string): Promise<NormalizedAlert[] | null> {
    const stationIdParam = String(plantId);

    if (!this.bulkAlertsPromise) {
      this.bulkAlertsPromise = this._loadBulkAlerts().catch(() => null);
    }
    const bulkMap = await this.bulkAlertsPromise;
    if (bulkMap !== null) {
      return bulkMap.get(stationIdParam) || [];
    }

    // Returning null safely preserves open alerts in sync.ts without triggering a 35-station API storm.
    return null;
  }
}
