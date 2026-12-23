import { redirect } from "next/navigation";
import { Suspense } from "react";
import { getServerSessionContext } from "@/lib/security/server-auth";

import { Shell } from "@/components/shell";
import { NavigationProgressBar } from "@/components/navigation-progress-bar";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getServerSessionContext();

  if (!session) {
    redirect("/login");
  }

  return (
    <>
      <Suspense fallback={null}>
        <NavigationProgressBar />
      </Suspense>
      <Shell profile={session.profile}>
        {children}
      </Shell>
    </>
  );
}