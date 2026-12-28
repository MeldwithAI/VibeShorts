"use client";

import type { ConversationState } from "../lib/studio-types";

export function ReferenceProduction({ state }: { state?: ConversationState }) {
  const reqs = state?.production?.storyboard?.asset_requirements;
  if (!reqs || reqs.length === 0) return null;
  return (
    <section className="reference-production" aria-label="Planned recurring assets">
      <h3>Planned recurring assets</h3>
      {reqs.map((a) => (
        <p key={a.key}>
          <strong>{a.name}</strong> · {a.category}
          <br />
          {a.description}
        </p>
      ))}
    </section>
  );
}
