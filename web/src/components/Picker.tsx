import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Shimmer } from "./shared";

export type PickOption = { value: string; label: ReactNode; sub?: ReactNode; mark?: ReactNode };

/** The app's own dropdown: a field-sized button and a panel of rows, in place of the browser's select. */
export function Picker({
  value,
  options,
  onChange,
  placeholder,
  empty,
  label,
  loading,
}: {
  value: string;
  options: PickOption[];
  onChange: (v: string) => void;
  placeholder: ReactNode;
  empty?: ReactNode;
  label: string;
  loading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const cur = options.find((o) => o.value === value);
  const none = !loading && options.length === 0;
  return (
    <div className="pk" ref={ref}>
      <button
        type="button"
        className={open ? "field pk-btn on" : "field pk-btn"}
        onClick={() => !none && !loading && setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        disabled={none || loading}
      >
        {cur ? (
          <span className="pk-cur">
            {cur.mark}
            <span className="pk-txt">
              <span>{cur.label}</span>
              {cur.sub && <span className="pk-sub">{cur.sub}</span>}
            </span>
          </span>
        ) : (
          loading ? <Shimmer w={180} h="0.9em" /> : <span className="pk-ph">{none ? (empty ?? placeholder) : placeholder}</span>
        )}
        {!none && <ChevronDown size={16} className="pk-chev" />}
      </button>
      {open && (
        <div className="pk-panel" role="listbox" aria-label={label}>
          {options.map((o) => (
            <button
              type="button"
              key={o.value}
              role="option"
              aria-selected={o.value === value}
              className={o.value === value ? "pk-row on" : "pk-row"}
              onClick={() => (onChange(o.value), setOpen(false))}
            >
              {o.mark}
              <span className="pk-txt">
                <span>{o.label}</span>
                {o.sub && <span className="pk-sub">{o.sub}</span>}
              </span>
              {o.value === value && <Check size={15} className="pk-check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
