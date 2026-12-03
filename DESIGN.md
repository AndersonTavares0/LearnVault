---
name: LearnVault
description: A quiet reading room for studying from course folders you own, warm paper by day and graphite with brass by night.
colors:
  paper: "#F6F1E7"
  paper-card: "#FFFCF6"
  paper-panel: "#ECE4D4"
  paper-rail: "#F1EBDF"
  paper-border: "#E0D5C1"
  paper-ui-border: "#857863"
  ink-text: "#1F1A14"
  ink-muted: "#5C5145"
  warm-ink: "#1C1815"
  lamp-black: "#17181B"
  lamp-card: "#202226"
  lamp-panel: "#292C31"
  lamp-rail: "#141518"
  lamp-border: "#373A42"
  lamp-ui-border: "#85838A"
  lamp-text: "#EEEAE2"
  lamp-muted: "#BDB8AE"
  brass: "#C9B594"
  success: "#3D6B45"
typography:
  title:
    fontFamily: "Literata Variable, ui-serif, Georgia, serif"
    fontWeight: 600
    letterSpacing: "-0.02em"
  heading:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
  label:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 500
rounded:
  sm: "0.375rem"
  md: "0.5rem"
  lg: "0.625rem"
  xl: "0.875rem"
spacing:
  gutter-desktop: "40px"
  gutter-phone: "20px"
  target: "44px"
components:
  button-primary:
    backgroundColor: "{colors.warm-ink}"
    textColor: "{colors.paper-card}"
    rounded: "{rounded.lg}"
    height: "44px"
    padding: "0 16px"
  button-primary-dark:
    backgroundColor: "{colors.brass}"
    textColor: "#17120C"
  button-outline:
    backgroundColor: "{colors.paper-card}"
    textColor: "{colors.ink-text}"
    rounded: "{rounded.lg}"
    height: "44px"
  button-ghost:
    textColor: "{colors.ink-text}"
    rounded: "{rounded.lg}"
    height: "44px"
  card:
    backgroundColor: "{colors.paper-card}"
    textColor: "{colors.ink-text}"
    rounded: "{rounded.lg}"
  panel:
    backgroundColor: "{colors.paper-panel}"
    rounded: "{rounded.lg}"
---

# Design System: LearnVault

The app in `apps/web-next`, as built. The history of earlier directions lives in `docs/design/`. The keys above are Reading Room palette names (`apps/web-next/src/styles/app.css` owns semantic CSS variables and `apps/web-next/src/lib/appearance.ts` owns accents, surfaces and defaults).

## Overview

**Creative North Star: "The Reading Room"**

The default Reading Room surface follows the device theme: warm paper with cream cards in light mode, and graphite with distinct card and panel surfaces in dark mode. Warm Ink (#1C1815) is the light accent and Brass (#C9B594) the dark one; it marks study actions, active navigation, progress and focus. Page titles are set like book titles; everything else is quiet sans.

**Key Characteristics:**
- Hairline rules and surface contrast separate content; no glow, no decorative motion.
- One accent per screen; state carries a text or shape cue besides colour.
- Identity is typographic: the brand is the text wordmark "LearnVault" in the display serif, with no logo, seal or motto. The app icon is the letters Lv (Literata, upright v) in cream on a warm-ink tile, and the favicon is the same letters with no background (`docs/design/branding/learnvault-icon.svg`, `apps/web-next/public/favicon.svg`). The collapsed rail shows `LV`.

## Colors

Warm neutrals with one accent. Prefer semantic utilities (`bg-card`, `text-muted-foreground`) over raw colours.

### Primary
- **Warm Ink** (`warm-ink`): light accent, white text on it. Presets also carry a lighter dark-page twin.
- **Brass** (`brass`): dark accent, text #17120C.

### Neutral
- **Paper / Lamp Black** (`paper`, `lamp-black`): canvas. Cards `paper-card` / `lamp-card`; panels `paper-panel` / `lamp-panel`; navigation rail `paper-rail` / `lamp-rail`.
- **Text** `ink-text` / `lamp-text`; secondary `ink-muted` / `lamp-muted`.
- **Border** `paper-border` / `lamp-border` for hairlines; **UI border/input** `paper-ui-border` / `lamp-ui-border` for controls (3:1).
- **Success** `success` for completion; reward colour is `accent` (default) or `amber`.

### Named Rules
**The One Accent Rule.** One accent per screen, on actions, active nav, progress and focus.
**The Cue Rule.** Colour never carries state alone; add text or shape.
Four other surfaces and five other accents (Cobalt, Petrol and more) or a custom hex stay selectable; saved choices are respected. Contrast holds for every preset on light and dark (axe).

## Typography

**Title:** Literata Variable, only for page `h1` and the wordmark (600, -0.02em). **Everything else:** Geist Variable, so small labels never become a second display voice. Mono: JetBrains Mono Variable. Fonts are bundled; nothing is fetched from third parties.

- **Heading** (600, ~15px, -0.01em): section `h2`/`h3`, card titles.
- **Body** (400, 0.875rem): UI text; notes use UI sans.
- **Label** (500, 0.875rem): rows and controls.
- Tabular figures for times, stats and progress.

**The Two Voices Rule.** Serif for page titles, wordmark and the title inside a generated cover; sans for all else. Settings `font` can switch titles to `modern`, `system` or `serif` throughout.

## Layout

Pages sit in `--container-max` (Focused 72rem, Standard 88rem default, Wide 112rem) with a 40px gutter (20px phones). `--density` scales rhythm across `[data-panel]`, `[data-card]`, `[data-row]`; `compact` is 0.78.

- **Navigation.** Desktop collapsible left rail (236px, or 68px icon rail). Below 1024px the wordmark and utilities sit above content and primary destinations go to a bottom bar. The shell owns scrolling; sign-in and route errors scroll outside it.
- **Sign in.** One centred card: serif wordmark, quiet "Sign in" label, fields and button, with the language switch beneath. Theme and surface palette are available after sign-in through the account menu's Appearance shortcut. No motto, side panel or marketing.
- **Library** (`apps/web-next/src/pages/home.tsx`, `apps/web-next/src/components/course-card.tsx`, `apps/web-next/src/components/course-cover.tsx`). From `lg` up a full-width Continue card leads: a 16:9 thumbnail (course cover or video frame) with a decorative play mark and a 5px lesson-progress line, then the course title in the serif, the lesson and its number, where it stopped (a page number for documents), a primary Resume button, Open course, and a quiet Next link. Below it a one-row Today strip holds the weekly-goal ring, streak, level with XP and badges, each following its own setting, with View full progress at the end; the strip disappears when all four are hidden. Starred lessons follow as a compact Favorite lessons section, only when there are any. Below `lg` the compact phone layout is unchanged. The catalog starts at its own heading with the status tabs, search, category, sort and the four views; on phones the tabs scroll sideways and the controls wrap into two rows. Distinguish searching courses here from searching all study content in the shell. On return from a course, keep the library filters, expanded batches and scroll position. Grid uses small 4:3 covers in an auto-fill grid, with the title, then the progress and the favourite and manage buttons below. Shelf groups by study status with portrait covers. Keep course titles, progress and course actions distinct. Nothing follows the catalog: habit and favorite lessons sit above it.
- **Course** (`apps/web-next/src/pages/course.tsx`). Cover and metadata lead into a compact study card with progress, the lesson number and title, last activity when available and the study action. The first playable lesson’s module starts expanded for a new course. The content tabs share a toolbar with lesson search, the incomplete filter and one module actions menu when space allows. The tracklist sits beside the course facts on desktop and above them on narrow screens. Materials are grouped by folder (`apps/web-next/src/components/materials.tsx`, `apps/web-next/src/lib/materials.ts`).
- **Lesson** (`apps/web-next/src/pages/lesson.tsx`, `apps/web-next/src/components/player/`). The player leads (docked below 1024px so video stays reachable while writing notes or cards). The top bar returns to the course and toggles Contents; module and lesson position sit with the lesson title, and the next lesson action stays below the player. Under the video: Notes / Cards tabs (`Flashcards` includes a Cloze wrapper and clickable timestamps); the Notes tab offers one action to start a note and opens its editor on demand. A sticky "Course outline" aside on desktop (side follows `sidebar`) keeps lesson materials above the curriculum; when the lesson area is narrower than 56rem, a Contents tab replaces the aside. Cinema is a wider video layout from 1024px, separate from fullscreen. It has a visible exit and supports Escape when no foreground control owns the key.
- **Review.** Queue summary (`New`, `Due`, `Mastered`) and decks listed by due count; bidirectional Anki `.tsv` / `.txt` / `.csv` import (with multi-line RFC-4180 quotes, Anki HTML normalization, Cloze support, paste preview and duplicate skip) plus Anki TSV (with deck/tags) and Markdown exports; one focused session with `CardFace` Markdown/Cloze rendering, `E` inline quick-edit, `?` shortcuts legend, inline error retry, reverse toggle, and missed-card re-study.
  If an import stops, show the saved and pending counts and let the learner retry only the remaining batch without changing the destination. Cards the server already confirmed are not sent again.
- **Progress.** Courses and the link to Watch history come first. The weekly goal and missions follow; level and XP sit by the badges. The heatmap and focus chart have text alternatives. Failed course or focus data gets a retry instead of a zero total or an empty-state message.
- **Notes.** By lesson or date, search and course filter. Timestamps and saved PDF page references link back to the source.
- **Settings** (`apps/web-next/src/pages/settings/`). Groups of hairline rows (`rows.tsx`: label and help left, control right; stacked on phones; `role="switch"` switches), an Advanced disclosure, and Backup with passwordless `.sqlite` export/restore plus an optional encrypted `.lvbackup` section.
- **Targets.** Every interactive target is at least 44x44px (PDF toolbar fields, swatches included).

## Elevation & Depth

Flat by default. Depth is tonal (canvas < card < panel) plus hairline borders. `cardStyle` picks `bordered` (default), `elevated` or borderless `soft`. Elevated uses `0 2px 10px -2px rgb(0 0 0 / .06), 0 1px 2px rgb(0 0 0 / .04)` light and `0 4px 16px -2px rgb(0 0 0 / .45), 0 1px 3px rgb(0 0 0 / .35)` dark.

**The Flat-By-Default Rule.** Panels separate by spacing and surface contrast, never glow. Motion is short, shows a state change, and is suppressed by `reduceMotion` and `prefers-reduced-motion`.

## Shapes

Radii scale from `--radius`: `soft` 0.625rem (default), `square` 0.375rem, `round` 1.5rem; sm/md/xl derive as 0.6x/0.8x/1.4x. Hairline borders (`--study-rule`); progress rings and day dots are circles. Course covers show a real frame when available, else the generated cover (see Generated covers below).

## Components

shadcn/ui on **Base UI** primitives in `apps/web-next/src/components/ui/` (Base UI satisfies the server `style-src` CSP, [ADR 0003](docs/architecture/adr/0003-react-frontend.md)).

### Buttons
Variants default (accent fill; hover mixes toward text, never fades), outline, secondary, selected, ghost, destructive (solid), link. Height 44px (lg 48px); focus ring 3px; press scales to 0.97.

### Cards and panels
`Card`, plus `Panel`, `Hero`, `Stat`, `Ring`, `Eyebrow` in `apps/web-next/src/components/panel.tsx`. Use these before a one-off box.

### Product components
`CourseCard`, `CourseCover`, `Curriculum`, `ActivityHeatmap`, `NoteEditor`, `Markdown`, `CardFace` (Markdown + Anki Cloze parsed to data, never HTML), `MediaPlayer`, `StudyNotes`, `Flashcards`.

### Progress
Thin bar plus text ("42% complete - 3 lessons left"), `role="progressbar"` labelled by that text; the ring carries its value in `aria-label`.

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
- **Don't** show a logo, seal or motto in the UI.
- **Don't** use serif outside page titles, the wordmark and generated covers.
- **Don't** offer to move, rename, delete or write original course files.
- **Don't** make third-party requests, render user HTML (`dangerouslySetInnerHTML` is lint-banned), or store anything sensitive in browser storage ([`docs/design/security.md`](docs/design/security.md)).
- **Don't** add glow, decorative animation, or marketplace mechanics (prices, ratings, certificates).

## Generated covers

Owner-approved exception: a **gradient and the serif (Literata) are allowed only inside the generated course cover**; all other UI stays flat. One component (`CoverArt`, via `CourseCover`) serves every screen. A real thumbnail or manual cover (`object-fit: cover`) wins; otherwise the cover is a hash of the course id (or title) over 10 curated hue pairs, with the title in 2–4 clamped lines and the lesson count as footer. Never a single centred letter; compact thumbnails show the gradient only. Cover ratio is 4:3 on every screen. Tokens live in `apps/web-next/src/styles/app.css`: `.cover-g0`…`.cover-g9` define `--cover-from`/`--cover-to` for light and dark, `--cover-ink`/`--cover-sub` the text. Text contrast is at least 4.5:1 in both themes, enforced by `src/lib/cover.test.ts`.
