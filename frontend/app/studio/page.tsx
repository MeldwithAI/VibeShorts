"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { AuthPanel } from "../../components/auth-panel";
import { LoadingState } from "../../components/loading-state";

function StudioInner() {
  const params = useSearchParams();
  const projectId = params.get("project") || undefined;
  return <AuthPanel projectId={projectId} />;
}

export default function StudioPage() {
  return (
    <Suspense fallback={<LoadingState className="workspace-loading centered" label="Opening your studio…" />}>
      <StudioInner />
    </Suspense>
  );
}
