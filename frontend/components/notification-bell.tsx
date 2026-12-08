"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Bell, CheckCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatDateTime } from "@/lib/utils";
import type { Role } from "@/lib/types";

export function NotificationBell({ role }: { role: Role }) {
  const [notifications, setNotifications] = useState<any[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  async function fetchNotifications() {
    try {
      const res = await fetch("/api/notifications", { cache: "no-store" });
      if (!res.ok) return;
      const json = await res.json();
      setNotifications(json.notifications ?? []);
      setUnreadCount(json.unreadCount ?? 0);
    } catch {
      // silent background refresh
    }
  }

  useEffect(() => {
    fetchNotifications();
    const timer = setInterval(fetchNotifications, 45_000);
    return () => clearInterval(timer);
  }, []);

  async function markRead(id?: string) {
    try {
      await fetch("/api/notifications/read", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(id ? { id } : { mark_all: true }),
      });
      fetchNotifications();
    } catch {
      // ignore
    }
  }

  function resolveHref(n: any): string {
    if (role === "technician") {
      if (n.work_order_id) return `/service-requests/${n.work_order_id}`;
      return "/service-requests";
    }
    if (role === "senior_technician") {
      if (n.ticket_id) return `/senior-technician/issues/${n.ticket_id}`;
      return "/senior-technician/queue";
    }
    if (n.ticket_id) return `/tickets/${n.ticket_id}`;
    if (n.work_order_id) return `/service-requests/${n.work_order_id}`;
    return "/dashboard";
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative h-9 w-9"
          data-testid="notification-bell"
          aria-label="Notifications"
        >
          <Bell className="h-4 w-4" />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 h-4 min-w-[16px] px-1 rounded-full bg-destructive text-destructive-foreground text-[10px] font-bold flex items-center justify-center">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 sm:w-96 p-0">
        <div className="flex items-center justify-between px-3 py-2.5 border-b">
          <DropdownMenuLabel className="p-0 text-xs font-semibold">
            Notifications {unreadCount > 0 ? `(${unreadCount} unread)` : ""}
          </DropdownMenuLabel>
          {unreadCount > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px] gap-1"
              onClick={() => markRead()}
            >
              <CheckCheck className="h-3 w-3" /> Mark all read
            </Button>
          )}
        </div>
        <div className="max-h-80 overflow-y-auto divide-y">
          {notifications.length === 0 ? (
            <div className="py-8 px-4 text-center text-xs text-muted-foreground">
              No notifications yet.
            </div>
          ) : (
            notifications.slice(0, 15).map((n) => (
              <Link
                key={n.id}
                href={resolveHref(n)}
                onClick={() => !n.is_read && markRead(n.id)}
                className={`block px-3 py-2.5 text-xs transition-colors hover:bg-muted/50 ${
                  !n.is_read ? "bg-primary/5" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-foreground line-clamp-1">{n.title}</span>
                  {!n.is_read && <span className="h-2 w-2 rounded-full bg-primary shrink-0" />}
                </div>
                <p className="text-muted-foreground mt-0.5 line-clamp-2">{n.message}</p>
                <div className="text-[10px] text-muted-foreground mt-1">
                  {formatDateTime(n.created_at)}
                </div>
              </Link>
            ))
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
