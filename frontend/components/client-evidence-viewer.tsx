"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ShieldCheck,
  Image as ImageIcon,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Eye,
  Camera,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { parsePhotoUrls } from "@/lib/photo-evidence";
import { sanitizeClientRemarks } from "@/lib/client-sanitizer";

export type EvidenceCategory = "safety" | "before" | "after" | "damage";

export interface EvidenceItem {
  id: string;
  label: string;
  shortLabel: string;
  category: EvidenceCategory;
  indexInCategory: number;
  categoryTotal: number;
  url: string;
  caption: string;
}

interface ClientEvidenceViewerProps {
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
  compactTrigger?: boolean;
  /** When true, renders thumbnail preview cards above the pills (used in Evidence Gallery). */
  showPreviewGrid?: boolean;
}

const CATEGORY_META: Record<
  EvidenceCategory,
  {
    pillLabel: string;
    gridTitle: string;
    gridSubtitle: string;
    pillClasses: string;
    dotClasses: string;
    tintClasses: string;
  }
> = {
  safety: {
    pillLabel: "Safety / PPE",
    gridTitle: "Safety / PPE",
    gridSubtitle: "Verified PPE",
    pillClasses:
      "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30 hover:bg-blue-500/20",
    dotClasses: "bg-blue-500",
    tintClasses: "bg-blue-500/10",
  },
  before: {
    pillLabel: "Before Service",
    gridTitle: "Before",
    gridSubtitle: "Soiled Module",
    pillClasses:
      "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/20",
    dotClasses: "bg-amber-500",
    tintClasses: "bg-amber-500/10",
  },
  after: {
    pillLabel: "After Service",
    gridTitle: "After",
    gridSubtitle: "Restored Clean",
    pillClasses:
      "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/20",
    dotClasses: "bg-emerald-500",
    tintClasses: "bg-emerald-500/10",
  },
  damage: {
    pillLabel: "Damage Photo",
    gridTitle: "Damage",
    gridSubtitle: "Issue Noted",
    pillClasses:
      "bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30 hover:bg-rose-500/20",
    dotClasses: "bg-rose-500",
    tintClasses: "bg-rose-500/10",
  },
};

export function ClientEvidenceViewer({
  title = "Field Service Evidence & Verification",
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
}: ClientEvidenceViewerProps) {
  const [open, setOpen] = useState(false);
  const [activeCategoryFilter, setActiveCategoryFilter] = useState<"all" | EvidenceCategory>("all");
  const [activePhotoId, setActivePhotoId] = useState<string | null>(null);

  const { items, byCategory } = useMemo(() => {
    const safetyUrls = parsePhotoUrls(safetyPhotoUrl);
    const beforeUrls = parsePhotoUrls(beforePhotoUrl);
    const afterUrls = parsePhotoUrls(afterPhotoUrl);
    const damageUrls = parsePhotoUrls(damagePhotoUrl);

    const list: EvidenceItem[] = [];

    safetyUrls.forEach((url, i) => {
      list.push({
        id: `safety-${i}`,
        label:
          safetyUrls.length > 1
            ? `Safety Gear / PPE (${i + 1}/${safetyUrls.length})`
            : "Safety Gear / PPE Protocol",
        shortLabel: safetyUrls.length > 1 ? `Safety #${i + 1}` : "Safety",
        category: "safety",
        indexInCategory: i,
        categoryTotal: safetyUrls.length,
        url,
        caption:
          "Technician verified wearing mandatory PPE, harness, and safety footwear before climbing.",
      });
    });

    beforeUrls.forEach((url, i) => {
      list.push({
        id: `before-${i}`,
        label:
          beforeUrls.length > 1
            ? `Before Cleaning (${i + 1}/${beforeUrls.length})`
            : "Before Cleaning / Module Baseline",
        shortLabel: beforeUrls.length > 1 ? `Before #${i + 1}` : "Before",
        category: "before",
        indexInCategory: i,
        categoryTotal: beforeUrls.length,
        url,
        caption:
          "Photo recorded by technician upon arriving on site, documenting module soiling.",
      });
    });

    afterUrls.forEach((url, i) => {
      list.push({
        id: `after-${i}`,
        label:
          afterUrls.length > 1
            ? `After Cleaning (${i + 1}/${afterUrls.length})`
            : "After Cleaning / Restored State",
        shortLabel: afterUrls.length > 1 ? `After #${i + 1}` : "After",
        category: "after",
        indexInCategory: i,
        categoryTotal: afterUrls.length,
        url,
        caption:
          "Photo recorded upon successful completion of washing, verifying restored irradiance capture.",
      });
    });

    damageUrls.forEach((url, i) => {
      list.push({
        id: `damage-${i}`,
        label:
          damageUrls.length > 1
            ? `Damage Observation (${i + 1}/${damageUrls.length})`
            : "Damage & Condition Observation",
        shortLabel: damageUrls.length > 1 ? `Damage #${i + 1}` : "Damage",
        category: "damage",
        indexInCategory: i,
        categoryTotal: damageUrls.length,
        url,
        caption: damageType
          ? `Observation type: ${damageType.replace(/_/g, " ")}`
          : "Damage or roof observation recorded during site walk-around.",
      });
    });

    const grouped: Record<EvidenceCategory, EvidenceItem[]> = {
      safety: list.filter((it) => it.category === "safety"),
      before: list.filter((it) => it.category === "before"),
      after: list.filter((it) => it.category === "after"),
      damage: list.filter((it) => it.category === "damage"),
    };

    return { items: list, byCategory: grouped };
  }, [safetyPhotoUrl, beforePhotoUrl, afterPhotoUrl, damagePhotoUrl, damageType]);

  const visibleItems = useMemo(() => {
    if (activeCategoryFilter === "all") return items;
    const filtered = byCategory[activeCategoryFilter];
    return filtered.length > 0 ? filtered : items;
  }, [activeCategoryFilter, items, byCategory]);

  const activeIndex = useMemo(() => {
    if (visibleItems.length === 0) return 0;
    const idx = visibleItems.findIndex((it) => it.id === activePhotoId);
    return idx >= 0 ? idx : 0;
  }, [visibleItems, activePhotoId]);

  const selectedPhoto = visibleItems[activeIndex] ?? null;

  // Keyboard arrow navigation when lightbox is open
  useEffect(() => {
    if (!open || visibleItems.length <= 1) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        const nextIdx = (activeIndex + 1) % visibleItems.length;
        setActivePhotoId(visibleItems[nextIdx].id);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        const prevIdx = (activeIndex - 1 + visibleItems.length) % visibleItems.length;
        setActivePhotoId(visibleItems[prevIdx].id);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, visibleItems, activeIndex]);

  const hasAnyPhotos = items.length > 0;
  const showDamageNoteOnly = Boolean(damageObserved && byCategory.damage.length === 0);

  if (!hasAnyPhotos && !damageObserved) {
    if (!showPreviewGrid) {
      return <span className="text-xs text-muted-foreground">—</span>;
    }
  }

  function openCategory(cat: EvidenceCategory) {
    const catItems = byCategory[cat];
    if (catItems.length > 0) {
      setActiveCategoryFilter(cat);
      setActivePhotoId(catItems[0].id);
    } else if (items.length > 0) {
      setActiveCategoryFilter("all");
      setActivePhotoId(items[0].id);
    } else {
      setActiveCategoryFilter("all");
      setActivePhotoId(null);
    }
    setOpen(true);
  }

  function handleSelectCategoryFilter(cat: "all" | EvidenceCategory) {
    setActiveCategoryFilter(cat);
    const targetList = cat === "all" ? items : byCategory[cat];
    if (targetList.length > 0) {
      setActivePhotoId(targetList[0].id);
    }
  }

  function goPrev() {
    if (visibleItems.length <= 1) return;
    const prevIdx = (activeIndex - 1 + visibleItems.length) % visibleItems.length;
    setActivePhotoId(visibleItems[prevIdx].id);
  }

  function goNext() {
    if (visibleItems.length <= 1) return;
    const nextIdx = (activeIndex + 1) % visibleItems.length;
    setActivePhotoId(visibleItems[nextIdx].id);
  }

  const presentCategories = (["safety", "before", "after", "damage"] as EvidenceCategory[]).filter(
    (cat) => byCategory[cat].length > 0
  );

  const previewCategories: EvidenceCategory[] =
    byCategory.damage.length > 0 || damageObserved
      ? ["safety", "before", "after", "damage"]
      : ["safety", "before", "after"];

  return (
    <>
      {showPreviewGrid && (
        <div
          className={`grid gap-2 ${
            previewCategories.length === 4 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3"
          }`}
        >
          {previewCategories.map((cat) => {
            const catItems = byCategory[cat];
            const cover = catItems[0];
            const meta = CATEGORY_META[cat];
            const extraCount = catItems.length - 1;

            return (
              <div key={cat} className="space-y-1 text-center">
                <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider block">
                  {meta.gridTitle}
                </span>
                {cover ? (
                  <button
                    type="button"
                    onClick={() => openCategory(cat)}
                    className="relative w-full aspect-square rounded-md overflow-hidden border bg-muted/30 group cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary"
                    title={`View ${catItems.length} ${meta.gridTitle} ${catItems.length === 1 ? "photo" : "photos"}`}
                  >
                    <img
                      src={cover.url}
                      alt={cover.label}
                      className="w-full h-full object-cover transition-transform group-hover:scale-105"
                      onError={(e) => {
                        (e.target as HTMLElement).style.display = "none";
                      }}
                    />
                    <div className={`absolute inset-0 ${meta.tintClasses} pointer-events-none`} />
                    {extraCount > 0 && (
                      <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-mono font-bold shadow">
                        +{extraCount} more
                      </span>
                    )}
                  </button>
                ) : (
                  <div className="aspect-square rounded-md border border-dashed flex flex-col items-center justify-center bg-muted/10 p-1 text-muted-foreground text-[9px]">
                    <span>{cat === "damage" && damageObserved ? "Note Only" : "No Photo"}</span>
                  </div>
                )}
                <span
                  className={`text-[9px] font-medium block truncate ${
                    cover
                      ? cat === "safety"
                        ? "text-blue-600 dark:text-blue-400"
                        : cat === "before"
                        ? "text-amber-600 dark:text-amber-400"
                        : cat === "after"
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-rose-600 dark:text-rose-400"
                      : "text-muted-foreground"
                  }`}
                >
                  {cover
                    ? catItems.length > 1
                      ? `${catItems.length} Photos`
                      : meta.gridSubtitle
                    : cat === "damage" && damageObserved
                    ? damageType?.replace(/_/g, " ") || "Observed"
                    : "Pending"}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Compact category trigger pills */}
      {(hasAnyPhotos || showDamageNoteOnly) && (
        <div className={`flex flex-wrap items-center gap-1.5 ${className}`}>
          {presentCategories.map((cat) => {
            const count = byCategory[cat].length;
            const meta = CATEGORY_META[cat];
            const labelText =
              cat === "damage"
                ? count > 1
                  ? `Damage Photos (${count})`
                  : "Damage Photo"
                : count > 1
                ? `${meta.pillLabel} (${count})`
                : meta.pillLabel;

            return (
              <button
                key={cat}
                type="button"
                onClick={() => openCategory(cat)}
                className={`inline-flex items-center gap-1.5 text-xs font-medium px-2 py-0.5 rounded-md border transition-all cursor-pointer ${meta.pillClasses}`}
              >
                {cat === "after" && <ShieldCheck className="h-3 w-3" />}
                {cat === "before" && <ImageIcon className="h-3 w-3" />}
                {cat === "safety" && <ShieldCheck className="h-3 w-3" />}
                {cat === "damage" && <AlertTriangle className="h-3 w-3" />}
                <span>{labelText}</span>
                <Eye className="h-2.5 w-2.5 opacity-60 ml-0.5" />
              </button>
            );
          })}

          {showDamageNoteOnly && (
            <button
              type="button"
              onClick={() => openCategory("damage")}
              className={`inline-flex items-center gap-1.5 text-xs font-medium px-2 py-0.5 rounded-md border transition-all cursor-pointer ${CATEGORY_META.damage.pillClasses}`}
            >
              <AlertTriangle className="h-3 w-3" />
              <span>Condition Note</span>
              <Eye className="h-2.5 w-2.5 opacity-60 ml-0.5" />
            </button>
          )}
        </div>
      )}

      {/* Full Multi-Photo Lightbox Modal */}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl md:max-w-3xl max-h-[92vh] overflow-y-auto p-5 sm:p-6">
          <DialogHeader className="pb-3 border-b">
            <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
              <div>
                <DialogTitle className="text-lg font-bold flex items-center gap-2">
                  <Camera className="h-5 w-5 text-primary" />
                  {title}
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground mt-0.5">
                  {subtitle || "Tamper-evident photographic evidence collected during on-site visit."}
                </DialogDescription>
              </div>
              <Badge variant="outline" className="text-xs font-mono">
                {items.length} {items.length === 1 ? "Photo" : "Photos"} Recorded
              </Badge>
            </div>
          </DialogHeader>

          {/* Category Filter Tabs */}
          {items.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <Button
                type="button"
                variant={activeCategoryFilter === "all" ? "default" : "outline"}
                size="sm"
                onClick={() => handleSelectCategoryFilter("all")}
                className="text-xs h-7"
              >
                All ({items.length})
              </Button>
              {presentCategories.map((cat) => (
                <Button
                  key={cat}
                  type="button"
                  variant={activeCategoryFilter === cat ? "default" : "outline"}
                  size="sm"
                  onClick={() => handleSelectCategoryFilter(cat)}
                  className="text-xs h-7 gap-1.5"
                >
                  {cat === "after" && <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />}
                  {cat === "before" && <ImageIcon className="h-3.5 w-3.5 text-amber-400" />}
                  {cat === "safety" && <ShieldCheck className="h-3.5 w-3.5 text-blue-400" />}
                  {cat === "damage" && <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />}
                  {CATEGORY_META[cat].gridTitle} ({byCategory[cat].length})
                </Button>
              ))}
            </div>
          )}

          {/* Damage observation banner when recorded */}
          {damageObserved && (
            <div className="p-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-rose-500 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold">Damage / Condition Observation:</span>{" "}
                <span className="capitalize">
                  {damageType ? damageType.replace(/_/g, " ") : "Surface or roof observation recorded"}
                </span>
                {byCategory.damage.length === 0 && (
                  <span className="text-muted-foreground ml-1">(No separate damage photo attached)</span>
                )}
              </div>
            </div>
          )}

          {/* Main Active Photo Display */}
          {selectedPhoto ? (
            <div className="space-y-3">
              <div className="relative aspect-[16/10] sm:aspect-[16/9] bg-black/90 rounded-xl overflow-hidden border flex items-center justify-center">
                <img
                  key={selectedPhoto.id}
                  src={selectedPhoto.url}
                  alt={selectedPhoto.label}
                  className="w-full h-full object-contain"
                  onError={(e) => {
                    (e.target as HTMLElement).style.display = "none";
                  }}
                />

                {/* Top-left Label Overlay */}
                <div className="absolute top-3 left-3 bg-black/75 backdrop-blur-md text-white text-xs px-2.5 py-1 rounded-md flex items-center gap-1.5 border border-white/10">
                  <span className={`h-2 w-2 rounded-full ${CATEGORY_META[selectedPhoto.category].dotClasses}`} />
                  <span className="font-medium">{selectedPhoto.label}</span>
                </div>

                {/* Top-right Counter Overlay */}
                {visibleItems.length > 1 && (
                  <div className="absolute top-3 right-3 bg-black/75 backdrop-blur-md text-white text-xs font-mono px-2.5 py-1 rounded-md border border-white/10">
                    {activeIndex + 1} / {visibleItems.length}
                  </div>
                )}

                {/* Prev / Next Navigation Arrows */}
                {visibleItems.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={goPrev}
                      aria-label="Previous photo"
                      className="absolute left-3 top-1/2 -translate-y-1/2 h-9 w-9 rounded-full bg-black/70 hover:bg-black/90 text-white flex items-center justify-center border border-white/15 transition-colors cursor-pointer"
                    >
                      <ChevronLeft className="h-5 w-5" />
                    </button>
                    <button
                      type="button"
                      onClick={goNext}
                      aria-label="Next photo"
                      className="absolute right-3 top-1/2 -translate-y-1/2 h-9 w-9 rounded-full bg-black/70 hover:bg-black/90 text-white flex items-center justify-center border border-white/15 transition-colors cursor-pointer"
                    >
                      <ChevronRight className="h-5 w-5" />
                    </button>
                  </>
                )}

                {/* Bottom-right Open Full Res */}
                <a
                  href={selectedPhoto.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="absolute bottom-3 right-3 bg-black/75 hover:bg-black/90 text-white text-xs px-2.5 py-1 rounded-md flex items-center gap-1 border border-white/10 transition-colors"
                >
                  <span>Open Full Resolution</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>

              {/* Scrollable Thumbnail Filmstrip for ALL visible photos */}
              {visibleItems.length > 1 && (
                <div className="flex items-center gap-2 overflow-x-auto pb-1">
                  {visibleItems.map((it) => {
                    const isSelected = it.id === selectedPhoto.id;
                    return (
                      <button
                        key={it.id}
                        type="button"
                        onClick={() => setActivePhotoId(it.id)}
                        className={`relative shrink-0 w-16 h-16 rounded-lg overflow-hidden border-2 transition-all cursor-pointer ${
                          isSelected
                            ? "border-primary ring-2 ring-primary/30 scale-[1.02]"
                            : "border-border opacity-70 hover:opacity-100"
                        }`}
                        title={it.label}
                      >
                        <img
                          src={it.url}
                          alt={it.label}
                          className="w-full h-full object-cover"
                        />
                        <span
                          className={`absolute top-1 left-1 h-2 w-2 rounded-full ring-1 ring-white ${
                            CATEGORY_META[it.category].dotClasses
                          }`}
                        />
                        <span className="absolute bottom-0 inset-x-0 bg-black/70 text-[9px] text-white font-medium text-center truncate px-0.5 py-0.5">
                          {it.shortLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Photo description / technician note */}
              <div className="p-3 bg-muted/40 rounded-lg text-xs space-y-1">
                <div className="font-semibold text-foreground flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                  <span>{selectedPhoto.caption}</span>
                </div>
                {sanitizeClientRemarks(remarks) && (
                  <p className="text-muted-foreground pt-1 border-t mt-1">
                    <span className="font-medium text-foreground">Technician Log:</span> {sanitizeClientRemarks(remarks)}
                  </p>
                )}
              </div>
            </div>
          ) : (
            sanitizeClientRemarks(remarks) && (
              <div className="p-3 bg-muted/40 rounded-lg text-xs">
                <span className="font-medium text-foreground">Technician Log:</span> {sanitizeClientRemarks(remarks)}
              </div>
            )
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
