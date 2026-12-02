import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function InventoryPage() {
  // Spares & Inventory is temporarily disabled from the application.
  redirect("/dashboard");
}
