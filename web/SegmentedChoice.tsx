import { useId } from "react";

export interface SegmentedOption {
  value: string;
  label: string;
}

/** Two or three choices side by side, the chosen one filled: radios underneath, so arrow keys and screen readers work as for any radio group. */
export function SegmentedChoice({
  label,
  options,
  value,
  overridden = false,
  onChoose,
}: {
  label: string;
  options: readonly SegmentedOption[];
  value: string;
  overridden?: boolean;
  onChoose: (value: string) => void;
}) {
  const name = useId();
  return (
    <div className={`segmented-choice${overridden ? " overridden" : ""}`} role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={option.value} data-chosen={option.value === value}>
          <input type="radio" name={name} value={option.value} checked={option.value === value} onChange={() => onChoose(option.value)} />
          {option.label}
        </label>
      ))}
    </div>
  );
}
