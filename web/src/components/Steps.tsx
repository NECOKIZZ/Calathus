import type { Step } from "../onchain";
import { CURRENT } from "../chains";

/** The transactions a flow needs, ticking off as the wallet signs and the chain confirms. */
export function Steps({ steps, explorer = CURRENT.explorer }: { steps: Step[]; explorer?: string }) {
  return (
    <div className="steps" aria-live="polite">
      {steps.map((s, i) => (
        <div key={i}>
          <span className={`step-dot ${s.state}`} />
          <span style={{ color: s.state === "todo" ? "var(--text-3)" : "var(--text)" }}>{s.label}</span>
          {s.hash &&
            (explorer ? (
              <a className="mono dim" style={{ marginLeft: "auto", fontSize: 11 }} href={`${explorer}/tx/${s.hash}`} target="_blank" rel="noreferrer">
                {s.hash.slice(0, 10)}…
              </a>
            ) : (
              <span className="mono dim" style={{ marginLeft: "auto", fontSize: 11 }}>
                {s.hash.slice(0, 10)}…
              </span>
            ))}
        </div>
      ))}
    </div>
  );
}
