import { createContext, use, useLayoutEffect, useRef, type ReactNode } from "react";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@momoi-labs/kiso-react";

import { WizardCounter, WizardProgress } from "./WizardProgress.js";

type Wizard = {
  step: number;
  labels: readonly string[];
  busy: boolean;
  onClose: () => void;
};

const WizardContext = createContext<Wizard | null>(null);

function useWizard() {
  const wizard = use(WizardContext);
  if (!wizard) throw new Error("WizardDialog needs a Root.");
  return wizard;
}

function Root({ children, ...wizard }: Wizard & { children: ReactNode }) {
  return <WizardContext value={wizard}>
    <Dialog open onOpenChange={(open) => { if (!open && !wizard.busy) wizard.onClose(); }}>
      <DialogContent className="wizard-dialog" aria-describedby={undefined}>
        {children}
      </DialogContent>
    </Dialog>
  </WizardContext>;
}

function Header({ children }: { children: ReactNode }) {
  const { step, labels } = useWizard();
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { title.current?.focus(); }, [step]);
  return <DialogHeader>
    <div className="wizard-title-row">
      <DialogTitle ref={title} tabIndex={-1}>{children}</DialogTitle>
      <WizardCounter step={step} total={labels.length} />
    </div>
    <div className="wizard-steps">
      <WizardProgress step={step} total={labels.length} labels={labels} />
    </div>
  </DialogHeader>;
}

function Footer({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  const { step, labels, busy, onClose } = useWizard();
  return <DialogFooter>
    {step > 1 ? <Button size="sm" className="wizard-back" type="button" disabled={busy} onClick={onBack}>Back</Button> : null}
    <Button size="sm" type="button" disabled={busy} onClick={onClose}>Cancel</Button>
    {step === labels.length ? children : <Button size="sm" type="submit" variant="primary" disabled={busy}>Next</Button>}
  </DialogFooter>;
}

export const WizardDialog = { Root, Header, Footer };
