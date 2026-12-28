import type { ReactNode } from "react";
import { Card, CardContent } from "@momoi-labs/kiso-react";

export function SettingCard({ id, title, description, actions, children }: {
  id: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={`setting-${id}`} className="setting-group-section" aria-labelledby={`setting-${id}-title`}>
      <div className="setting-group-head">
        <div className="setting-group-aside">
          <h3 id={`setting-${id}-title`} className="settings-section-title">{title}</h3>
          {description ? <p className="settings-section-description">{description}</p> : null}
        </div>
        {actions ? <div className="setting-card-actions">{actions}</div> : null}
      </div>
      <Card className="setting-card settings-group">
        <CardContent>{children}</CardContent>
      </Card>
    </section>
  );
}
