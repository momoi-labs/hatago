import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@momoi-labs/kiso-react";

import { Icon } from "./Icon.js";

/** Choose a creation form without leaving the current screen. */
export function CreateResource({
  onDeploy,
  onCreateMachine,
  onCreateDatabase,
}: {
  onDeploy: () => void;
  onCreateMachine: () => void;
  onCreateDatabase: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="primary">
          <Icon name="plus" />
          Create
          <Icon name="chevron-down" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onDeploy}>
          <span className="menu-row"><Icon name="layers" />Deploy application</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onCreateDatabase}>
          <span className="menu-row"><Icon name="database" />New database</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onCreateMachine}>
          <span className="menu-row"><Icon name="server" />New virtual machine</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
