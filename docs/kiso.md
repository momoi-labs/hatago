# Kiso in hatago

The console follows Kiso. This file records product decisions. The installed
contracts own the shared rules.

## Contracts

- Packages in `console/`: `@momoi-labs/kiso-react` 0.45.0 and
  `@momoi-labs/kiso` 1.24.0, resolved in `console/package-lock.json`.
- Contracts: `console/node_modules/@momoi-labs/kiso/kiso/`. Start at `AGENTS.md`.

## Paths

| What | Where |
| --- | --- |
| Screens | `console/src/views/` |
| Entry points | `console/src/main.tsx`, `console/src/login.tsx`, `console/src/setup.tsx` |
| Device setup | `console/src/device-setup.tsx` |
| Product components | `console/src/components/` |
| Product CSS | `console/src/console.css`, `console/src/views/events.css`, `console/src/components/git-workflow.css` |
| Appearance attributes | `console/index.html`, `console/login.html`, `console/setup.html` |

`console.css` imports `@momoi-labs/kiso-react/styles.css` once, before product
rules. All entry points use it.

## Product components

| Component | Purpose |
| --- | --- |
| `WizardProgress`, `WizardCounter` | Shared segmented progress bar and step count for onboarding and dialog wizards. Supply step labels for a named sequence. |
| `WizardDialog.Root`, `Header`, `Footer` | Kiso Dialog with a step heading, progress, Back, Cancel and one submit action. The form owns validation and step changes. |
| `OnboardingWizard` (`WizardCard`, `CopyField`) | Shared 4-step cross-URL onboarding shell (`DNS → Certificate → Passkey → Ready`) used by `/setup` (`device-setup.tsx`) and `/console/login.html` (`login.tsx`), with segmented progress bar, fixed-height copyable command fields and zero-shift toggles |
| `Shell` | The console's `ConsoleShell`: navigation, breadcrumb, the `⌘K` quick switcher trigger, the health status, and the account menu (with the Host version) |
| `QuickSwitcher` | Global `⌘K` / `Ctrl+K` `CommandPalette` jumping to apps, logs, databases, machines, pages, settings and actions |
| `CreateResource` | Instant `DropdownMenu` in the Overview header to deploy an application or create a database or machine |
| `BrandMark`, `BrandLockup`, `BrandWordmark`, `BrandSymbol`, `Lockup` | The hatago brand (`docs/brand/`): a four-panel Japanese *noren* mark paired with customized Fraunces baked `<path>` outlines, rendered inline with CSS `light-dark(...)` colors. The sidebar bar (`shellLayout`) shows the lockup alone, the collapsed rail, phone header and onboarding wizard header show the symbol, and login shows the lockup with the origin. Both mark and lockup share the `256`-unit height (`--size-control-sm`), so the *noren* does not move or resize on collapse. Browser favicons use a responsive two-slit `16 px` cut with a dark-tab border ring |
| `AppForm`, `NativeAppForm`, `PostgresFields` | Application and database configuration |
| `CustomImageEditor`, `EnvironmentEditor` | Image and virtual machine configuration |
| `Glance` | Detail-page metrics |
| `LastRun`, `AppLogPane`, `LogSurface` | Run progress and output |
| `Failure`, `Causes` | Backend error reports |
| `RouteTable`, `RouteDialog`, `RedirectDialog` | Routes and redirects |
| `DefinitionPicker`, `definitionOf` | Application definition choice, with native runtime taking precedence over Git source |
| `GitSourceFields`, `GitConnectionSelector`, `GitRepositoryPicker` | Repository URL, ref, pin and saved repository access |
| `GitWorkflowFields`, `GitUpdateDialog`, `GitBuildRun` | Container Git setup, reviewed updates and build task output |
| `Dependencies`, `ShellEditor`, `Steps`, `Step` | Runtime tool versions, shell commands and recipe sections |
| `NativeVariables` | Saved Application Variables, separate from configuration submission |
| `AppSummary`, `GroupCard`, `ProcessCard` | Application facts and running processes |
| `LogPane`, `Logs`, `useToast` | Logs and action feedback |
| `PrivateAccessField`, `DatabaseConnections` | Application access grants and managed database connections for Applications and Host clients |
| `NewConnectionWizard`, `ViewConnectionDialog`, `DisconnectConnectionDialog` | The three actions in Connections. `ConnectionDraftProvider` keeps both consumer drafts. `ConnectionSecretProvider` limits revealed credentials to the open dialog. |
| `DatabaseBackups` | A managed database server's backups: on or off, days to keep, the repository's backups, restore to a new server and verification |
| `useConsoleWidth` in `console/src/lib/viewportWidth.ts` | The saved console width, shared by the Display setting and the Changed filter |
| `StatusFilter` | The segmented All, Running, Failed, Stopped filter on a workload list |
| `WorkloadCells` | `Usage` and `Activity` table cells for a workload row, shared by Apps and Machines |
| `RestoreDialog` | Restores a server's backups into a new server. The Backups tab opens it for one server, and the Databases list lets the Operator pick the source |
| `barSteps`, `phase` in `console/src/lib/runSteps.ts` | Task progress and phase labels |

`EnvironmentEditor` is exported from `console/src/views/Environments.tsx`.
Other components above live in `console/src/components/`.

## Product rules

- Domain names follow `CONTEXT.md`. Repository documentation is English.
- Application source and runtime are separate. A Git-backed native Application
  uses the native form and the existing Git update review workflow.
- Settings > General > Applications edits Host native build limits with explicit
  Save and Discard controls, using MiB for source and payload sizes.
- Native Git build commands run for each candidate checkout. Setup commands
  belong to the Application Account recipe, not the Git build.
- Workers and static sites are native Git Applications. Show the runtime tools
  in `Dependencies`; require Web publication and a loopback port. A config with
  `main` supports JS/TS module Workers; a config with `assets` serves a static
  site with `single-page-application` fallback. Cloudflare storage bindings are
  not supported.
- `Failure` is a tinted error Alert by default. Pass `incident` only for a
  blocking incident at the top of a detail screen: the last failed deploy,
  database operation, image build or virtual machine operation. It then
  renders Kiso's loud Alert with the animated top tape. The header holds
  `AlertLabel`, a Details toggle and the recovery action. The causes read
  bottom-up as a Git graph: the root cause on a solid trunk, the steps it was
  triggered while on a dashed branch in mono, and the result where the branch
  merges back. Closed, the Alert shows the root cause and a faded peek of the
  next row. A report with no causes shows the error as the single Cause, with
  no graph and no Details. Show at most one loud Alert per view. Form, dialog
  and action errors stay tinted.
- The loud Alert means the workload is down. Its label says so: `Application
  is down` or `Database is down`. When the workload still runs and only its
  last deploy or operation failed, pass `blocking={false}`. `Failure` then
  keeps the label and the graph in a tinted Alert, with no tape.
- A status badge starts with a capital: `Running`, `Failed`, `Stopped`,
  `Pending`. Use `statusLabel` for a status the backend sends in lowercase.
- An Application that does not run shows its status only. `HttpStatus` and
  `DeploymentReadiness` join the `Lifecycle` cluster when it runs.
- A detail screen's header row has no editorial block padding and centers
  the title with the `Lifecycle` cluster. A loud Alert right after it sits
  closer to the header than to the content below.
- The real console is the bundle embedded by `cargo run -- serve`. A Vite
  preview or prototype does not verify backend behavior.
- Keep the console's list, detail and create compositions from
  `skills/add-page/SKILL.md` and ADR-0024.
- Use the same appearance attributes on all three HTML entry points, except
  the header variant noted below.
  `console/tests/appearance.test.mjs` records the selected values.
- Default to light. A saved light, dark or system selection takes precedence
  before first paint. System removes `data-theme` and follows the OS.
- Use the Aresta visual style (`data-visual-style="aresta"`) with the `snes`
  neutral and the `noren` accent (`data-neutral="snes"`,
  `data-accent="noren"`): warm linen and cedar in light, warm charcoal and
  steel-indigo in dark. Light mode has no pure white canvas and no pale-blue
  tint. The browser `theme-color` is `#e8e5db` in light and `#292824` in dark.
- Use the accent as primary, Inter, mono technical text, flat controls,
  segmented progress, no panel labels, the default shell with automatic outer
  chrome, surface chrome tone, a separate brand bar with no brand stripe, a
  default-size header, full page width and start alignment. The console uses
  the default header variant. Login and setup keep the floating header,
  because they have no sidebar.
- The console frame has sharp vertical borders on a `--color-surface` backdrop.
  The gutters outside the frame carry Kiso's `ajiro` weave
  (`data-background-style="ajiro"`, `data-background-strength="visible"`,
  `data-background-placement="outside"`), painted from the `--canvas-*`
  properties with no pattern of our own. The frame itself stays solid, so
  `main` keeps the muted text colors Kiso drops over a pattern. Login and setup
  put the same weave behind the wizard card. Settings > General > Display sets
  its width, and `data-console-width` on `<html>` carries the choice: `auto`
  (default) is `clamp(1380px, 75vw, 2880px)`, `50` is 1380px, `75` is
  `max(1380px, 75vw)` and `100` fills the window with no side borders or weave.
  The borders and the weave also go away when the window is 1380px or narrower.
  The choice lives in `localStorage` under `hatago-console-width`, applies at
  once with no Save and is restored before first paint. Any value but `auto`
  counts as Changed.
- The DNS suffix is the breadcrumb root and links to the console
  home. Without a suffix the root reads "Console". Below 700px the
  breadcrumb shows only the current page. The lockup stands alone, with no
  suffix under it.
- Use solid rounded frames across panels and controls (`data-frame-scope="all"`),
  medium corners, no shadows, no corner marks, normal clearance and solid panels.
- A `Diagram` sets its own look: solid border, small rounded corners, no
  corner marks, quiet crosses, orthogonal edges and the `stealth` arrowhead. It
  keeps `direction="right"`. `direction="grid"` needs bands of columns and
  suits a drawing with two axes, which these are not.
- `.app-diagram` follows the theme on a recessed `--color-muted` canvas with
  Kiso's quiet cross pattern, and its nodes use the card color.
- Use the mono chart palette, straight chart lines, no chart fill, the standard chart layout and
  table legends. Keep existing product-specific chart legend visibility.
- The shell is `ConsoleShell`: a collapsible sidebar with the toggle in the
  header, before the breadcrumb. From 700px to 1023px the navigation opens
  in a drawer. Below 700px it moves to ConsoleShell's bottom navigation: the
  first four destinations, then More for the rest.
- The sidebar lists pages, not records, in four groups. Overview stands
  alone, without a label. Workloads holds Apps, Databases, Machines and
  Images. Network holds Routes and DNS. System holds Events, Host and
  Settings.
- A detail or create screen marks its list as the current destination, and
  its breadcrumb leads back to that list: Apps, Databases, Machines or
  Images.
- Apps, Databases and Machines show a danger `Badge` with the count of
  failed workloads, and no badge at zero. The count comes from
  `failedCounts` in `lib/overview.ts`, the same source as the Overview's
  Needs attention list.
- The header ends with ConsoleShell's `status` (the health line) and the
  account button. Its `Popover` holds the identity with the Host version,
  `ThemeSelector` and Sign out. When a workload is down, the status links to
  it.
- Use Kiso's `Card` paint layer for shaped shadows. A table that is its own
  panel sits in `TableFrame`, never in a hand-written `div.table-wrap`. Other native frames
  need `PanelShadow` as their first child, as documented in the installed
  tokens.
- A list page is Kiso's `ListPage`: the title and the primary action, then
  the filters, then the table, with the count in its footer. Loading is
  `Skeleton`. An empty list is the header and one `Card` with the
  `EmptyState`, edge to edge: no filters, no table, no count. The
  `EmptyState` has a title and one sentence, no icon and no button. The
  Overview's first-run `EmptyState` is the exception: it offers Deploy
  application and Create database. A filter
  that empties a non-empty list keeps the table and shows a "No X match your
  filters." row. Events has no header action and ListPage requires one, so
  Events writes the same markup by hand.
- An `EmptyState` touches its frame on all four sides. In a Settings pane, the group keeps only its title row and the
  `EmptyState` in a `div.empty-frame`: no search, no table header. The frame
  draws the divider under the title, so the stripes start at the title row.
  In a tab with other content, it sits alone in a `Card`, where the table
  would be.
- The Overview is a triage screen, top to bottom: a compact Needs attention
  card (single-line truncated errors), the stat strip (with deep links to
  filtered Apps, Routes and DNS), then Workloads and Recent activity side by
  side in a stretched 7/5 `.overview-panes` split on desktop (stacking below
  1024px) so both pane headers and bottoms align. Recent activity groups
  consecutive lifecycle bursts and identical failures per subject and truncates
  long error lines with full text on hover.
- Apps opens on a Rich Cards view (`Cards | Table` icon toggle persisted in
  `localStorage`), with a single uniform-height filter toolbar (`Search`,
  `StatusFilter` with live counts, and layout toggle), inline quick actions
  (`Open`, `Logs`, lifecycle menu) and URL-synced filters
  (`#apps?status=...&q=...`).
- Filter bars (`.list-filters`) never mount or unmount a trailing Clear
  filters button next to `StatusFilter`, avoiding horizontal layout shift; a
  Reset filters action appears inline in the empty-match row or footer instead.
- `StatusFilter` renders Kiso's segmented `RadioGroup` with live status counts
  and an elevated surface thumb so the primary header CTA stays the sole loud
  accent.
- Detail screens sync their active tab to the URL fragment (`#app-<id>?tab=logs`)
  so quick actions like Logs deep-link directly.
- A managed database lists Application and Host client connections in one
  table under Connections. A dialog tracks the connection ID so the status
  follows the latest server response. A Host client shows its loopback
  endpoint. An Application shows its Variable and has an Open application action.
- New connection has two steps, Consumer and Database. Switching consumers
  keeps both drafts. Only the selected consumer is submitted. The database
  name follows the consumer until the Operator edits it. Host clients and
  Native processes share an automatic loopback port. Warn before PostgreSQL
  restarts to open or close it.
- View connection groups facts in `.wizard-group`. The ghost button at the
  left of the footer shows or hides the password and URL together. Copy
  works while masked and leaves both values hidden. Copy & close copies the
  URL. If the clipboard is blocked, keep the dialog open and show both values
  in read-only fields so the Operator can select and copy either value with
  the keyboard. Never store revealed credentials in the query cache.
- Close and Escape abort a pending `POST .../reveal` before copying starts.
  Once the console calls `navigator.clipboard.writeText`, it can stop waiting
  for permission, but it cannot cancel the browser's write. The browser may
  still update the clipboard after the dialog closes. A late result must
  never show a toast, reveal credentials or close another dialog.
- Needs attention is a `Card` that shows only while a workload has failed.
  Each row has the failed `StatusBadge`, the name and kind, the real error,
  and one button that opens the workload.
- The stat strip is four `Stat`s in one `Card` with the class
  `layout-stats`, as in Kiso's dashboard template: Workloads, Host load,
  Proxy traffic and DNS queries. A hairline divides them. Four columns, two
  at 1100px and below, one at 560px and below. A value with no sample reads
  "—", never zero.
- A trend is labeled with the window the Host really keeps ("Last 5 min"),
  never with a fixed "Last hour".
- A list's status filter is `StatusFilter`: Kiso's segmented `RadioGroup`
  with All, Running, Failed and Stopped and optional live counts. It is shared
  by Apps, Databases and Machines.
- On Apps and Machines a row click opens the detail screen. The name is a
  real link, so the keyboard and a new tab work too. Below 700px,
  `.wide-only` hides the secondary columns so the table never scrolls
  sideways.
- A screen header is the title and at most one action. No
  `PageHeaderDescription` on list, create, Host, Events or Settings screens,
  so every title sits where the Kiso CRUD puts it. The Overview is the
  exception: its description names the domain and counts the workloads, and
  Create is always in its header.
- No disabled header action. Hide an action the Operator cannot take, and let
  the empty state say why. Routes always offers Add route, because an
  External app needs no Application.
- A list's `TableFrame` fits its rows. `data-fill="false"` opts out of Kiso's
  stretch for a last-child table, so Databases and Events do not fill the
  window.
- Settings opens in Kiso's `SettingsDialogContent` modal (sized in a wide
  landscape frame) over the current screen (keeping the underlying view intact
  on close), using a sticky header with `SettingsFilterBar` (global keyword
  search plus `All` and `Changed` filter buttons with live counts, matching
  Keiko) and a continuous top-to-bottom `SettingsSplit` inside `DialogBody`.
  Form, toggle and key-value groups use Kiso's `SettingsSection`,
  `SettingsRow`, `SettingsSwitchLabel`, `SettingsOriginAction` and
  `SettingsRowActions`; table-backed settings (`Passkeys`, `API keys`,
  `Git connections`, `Scheduled tasks`) share the same external heading and
  flush grouped card via `SettingCard`, with fixed column widths on
  `Scheduled tasks` so toggling a schedule never shifts columns.
  `#settings/<section>/<setting>` opens the dialog and scrolls directly to the
  target group. Settings in the sidebar carries the failing count. Every
  section stays mounted while the dialog is open, so an unsaved form survives
  filtering.
- Creating an Application keeps essential fields upfront and folds optional
  domain settings (custom hostname and aliases) inside Kiso's `Disclosure`,
  opening automatically on validation error.
- A table has one frame, like Kiso's CRUD Products list. A table that is
  its own panel keeps its `TableFrame`. A table inside a `Card`, a detail
  tab or another panel uses `TableFrame frame="none"`. A pane that holds
  only a table is `GridPane frame="none"` with a framed `TableFrame` under
  the title, as in Kiso's dashboard template. The table never sits inside a
  padded pane card. Every other pane on a summary or on the Overview follows
  the same shape: `GridPane frame="none"` with the body in a `Card`, so each
  pane reads as a title above one framed body. A setting card has
  no frame inside it, and its table sits flush with the card edges, with no
  search or count. Kiso clips a form footer only when the form is the card's
  last child. A card body is not, so `console.css` applies the same
  `--pixel-footer-clip` to the body when a form, a flush table or an empty
  frame ends it.
  Kiso has no rule for this case, so it is product CSS.
- Stack sibling panels in `.panel-stack`, not `.stack`. Kiso's `.stack` gap
  is a fixed 16px. A `.panel-stack` uses `--presentation-grid-gap`, as Kiso asks of custom page
  compositions. Settings sections use the same gap.
- The `.detail-tabs` card is the outermost panel and casts the shadow. The
  panels, diagram nodes and log views in a tab keep their frame and cast
  none.
- Events renders as day-grouped Aresta cards (matching Settings' external
  section headings and inset dividers) with a full-width uniform-height filter
  toolbar (`Search`, date-range `Select` for `All time`, `Today`, `Last 3 days`,
  `Last 7 days`, `Older`, and segmented status filter for `All`, `Done`,
  `Active`, `Failed`). Clicking any event opens Kiso's right-side `Drawer`
  (`placement="side"`, square edge) with an execution timeline, failure card
  with copy action, grouped metadata card (with copyable Event ID), and a
  primary button to open the affected resource.
- Kiso suggests a no-results `EmptyState` with Clear filters. The console
  keeps a plain "No X match your filters." row, per `skills/add-page/SKILL.md`.

## Pattern choices

These map the existing screens. They do not certify a full contract audit.

| Screen | Pattern |
| --- | --- |
| Console chrome | `application-shell`, `page-layout` |
| Overview | `dashboard` |
| Application and managed PostgreSQL detail | `crud`, with ADR-0024 detail layout |
| Managed PostgreSQL connections | `guided-flow` in a Dialog for New connection, `crud` dialogs for viewing and disconnecting |
| New application and database | `crud`, with ADR-0024 create layout |
| Apps, Databases, Machines, DNS, routes, events and custom image lists | `crud`, with ADR-0024 list layout |
| Custom image editor | `crud`, with ADR-0024 create/detail layouts |
| Virtual machine create/detail | `crud`, `guided-flow`, with ADR-0024 layouts |
| Settings: General, Access, Network, and Backups and tasks sections | `settings` |
| Settings, Access, Passkeys | `settings`; adding a passkey or creating a Person or `host` key confirms with a passkey from the card's Dialog |
| Login: passkey login, first passkey setup, CLI key step and the non-canonical name message | `login-authentication`, plus `skills/add-page/login.md` |
| Device setup | `onboarding`; outside the authenticated shell |
| Host and standalone remote screen | No full-screen pattern; product-specific terminal and remote screen |

## Exceptions

| Where | Kiso rule | Console rule | Why |
| --- | --- | --- | --- |
| `.list-filters` below 560px, `console.css` | The search and the select each take a full row. | The search and the select share one 36px row. Clear filters wraps to a second row. | The Operator compares every list with the Kiso CRUD list, whose filter row is one line at 390px. |
| `#root > .app-shell`, `console.css` | The shell spans the full viewport width. | Centers the shell at the width chosen in Settings > General > Display (`Auto` by default) with sharp outer vertical borders on a `--color-surface` backdrop with the `ajiro` canvas in the gutters, keeping every inner page left-aligned under the breadcrumb. | Prevents tables and forms from sprawling on ultrawide monitors while letting the Operator pick the density, and keeps a single left axis across Overview, Lists, Create and Settings screens. |
| `.app-shell .sidebar .nav-item` current page, `console.css` | Aresta fills the current destination with `--color-primary`. | The current destination uses `--color-accent-surface`, with `--color-primary` text in light and `--color-link` text in dark. | The primary action stays the only solid accent on a screen. |

Existing contract gaps are not approved exceptions.

## Verify

1. Install locked dependencies: `npm ci --prefix console`.
2. Run `npm test --prefix console` and `npm run typecheck --prefix console`.
3. Build the embedded bundle: `npm run build --prefix console`.
4. From the repository root, run `cargo run -- serve`. For an isolated check,
   use a separate `HATAGO_DATA_DIR`, a free `--port`, `--no-dns` and a
   nonexistent `DOCKER_HOST` socket so production workloads stay untouched.
5. Open `/console`, sign in and check `/console/` and
   `/console/setup.html`. Check fresh storage, saved themes, desktop and 390px.
6. Create an Application with the Native process definition. Check both
   Application home and Git repository sources. For Git, import a connected
   repository or enter a URL, then set the ref, context and build commands.
7. Select Worker or static site in the native process form. Confirm the tool
   versions appear, the config path is editable, and a hostname and loopback
   port are required. Deploy a module Worker and a static site, then check each
   hostname.
8. Open the saved Application's Configuration tab. Save an edit, discard an
   edit, rebuild the deployed commit, and use Update to review newer commits.
   Confirm native Applications have no Docker deployment history.

Report automated checks separately from real-console checks. Keyboard, theme,
390px layout and backend checks require the running console; do not infer them
from a successful build.
