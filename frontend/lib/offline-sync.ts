import { SupabaseClient } from "@supabase/supabase-js";
import { isValidStateTransition } from "./cleaning-domain";
import { parsePhotoUrls, serializePhotoUrls } from "./photo-evidence";

export interface QueuedOfflineAction {
  id: string;
  type: "status_change" | "gps_check_in" | "cleaning_submission";
  timestamp: string;
  payload: any;
}

const STORAGE_KEY = "solarassist_offline_queue_v1";
const CACHE_ROUTE_KEY = "solarassist_cached_today_route_v1";

export function getOfflineQueue(): QueuedOfflineAction[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (err) {
    console.error("Error reading offline queue:", err);
    return [];
  }
}

export function saveOfflineQueue(queue: QueuedOfflineAction[]): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(queue));
  } catch (err) {
    console.error("Error saving offline queue:", err);
  }
}

export function enqueueOfflineAction(
  type: QueuedOfflineAction["type"],
  payload: any,
  clientActionId?: string
): QueuedOfflineAction {
  const queue = getOfflineQueue();
  const actionId = clientActionId || payload?.client_action_id || `action-${crypto.randomUUID()}`;

  const existingIndex = queue.findIndex((a) => a.id === actionId);
  if (existingIndex >= 0) {
    queue[existingIndex] = {
      ...queue[existingIndex],
      timestamp: new Date().toISOString(),
      payload: { ...queue[existingIndex].payload, ...payload, client_action_id: actionId },
    };
    saveOfflineQueue(queue);
    return queue[existingIndex];
  }

  const action: QueuedOfflineAction = {
    id: actionId,
    type,
    timestamp: new Date().toISOString(),
    payload: { ...payload, client_action_id: actionId },
  };
  queue.push(action);
  saveOfflineQueue(queue);
  return action;
}

export function dequeueOfflineAction(id: string): void {
  const queue = getOfflineQueue();
  const filtered = queue.filter((a) => a.id !== id);
  saveOfflineQueue(filtered);
}

export function clearOfflineQueue(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(STORAGE_KEY);
}

export function cacheTodayRoute(routeData: any): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(CACHE_ROUTE_KEY, JSON.stringify(routeData));
  } catch (err) {
    console.error("Error caching today route:", err);
  }
}

export function getCachedTodayRoute(): any | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(CACHE_ROUTE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    console.error("Error reading cached today route:", err);
    return null;
  }
}

/**
 * Helper to convert Base64 data URL to Blob for upload
 */
function dataURLtoBlob(dataurl: string): Blob {
  const arr = dataurl.split(",");
  const mimeMatch = arr[0].match(/:(.*?);/);
  const mime = mimeMatch ? mimeMatch[1] : "image/jpeg";
  const bstr = atob(arr[1]);
  let n = bstr.length;
  const u8arr = new Uint8Array(n);
  while (n--) {
    u8arr[n] = bstr.charCodeAt(n);
  }
  return new Blob([u8arr], { type: mime });
}

/**
 * Processes all queued offline actions when connectivity is restored
 */
export async function processOfflineQueue(sb: SupabaseClient): Promise<{
  successCount: number;
  failedCount: number;
}> {
  const queue = getOfflineQueue();
  if (queue.length === 0) return { successCount: 0, failedCount: 0 };

  let successCount = 0;
  let failedCount = 0;

  for (const action of queue) {
    try {
      if (action.type === "status_change") {
        const { work_order_id, status, site_id } = action.payload;

        if (work_order_id) {
          await sb
            .from("work_orders")
            .update({ status, updated_at: new Date().toISOString() })
            .eq("id", work_order_id);
        }

        if (site_id) {
          const { data: activeVisit } = await sb
            .from("cleaning_visits")
            .select("*")
            .eq("site_id", site_id)
            .in("status", ["published", "en_route", "in_progress", "planned", "approved"])
            .order("target_due_date", { ascending: false })
            .limit(1)
            .maybeSingle();

          if (activeVisit && isValidStateTransition(activeVisit.status, status)) {
            await sb
              .from("cleaning_visits")
              .update({ status, updated_at: new Date().toISOString() })
              .eq("id", activeVisit.id);
          }
        }
        dequeueOfflineAction(action.id);
        successCount++;
      } else if (action.type === "gps_check_in") {
        const { work_order_id, site_id, lat, lng, timestamp } = action.payload;

        if (work_order_id) {
          await sb
            .from("work_orders")
            .update({
              status: "in_progress",
              check_in_at: timestamp || new Date().toISOString(),
              check_in_lat: lat,
              check_in_lng: lng,
              updated_at: new Date().toISOString(),
            })
            .eq("id", work_order_id);
        }

        if (site_id) {
          const { data: activeVisit } = await sb
            .from("cleaning_visits")
            .select("*")
            .eq("site_id", site_id)
            .in("status", ["published", "en_route", "in_progress", "planned", "approved"])
            .order("target_due_date", { ascending: false })
            .limit(1)
            .maybeSingle();

          if (activeVisit && isValidStateTransition(activeVisit.status, "in_progress")) {
            await sb
              .from("cleaning_visits")
              .update({
                status: "in_progress",
                started_at: timestamp || new Date().toISOString(),
                updated_at: new Date().toISOString(),
              })
              .eq("id", activeVisit.id);
          }
        }
        dequeueOfflineAction(action.id);
        successCount++;
      } else if (action.type === "cleaning_submission") {
        const p = action.payload;

        // Upload photos if they are base64 strings (supports single string or string[] arrays)
        const uploadPhotosIfNeeded = async (photoVal: string | string[] | null | undefined, kind: string) => {
          const urls = parsePhotoUrls(photoVal);
          if (urls.length === 0) return null;
          const resolved: string[] = [];
          for (const item of urls) {
            if (/^https?:\/\//i.test(item) || item.startsWith("/api/storage/media?")) {
              resolved.push(item);
            } else if (/^data:image\/(jpeg|jpg|png|webp|gif|heic|heif);base64,/i.test(item)) {
              const blob = dataURLtoBlob(item);
              if (blob.size > 10 * 1024 * 1024) continue;
              const { resolveUploadOrgPrefix, buildAuthorizedMediaUrl } = await import("@/lib/photo-evidence");
              const orgPrefix = await resolveUploadOrgPrefix(sb);
              if (!orgPrefix) throw new Error("Missing organization context for photo upload");
              const path = `${orgPrefix}/cleaning/offline-${crypto.randomUUID()}-${kind}.jpg`;
              const { error: upErr } = await sb.storage
                .from("solar-uploads")
                .upload(path, blob, { upsert: false, contentType: "image/jpeg" });
              if (upErr) throw upErr;
              resolved.push(buildAuthorizedMediaUrl(path));
            }
          }
          return serializePhotoUrls(resolved);
        };

        const safetyUrl = await uploadPhotosIfNeeded(p.safety, "safety");
        const beforeUrl = await uploadPhotosIfNeeded(p.before, "before");
        const afterUrl = await uploadPhotosIfNeeded(p.after, "after");
        const damageUrl = p.damageObserved ? await uploadPhotosIfNeeded(p.damagePhoto, "damage") : null;

        const completedAtIso = p.completedAt || new Date().toISOString();
        const targetSiteIds: string[] =
          Array.isArray(p.target_site_ids) && p.target_site_ids.length > 0
            ? p.target_site_ids
            : p.site_id
            ? [p.site_id]
            : [];
        const targetSiteCycles: Record<string, number> = p.target_site_cycles || {};

        let executionLogId: string | null = null;
        if (p.work_order_id) {
          const { data: existingLog } = await sb
            .from("cleaning_logs")
            .select("id")
            .eq("work_order_id", p.work_order_id)
            .limit(1)
            .maybeSingle();
          if (existingLog) {
            executionLogId = existingLog.id;
          }
        }

        const isNotDone = p.attemptStatus === "attempted_not_completed";
        const attemptEvidenceUrl = isNotDone
          ? serializePhotoUrls(p.attemptEvidence || p.before)
          : beforeUrl;

        if (!executionLogId && targetSiteIds.length > 0) {
          const logRows = targetSiteIds.map((siteId) => {
            const cycleDays = Number(targetSiteCycles[siteId]) || 15;
            const nextDue = new Date(new Date(completedAtIso).getTime() + cycleDays * 86400_000)
              .toISOString()
              .slice(0, 10);
            return {
              site_id: siteId,
              work_order_id: p.work_order_id || null,
              performed_by: p.performed_by || null,
              performed_at: completedAtIso,
              next_due_on: isNotDone ? null : nextDue,
              remarks: p.remarks || null,
              attempt_status: isNotDone ? "attempted_not_completed" : "completed",
              not_done_reason: isNotDone ? p.notDoneReason || null : null,
              is_cycle_complete: isNotDone ? false : true,
              safety_photo_url: isNotDone ? null : safetyUrl,
              before_photo_url: attemptEvidenceUrl,
              after_photo_url: isNotDone ? null : afterUrl,
              damage_observed: isNotDone ? false : Boolean(p.damageObserved),
              damage_type: !isNotDone && p.damageObserved ? p.damageType : null,
              damage_photo_url: !isNotDone && p.damageObserved ? damageUrl : null,
              latitude: p.latitude || null,
              longitude: p.longitude || null,
              gps_accuracy: p.gps_accuracy || null,
              geo_tagged_at: p.geo_tagged_at || (p.latitude ? completedAtIso : null),
            };
          });

          const { data: insertedLogs, error: logErr } = await sb
            .from("cleaning_logs")
            .insert(logRows)
            .select("id, site_id");

          if (logErr) throw logErr;
          executionLogId = insertedLogs?.[0]?.id || null;
        }

        if (targetSiteIds.length > 0) {
          if (!isNotDone) {
            await sb
              .from("sites")
              .update({ last_cleaned_on: completedAtIso.slice(0, 10) })
              .in("id", targetSiteIds);
          }

          const { data: activeVisits } = await sb
            .from("cleaning_visits")
            .select("*")
            .in("site_id", targetSiteIds)
            .in("status", ["published", "en_route", "in_progress", "planned", "approved"])
            .order("target_due_date", { ascending: false });

          for (const activeVisit of activeVisits || []) {
            if (isNotDone) {
              if (isValidStateTransition(activeVisit.status, "missed")) {
                await sb
                  .from("cleaning_visits")
                  .update({
                    status: "missed",
                    execution_log_id: executionLogId,
                    updated_at: completedAtIso,
                  })
                  .eq("id", activeVisit.id);
              }
            } else if (isValidStateTransition(activeVisit.status, "completed")) {
              await sb
                .from("cleaning_visits")
                .update({
                  status: "completed",
                  execution_log_id: executionLogId,
                  completed_at: completedAtIso,
                  updated_at: completedAtIso,
                })
                .eq("id", activeVisit.id);
            }
          }
        }

        if (p.cleaning_location_id) {
          const { data: coordVisits } = await sb
            .from("cleaning_visits")
            .select("*")
            .eq("cleaning_location_id", p.cleaning_location_id)
            .in("status", ["published", "en_route", "in_progress", "planned", "approved"])
            .order("target_due_date", { ascending: false });

          for (const cv of coordVisits || []) {
            await sb
              .from("cleaning_visit_items")
              .update({
                status: "completed",
                completed_at: completedAtIso,
              })
              .eq("cleaning_visit_id", cv.id);

            if (isValidStateTransition(cv.status, "completed")) {
              await sb
                .from("cleaning_visits")
                .update({
                  status: "completed",
                  execution_log_id: executionLogId,
                  completed_at: completedAtIso,
                  updated_at: completedAtIso,
                })
                .eq("id", cv.id);
            }
          }
        }

        if (p.work_order_id) {
          await sb
            .from("work_orders")
            .update({
              status: "completed",
              completed_at: completedAtIso,
              updated_at: completedAtIso,
            })
            .eq("id", p.work_order_id);
        }

        dequeueOfflineAction(action.id);
        successCount++;
      }
    } catch (err) {
      console.error(`Error processing offline action ${action.id}:`, err);
      failedCount++;
    }
  }

  return { successCount, failedCount };
}
