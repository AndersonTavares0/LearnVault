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
  dark-paper: "#141516"
  dark-sheet: "#1C1D1F"
  dark-raised: "#26282B"
  dark-sidebar: "#18191B"
  dark-border: "#2C2E31"
  dark-ink: "#E9EAEB"
  dark-muted: "#9B9DA0"
  dark-blue-ink: "#8FA8F0"
  dark-amber: "#E0AD4A"
  field-edge: "#838488"
  dark-field-edge: "#7A7C80"
  ribbon: "#8FA8F0"
typography:
  title:
    fontFamily: "Literata Variable, ui-serif, Georgia, serif"
    fontSize: "clamp(1.75rem, 1.5rem + 1vw, 2.125rem)"
    fontWeight: 500
    letterSpacing: "-0.02em"
  heading:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
  body:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
  label:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
  floor:
    fontFamily: "Geist Variable, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
  mono:
    fontFamily: "Geist Mono Variable, ui-monospace, monospace"
    fontSize: "0.8125rem"
    fontWeight: 400
rounded:
  sm: "0.45rem"
  md: "0.6rem"
  lg: "0.75rem"
  xl: "0.9375rem"
spacing:
  gutter-desktop: "40px"
  gutter-phone: "20px"
  control: "40px"
  target-touch: "44px"
components:
  button-primary:
    backgroundColor: "{colors.graphite}"
    textColor: "{colors.sheet}"
    rounded: "{rounded.md}"
    height: "40px"
  button-outline:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "40px"
  card:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
---

# Design System: LearnVault

The app in `apps/web-next`, as built. The history of earlier directions lives in `docs/design/`. The keys above are Caderno de estudo palette names (`apps/web-next/src/styles/app.css` owns semantic CSS variables and `apps/web-next/src/lib/appearance.ts` owns accents, surfaces and defaults).

## Overview

**Creative North Star: "Caderno de estudo"**

A neutral study notebook. Paper `#F7F7F5` is the ground, white sheets carry content, the sidebar is a light grey `#EFEFEC` with a 1px right hairline, and the active nav item is a white sheet with a 1px `#E5E5E2` ring. Actions and selection use graphite `#2A2B2E` (selection background `#ECECE9`). Dark maps the same tokens to charcoal (`#141516` page, `#1C1D1F` sheets, `#26282B` menus and dialogs, `#18191B` sidebar, `#E9EAEB` ink). The source of truth for tokens is `apps/web-next/src/styles/app.css`.

**The one loud thing: the book you have open.** Every course is a cloth-bound book. The course you are in the middle of is that book opened flat: a full-width card in the course's own cloth, with the lesson to resume set large in cream (`ClothCard`). There is at most one per screen, it always holds the resume action, and everything around it stays quiet.

**Key Characteristics:**
- Hairline borders separate content; one elevation per element (a border or a shadow, never both). No glow, gradient chrome or decorative motion.
- Identity is typographic: the brand is the text wordmark "LearnVault" in Literata. No logo symbol, monogram tile or motto anywhere (sidebar, sign-in, desktop titlebar). The collapsed rail hides the wordmark visually and keeps it for assistive tech.
- No uppercase eyebrow labels. Icons are Lucide at 1.75 stroke; no glyph icons.

## Colors

Prefer semantic utilities (`bg-card`, `text-muted-foreground`) over raw colours.

### Neutral
- **Paper / Sheet / Sidebar** `#F7F7F5` / `#FFFFFF` / `#EFEFEC` (dark `#141516` / `#1C1D1F` / `#18191B`).
- **Border** `#E5E5E2`, strong `#D0D0CC` (dark `#2C2E31`, `#4A4C50`). **Ink** `#1B1C1D`, secondary `#414346`, muted `#5E6064` (dark `#E9EAEB`, `#9B9DA0`).
- **Field edge** `--input` `#838488` (dark `#7A7C80`) outlines every text field and select at 3:1 or more. `--study-rule` is for dividers only, never for the edge of a control.
- **Graphite** `#2A2B2E` is the primary action and selection ink; selection fill `#ECECE9`.

### The one accent hue
- **Blue ink** `#2B4A9C` (text `#22408A`, soft `#E6ECF8`; dark `#8FA8F0`) means "yours": progress bars and rings, the current lesson row, studied days, note positions and timestamp chips. The ribbon bookmark is the lighter `#8FA8F0` in both themes, because it lies on dark cloth. Tokens `ink-blue`, `ink-blue-text`, `ink-blue-soft`.

### Status
- **Amber** `#8A5A00` (soft `#F6EBD3`, text `#6B4700`; dark `#E0AD4A`) means due or warning. **Red** `#A8322B` (soft `#F7E3E0`) means danger.
- **No green** in the interface chrome. `--success` resolves to graphite. Course cover colours are content and vary.

### Named Rules
**The Blue Means Yours Rule.** Blue ink never signals an action; it marks how far the learner has come, where they stopped and what they wrote.
**The Cue Rule.** Colour never carries state alone; add text or shape.
Two other surfaces (Crisp, Sepia) and three other accents (Cobalt, Terracotta, Plum) stay selectable in Settings. There is no free colour. A saved choice that was removed opens as the closest one kept: Warm as Sepia, Stone as the default paper, any other colour as the nearest accent. Defaults are the Caderno paper surface and the graphite accent. Contrast holds for every preset on light and dark (axe).

## Typography

**Serif:** Literata Variable for page `h1`, the wordmark, titles on cloth, and the title of an empty or error state. **Everything else:** Geist Variable. **Mono:** Geist Mono Variable for file paths, code and keyboard keys only. Counts, times, percentages and badges are Geist with `tabular-nums` (set on `body`): the slashed zero of the mono made study numbers read like a terminal. Fonts are bundled; nothing is fetched from third parties.

Sizes are Tailwind classes in `rem`, never `text-[NNpx]`, so the Text size setting reaches every label:

| Class | Size | Use |
| --- | --- | --- |
| `.study-page-title` | 1.75-2.125rem, serif 500 | page `h1` |
| `text-[1.625rem] sm:text-[2.125rem]` | serif 500 | lesson title on the open book |
| `text-[1.375rem]` | serif 500 | empty and error titles |
| `text-base` | 1rem, 600 | section headings |
| `text-sm` | 0.875rem | body, rows, controls |
| `text-xs` | 0.8125rem | secondary lines |
| `text-2xs` | 0.75rem | the floor: tab bar labels, day letters, count badges |

**The Two Voices Rule.** Serif for the uses above; sans for all else, including the learner's own notes in lists and search results. Settings `font` can switch titles to `modern`, `system` or `serif` throughout.
**The Plain Label Rule.** Weight 600 for headings and the selected item, 500 for titles in rows and buttons, 400 for the rest.

## Layout

Pages sit in `--container-max` (Focused 64rem, Standard 72.5rem default, Wide 96rem) with a 40px gutter (20px phones). Every page uses the same container, so the left edge and the top bar never move between pages. Vertical rhythm: 32px between sections (24px on phones), 8px from a section heading to its content. `--density` scales rhythm across `[data-panel]`, `[data-card]`, `[data-row]`; `compact` is 0.78.

- **Navigation.** Desktop collapsible left rail (232px, or 68px icon rail), 36px rows: My learning, Library, Review (amber due badge), Notes, Progress, then the In progress list (cloth tick, title, percent), and Settings plus the account menu at the foot. The 56px top bar holds the course breadcrumb, search (22rem, same place on every page), the focus timer, the theme toggle and the shortcut list. Below 1024px a 48px bar carries the wordmark on the five tab pages, or a way back on the pages below them ("Library" on a course, "You" on notes and settings), then search and the focus timer; the five destinations (My learning, Library, Review, Progress, You) are a bottom tab bar whose labels stay on one line, each tab as wide as its label. Search opens on click, typing, `/` or Ctrl+K; focus alone does not open it, so Tab passes through the bar. The shell owns scrolling; sign-in and route errors scroll outside it.
- **Sign in.** One centred card: serif wordmark, the server name, fields and button, with the language switch and theme toggle beneath. Fields are `ui/input` as it is. A failed sign-in says why under the password, clears it and returns focus to it. No motto, side panel or marketing.
- **My learning** (`apps/web-next/src/pages/home.tsx`). Two columns from `lg` (side column 16rem, 19rem from `xl`). Main: the open book with the lesson to resume (`ResumeHero`), then **Up next**, one row per other course under way (small cover, lesson, course and number, progress, percent) that opens the lesson directly. When Up next has fewer than three rows, **On the shelf** offers six covers, favorites first, never repeating a course already above. Side: **Today** (cards due with Review now, the week as seven day marks with "2 of 3 days", or only "5 days" past the goal, the streak; streak and goal follow their settings, cards due always stay; loading is a skeleton and a failed count says so with a retry, never "No cards due") and **Your bookmarks** (four newest notes, timestamps, highlights, then starred lessons), both open lists separated by hairlines, no boxes. On phones it is one column: book, cards due and week, Up next, shelf, bookmarks. While the history loads the open book is a skeleton, so no first lesson is offered to someone who has one to resume. The open book is never missing after that: with nothing started it offers the first course ("Start here"), with everything finished it offers the cards due or the library, both without the ribbon. When there is no lesson ready but a course is incomplete, offer the library or review without reporting completion.
- **Library** (`apps/web-next/src/pages/home.tsx`, `apps/web-next/src/components/course-card.tsx`). Title and totals; Refresh and Import course are both outline buttons, because opening a course is the task here. One toolbar: search, category, sort and view on the first line, status filters with counts under them (they wrap on phones). Two views. A Grid card (default) reads in this order: cover, title (two lines), progress bar, status ("38% · stopped at 2.2" when that lesson has a saved position, "38% · next 2.3" when it does not, "Not started", "Completed"), one line of facts, then an action row with Resume or Start and the favorite and manage buttons, always visible. The block under the title is pinned to the foot of the row so statuses line up. List is rows. A course found through a module or lesson names it and links the lesson ("Lesson: Ownership"); a match in the course title says nothing more. Import lists the new folders found in the library as checkboxes and keeps the typed path as the second way. A typed folder preview sits under the field. A rejected path shows its error there and receives focus. The desktop uses the system picker. On return from a course, keep filters, expanded batches and scroll position. Move keyboard focus to the title of the course just left (from its page or one of its lessons) when it is still in the results.
- **Course** (`apps/web-next/src/pages/course.tsx`). The open book holds everything needed to go on: title, one line of facts (modules, lessons, duration, materials), two lines of description, progress, the name of the lesson to open and the one primary action (`Start course`, `Continue with 2.3`, `Resume 2.2 at 1:10`), then Favorite and one menu. No separate cover, chips or last activity. While the history loads the action area is a skeleton; if it fails the action says `Open 1.1`, never `Start course`. A finished course says `Course complete` and points forward: `Review 7 cards` when some are due, else `Open the library`, with `Watch again` as the outline action. Below, tabs kept in the address (`?tab=`). **Content** has one toolbar line (search, a lesson filter that lists only states with lessons, a Module actions menu with expand, collapse and reorder), a note when files are missing with a button that filters to them, then the lessons as an open list with hairlines (`Curriculum`): the module of the current lesson is open and labeled Current module in its metadata. On phones a lesson's length sits under its title, which keeps the width. A search opens every module it matches, and clearing it goes back. **Overview** is a definition list with the full description, category, formats, materials and the read-only source folder. Materials (`apps/web-next/src/components/materials.tsx`, `apps/web-next/src/lib/materials.ts`), Notes and Cards are open lists. The side column holds only **Your study here** (notes, cards, cards due with Review); below `lg` only the cards due stay, above the lessons.
- **Lesson** (`apps/web-next/src/pages/lesson.tsx`, `apps/web-next/src/components/player/`). The player leads (docked below 1024px so video stays reachable while writing notes or cards). The top bar holds one way back to the course, tools and the sidebar toggle. Below the player, the title and its facts sit with an outline **Completed** toggle. A separate row groups **Previous** and **Next**; on a phone the same row holds **Complete**. **Autoplay next** is an option of the player settings menu. Previous, Next and autoplay skip lessons whose file is missing. Previous is absent on the first lesson and autoplay is offered when playable media has a next item. When a lesson ends a panel always says what comes next: the next lesson, with a countdown only when autoplay is on, or on the last one the finished course or the lessons still open. It lies over the dimmed picture on desktop, where the covered player leaves the tab order, and under it on phones. PDF lessons keep both actions in the top bar, or in a row above the reader on phones. Study tabs stay on one row, at most five below 1024px: **Contents** (below 1024px), **Notes** with the timestamps under them (**Chapters** for audio), **Cards**, **Overview** (materials, from 1024px; below that the materials sit under the title), **Transcript** (below 1024px) and **AI** (only where the server offers it, see Study help). On phones the video lesson's tools are a bottom sheet: at rest it shows only its handle and tabs, never covers Next, and Escape closes it with focus back on the open tab; audio keeps the tools in the page. On desktop a right column (side follows `sidebar`) holds the contents or the live transcript, with the current lesson in blue-soft. The compact outline keeps course-wide lesson numbers during search. Module chevrons remain visible in both states, and outline titles wrap. Below 1024px the player opens the Transcript tab and moves focus to it. The transcript match count and result controls sit beside or below the search field so they stay clear of typed text and the clear button. Previous and Next cycle through matches without seeking playback. A moment in the lesson is always the same blue-soft sans chip (`timeChip`). Text not yet saved in notes, cards and PDF marks stays in the tab's memory while the learner moves between lessons (`study-drafts.ts`). Cinema is a wider video layout from 1024px, separate from fullscreen. It has a visible exit and supports Escape when no foreground control owns the key. **Player controls** and the cursor leave after 3 seconds of playback without input, and stay while paused, with a menu open, under the pointer or with keyboard focus. The seek bar shows the time under the pointer. In compatibility mode, dragging previews the new position and releasing starts the seek. A key press is answered in the centre of the picture for 600 ms (`aria-hidden`, still under reduced motion). On phones the bar always has back and forward 10 seconds, and a double tap on either side does the same. **Text lessons** (`text-reader.tsx`) are read, not dumped: Geist in a 68ch column at 1.65 line height, four text sizes, the same paper, sepia and night surfaces as the PDF reader, and the percentage read in the bar. The file's own first heading renders as `h2`.
- **Review** (`apps/web-next/src/pages/review.tsx`). The first block is the due panel (`--due-soft` with `--due-text`): cards due, decks, minutes, and one primary button: `Review 12 cards` up to 20 due, above that `Review 20 cards` with `All 134` as the outline, so no limit is hidden. With nothing due it turns quiet and says when the next card returns. Then the decks as an open list (`CoursePicker`: small cover, title, "7 due of 7", one action per row; twelve first) and every card as a table (`CardTable`) with state filters that hide when empty; "Due" is exactly what a review would queue. State and Next sort from their headers (`aria-sort`); checkboxes, behind a Select button on phones, replace the filter row with Suspend, Reset, Delete and Clear for the selection. Coming up, under the decks, is seven days with a count and a 4px bar each, amber for today and graphite after. A card opens in a dialog to edit, suspend, reset or delete. A deck page has the same panel, a switch to show the back first, New card, Import and Export (Anki, Anki Cloze, Markdown, CSV), then its own card table. There is no page for "all decks": the hub is that page.
- **Review session.** The shell chrome goes away. Header with leave, position and undo; a 4px blue progress line; one card. The source link wraps its course and lesson titles and keeps the playback timestamp together. Show answer and the four grades (with the next interval on each, Good as the primary) share one sticky place at the bottom, so nothing moves between question and answer. A grade that fails keeps the card, says so above the grades and offers the retry with focus. Edit, suspend, reset, delete and undo report their own failures and always return the keyboard to the session (`Space`, `1`-`4`, `E`, `Z`, `?`). Cards graded Again return at the end of the queue ("Again: 3 left"). The end names the session done, with totals, then 20 more when cards are still due, the way back and practice for the missed cards. Leaving midway says how many cards were saved.
  If an import stops, show the saved and pending counts and let the learner retry only the remaining batch without changing the destination. Cards the server already confirmed are not sent again.
- **Progress** (`apps/web-next/src/pages/progress.tsx`). The weekly goal leads: the days in large sans, one muted line (to go, streak, best) and the seven day marks of Today (`week-marks.tsx`). Study time, lessons finished and cards reviewed follow as three quiet numbers, each with at most one muted line; the period filter changes the first and the last, and the focus chart. Below, open sections under hairlines instead of boxes: study days (heatmap, with the rule for a study day in one line), focus per day beside recent sessions, then missions, level with badges, and courses, and last the watch history. Study days, missions, level and badges appear only after the first activity, so a new account never opens on a page of zeros. Bars, heatmap and day marks are blue ink; the daily goal is a neutral dashed line. Without focus time the chart gives way to a sentence and a link to start. Durations read "0 min", "35 min", "1 h 5 min". The heatmap and chart have text alternatives, and failed data gets a retry instead of a zero.
- **Notes** (`apps/web-next/src/pages/notes.tsx`). Everything the learner marked: notes, highlights and timestamps, with a filter for each. One toolbar: search, course, by lesson or by date, order, all kept in the address. A highlight is the quote with a 3px rule in its colour and the colour's name for screen readers. A match is marked on `bg-brand-tint`. If one source fails it shows its own line and retry, and the others stay. Every lesson title is a link; timestamps and saved PDF page references link back to the source. Notes are plain sans text in the foreground colour.
- **Watch history** (`apps/web-next/src/components/watch-history.tsx`). The last section of Progress; `/history` opens the page on it. One open list under day headings: time, cloth tick, lesson, course and state on one line (two on phones), and the whole row opens the lesson. Unfinished lessons say where they stopped. Ten rows first, then a hundred at a time, with focus moved to the first new row. Clearing hides the list for that account in that browser and keeps the progress.
- **Search** (`apps/web-next/src/components/global-search.tsx`). Before typing it offers the lesson to continue, recent lessons, recent searches (this browser and account, cleared at sign-out) and the main pages, with the first row active; no results come with a next step. Results are sans text in the foreground colour; a match is semibold on `--segment`. Scopes stay on one row that scrolls sideways on phones. No "new" labels.
- **Settings** (`apps/web-next/src/pages/settings/`). Groups of hairline rows (`rows.tsx`: label and help left, control right; stacked on phones; `role="switch"` switches). The visual theme choices sit below their label at every width so they can reflow at the largest text size. For administrators, Users, Remote sources and Backup come first, and You links to them. Settings has a section list on the left that becomes a `ui/select` below 1024px, header actions as outline buttons, every choice saved at once with `Saved` beside its row, a Playback section (speeds, autoplay, subtitles and their size with a sample line, reading background) that says which choices stay in this browser, an Advanced disclosure, and Backup with passwordless `.sqlite` export/restore plus an optional encrypted `.lvbackup` section.
- **Targets.** 44x44px on a coarse pointer and on any window under 640px, through the `touch:` variant (`touch:h-11`) that every primitive already carries. With a mouse, controls are 40px (default), 36px (`sm`, `icon-sm`, rail and menu rows) or 32px (`xs`). Do not write `h-9 pointer-coarse:h-11` by hand; choose a size.

## Elevation & Depth

Flat by default. Depth is tonal (canvas < card < panel) plus hairline borders. `cardStyle` picks `bordered` (default), `elevated` or borderless `soft`. Elevated uses `0 2px 10px -2px rgb(0 0 0 / .06), 0 1px 2px rgb(0 0 0 / .04)` light and `0 4px 16px -2px rgb(0 0 0 / .45), 0 1px 3px rgb(0 0 0 / .35)` dark.

**The Flat-By-Default Rule.** Panels separate by spacing and surface contrast, never glow. Motion is short, shows a state change, and is suppressed by `reduceMotion` and `prefers-reduced-motion`.

## Shapes

Radii scale from `--radius`: `soft` 0.75rem (default; cards 12-15px), `square` 0.375rem, `round` 1.5rem; sm/md/xl derive as 0.6x/0.8x/1.25x. Hairline borders (`--study-rule`); progress rings and day dots are circles. Covers are described under Course covers.

## Components

shadcn/ui on **Base UI** primitives in `apps/web-next/src/components/ui/` (Base UI satisfies the server `style-src` CSP, [ADR 0003](docs/architecture/adr/0003-react-frontend.md)).

### Buttons
Variants default (accent fill; hover mixes toward text, never fades), outline (`--border-strong` edge), secondary, selected, ghost, destructive (solid), link. One `default` button per view; the rest are outline. Heights 40px, `sm` 36px, `xs` 32px, `lg` 48px, all 44px or more under `touch:`; focus ring 3px; press scales to 0.97. In forced colors, keyboard focus uses a 2px outline in the system highlight color.

An action that is only text is underlined (`--border-strong` line, darker on hover). Ghost is for icon buttons and menu triggers, not for bare words.

### Filters and segmented choices
Plain text buttons with the count beside them; the selected one has a `--segment` fill and `aria-pressed`. No tray behind the group and no solid black pill, so a filter never outweighs the page's action. `FilterGroup` (`apps/web-next/src/components/filter-group.tsx`) draws them.

### Cards and panels
`Card`, plus `Panel`, `Hero`, `Stat`, `Ring`, `Eyebrow` (sentence case) in `apps/web-next/src/components/panel.tsx`. Use these before a one-off box. Prefer an open list with hairlines to a box when the content is one column of rows beside something boxed.

### The open book
`ClothCard` (`apps/web-next/src/components/course-cover.tsx`) is the course's cloth at full width: ribbon at the top right, text in a 60% column, and from `xl` the course picture uncropped at the right (the text never waits for it). It sets `.on-cloth`, which redefines the semantic tokens in the cover's cream ink, so `buttonVariants()`, `text-muted-foreground`, `bg-ink-blue` progress and focus rings work inside it unchanged. `cover.test.ts` holds ink on cloth at 4.5:1 for all ten cloths. Use it once per page, and only for the course to open next: My learning and the course page.

### Empty, error and loading
`EmptyState` and `ErrorCard` share one shape: centred, unboxed, serif title, one sentence that says what fills the page or what is safe, one primary action. `QueryFailure` without `page` is the inline line for a part of a page. The first run (`EmptyLibrary`) shows how a folder becomes a course, its modules and lessons. Skeletons take the shape of the page that is coming, with no spinner.

### Toast
`showToast` and `deleteWithUndo` (`apps/web-next/src/components/ui/toaster.tsx`, `apps/web-next/src/lib/undo.ts`). Reports a finished action, above all one that can be undone. One at a time, never for errors that need an answer, never for rewards. A sheet in the page's ink (`bg-foreground text-background`), no icon, text left, one underlined action and Close right. It stays 8 seconds, waits under the pointer or the keyboard, and F6 reaches it. Bottom left of the content column on desktop; on phones full width inside the gutters, above the tab bar, the study sheet or the review grades.

**The Undo Rule.** Deleting a note, a card or a timestamp asks nothing: the item leaves at once, the toast offers Undo and the request goes out when the toast closes. If it fails, the item returns and the toast says so. A dialog still asks before what Undo cannot cover: resetting a course or a card's schedule, clearing the history, removing a course or a user.

### Product components
`CourseCard`, `CourseCover`, `Curriculum`, `ActivityHeatmap`, `NoteEditor`, `Markdown`, `CardFace` (Markdown + Anki Cloze parsed to data, never HTML), `MediaPlayer`, `StudyNotes`, `Flashcards`.

### Progress
A 4px rounded bar, `--ink-blue` on `--segment`, always beside its value in text, with `role="progressbar"` and a name; decorative repeats are `aria-hidden`. The same blue on every page: progress is the learner's. The ring carries its value in `aria-label`.

### Lesson notes

Show saved notes by default. Open the compact composer from New note or the player shortcut. Closing the composer keeps its draft available to resume. Keep the composer ready for another note after a save. Show the save confirmation in its action row and show the card action once there is text to use. Give saved notes their own heading and keep the course-wide notes link beside it. The timestamp is a separate seek control when playback is available.

### Generated subtitles
The transcript tab says when a lesson has no subtitle file and offers **Generate subtitles** when the server can transcribe it and the account may ask (`can_transcribe`). Choose the spoken language, then follow the 4px `--ink-blue` progress bar with its percentage in text; Cancel generation stops a running job. A finished track appears like a sidecar subtitle in the player and transcript, labelled as generated automatically on this server. Without a track the offer follows the empty state. With one, **Generate again** and delete rest folded under **Manage generated subtitles** above the lines, so the lines stay in view; a failure opens it. Regenerating asks for confirmation and keeps the old track until the new one is ready. Administrators can delete the generated track after confirmation. The whole slot stays quiet when transcription is unavailable, not permitted, remote or in the desktop app.

### Study help

The **AI** tab (`apps/web-next/src/components/ai/`) exists on video and audio lessons when the server has AI configured and the account may use it, never in the desktop app, and its code loads on first use. From the top: one muted line naming the host that receives lesson text, the question field (Enter sends, Shift+Enter breaks the line), **Suggest flashcards** (outline) beside **Ask** (the one `default` button, **Stop** while something runs), then the suggested cards and the conversation as open lists with hairlines, newest first so an answer arrives under the field. Focus stays in the field; a polite region announces the finished answer once, not each token. A `[mm:ss]` that exists in the lesson is the usual time chip with a 44px hit area. Links in an answer are plain text with their address. Suggested cards are editable, unticked, and only the ticked ones are saved.

### PDF reader
Read-only canvas with text layer, search, and per-user marks (highlight, underline, note) kept in the database; files stay untouched. A file that does not open takes the `EmptyState` shape, with a retry and the original file. After a jump of more than one page a pill offers the way back. Page navigation and document search stay in the main toolbar. Below 1024px, the More menu holds reading mode and theme. The selection toolbar wraps inside the reading area to keep all actions reachable on touch screens.

### Customisation
One validated JSON in `localStorage` (`learnvault-appearance`) applied to `<html>`; `apps/web-next/public/theme-init.js` sets theme before first paint. Keys: `theme`, `surface`, `accent`, `reward`, `radius`, `cardStyle`, `density`, `textSize`, `pageWidth`, `font`, `reduceMotion`, `sidebar`, `homeLayout`, `show*` flags. Everything has a default and resets.

### Gamification
Streak, weekly goal, missions, XP, level, quiet badges: small and inline, never pop-ups. Missions, XP, level and badges live only in Progress; streak and goal can be hidden on My learning. No leaderboards, coins, certificates or celebration.

## Do's and Don'ts

### Do:
- **Do** use semantic tokens and the shared `Panel` / `Hero` / `Stat` / `PageHeader` before new containers.
- **Do** route every user-facing string through `tr(en, ptBr)`.
- **Do** keep targets at 44px on touch, focus visible, WCAG 2.2 AA (axe on every accent preset; manual keyboard and screen-reader pass still owed; [`docs/design/accessibility.md`](docs/design/accessibility.md)).
- **Do** make missing media explain recovery without discarding progress; destructive dialogs state their impact, and what can be undone uses the toast instead of a dialog.
- **Do** keep single-key shortcuts active only while their widget has focus.

### Don't:
- **Don't** show a logo, monogram, seal or motto in the UI, or uppercase eyebrow labels, or green in the chrome.
- **Don't** use serif outside the places listed in Typography, or set the learner's notes in blue.
- **Don't** use `text-[NNpx]`, text under 0.75rem, or mono for numbers.
- **Don't** crop a video frame or slide to fit a cover.
- **Don't** offer to move, rename, delete or write original course files.
- **Don't** make third-party requests, render user HTML (`dangerouslySetInnerHTML` is lint-banned), or store anything sensitive in browser storage ([`docs/design/security.md`](docs/design/security.md)).
- **Don't** add glow, decorative animation, or marketplace mechanics (prices, ratings, certificates).

## Course covers

One component (`CourseCover`) and one ratio, 3:4 (`.book-cover`), on every screen: a cloth board with a darker spine and square spine corners. Never pass another aspect ratio; set the width.

- **Cloth.** A hash of the course id (or title) picks one of ten cloths, unless the learner chose one. Tokens in `apps/web-next/src/styles/app.css`: `.cover-g0` to `.cover-g9` define `--cover-from`/`--cover-to` per theme, `--cover-ink`/`--cover-sub` the text, at 4.5:1 or more in both themes (`src/lib/cover.test.ts`). `CoverArt` sets the title in Literata at the foot, up to five lines. No letter, count or label.
- **Pictures.** A landscape picture (video frame, slide, wide photo) is a plate tipped in above the title at its own ratio, uncropped; the title then keeps three lines. A portrait picture is a real cover and fills the board. Nearly solid frames are dropped.
- **Dark theme.** A picture whose average is light (`data-light`, measured by `readImage`) is dimmed to 74% on the dark page, so a white slide does not glare at night. Dark pictures and photos are left alone.
- **Ribbon.** Only the course studied last, on its cover and on its open book.
- **Small covers** (`compact`, 32-44px wide) leave the title out. `.cloth-tick` is the course colour as a 6px mark, lifted so the cloths can be told apart.
