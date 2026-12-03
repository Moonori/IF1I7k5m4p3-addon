---
name: F1 Live
description: A dark, install-first addon surface and a private, read-only operator analytics wall.
colors:
  carbon-ground: "#0a0c12"
  panel-configure: "#11151d"
  panel-analytics: "#10131c"
  raised-configure: "#171c26"
  raised-analytics: "#151925"
  hairline-configure: "#29303d"
  hairline-analytics: "#242a3a"
  hairline-strong-configure: "#3b4554"
  hairline-strong-analytics: "#333b51"
  telemetry-white: "#f2f4fa"
  control-white: "#ffffff"
  muted-configure: "#a3adbe"
  muted-analytics: "#aab2c6"
  faint-configure: "#8b96a9"
  faint-analytics: "#8b93a8"
  signal-red: "#e10600"
  signal-red-accessible: "#ff5a54"
  signal-red-deep: "#c40500"
  healthy-green: "#52c78c"
  warning-amber: "#ffb15c"
  error-rose: "#ff9d96"
  torbox-deep: "#00444d"
  torbox-green: "#34ba90"
  torbox-mid: "#52a153"
  ink-well: "#090d13"
  ink-well-manifest: "#090c11"
  inset-surface: "#0d1118"
  secondary-hover: "#202737"
  option-text: "#d6dce5"
  chart-bar: "#454f68"
  chart-today-outline: "rgba(255, 255, 255, 0.22)"
  tooltip-surface: "#05070c"
  row-today: "#191d29"
  dialog-backdrop: "rgba(2, 4, 8, 0.76)"
  alert-border: "#5a3a18"
  alert-fill: "#1b1409"
  alert-text: "#ffd7a5"
  alert-strong: "#ffe9cc"
  error-border: "#6e3533"
  error-fill: "#251415"
  error-text: "#ffc5c0"
  success-border: "#285540"
  success-fill: "#10241b"
  success-text: "#a6e4c2"
typography:
  display:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "34px"
    fontWeight: 680
    lineHeight: 1.15
    letterSpacing: "-0.025em"
  headline:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "52px"
    fontWeight: 650
    lineHeight: 1
    letterSpacing: "-0.02em"
    fontFeature: "tnum"
  title:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.2
  section:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "18px"
    fontWeight: 650
    lineHeight: 1.35
  body:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.55
  compact:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.55
  fine:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "11px"
    fontWeight: 400
    lineHeight: 1.55
  control:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "14px"
    fontWeight: 600
    lineHeight: 1.25
  display-compact:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "30px"
    fontWeight: 680
    lineHeight: 1.15
    letterSpacing: "-0.025em"
  headline-compact:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "44px"
    fontWeight: 650
    lineHeight: 1
    letterSpacing: "-0.02em"
    fontFeature: "tnum"
  dialog-title:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "19px"
    fontWeight: 650
    lineHeight: 1.35
  empty-title:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.3
  compact-sm:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.55
  tag:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
    fontSize: "10px"
    fontWeight: 600
    lineHeight: 1.2
rounded:
  bar: "2px"
  input: "5px"
  tab: "6px"
  control: "7px"
  control-lg: "8px"
  container-sm: "10px"
  panel: "12px"
  dialog: "14px"
  pill: "999px"
  tag: "4px"
  range: "9px"
  bar-hit: "3px"
spacing:
  2xs: "4px"
  xs: "8px"
  sm: "12px"
  md: "16px"
  lg: "20px"
  xl: "24px"
  2xl: "32px"
  3xl: "40px"
components:
  button-primary:
    backgroundColor: "{colors.signal-red}"
    textColor: "{colors.control-white}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 21px"
    height: "48px"
  button-primary-hover:
    backgroundColor: "{colors.signal-red-deep}"
  button-primary-compact:
    backgroundColor: "{colors.signal-red}"
    textColor: "{colors.control-white}"
    typography: "{typography.control}"
    rounded: "{rounded.control-lg}"
    padding: "0 18px"
    height: "44px"
  button-secondary:
    backgroundColor: "{colors.raised-configure}"
    textColor: "{colors.telemetry-white}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 21px"
    height: "48px"
  button-outline:
    backgroundColor: "transparent"
    textColor: "{colors.telemetry-white}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 21px"
    height: "48px"
  work-panel-configure:
    backgroundColor: "{colors.panel-configure}"
    rounded: "{rounded.panel}"
    padding: "27px 29px 28px"
  work-panel-analytics:
    backgroundColor: "{colors.panel-analytics}"
    rounded: "{rounded.panel}"
    padding: "22px 24px 20px"
  range-tab-selected:
    backgroundColor: "{colors.signal-red}"
    textColor: "{colors.control-white}"
    typography: "{typography.compact}"
    rounded: "{rounded.tab}"
    padding: "0 10px"
    height: "44px"
---

# Design System: F1 Live

## Overview

**Creative North Star: "The Quiet Operator Surface"**

The system is a dark control surface for two jobs: installing an addon and reading its telemetry. It behaves like a well-machined instrument panel — a carbon ground, one work panel per task, and hairlines where a lesser interface would use borders, cards, and shadows. Quiet is the brand. The F1 wordmark and a single signal red carry identity; nothing else performs it.

Density is carried by alignment rather than decoration. Counts, dates, and totals sit in tabular columns; labels sit consistently to the left or above their values; separators are one pixel. The primary action is the one red object a viewer is meant to press; every other red marks a current position — the selected range, today's bar, the day tag, the step in progress. Green means healthy, amber means warning, rose means error, and none of them is an accent.

The atmosphere is deliberately understated and technical: no gradients, glass, glow, ornament, racing-world costume, or promotional chrome. Configure is a single install panel followed by subordinate disclosures; analytics is a field-and-ledger pair, not a row of KPI cards. Both surfaces stay legible at 320px and depend on the same type, ground, and hairline grammar.

**Key Characteristics:**
- Carbon ground shared by both surfaces, with deliberately paired but distinct panel, raised, hairline, and steel values for configure and analytics.
- One work panel per task; supporting data stays subordinate rather than becoming a second grid of equal cards.
- Platform UI type with measured weight steps, compact sizes, and tabular numerals in every comparable figure.
- F1 Signal Red rationed to the primary action and current state; status green, warning amber, and error rose stay semantic.
- Flat at rest: depth comes from tonal panels and hairlines; only the tooltip and the modal dialog cast shadows.
- Compact controls with explicit text labels; no icon-only actions.

## Colors

The palette is carbon and steel with one signal red; green, amber, and rose are state colors rather than a second palette.

### Primary
- **F1 Signal Red** (#e10600): the primary action, the selected range tab, today's bar, the current-day table tag, the negative-delta dot, and the analytics focus ring; it also themes text selection and link-hover underlines. It is a signal color, not a surface or heading color.
- **Accessible Signal Red** (#ff5a54): small red text on carbon — the configure step markers — where the deeper red would lose legibility at 11px.
- **Signal Red Deep** (#c40500): the hover and pressed response of a red button.

### Secondary
- **Healthy Green** (#52c78c): the online dot, the found/alive service readout, positive deltas, and the copied confirmation. It reports health and nothing else.

### Tertiary
- **Warning Amber** (#ffb15c): the storage-unreachable warning in the analytics ledger only.
- **Error Rose** (#ff9d96): inline failure text such as a failed clipboard copy; error panels keep the same rose family in a deeper tinted fill.

### Neutral
- **Carbon Ground** (#0a0c12): the page ground on both surfaces and the fill of the range control and dialog input.
- **Panel Carbon** (#11151d configure / #10131c analytics): the work-panel fill. The two values are a deliberate surface variant, not an inconsistency.
- **Raised Carbon** (#171c26 configure / #151925 analytics): secondary-button and hover fills that need to separate from the panel.
- **Hairline** (#29303d configure / #242a3a analytics): static separation between rows, steps, and sections.
- **Strong Hairline** (#3b4554 configure / #333b51 analytics): the outline of interactive controls, inputs, the range container, and the dialog.
- **Telemetry White** (#f2f4fa): primary text on carbon.
- **Control White** (#ffffff): text on red fills and the selected range tab.
- **Muted Steel** (#a3adbe configure / #aab2c6 analytics): secondary copy, field labels, ledger labels, and descriptive body text.
- **Faint Steel** (#8b96a9 configure / #8b93a8 analytics): metadata, step markers, axis ticks, footer notes, and disabled-adjacent detail.

### Brand
- **TorBox Deep** (#00444d), **TorBox Green** (#34ba90), and **TorBox Mid** (#52a153): the official TorBox cube-and-bolt mark's fixed palette, used only inside the referral tile. These greens are brand content, not UI accents; they never spread to buttons, borders, or status.

### State Tints
- **Alert Border / Fill / Text / Strong** (`alert-border`, `alert-fill`, `alert-text`, `alert-strong`): the storage-unreachable warning panel, using the amber family in a deep tinted fill.
- **Error Border / Fill / Text** (`error-border`, `error-fill`, `error-text`): clipboard and refresh error panels, using the rose family in a deep tinted fill.
- **Success Border / Fill / Text** (`success-border`, `success-fill`, `success-text`): successful copy and harvest confirmation, using the green family in a deep tinted fill.
- **Chart Bar** (`chart-bar`): idle analytics bars; **Chart Today Outline** (`chart-today-outline`) is the hairline that separates today's red bar from the field.
- **Row Today** (`row-today`): today's row fill in the daily table.
- **Tooltip Surface** (`tooltip-surface`) and **Dialog Backdrop** (`dialog-backdrop`): the two floating surfaces.
- **Ink Well** (`ink-well`, `ink-well-manifest`), **Inset Surface** (`inset-surface`), **Secondary Hover** (`secondary-hover`), and **Option Text** (`option-text`): configure field wells, the advanced disclosure, the secondary-button hover, and option labels.

### Named Rules
**The One Red Rule.** The red family — F1 Signal Red and its Accessible Signal Red small-text variant — is a signal, never a surface. It fills the primary action and marks current or changing state: the selected range, today's bar, the current-day tag, the negative-delta dot, focus rings, text selection, and link-hover underlines, with the accessible variant carrying the step markers. Neither red colours headings, body copy, static borders, panel fills, or decoration.

**The Hairline Rule.** Divide with a 1px hairline — border, rule, or separator — not with shadows, empty gaps, or gradient fades. The strong hairline is reserved for outlines that must read as interactive; static division uses the plain hairline.

**The Paired Surface Rule.** Configure and analytics each own a complete panel/raised/hairline/steel set. Use one surface's set as a set; never mix configure and analytics values on the same page, and never flatten the pair into one average value.

## Typography

**Display Font:** system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif
**Body Font:** system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif
**Label/Mono Font:** ui-monospace, SFMono-Regular, Consolas, monospace — reserved for the manually copied manifest URL and literal code values.

**Character:** Plain, precise platform type. There is no display face or lettering costume; hierarchy comes from measured sizes and weight steps, and every figure that can be compared is tabular.

### Hierarchy
- **Display** (680, 34px/1.15, -0.025em): the configure page title; drops to 30px below 420px.
- **Headline** (650, 52px/1, -0.02em, tabular): the one large analytics total, "stream visitor days"; drops to 44px below 620px.
- **Title** (600, 22px/1.2): the analytics page title.
- **Section** (650, 18px/1.35): the install panel heading. Compact headings inside it use 14px at 650; panel labels use 14px at 600 in muted steel.
- **Body** (400, 15px/1.55): page copy, disclosures, and ledger prose. Measure is bounded by the 980px and 1180px shells; the analytics footer note also caps at 72ch.
- **Compact** (400, 13px/1.55): form options, supporting notes, ledger labels, and table content.
- **Fine** (400, 11px/1.55): step markers, axis ticks, footer metadata, and the version line.
- **Control** (600, 14px/1.25): buttons, range tabs, and dialog actions.
- **Compact Small** (400, 12px/1.55): dense option notes, service line, referral, legal copy, and figcaptions.
- **Dialog Title** (650, 19px/1.35): the force-refresh dialog heading.
- **Empty Title** (600, 16px/1.3): empty-state headings inside a panel.
- **Tag** (600, 10px/1.2): the red Today tag in the daily table.
- **Display Compact** (680, 30px/1.15): the configure title below 420px.
- **Headline Compact** (650, 44px/1): the analytics total below 620px.

### Named Rules
**The Tabular Readout Rule.** Every figure inside a readout, table, ledger, or axis — counts, totals, deltas, dates, percentages, version strings — is set with tabular numerals. Proportional figures belong only in running prose and metadata lines.

**The Weight Over Color Rule.** Build hierarchy from size and weight. Muted and faint steel are roles for secondary and metadata text, not a substitute for a type scale, and never a way to de-emphasize the primary action.

## Layout

Configure is a 980px single-column shell with 32px side padding and a 78px top bar. The install panel is the only work panel: a 3-column step row separated by vertical hairlines, a bottom hairline, then the defaults summary and the primary action. Advanced discovery, the service line, the referral banner, the legal disclosure, and the version footer stack beneath as subordinate rows. The referral is a full-width raised band with an inline mark, a heading and note, and a secondary action; at 620px its action moves under the copy and goes full width. At 760px the step row becomes a single column with bottom hairlines and the panel footer stacks; at 420px the shell tightens to 16px, the brand sub-label drops, the title drops to 30px, the panel padding tightens, and paired result buttons become one column.

Analytics is a 1180px shell with 24px side padding and a 2:1 grid (field panel to ledger, 20px gap, ledger min 280px). The panel head holds the figure and the range control on one line; the chart, caption, and daily table follow inside the same panel. The footer aligns the privacy note, links, and version on their first baseline, with links and version grouped at the right; at 620px the note takes its own row and the links and version share the next. At 900px the grid becomes one column and the ledger opens into two columns; at 620px the panel head stacks, the range goes full width, the figure drops to 44px, the chart shortens to 190px, the ledger becomes one column, and dialog actions stack. Both surfaces remain single-column at 320px with no horizontal overflow.

The spacing rhythm is 4/8/12/16/20/24/32/40px, with 18–22px insets used inside compact groups. Interactive targets reach 44px minimum; the configure primary action is 48px and the primary install panel is deliberately roomier than the analytics panel.

### Named Rules
**The One Work Panel Rule.** Each surface has exactly one primary work panel — configure's install panel, analytics' field panel — and supporting data stays subordinate. Do not promote the ledger, disclosures, or service line into co-equal cards.

**The 44-Pixel Rule.** Primary controls - buttons, range tabs, dialog actions, footer links, and the chart's bar hit areas - reach 44px minimum; the legal disclosure summary is a 56px row. Never take a primary control below 44px.

## Elevation & Depth

The system is flat at rest. There are no ambient card shadows, hover lifts, glows, or blurred edges. Depth is tonal: Carbon Ground sits beneath a slightly lighter Panel Carbon, Raised Carbon separates an interactive fill, and 1px hairlines do the work a border or shadow would do elsewhere. The one large surface that leaves the page plane is the modal dialog; the one small surface that floats is the chart tooltip.

### Shadow Vocabulary
- **Tooltip lift** (`0 10px 28px rgba(0, 0, 0, 0.55)`): the chart tooltip, the only shadow inside the analytics panel.
- **Dialog lift** (`0 18px 60px rgba(0, 0, 0, 0.6)`): the modal refresh dialog, over a `rgba(2, 4, 8, 0.76)` backdrop.

### Named Rules
**The Flat-At-Rest Rule.** Surfaces are flat by default. Depth comes from tonal panels and hairlines; hover, focus, and selection use color and border, never a shadow.

**The Two Shadows Rule.** Only the chart tooltip and the modal dialog cast shadows. Buttons, panels, inputs, chips, and table rows never do.

## Shapes

Corners are gentle but restrained: panels and the install surface use 12px, disclosures and empty states 10px, dialog 14px, buttons and compact controls 7–8px, inputs 5–7px, the range container 9px, range tabs 6px, and the status chip is the only fully round (999px) shape. Bars are 2px at the top corners and 0 at the base; the bar hit area is 3px and the current-day tag is 4px. Strokes are 1px hairlines; empty states use a 1px dashed strong hairline. There is no clipping, chamfering, illustration, or geometric mask.

### Named Rules
**The Quiet Corner Rule.** Keep radii small and functional. Only the status chip goes pill-round; never round panels into capsules or square controls into hard blocks.

## Components

### Buttons
- **Shape:** 7px radius on configure and dialog controls, 8px on the compact analytics controls; 48px tall on configure, 44px tall in analytics and the dialog.
- **Primary:** F1 Signal Red fill, white text, 14px control type, 0 21px side padding on configure and 0 18px on the compact variant. One per task.
- **Hover / Focus:** hover deepens to Signal Red Deep. Focus is a 2px outline with 3px offset — Telemetry White on configure, F1 Signal Red on analytics. No shadow and no transform.
- **Secondary / Ghost / Outline:** secondary is Raised Carbon with a strong hairline; ghost is transparent with a strong hairline (top-bar refresh, dialog cancel); outline is transparent, full width, with a strong hairline (copy manifest). Disabled controls drop to 0.55 opacity and use a wait cursor while pending.

### Chips
- **Style:** the analytics read-only chip is a 999px pill with a 1px hairline, 12px muted text, and a 6px green dot; it is informational, not clickable.
- **State:** the only filled tag is the 4px-radius red "Today" tag inside the daily table, with 10px white semibold text. There are no filter or selectable chips in the system.

### Cards / Containers
- **Corner Style:** 12px for both work panels; 10px for disclosures and empty states.
- **Background:** configure panel #11151d; analytics panel #10131c. The advanced disclosure uses a deeper carbon; the referral banner uses Raised Carbon (#171c26); empty states stay on the panel surface.
- **Shadow Strategy:** none; see Elevation & Depth.
- **Border:** 1px hairline; the dialog and interactive outlines use the strong hairline; empty states use a dashed strong hairline.
- **Internal Padding:** configure 27px 29px 28px; analytics 22px 24px 20px. Both lose horizontal padding at their phone breakpoints.

### Inputs / Fields
- **Style:** configure fields are 38px tall, filled with a near-black well, outlined by a strong hairline at 5px radius, in 12px type with tabular numerals. The manual manifest field is 12px monospace at 6px radius.
- **Focus:** hover lifts the border to faint steel; focus moves it to Telemetry White. Keyboard focus also carries the global 2px outline. The analytics dialog field is 46px tall, ground-filled, 7px radius, 14px type, with the same white focus border.
- **Error / Disabled:** field errors are reported in a tinted rose panel with rose text rather than by recoloring the field border. Disabled fields and buttons use 0.55 opacity.

### Navigation
- **Style:** the analytics range is a 3-tab segmented control inside a 9px-radius hairline container with 3px padding; each tab is a 44px target, 13px faint steel, and the selected tab is red with white text and semibold weight. Hover fills a tab with Raised Carbon.
- **Top bar:** brand at the left; analytics puts the read-only chip, Force Refresh, and status link at the right, wrapping at narrow widths. Footer navigation is plain 12–13px steel links with 44px hit height.
- **Disclosures:** native `<details>`; the configure advanced summary is a 58px row with a faint supporting note, and the legal disclosure is a 56px row above a hairline with a custom chevron. The legal summary's text is vertically centered in the row, so it sits evenly between the legal and footer hairlines.

### Install Step Row
The signature configure component is a 3-column ordered row inside the install panel. Each step carries a small accessible-red marker with its number and verb, a 14px/650 title, and 12px muted explanation; vertical hairlines separate the columns and a bottom hairline closes the row. The first column loses its left border and the last loses its right padding. Below 760px the columns become stacked rows divided by bottom hairlines, so the sequence reads top to bottom on a phone.

### Referral Banner
The optional TorBox offer is the one promotional band on configure: a full-width Raised Carbon strip with a 1px hairline, 12px radius, 22px 24px padding, and a 52px brand tile at the left. Inside the tile, the official TorBox cube-and-bolt SVG is inlined at 34px tall using its own fixed brand palette; those greens stay inside the mark and never become UI accents. The copy block holds an 18px/650 heading and a 13px muted note, and the action is a 48px secondary button with a strong hairline and an ink-well fill, never a second red primary. Below 620px the mark and copy share the first row and the action spans both columns; the band keeps no horizontal overflow at 320px.

### Dialog
The force-refresh dialog is a native `<dialog>` capped at 460px, with a 14px radius, panel fill, strong hairline, and the system's one large shadow. The 24px form holds a 19px title, 13px explanatory copy, a 46px token field, a faint token note, an inline result panel, and right-aligned 44px actions: ghost cancel plus red primary. After a successful start the actions collapse to a single red Done and the token field disables until the dialog closes. At 620px the actions stack in reverse order and go full width. The token is used once, never stored, cleared on close and after success, and focus returns to the trigger.

### Named Rules
**The Labeled Control Rule.** Every control names its action in text. Do not ship icon-only controls or substitute glyphs and emoji for icons.

## Do's and Don'ts

### Do:
- **Do** keep the page on Carbon Ground and give each surface its own panel, raised, hairline, and steel set without mixing variants.
- **Do** ration the red family to action, current or changing state, and interactive focus or selection — never headings, body copy, static borders, panel fills, or decoration.
- **Do** set every figure in a readout, table, ledger, or axis in tabular figures, including counts, totals, dates, percentages, and version strings.
- **Do** keep primary controls and the chart's bar hit areas at least 44px tall; the legal summary is a 56px row.
- **Do** keep the referral a supporting band: raised carbon, one secondary action, and no second red primary.
- **Do** divide with 1px hairlines and reserve the strong hairline for outlines that must read as interactive.
- **Do** keep empty and error states inside the same panel grammar: dashed hairline for empty, tinted rose panel for error.
- **Do** preserve the single work panel per surface and let supporting data stay subordinate.

### Don't:
- **Don't** add gradients, glass or blur, glow, checkered or racing ornament, or a second decorative accent.
- **Don't** put shadows on buttons, panels, inputs, or chips; only the tooltip and the dialog lift.
- **Don't** use red for headings, body copy, static borders, panel fills, or decoration.
- **Don't** use icon-only controls or substitute glyphs and emoji for icons.
- **Don't** mix configure and analytics panel, raised, hairline, or steel values on one page.
- **Don't** render comparable numbers in proportional figures or introduce a display face for them.
- **Don't** turn the ledger, disclosures, or service line into a second row of equal cards.
