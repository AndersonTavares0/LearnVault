---
name: LearnVault
description: Caderno de estudo, a neutral study notebook for course folders you own, graphite on paper by day and graphite on charcoal by night, with one blue-ink accent for what is yours.
colors:
  paper: "#F7F7F5"
  sheet: "#FFFFFF"
  sidebar: "#EFEFEC"
  border: "#E5E5E2"
  border-strong: "#D0D0CC"
  ink: "#1B1C1D"
  ink-secondary: "#414346"
  ink-muted: "#5E6064"
  graphite: "#2A2B2E"
  selection: "#ECECE9"
  blue-ink: "#2B4A9C"
  blue-ink-text: "#22408A"
  blue-ink-soft: "#E6ECF8"
  amber: "#8A5A00"
  amber-soft: "#F6EBD3"
  amber-text: "#6B4700"
  red: "#A8322B"
  red-soft: "#F7E3E0"
  dark-paper: "#1C1D1F"
  dark-sheet: "#232527"
  dark-sidebar: "#18191B"
  dark-border: "#2C2E31"
  dark-ink: "#E9EAEB"
  dark-muted: "#9B9DA0"
  dark-blue-ink: "#8FA8F0"
  dark-amber: "#E0AD4A"
typography:
  title:
    fontFamily: "Literata Variable, ui-serif, Georgia, serif"
    fontSize: "30px"
    fontWeight: 500
    letterSpacing: "-0.025em"
  heading:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
  body:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
  mono:
    fontFamily: "Geist Mono Variable, ui-monospace, monospace"
    fontSize: "12px"
    fontWeight: 500
rounded:
  sm: "0.45rem"
  md: "0.6rem"
  lg: "0.75rem"
  xl: "0.9375rem"
spacing:
  gutter-desktop: "40px"
  gutter-phone: "20px"
  target: "44px"
components:
  button-primary:
    backgroundColor: "{colors.graphite}"
    textColor: "{colors.sheet}"
    rounded: "{rounded.md}"
    height: "44px"
  button-outline:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "44px"
  card:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
---

# Design System: LearnVault

The app in `apps/web-next`, as built. The history of earlier directions lives in `docs/design/`. The keys above are Caderno de estudo palette names (`apps/web-next/src/styles/app.css` owns semantic CSS variables and `apps/web-next/src/lib/appearance.ts` owns accents, surfaces and defaults).

## Overview

**Creative North Star: "Caderno de estudo"**

A neutral study notebook. Paper `#F7F7F5` is the ground, white sheets carry content, the sidebar is a light grey `#EFEFEC` with a 1px right hairline, and the active nav item is a white sheet with a 1px `#E5E5E2` ring. Actions, progress and selection use graphite `#2A2B2E` (selection background `#ECECE9`). Dark maps the same tokens to charcoal (`#1C1D1F` page, `#232527` sheets, `#18191B` sidebar, `#E9EAEB` ink). The design handoff boards behind this direction are owner-approved; the source of truth for tokens is `apps/web-next/src/styles/app.css`.

**Key Characteristics:**
- Hairline borders separate content; one elevation per element (a border or a shadow, never both). No glow, gradient chrome or decorative motion.
- Identity is typographic: the brand is the text wordmark "LearnVault" in Literata. No logo symbol, monogram tile or motto anywhere (sidebar, sign-in, desktop titlebar). The collapsed rail hides the wordmark visually and keeps it for assistive tech.
- No uppercase eyebrow labels. Icons are Lucide at 1.75 stroke; no glyph icons.

## Colors

Prefer semantic utilities (`bg-card`, `text-muted-foreground`) over raw colours.

### Neutral
- **Paper / Sheet / Sidebar** `#F7F7F5` / `#FFFFFF` / `#EFEFEC` (dark `#1C1D1F` / `#232527` / `#18191B`).
- **Border** `#E5E5E2`, strong `#D0D0CC` (dark `#2C2E31`, `#4A4C50`). **Ink** `#1B1C1D`, secondary `#414346`, muted `#5E6064` (dark `#E9EAEB`, `#9B9DA0`).
- **Graphite** `#2A2B2E` is the primary action, progress fill and selection ink; selection fill `#ECECE9`.

### The one accent hue
- **Blue ink** `#2B4A9C` (text `#22408A`, soft `#E6ECF8`; dark `#8FA8F0`) means "yours": the ribbon bookmark on a started cover (where you stopped), notes and timestamp chips. Tokens `ink-blue`, `ink-blue-text`, `ink-blue-soft`.

### Status
- **Amber** `#8A5A00` (soft `#F6EBD3`, text `#6B4700`; dark `#E0AD4A`) means due or warning. **Red** `#A8322B` (soft `#F7E3E0`) means danger.
- **No green** in the interface chrome. `--success` resolves to graphite. Course cover colours are content and vary.

### Named Rules
**The Blue Means Yours Rule.** Blue ink never signals state or action; it marks the learner's own position and writing.
**The Cue Rule.** Colour never carries state alone; add text or shape.
Surface presets (Warm, Stone, Crisp, Sepia) and accent presets (Cobalt, Terracotta, Plum; the removed green Forest and Petrol presets fall back to the default graphite) or a custom hex stay selectable in Settings; saved choices are respected. Defaults are the Caderno paper surface and the graphite accent. Contrast holds for every preset on light and dark (axe).

## Typography

**Title:** Literata Variable, only for page `h1` and the wordmark (600, -0.02em). **Everything else:** Geist Variable, so small labels never become a second display voice. Mono: Geist Mono Variable (times, counts, due badges). Fonts are bundled; nothing is fetched from third parties.

- **Title** (Literata 500, 26-30px, -0.025em): page `h1` only. **Heading** (600, ~15px, -0.01em): section `h2`/`h3`, card titles.
- **Body** (400, 0.875rem): UI text; notes use UI sans.
- **Label** (500, 0.875rem): rows and controls.
- Tabular Geist Mono figures for times, stats and progress. Panel tabs are text with a 2px underline and the count beside the label. Curriculum rows run state, title, a dotted leader, then the duration.

**The Two Voices Rule.** Serif for page titles, wordmark and the title inside a generated cover; sans for all else. Settings `font` can switch titles to `modern`, `system` or `serif` throughout.

## Layout

Pages sit in `--container-max` (Focused 72rem, Standard 88rem default, Wide 112rem) with a 40px gutter (20px phones). Home can use 84rem when Standard is selected; Focused and Wide honor their current preferences. `--density` scales rhythm across `[data-panel]`, `[data-card]`, `[data-row]`; `compact` is 0.78.

- **Navigation.** Desktop collapsible left rail (232px, or 68px icon rail): My learning, Library, Review (amber due badge), Notes, Progress, Watch history, then the In progress list with percent, and Settings plus the account menu at the foot. Search, the focus timer and the theme toggle stay in the rail. My learning (`/`) leads with the Continue block and habit strip; Library (`/library`) is the same course shelf without them. Below 1024px the wordmark and utilities sit above content and five destinations (My learning, Library, Review, Progress, You — grouping Notes, Watch history and Settings) go to a bottom tab bar. The shell owns scrolling; sign-in and route errors scroll outside it.
- **Sign in.** One centred card: serif wordmark, quiet "Sign in" label, fields and button, with the language switch beneath. Theme and surface palette are available after sign-in through the account menu's Appearance shortcut. No motto, side panel or marketing.
- **Library** (`apps/web-next/src/pages/home.tsx`, `apps/web-next/src/components/course-card.tsx`, `apps/web-next/src/components/course-cover.tsx`). From `lg` up a full-width Continue card leads: a 16:9 thumbnail (course cover or video frame) with a decorative play mark and a 5px lesson-progress line, then the course title in the serif, the lesson and its number, where it stopped (a page number for documents), a primary Resume button, Open course, and a quiet Next link. Below it a one-row Today strip holds the weekly-goal ring, streak, level with XP and badges, each following its own setting, with View full progress at the end; the strip disappears when all four are hidden. Starred lessons follow as a compact Favorite lessons section, only when there are any. Below `lg` the compact phone layout is unchanged. The catalog starts at its own heading with the status tabs, search, category, sort and the four views; on phones the tabs scroll sideways and the controls wrap into two rows. Distinguish searching courses here from searching all study content in the shell. On return from a course, keep the library filters, expanded batches and scroll position. Grid uses small 4:3 covers in an auto-fill grid, with the title, then the progress and the favourite and manage buttons below. Shelf groups by study status with portrait covers. Keep course titles, progress and course actions distinct. Nothing follows the catalog: habit and favorite lessons sit above it.
- **Course** (`apps/web-next/src/pages/course.tsx`). Cover and metadata lead into a compact study card with progress, the lesson number and title, last activity when available and the study action. The first playable lesson’s module starts expanded for a new course. The content tabs share a toolbar with lesson search, the incomplete filter and one module actions menu when space allows. The tracklist sits beside the course facts on desktop and above them on narrow screens. Materials are grouped by folder (`apps/web-next/src/components/materials.tsx`, `apps/web-next/src/lib/materials.ts`).
- **Lesson** (`apps/web-next/src/pages/lesson.tsx`, `apps/web-next/src/components/player/`). The player leads (docked below 1024px so video stays reachable while writing notes or cards). The top bar returns to the course and toggles the sidebar; module and lesson position sit with the lesson title, and the next lesson action stays below the player. Under the video on desktop: four study tabs — **Overview** (summary and lesson materials), **Notes** (opens its editor on demand), **Cards** (`Flashcards` with Cloze wrapper and clickable timestamps), and **Timestamps** (**Chapters** for audio lessons). A sticky right sidebar on desktop (side follows `sidebar`) is dedicated to **Course contents** or **Live transcript** (toggled from the player or sidebar header). Below 1024px, **Contents** and **Transcript** join the study tab strip and open in a bottom sheet (in-flow for audio lessons). Cinema is a wider video layout from 1024px, separate from fullscreen. It has a visible exit and supports Escape when no foreground control owns the key.
- **Review.** Queue summary (`New`, `Due`, `Mastered`) and decks listed by due count; three-step Anki `.tsv` / `.txt` / `.csv` import (with multi-line RFC-4180 quotes, Anki HTML normalization, Cloze support, paste preview and duplicate skip) plus a Card Export dialog (Anki TSV with deck/tags, Markdown and CSV, with optional suspended cards); one focused four-grade session (`Again`, `Hard`, `Good`, `Easy`) with `CardFace` Markdown/Cloze rendering, `E` inline quick-edit, `?` shortcuts legend, Suspend/Reset/Undo/Delete actions, inline error retry, reverse toggle, and missed-card re-study.
  If an import stops, show the saved and pending counts and let the learner retry only the remaining batch without changing the destination. Cards the server already confirmed are not sent again.
- **Progress.** Courses and the link to Watch history come first. The weekly goal and missions follow; level and XP sit by the badges. The heatmap and focus chart have text alternatives. Failed course or focus data gets a retry instead of a zero total or an empty-state message.
- **Notes.** By lesson or date, search and course filter. Timestamps and saved PDF page references link back to the source.
- **Settings** (`apps/web-next/src/pages/settings/`). Groups of hairline rows (`rows.tsx`: label and help left, control right; stacked on phones; `role="switch"` switches), an Advanced disclosure, and Backup with passwordless `.sqlite` export/restore plus an optional encrypted `.lvbackup` section.
- **Targets.** Every interactive target is at least 44x44px (PDF toolbar fields, swatches included).

## Elevation & Depth

Flat by default. Depth is tonal (canvas < card < panel) plus hairline borders. `cardStyle` picks `bordered` (default), `elevated` or borderless `soft`. Elevated uses `0 2px 10px -2px rgb(0 0 0 / .06), 0 1px 2px rgb(0 0 0 / .04)` light and `0 4px 16px -2px rgb(0 0 0 / .45), 0 1px 3px rgb(0 0 0 / .35)` dark.

**The Flat-By-Default Rule.** Panels separate by spacing and surface contrast, never glow. Motion is short, shows a state change, and is suppressed by `reduceMotion` and `prefers-reduced-motion`.

## Shapes

Radii scale from `--radius`: `soft` 0.75rem (default; cards 12-15px), `square` 0.375rem, `round` 1.5rem; sm/md/xl derive as 0.6x/0.8x/1.25x. Hairline borders (`--study-rule`); progress rings and day dots are circles. Course covers show a real frame when available, else the generated cover (see Generated covers below).

## Components

shadcn/ui on **Base UI** primitives in `apps/web-next/src/components/ui/` (Base UI satisfies the server `style-src` CSP, [ADR 0003](docs/architecture/adr/0003-react-frontend.md)).

### Buttons
Variants default (accent fill; hover mixes toward text, never fades), outline, secondary, selected, ghost, destructive (solid), link. Height 44px (lg 48px); focus ring 3px; press scales to 0.97.

### Cards and panels
`Card`, plus `Panel`, `Hero`, `Stat`, `Ring`, `Eyebrow` (sentence case) in `apps/web-next/src/components/panel.tsx`. Use these before a one-off box.

### Product components
`CourseCard`, `CourseCover`, `Curriculum`, `ActivityHeatmap`, `NoteEditor`, `Markdown`, `CardFace` (Markdown + Anki Cloze parsed to data, never HTML), `MediaPlayer`, `StudyNotes`, `Flashcards`.

### Progress
A 2px hairline (graphite fill on `--border`) plus text ("42% complete - 3 lessons left"), `role="progressbar"` labelled by that text; the ring carries its value in `aria-label`.

### PDF reader
Read-only canvas with text layer, search, and per-user marks (highlight, underline, note) kept in the database; files stay untouched.

### Customisation
One validated JSON in `localStorage` (`learnvault-appearance`) applied to `<html>`; `apps/web-next/public/theme-init.js` sets theme before first paint. Keys: `theme`, `surface`, `accent`, `reward`, `radius`, `cardStyle`, `density`, `textSize`, `pageWidth`, `font`, `reduceMotion`, `sidebar`, `homeLayout`, `show*` flags. Everything has a default and resets.

### Gamification
Streak, weekly goal, missions, XP, level, quiet badges: small cards, never pop-ups, each hideable. No leaderboards, coins, certificates or celebration.

## Do's and Don'ts

### Do:
- **Do** use semantic tokens and the shared `Panel` / `Hero` / `Stat` / `PageHeader` before new containers.
- **Do** route every user-facing string through `tr(en, ptBr)`.
- **Do** keep targets at 44px, focus visible, WCAG 2.2 AA (axe on every accent preset; manual keyboard and screen-reader pass still owed; [`docs/design/accessibility.md`](docs/design/accessibility.md)).
- **Do** make missing media explain recovery without discarding progress; destructive dialogs state their impact.
- **Do** keep single-key shortcuts active only while their widget has focus.

### Don't:
- **Don't** show a logo, monogram, seal or motto in the UI, or uppercase eyebrow labels, or green in the chrome.
- **Don't** use serif outside page titles, the wordmark and generated covers.
- **Don't** offer to move, rename, delete or write original course files.
- **Don't** make third-party requests, render user HTML (`dangerouslySetInnerHTML` is lint-banned), or store anything sensitive in browser storage ([`docs/design/security.md`](docs/design/security.md)).
- **Don't** add glow, decorative animation, or marketplace mechanics (prices, ratings, certificates).

## Generated covers

Owner-approved exception: a **gradient and the serif (Literata) are allowed only inside the generated course cover**; all other UI stays flat. One component (`CoverArt`, via `CourseCover`) serves every screen. A real thumbnail or manual cover (`object-fit: cover`) wins; otherwise the cover is a hash of the course id (or title) over 10 curated hue pairs, with the title in 2–4 clamped lines and the lesson count as footer. Never a single centred letter; compact thumbnails show the gradient only. Cover ratio is 4:3 on every screen. Tokens live in `apps/web-next/src/styles/app.css`: `.cover-g0`…`.cover-g9` define `--cover-from`/`--cover-to` for light and dark, `--cover-ink`/`--cover-sub` the text. Text contrast is at least 4.5:1 in both themes, enforced by `src/lib/cover.test.ts`.
