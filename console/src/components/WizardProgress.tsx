type Progress = { step: number; total: number };

export function WizardCounter({ step, total }: Progress) {
  return <span className="wizard-counter mono num muted" aria-live="polite">Step {step} of {total}</span>;
}

export function WizardProgress({ step, total, labels }: Progress & { labels?: readonly string[] }) {
  const columns = { gridTemplateColumns: `repeat(${total}, minmax(0, 1fr))` };
  return <>
    <div className="wizard-progress" role="progressbar" aria-valuemin={1} aria-valuemax={total}
      aria-valuenow={step} aria-label={`Step ${step} of ${total}`} style={columns}>
      {Array.from({ length: total }, (_, index) => (
        <span key={index} className={`wizard-seg${index < step ? " is-filled" : ""}`} />
      ))}
    </div>
    {labels ? <div className="wizard-step-names t-metadata muted" style={columns}>
      {labels.map((label, index) => <span key={label} aria-current={index + 1 === step ? "step" : undefined}>{index + 1}. {label}</span>)}
    </div> : null}
  </>;
}
