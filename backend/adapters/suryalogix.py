import time
import json
import threading
import requests
from datetime import datetime, timezone
from typing import List, Tuple, Optional, Dict, Any

from .base import (
    OemAdapter,
    NormalizedStation,
    NormalizedDevice,
    NormalizedTelemetry,
    NormalizedStringTelemetry,
    NormalizedAlert,
)

KNOWN_SURYALOGIX_PLANTS: Dict[str, Dict[str, Any]] = {
    "VlpaWHZFU2ZtWE00YlFJMDZHQTlVdXUvdkMvWjM4c2oxNFlXVWJ3MnV4Yz0=": {
        "name": "OMYA Inoj Car Port",
        "token": "VlpaWHZFU2ZtWE00YlFJMDZHQTlVdXUvdkMvWjM4c2oxNFlXVWJ3MnV4Yz0=",
        "capacity_kwp": 100.0,
    },
    "RG9SK3RPbC8yV0o1ODR4U3kzZ2ZIaGF3ZDdPUTdhODF5d2xkL3ZJYW4rcz0=": {
        "name": "OMYA Inoj Stockpile",
        "token": "RG9SK3RPbC8yV0o1ODR4U3kzZ2ZIaGF3ZDdPUTdhODF5d2xkL3ZJYW4rcz0=",
        "capacity_kwp": 500.0,
    },
    "dHVSQWF5TVZoUHF3UmlZS2trUTk5b2YzN2Y2VGcyN2dvQktTMGU0SU5xQT0=": {
        "name": "OMYA Inoj Warehouse",
        "token": "dHVSQWF5TVZoUHF3UmlZS2trUTk5b2YzN2Y2VGcyN2dvQktTMGU0SU5xQT0=",
        "capacity_kwp": 300.0,
    },
}

class SuryalogixAdapter(OemAdapter):
    def __init__(
        self,
        secret: str = "cd8ae85e44e2ca7d997904893f8fb7fe",
        api_url: str = "https://cloud.suryalog.ae/api/get_datalog_v7.php",
        plants: Optional[List[Dict[str, Any]]] = None,
    ):
        super().__init__(key_id="suryalogix", key_secret=secret, api_url=api_url)
        self.secret = secret
        self.api_url = api_url
        if plants:
            self.plant_tokens = [p.get("token") or p.get("plant_id") for p in plants if p.get("token") or p.get("plant_id")]
        else:
            self.plant_tokens = list(KNOWN_SURYALOGIX_PLANTS.keys())
        self._cache: Dict[str, Tuple[float, Any]] = {}
        self._last_call_time = 0.0
        self._lock = threading.Lock()

    def _rate_paced_fetch(self, payload: dict) -> dict:
        with self._lock:
            min_interval = 3.5
            for attempt in range(3):
                elapsed = time.time() - self._last_call_time
                if elapsed < min_interval:
                    time.sleep(min_interval - elapsed)
                self._last_call_time = time.time()

                resp = requests.post(self.api_url, json=payload, headers={"Content-Type": "application/json"}, timeout=30)
                resp.raise_for_status()
                res = resp.json()
                if res.get("result") == 8 and attempt < 2:
                    time.sleep(3.5)
                    continue
                return res
            return {"result": 8, "cmsg": "Max retries exceeded"}

    def _fetch_plant_data(self, plant_token: str) -> Optional[dict]:
        cached = self._cache.get(plant_token)
        if cached and (time.time() - cached[0] < 60.0):
            return cached[1]

        now = int(time.time())
        # Suryalogix get_datalog_v7 caps responses at 12 records (~1 hour) ascending from stime.
        # Query recent windows first and page forward if the 12-record cap is hit while > 15m behind now.
        data = None
        for lookback_secs in (2100, 3600, 7200, 14400):
            stime = now - lookback_secs
            merged: Dict[str, Any] = {}
            for _ in range(4):
                payload = {
                    "secret": self.secret,
                    "plant": plant_token,
                    "format": "std",
                    "for": "data",
                    "stime": str(stime),
                    "etime": str(now),
                }

                res = self._rate_paced_fetch(payload)
                if res.get("result") != 0:
                    print(f"[Suryalogix] Warning for plant {plant_token}: {res.get('cmsg')} (code: {res.get('result')})")
                    break

                candidate = res.get("data")
                if not isinstance(candidate, dict) or not candidate:
                    break

                keys = sorted(candidate.keys(), key=lambda x: int(x))
                for k in keys:
                    merged[k] = candidate[k]

                newest_ts = int(keys[-1])
                if len(keys) < 12 or (now - newest_ts) <= 900:
                    break
                stime = newest_ts + 1

            if merged:
                data = merged
                break

        if data is not None:
            self._cache[plant_token] = (time.time(), data)
        return data

    def list_stations(self) -> List[NormalizedStation]:
        stations = []
        for token in self.plant_tokens:
            known = KNOWN_SURYALOGIX_PLANTS.get(token)
            stations.append(
                NormalizedStation(
                    plant_id=token,
                    name=known["name"] if known else f"Suryalogix Plant {token[:8]}",
                    capacity_kwp=known["capacity_kwp"] if known else 100.0,
                    location="India",
                    timezone="Asia/Kolkata",
                    commissioned_on="2024-01-01",
                )
            )
        return stations

    def list_devices(self, plant_id: str) -> List[NormalizedDevice]:
        data = self._fetch_plant_data(plant_id)
        if not data or not isinstance(data, dict):
            return []

        timestamps = sorted(data.keys(), key=lambda x: int(x))
        if not timestamps:
            return []
        latest_ts = timestamps[-1]
        entry = data[latest_ts]
        inverters = entry.get("inverter", {})

        devices = []
        for inv_id, inv in inverters.items():
            ac_cap = float(inv.get("AC_CAP") or 50.0)
            serial_number = inv.get("SL_NO") or f"{plant_id}_{inv_id}"
            ac_power = float(inv.get("WT") or 0) / 1000.0
            dc_power = float(inv.get("DC_W") or 0) / 1000.0
            inv_status = inv.get("inverter_status")
            is_online = (inv_status == 4) or (ac_power > 0) or (dc_power > 0)

            # Count hardware channels based on configuration and discovered channels
            string_count = 0
            mpp_data = inv.get("MPP_DATA")
            if isinstance(mpp_data, str):
                try:
                    mpp_data = json.loads(mpp_data)
                except Exception:
                    mpp_data = {}
            elif not isinstance(mpp_data, dict):
                mpp_data = {}

            for i in range(1, 25):
                if f"MPP_V{i}" in inv or f"v{i}" in mpp_data or f"MPP_I{i}" in inv or f"i{i}" in mpp_data:
                    string_count = max(string_count, i)

            # Check SMB channel count if present
            if entry.get("smb"):
                for smb in entry["smb"].values():
                    for s in range(1, 25):
                        if f"I{s}" in smb or f"V{s}" in smb:
                            string_count = max(string_count, s)

            # Authoritative topology: Omya Warehouse inverters I2-I5 are 18-string hardware installations
            if plant_id == "dHVSQWF5TVZoUHF3UmlZS2trUTk5b2YzN2Y2VGcyN2dvQktTMGU0SU5xQT0=":
                if inv_id in ["I2", "I3", "I4", "I5"]:
                    string_count = 18
                elif inv_id == "I1":
                    string_count = max(string_count, 4)
            elif plant_id == "VlpaWHZFU2ZtWE00YlFJMDZHQTlVdXUvdkMvWjM4c2oxNFlXVWJ3MnV4Yz0=":
                if inv_id == "I1":
                    string_count = max(string_count, 2)
                elif inv_id == "I2":
                    string_count = max(string_count, 4)
            elif string_count == 0:
                string_count = 4

            iso_time = datetime.fromtimestamp(int(latest_ts), tz=timezone.utc).isoformat()
            diff_mins = (datetime.now(timezone.utc).timestamp() - int(latest_ts)) / 60.0
            
            # Solar diurnal cycle (Asia/Kolkata UTC+5:30)
            ist_hours = ((datetime.now(timezone.utc).hour + 5) + (datetime.now(timezone.utc).minute + 30) / 60.0) % 24
            is_nighttime = ist_hours >= 17.5 or ist_hours < 6.0

            is_generating = (ac_power > 0.05) or (dc_power > 0.05)
            is_online_code = inv_status in (4, 8) or str(inv_status) in ("4", "8")
            is_fault = inv_status == 5 or str(inv_status) == "5"

            if diff_mins >= 14 * 60:
                effective_status = "offline"
            elif is_fault:
                effective_status = "fault"
            elif is_generating:
                effective_status = "online"
            elif is_nighttime:
                effective_status = "standby"
            elif diff_mins > 120:
                effective_status = "offline"
            elif is_online_code:
                effective_status = "online"
            else:
                effective_status = "standby"

            devices.append(
                NormalizedDevice(
                    oem_device_id=f"{plant_id}#{inv_id}",
                    model=inv.get("inverter_type") or inv_id,
                    serial_number=serial_number,
                    capacity_kw=ac_cap,
                    string_count=string_count,
                    status=effective_status,
                    last_seen_at=iso_time,
                    installed_on="2024-01-01",
                )
            )
        return devices

    def fetch_telemetry(self, device_id: str) -> Tuple[Optional[NormalizedTelemetry], List[NormalizedStringTelemetry]]:
        parts = device_id.split("#")
        plant_id = parts[0]
        inv_id = parts[1] if len(parts) > 1 else "I1"

        data = self._fetch_plant_data(plant_id)
        if not data or not isinstance(data, dict):
            return None, []

        timestamps = sorted(data.keys(), key=lambda x: int(x))
        if not timestamps:
            return None, []
        latest_ts = timestamps[-1]
        entry = data[latest_ts]
        inv = entry.get("inverter", {}).get(inv_id)

        if not inv:
            return None, []

        inv_status = inv.get("inverter_status")
        ac_power_kw = float(inv.get("WT") or 0) / 1000.0
        dc_power_kw = float(inv.get("DC_W") or 0) / 1000.0
        ac_cap = float(inv.get("AC_CAP") or 50.0)
        daily_kwh_raw = float(inv.get("KWH_Day") or (float(inv.get("WHDay") or 0) / 1000.0))
        # Solar sanity check: daily generation cannot exceed 12 kWh/kWp (e.g. 600 kWh for a 50 kW inverter)
        daily_kwh = daily_kwh_raw if (0 < daily_kwh_raw <= max(ac_cap * 12.0, 600.0)) else 0.0
        total_kwh = float(inv.get("WHTot") or 0)
        specific_yield = (daily_kwh / ac_cap) if ac_cap > 0 else 0.0
        temp_c = float(inv.get("TEMP_HS") or inv.get("TEMP_INT") or 35.0)
        diff_mins = (datetime.now(timezone.utc).timestamp() - int(latest_ts)) / 60.0
        ist_hours = ((datetime.now(timezone.utc).hour + 5) + (datetime.now(timezone.utc).minute + 30) / 60.0) % 24
        is_nighttime = ist_hours >= 17.5 or ist_hours < 6.0
        is_generating = (ac_power_kw > 0.05) or (dc_power_kw > 0.05)
        is_online_code = inv_status in (4, 8) or str(inv_status) in ("4", "8")
        is_fault = (inv_status == 5 or str(inv_status) == "5")
        is_fresh = diff_mins <= 120.0
        is_online = not is_fault and (is_generating or (is_fresh and is_online_code))
        efficiency = min(100.0, max(0.0, (ac_power_kw / dc_power_kw) * 100.0)) if dc_power_kw > 0 else (97.0 if is_online else 0.0)
        iso_time = datetime.fromtimestamp(int(latest_ts), tz=timezone.utc).isoformat()

        addon = inv.get("ADDON_DATA") if isinstance(inv.get("ADDON_DATA"), dict) else {}

        telemetry = NormalizedTelemetry(
            timestamp=iso_time,
            ac_power_kw=ac_power_kw,
            dc_power_kw=dc_power_kw,
            energy_kwh=total_kwh,
            efficiency_pct=efficiency,
            temperature_c=temp_c,
            daily_generation_kwh=daily_kwh,
            total_generation_kwh=total_kwh,
            specific_yield=specific_yield,
            online_status=is_online,
            last_update=iso_time,
            frequency_hz=float(inv.get("FREQ") or 50.0),
            power_factor=float(inv.get("PFT") or 1.0),
            reactive_power_kvar=float(inv.get("VART") or 0) / 1000.0,
            apparent_power_kva=float(inv.get("VAT") or 0) / 1000.0,
            voltage_r_v=float(addon.get("V1") or inv.get("VT") or 0) or None,
            voltage_s_v=float(addon.get("V2") or inv.get("VT") or 0) or None,
            voltage_t_v=float(addon.get("V3") or inv.get("VT") or 0) or None,
            current_r_a=float(addon.get("I1") or (float(inv.get("IT") or 0) / 3.0)) or None,
            current_s_a=float(addon.get("I2") or (float(inv.get("IT") or 0) / 3.0)) or None,
            current_t_a=float(addon.get("I3") or (float(inv.get("IT") or 0) / 3.0)) or None,
            metrics={
                "raw_suryalog_status": inv.get("suryalog_status"),
                "raw_inverter_status": inv_status,
                "run_hours": inv.get("RUN_HOURS"),
                "temp_int": inv.get("TEMP_INT"),
                "temp_hs": inv.get("TEMP_HS"),
                "day_pr": inv.get("Day_PR"),
                "w1": inv.get("W1"),
                "w2": inv.get("W2"),
                "w3": inv.get("W3"),
                "is_fresh": is_fresh,
                "diff_mins": round(diff_mins, 1),
            },
        )

        # Authoritative topology string discovery
        authoritative_string_count = 0
        if plant_id == "dHVSQWF5TVZoUHF3UmlZS2trUTk5b2YzN2Y2VGcyN2dvQktTMGU0SU5xQT0=": # Omya Warehouse
            if inv_id in ["I2", "I3", "I4", "I5"]:
                authoritative_string_count = 18
            elif inv_id == "I1":
                authoritative_string_count = 4
        elif plant_id == "VlpaWHZFU2ZtWE00YlFJMDZHQTlVdXUvdkMvWjM4c2oxNFlXVWJ3MnV4Yz0=": # Omya Car Port
            if inv_id == "I1":
                authoritative_string_count = 2
            elif inv_id == "I2":
                authoritative_string_count = 4

        mpp_data = inv.get("MPP_DATA")
        if isinstance(mpp_data, str):
            try:
                mpp_data = json.loads(mpp_data)
            except Exception:
                mpp_data = {}
        elif not isinstance(mpp_data, dict):
            mpp_data = {}

        for i in range(1, 25):
            if f"MPP_V{i}" in inv or f"v{i}" in mpp_data or f"MPP_I{i}" in inv or f"i{i}" in mpp_data:
                authoritative_string_count = max(authoritative_string_count, i)

        if entry.get("smb"):
            for smb in entry["smb"].values():
                for s in range(1, 25):
                    if f"I{s}" in smb or f"V{s}" in smb:
                        authoritative_string_count = max(authoritative_string_count, s)

        if authoritative_string_count == 0:
            authoritative_string_count = 4

        string_telemetries = []
        for i in range(1, authoritative_string_count + 1):
            has_channel_data = (
                f"MPP_V{i}" in inv or f"v{i}" in mpp_data or
                f"MPP_I{i}" in inv or f"i{i}" in mpp_data or
                f"MPP_W{i}" in inv or f"w{i}" in mpp_data
            )
            
            if has_channel_data:
                v_raw = inv.get(f"MPP_V{i}") if f"MPP_V{i}" in inv else mpp_data.get(f"v{i}")
                c_raw = inv.get(f"MPP_I{i}") if f"MPP_I{i}" in inv else mpp_data.get(f"i{i}")
                v = float(v_raw) if v_raw is not None else 0.0
                c = float(c_raw) if c_raw is not None else 0.0
                w = float(inv.get(f"MPP_W{i}") or mpp_data.get(f"w{i}") or (v * c))
                p_kw = w / 1000.0
                
                if p_kw > 0.05 or c > 0.05:
                    st_status = "normal"
                elif v > 20.0:
                    st_status = "low_current"
                else:
                    st_status = "offline"
                    
                string_telemetries.append(
                    NormalizedStringTelemetry(
                        string_index=i,
                        voltage_v=v,
                        current_a=c,
                        power_kw=p_kw,
                        status=st_status,
                        metrics={"mppt_channel": i, "raw_w": w, "reporting": True}
                    )
                )
            else:
                # Known physical channel on this inverter topology, but missing/unavailable at this timestamp
                string_telemetries.append(
                    NormalizedStringTelemetry(
                        string_index=i,
                        voltage_v=None,
                        current_a=None,
                        power_kw=None,
                        status="offline",
                        metrics={"mppt_channel": i, "reporting": False, "missing_measurement": True}
                    )
                )

        if entry.get("smb"):
            for smb_key, smb in entry["smb"].items():
                smb_v = float(smb.get("V") or inv.get("DC_V") or 0)
                for s in range(1, authoritative_string_count + 1):
                    if f"I{s}" in smb:
                        s_i = float(smb.get(f"I{s}") or 0)
                        s_kw = (smb_v * s_i) / 1000.0
                        smb_item = NormalizedStringTelemetry(
                            string_index=s,
                            voltage_v=smb_v,
                            current_a=s_i,
                            power_kw=s_kw,
                            status="normal" if s_kw > 0.05 else ("low_current" if smb_v > 20.0 else "offline"),
                            metrics={"smb_channel": s, "smb_box": smb_key, "reporting": True},
                        )
                        existing_idx = next((idx for idx, st in enumerate(string_telemetries) if st.string_index == s), None)
                        if existing_idx is not None:
                            if string_telemetries[existing_idx].voltage_v is None or s_i > (string_telemetries[existing_idx].current_a or 0):
                                string_telemetries[existing_idx] = smb_item
                        else:
                            string_telemetries.append(smb_item)

        return telemetry, string_telemetries

    def fetch_alerts(self, plant_id: str) -> List[NormalizedAlert]:
        try:
            from alarm_mappings import translate_alert
        except ImportError:
            from backend.alarm_mappings import translate_alert

        data = self._fetch_plant_data(plant_id)
        if not data or not isinstance(data, dict):
            return []

        timestamps = sorted(data.keys(), key=lambda x: int(x))
        if not timestamps:
            return []
        latest_ts = timestamps[-1]
        entry = data[latest_ts]
        inverters = entry.get("inverter", {})
        iso_time = datetime.fromtimestamp(int(latest_ts), tz=timezone.utc).isoformat()

        alerts = []
        for inv_id, inv in inverters.items():
            inv_status = int(inv.get("inverter_status") or 0)
            suryalog_status = int(inv.get("suryalog_status") or 0)
            temp_hs = float(inv.get("TEMP_HS") or 0)

            if suryalog_status == 0:
                tr = translate_alert("suryalogix", "ERR_COMM_DOWN", "Inverter Communication Lost")
                alerts.append(
                    NormalizedAlert(
                        code="ERR_COMM_DOWN",
                        title=tr["title"],
                        description=f"Inverter {inv_id} lost communication with logger.",
                        severity=tr["severity"],
                        triggered_at=iso_time,
                        alarm_code="ERR_COMM_DOWN",
                        oem="suryalogix",
                        category=tr["category"],
                        is_auto_resolvable=tr["is_auto_resolvable"],
                        requires_technician=tr["requires_technician"],
                        recommended_action=tr["recommended_action"],
                    )
                )

            if inv_status == 5:
                tr = translate_alert("suryalogix", "INV_STATUS_FAULT", "Inverter General Fault")
                alerts.append(
                    NormalizedAlert(
                        code="INV_STATUS_FAULT",
                        title=tr["title"],
                        description=f"Inverter {inv_id} tripped into fault state.",
                        severity=tr["severity"],
                        triggered_at=iso_time,
                        alarm_code="INV_STATUS_FAULT",
                        oem="suryalogix",
                        category=tr["category"],
                        is_auto_resolvable=tr["is_auto_resolvable"],
                        requires_technician=tr["requires_technician"],
                        recommended_action=tr["recommended_action"],
                    )
                )

            if inv_status == 6:
                tr = translate_alert("suryalogix", "INV_STATUS_DERATING", "Inverter Thermal or Power Derating")
                alerts.append(
                    NormalizedAlert(
                        code="INV_STATUS_DERATING",
                        title=tr["title"],
                        description=f"Inverter {inv_id} operating under active power derating.",
                        severity=tr["severity"],
                        triggered_at=iso_time,
                        alarm_code="INV_STATUS_DERATING",
                        oem="suryalogix",
                        category=tr["category"],
                        is_auto_resolvable=tr["is_auto_resolvable"],
                        requires_technician=tr["requires_technician"],
                        recommended_action=tr["recommended_action"],
                    )
                )

            if temp_hs > 80:
                tr = translate_alert("suryalogix", "OVER_TEMP", "Heatsink / Cabinet Over Temperature")
                alerts.append(
                    NormalizedAlert(
                        code="OVER_TEMP",
                        title=tr["title"],
                        description=f"Inverter {inv_id} heatsink temperature is {temp_hs}°C (> 80°C threshold).",
                        severity=tr["severity"],
                        triggered_at=iso_time,
                        alarm_code="OVER_TEMP",
                        oem="suryalogix",
                        category=tr["category"],
                        is_auto_resolvable=tr["is_auto_resolvable"],
                        requires_technician=tr["requires_technician"],
                        recommended_action=tr["recommended_action"],
                    )
                )

        return alerts

