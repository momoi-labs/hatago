import { RadioGroup, RadioGroupItem } from "@momoi-labs/kiso-react";

const OPTIONS = [
  ["all", "All"],
  ["running", "Running"],
  ["failed", "Failed"],
  ["stopped", "Stopped"],
] as const;

export type StatusCounts = Partial<Record<(typeof OPTIONS)[number][0], number>>;

export function StatusFilter({ label, value, counts, onChange }: {
  label: string;
  value: string;
  counts?: StatusCounts;
  onChange: (value: string) => void;
}) {
  return (
    <div className="status-filter">
      <RadioGroup variant="segmented" label={<span className="offscreen">{label}</span>} value={value} onValueChange={onChange}>
        {OPTIONS.map(([option, text]) => {
          const count = counts?.[option];
          return (
            <RadioGroupItem
              key={option}
              value={option}
              label={count !== undefined ? (
                <span className="status-filter-option">
                  <span>{text}</span>
                  <span className={`status-filter-count num${option === "failed" && count > 0 ? " is-danger" : ""}`}>{count}</span>
                </span>
              ) : text}
            />
          );
        })}
      </RadioGroup>
    </div>
  );
}
