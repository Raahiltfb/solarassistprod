"use client";

import React, { useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Label } from "@/components/ui/label";
import { Camera, Image as ImageIcon, Loader2, X, ExternalLink } from "lucide-react";
import { toast } from "sonner";

interface CleaningPhotoUploaderProps {
  label: string;
  required?: boolean;
  photos: string[];
  onChange: (next: string[]) => void;
  kind: "safety" | "before" | "after" | "damage";
  sb: SupabaseClient;
  requiredHint?: string;
  optionalHint?: string;
  allowOfflineFallback?: boolean;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function CleaningPhotoUploader({
  label,
  required = false,
  photos,
  onChange,
  kind,
  sb,
  requiredHint,
  optionalHint,
  allowOfflineFallback = true,
}: CleaningPhotoUploaderProps) {
  const [uploadingCount, setUploadingCount] = useState(0);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  const labelDisplay =
    kind === "safety"
      ? "safety gear"
      : kind === "before"
      ? "before cleaning"
      : kind === "after"
      ? "after cleaning"
      : "damage";

  async function handleFilesSelected(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);

    // Reset inputs so the same file or another camera shot can be selected immediately
    if (cameraInputRef.current) cameraInputRef.current.value = "";
    if (galleryInputRef.current) galleryInputRef.current.value = "";

    setUploadingCount((c) => c + files.length);

    try {
      const uploadedUrls: string[] = [];
      let localFallbackCount = 0;

      for (const file of files) {
        const {
          validateImageUploadFile,
          resolveUploadOrgPrefix,
          buildAuthorizedMediaUrl,
        } = await import("@/lib/photo-evidence");
        const check = validateImageUploadFile(file);
        if (!check.ok) {
          toast.error(`${file.name}: ${check.error}`);
          continue;
        }

        if (!navigator.onLine) {
          if (allowOfflineFallback) {
            const dataUrl = await readFileAsDataUrl(file);
            uploadedUrls.push(dataUrl);
            localFallbackCount++;
          } else {
            toast.error("You are offline. Cannot upload photo right now.");
          }
          continue;
        }

        try {
          const orgPrefix = await resolveUploadOrgPrefix(sb);
          if (!orgPrefix) {
            toast.error("Unable to verify organization context for upload.");
            continue;
          }
          const path = `${orgPrefix}/cleaning/${crypto.randomUUID()}-${kind}.${check.ext}`;
          const { error } = await sb.storage
            .from("solar-uploads")
            .upload(path, file, { upsert: false, contentType: check.contentType });

          if (error) {
            if (allowOfflineFallback) {
              const dataUrl = await readFileAsDataUrl(file);
              uploadedUrls.push(dataUrl);
              localFallbackCount++;
            } else {
              toast.error(`Failed to upload ${file.name}: ${error.message}`);
            }
            continue;
          }

          uploadedUrls.push(buildAuthorizedMediaUrl(path));
        } catch {
          if (allowOfflineFallback) {
            const dataUrl = await readFileAsDataUrl(file);
            uploadedUrls.push(dataUrl);
            localFallbackCount++;
          } else {
            toast.error(`Failed to upload ${file.name}`);
          }
        }
      }

      if (uploadedUrls.length > 0) {
        onChange([...photos, ...uploadedUrls]);
        if (localFallbackCount === uploadedUrls.length) {
          toast.info(
            `${uploadedUrls.length} ${labelDisplay} ${uploadedUrls.length === 1 ? "photo" : "photos"} saved locally (Offline Mode)`
          );
        } else if (localFallbackCount > 0) {
          toast.warning(
            `${uploadedUrls.length - localFallbackCount} uploaded, ${localFallbackCount} saved locally`
          );
        } else {
          toast.success(
            `${uploadedUrls.length} ${labelDisplay} ${uploadedUrls.length === 1 ? "photo" : "photos"} uploaded`
          );
        }
      }
    } finally {
      setUploadingCount((c) => Math.max(0, c - files.length));
    }
  }

  function removePhoto(idx: number) {
    onChange(photos.filter((_, i) => i !== idx));
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-sm font-medium">
          {label} {required && <span className="text-red-500">*</span>}
        </Label>
        {photos.length > 0 && (
          <span className="text-[11px] font-mono font-semibold text-emerald-600 dark:text-emerald-400">
            {photos.length} {photos.length === 1 ? "photo" : "photos"} added
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <label className="flex items-center justify-center gap-1.5 px-3 py-2 bg-muted hover:bg-muted/80 rounded-lg text-xs font-medium cursor-pointer border text-foreground transition-colors">
          <Camera className="h-4 w-4 shrink-0 text-primary" />
          <span>{photos.length > 0 ? "Take Another" : "Take Photo"}</span>
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => handleFilesSelected(e.target.files)}
          />
        </label>

        <label className="flex items-center justify-center gap-1.5 px-3 py-2 bg-muted hover:bg-muted/80 rounded-lg text-xs font-medium cursor-pointer border text-foreground transition-colors">
          <ImageIcon className="h-4 w-4 shrink-0 text-primary" />
          <span>{photos.length > 0 ? "Add from Gallery" : "Choose Gallery"}</span>
          <input
            ref={galleryInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => handleFilesSelected(e.target.files)}
          />
        </label>
      </div>

      {uploadingCount > 0 && (
        <div className="flex items-center gap-1.5 text-xs text-primary font-medium">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>
            Uploading {uploadingCount} {uploadingCount === 1 ? "photo" : "photos"}...
          </span>
        </div>
      )}

      {photos.length > 0 && (
        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 pt-1">
          {photos.map((url, idx) => (
            <div
              key={`${kind}-${idx}-${url.slice(-16)}`}
              className="relative group aspect-square rounded-lg overflow-hidden border bg-muted/40"
            >
              <img
                src={url}
                alt={`${label} ${idx + 1}`}
                className="w-full h-full object-cover"
              />
              <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-black/70 text-[10px] font-mono text-white">
                #{idx + 1}
              </span>
              {(url.startsWith("http") || url.startsWith("/api/storage/media?")) && (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open full size"
                  className="absolute bottom-1 right-1 p-1 rounded bg-black/70 text-white opacity-80 hover:opacity-100 transition-opacity"
                >
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
              <button
                type="button"
                onClick={() => removePhoto(idx)}
                title="Remove photo"
                className="absolute top-1 right-1 h-5 w-5 rounded-full bg-black/75 hover:bg-red-600 text-white flex items-center justify-center transition-colors cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {photos.length > 0 ? (
        <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
          ✓ {photos.length} {labelDisplay} {photos.length === 1 ? "photo" : "photos"} ready (you can add more)
        </p>
      ) : required ? (
        <p className="text-xs text-amber-600 dark:text-amber-400">
          {requiredHint || `Required: Upload at least 1 ${labelDisplay} photo`}
        </p>
      ) : optionalHint ? (
        <p className="text-xs text-muted-foreground">{optionalHint}</p>
      ) : null}
    </div>
  );
}
