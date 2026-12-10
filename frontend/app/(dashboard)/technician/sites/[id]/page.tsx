import { redirect } from "next/navigation";

/**
 * Field technicians do not need access to the standalone Field Site Workspace page.
 * Redirect directly to Today's Work (/technician/route).
 */
export default function TechnicianSiteDetailPage() {
  redirect("/technician/route");
}
