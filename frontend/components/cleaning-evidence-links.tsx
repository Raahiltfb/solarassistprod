"use client";

import React from "react";
import { ClientEvidenceViewer } from "@/components/client-evidence-viewer";

interface CleaningEvidenceLinksProps {
  title?: string;
  subtitle?: string;
  safetyPhotoUrl?: string | null;
  beforePhotoUrl?: string | null;
  afterPhotoUrl?: string | null;
  damagePhotoUrl?: string | null;
  damageObserved?: boolean | null;
  damageType?: string | null;
  remarks?: string | null;
  className?: string;
  showPreviewGrid?: boolean;
}

export function CleaningEvidenceLinks({
  title,
  subtitle,
  safetyPhotoUrl,
  beforePhotoUrl,
  afterPhotoUrl,
  damagePhotoUrl,
  damageObserved,
  damageType,
  remarks,
  className = "",
  showPreviewGrid = false,
}: CleaningEvidenceLinksProps) {
  return (
    <ClientEvidenceViewer
      title={title}
      subtitle={subtitle}
      safetyPhotoUrl={safetyPhotoUrl}
      beforePhotoUrl={beforePhotoUrl}
      afterPhotoUrl={afterPhotoUrl}
      damagePhotoUrl={damagePhotoUrl}
      damageObserved={damageObserved}
      damageType={damageType}
      remarks={remarks}
      className={className}
      showPreviewGrid={showPreviewGrid}
    />
  );
}
