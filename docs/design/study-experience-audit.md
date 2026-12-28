# Study experience audit

The first pass prioritizes opening a library and continuing a lesson. It uses synthetic course folders with video, subtitles, audio, PDF, Markdown, long titles, and missing files. The web review covered light and dark at 375 and 1440 CSS px, with a separate 768 px keyboard pass for the transcript. The installed server was exercised from an empty library through import, and the populated study flow covered playback, seeking, progress, notes, flashcards, and review. The Linux Tauri pass used an isolated 1200 × 800 window with the native folder picker, local audio and video playback, subtitles, transcript, notes, and a restart that restored the note and playback position.

## Priorities

| Priority | Surface | Observation and decision | Effort and dependency |
| --- | --- | --- | --- |
| High | Lesson, transcript, curriculum | At tablet widths the transcript button reported an open panel while displaying notes. Searching the outline also changed lesson numbers, and compact rows hid the end of long titles. Open the visible tab, move keyboard focus to it, keep numbers stable, and show wrapping titles and disclosure chevrons. Delivered. | Small. Reuses the layout breakpoint, native disclosures, and the existing curriculum. |
| High | First run, library import | A rejected folder was still shown as a course preview. Reopening the import dialog retained the previous discovery list and could hide the manual path while a new scan ran. Reset discovery on reopen, return focus to the invalid path, and keep the folder preview inline. Delivered. | Small. Uses the existing form and server validation. |
| Medium | Audio and PDF | At phone widths the audio cover title could wrap to a single-letter line. Use compact cover art beside the full lesson title. At 800 px PDF search wrapped below display controls, and at 375 px the annotation toolbar could extend past the viewport. On tablets, page controls, zoom, and search take priority. Reading mode and theme move into More below 1024 px. Selected text opens a toolbar that wraps within the reader. Delivered. | Small. Reuses the reader controls and marks. |
| Medium | Library and course | Search, status filters, grid alignment, start or resume, and current lesson are distinct in the rendered flow. Keep the one open-book action. Use a larger mixed library to check sorting and the return from a course before revising density. | Validate with dozens of courses before changing shared cards or navigation. |
| Medium | Settings | At the largest text size the 1200 px desktop window overlapped the theme label and the previews. Place the label above the previews and let the choices reflow. Keep About with the general settings. Delivered. | Small. Uses the existing row and theme controls. |
| Low | My learning, progress, notes, history, review, You, sign-in | The English desktop shell greeted the Portuguese local library label as though it were a person. Desktop home now uses the destination title and the library label follows the active language. Populated screens already separate resuming, progress, and management; keep the established hierarchy. | Small checks. A shared shell or palette change would affect every screen and needs stronger evidence. |

## Shared visual rules

Use the [canonical design system](../../DESIGN.md) for tokens and primitives. Literata identifies the page or lesson. Geist carries controls and study text. Use a neutral paper or charcoal canvas and reserve the accent for the learner's current position, selection, and progress. Keep one primary action in a group, 20 px phone gutters, 40 px desktop gutters, and 44 px touch controls. Allow long titles to wrap when the full title is needed to choose an item. Keep focus visible in the active panel. Loading, empty, error, and completion states must remain distinct. Keep the five mobile destinations and use the desktop rail for secondary destinations.

## Reference decisions

- Coursera keeps transcript access close to playback. LearnVault opens its existing in-page tab or side panel from the same control. [Coursera lecture on Mobbin](https://mobbin.com/explore/screens/d5301a09-0c85-4647-bd56-d7ef6fbc93dc)
- Udemy keeps playback speed through lesson changes, and YouTube makes watch position visible when resuming. LearnVault already ships both patterns, so the pass tested them through real playback and navigation. [Udemy mobile player](https://support.udemy.com/hc/en-us/sections/4411124140951-Mobile-course-player), [YouTube progress bar](https://support.google.com/youtube/answer/7174115?hl=en)
- Moodle keeps the course structure available alongside sequential navigation. LearnVault uses the same lesson numbers in its outline, search results, and next-lesson label. [Moodle course homepage](https://docs.moodle.org/503/en/course_homepage)
- Refero's Udemy reference supports a restrained type and control hierarchy. The Why Zero case study shows an expressive education landing page, a different job from a study tool used every day. Page Flows was unavailable to inspect directly in this pass. [Udemy on Refero](https://styles.refero.design/style/c03afcbd-96ed-4b7f-8d0a-277fc0042ba7), [Why Zero case study](https://wehatevanilla.com/work/why-zero-website/)

- Zotero keeps annotation actions beside the document. LearnVault uses its existing selection toolbar for colors and note actions at narrower widths, with room to wrap. [Zotero PDF Reader and Note Editor](https://www.zotero.org/support/pdf_reader)

## Large-library measurements

| Operation | Synthetic fixture | Before | After |
| --- | --- | ---: | ---: |
| Build the library view model | 1,000 courses, 12 lessons per course, 4,000 progress records | 102.5 ms | 73.7 ms |
| Shape a catalog in a Rust release build | 4,000 media files and 4,000 subtitle sidecars | 72.2 ms | 3.57 ms |

Grouping history by course saves unrelated lookups when choosing the next lesson. The subtitle index associates sidecars in input order and keeps the first match when stems overlap. Its memory cost grows with the number of promoted media files. These isolated timings describe the two operations on generated input, with single-run figures for Rust. Startup, I/O, total process memory, and streaming throughput require separate measurements.

## Continuous reading in long PDFs

A generated 600-page manual kept 600 page wrappers mounted even though only nearby canvases were painted. Keep the nearby wrappers and reserve the rest of the scroll height with spacing. At the start of that manual, Chromium mounted three wrappers at 1440 CSS px and four at 375 CSS px. Open the generated manual in continuous mode and count the direct children of the page column to reproduce the measurement. Browser tests also jump from page 1 to 600 and back. This measures DOM size for the document column.

At 1440 × 900 CSS px, local Chromium headless spent a median **762.7 ms → 638.9 ms** on main-thread tasks (16% less) and **27.9 ms → 12.2 ms** on layout (56% less). The run compared the production web builds at `ac61d16` and with the page-window change. It waited for the first text layer at page 1, moved the scroller 180 px for each of 60 animation frames, and sampled the changes in `TaskDuration` and `LayoutDuration` through Chromium's Performance domain. Three alternating runs per build used fresh browser pages. This workload does not establish PDF parsing time, end-to-end RAM use, or gains on other hardware.

The page controls remain directly reachable by keyboard. Firefox keeps its page number and outline available while reading. LearnVault uses its existing page field and Contents button throughout the change. [Firefox PDF viewer](https://support.mozilla.org/en-US/kb/view-pdf-files-firefox-or-choose-another-viewer)

Physical phones, screen readers, packaging, and platform-specific window behavior still need the corresponding [accessibility and device checks](accessibility.md). Keep screenshots and run logs outside the repository.
