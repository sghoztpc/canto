---
standard: course
version: 2
built_from: the user's "Data Preparation and Visualization" course in Năm 3 (00 - Course Map, M00–M18, Master Glossary, Cheat Sheet, Formula Cheat Sheet, Final Assessment, Course Wrap-up)
approved: yes (2026-11-19, by the user: "continue until all the phase is done")
changed: 2026-11-21, version 2: C24 quoted citations and C25 units table (checked by code); C21 asks for the main terms, in the lesson or the module glossary; C16's length guide is 1,000 words (the user's own courses do both)
---

# Standard: a course built from source materials

A job that turns course materials (slides, notebooks, PDFs, books, links) into a study course meets this
standard when every check below passes. Checks marked `structure` are tested by code. Checks marked
`judged` are decided by the reviewer model, which sees this standard, the source inventory, the course files
and the sources. A check that cannot pass because a source is blocked (needs sign-in, missing, unreadable even
after OCR) is marked `blocked`, never `pass`.

Words used below:
- **unit**: one lecture, lesson deck, or book chapter in the sources. Each unit becomes one module.
- **module**: one note `Mxx - <title>.md`, split into lessons (`## Lesson x.y: ...`).
- **source ID**: a short code for each source, defined in the course map (e.g. `L3` = Lesson 3 deck).

## Files and structure

### C01 · structure · Course map
- Pass: a file named `00 - Course Map.md` exists. It has these sections: an about/abstract box, `Course learning objectives`, `Prerequisites`, `Modules` (a table with module link, time, week, main sources, status), a study schedule, `Threshold concepts`, `Sources` (a table of source IDs), `Conventions`, `Known source problems`.
- Why: the map is how the course is navigated and how every citation is decoded.

### C02 · structure · Orientation module
- Pass: a file `M00 - <title>.md` exists and gives the big picture of the course before the first content module.

### C03 · judged · One module per unit
- Pass: every readable unit in the source inventory is covered by a module (one unit may be split across two modules, or two very small units merged, if the map says so). No module is made from memory alone.
- Why: the Năm 3 test produced 5 notes for 15 lessons; this is the check that catches it.

### C04 · structure · Module layout
- Pass: every module file opens with a callout box before its first lesson (an at-a-glance box naming its lessons, sources and threshold concept; M00 may use a "how to read this module" box instead), then one or more `## Lesson x.y:` sections.

### C05 · structure · The nine lesson sections
- Pass: every `## Lesson` section has these nine parts, in order: `1. Learning objectives`, `2. Why this matters`, `3. Core explanation`, `4. Worked examples`, `5. Visual aid`, `6. Common misconceptions` (or `... and pitfalls`), `7. Check your understanding`, `8. Key takeaways`, `9. Sources`.

### C06 · structure · Glossary
- Pass: `Master Glossary.md` exists, sorted A–Z, as a table with columns Term (Vietnamese), Meaning, Where (a link to the module), Source.

### C07 · structure · Cheat sheet
- Pass: `Cheat Sheet.md` exists with one section per module group (named with the module numbers). A subject with formulas also has `Formula Cheat Sheet.md`.

### C08 · structure · Final assessment
- Pass: `Final Assessment.md` exists with several parts (concept checks; calculations or code reading where the subject has them; an applied task; communication/judgement), marks per part, grade boundaries, and every part's answers or marking guide in a folded callout (`> [!success]-`).

### C09 · structure · Wrap-up
- Pass: `Course Wrap-up.md` exists with a concept map, "the course in ten sentences", the source problems found, a spaced review plan, further learning, and a completion checklist.

### C10 · structure · Links
- Pass: modules, glossary, cheat sheet and map link to each other with `[[wikilinks]]`, and no wikilink inside the course points to a note that doesn't exist. (Text inside code blocks and inline code is not a link.)

## Faithful to the sources

### C11 · structure · Citations everywhere
- Pass: every lesson's `Key takeaways` and `Sources` sections cite source IDs in square brackets, at slide/page/section level where the source has them (e.g. `[L1 s5]`, `[PDA §5.2]`, `[PDSH ch13]`). Every source ID used is defined in the course map.

### C12 · judged · Claims match the sources
- Pass: a sample of cited claims (at least 3 per module) says what the cited slide/page says. Content not in the sources is marked `[Added context]`. (Code checks the quoted words themselves: C24.)
- Why: a course that looks right but cites the wrong slide, or invents content, is worse than a short one.

### C13 · judged · Every readable source used
- Pass: every source marked `open` (or made readable by OCR) in the inventory is cited somewhere in the course. Sources not used are listed in the course map with the reason.

### C14 · judged · Source problems flagged
- Pass: errors, contradictions and outdated content found in the sources are shown as `> [!warning] ⚠ Source problem` callouts with the correction, and collected in the map's `Known source problems` table.

### C15 · judged · Gaps are honest
- Pass: anything missing because a source was blocked or unreadable is stated in the course map and in the module it affects. Nothing is filled in silently.

## Teaching quality

### C16 · judged · Depth
- Pass: each lesson's core explanation teaches the idea, not just lists it: definitions, how it works, and when to use it. As a guide, a lesson is about 1,000 words or more (the user's own lessons run 1,000–1,500), and a module covers everything its source unit covers. Judge the teaching, not the word count: a shorter lesson that fully explains its ideas passes.
- Why: the reference course averages ~45 KB per module; summaries of 6–8 KB fail this check.

### C17 · judged · Worked examples
- Pass: every lesson has at least one worked example built from the source's own examples or data. For code subjects the code is complete and runnable, with the expected output shown; for non-code subjects, a fully worked case or calculation.

### C18 · judged · Practice with answers
- Pass: every lesson's `Check your understanding` has at least 3 questions, and answers are available in folded callouts (in the lesson or the module's end).

### C19 · judged · Visual aid
- Pass: every lesson has a visual aid: a diagram (Mermaid, table-as-diagram, or decision tree) or a figure. Where the source has figures that matter (charts, models, frameworks), the module includes or recreates them.

### C20 · judged · Misconceptions
- Pass: every lesson names at least 2 real misconceptions or pitfalls for this topic, with why they're wrong.

## Style

### C21 · judged · Language
- Pass: written in plain English for a Vietnamese Year 3 student; the Vietnamese for each lesson's main key terms (at least 3 per lesson) is given, either in brackets at first use (e.g. *index (chỉ mục)*) or in the module's glossary section; not necessarily for every technical word; Vietnamese course names and quotes kept in Vietnamese.

### C22 · structure · Conventions used
- Pass: the conventions declared in the course map are used consistently: `[Added context]`, `⚠ Source problem`, (for code subjects) `⚠ Version note`, and folded answers.

### C23 · structure · Frontmatter
- Pass: the course map has frontmatter with `course`, `lecturer`, `total_time`, `built`, `status`, `tags`.

### C24 · structure · Quoted citations
- Pass: every lesson has at least 2 citations that carry a short quote copied word for word from the source, written `[L3 s5: "the exact words on slide 5"]`, and code finds at least 90% of a module's quotes in the text the job read (case, accents, punctuation and small OCR slips are ignored).
- Why: a model judge catches few wrong citations; a quote that is in no source is caught for certain, by code, at no cost.

### C25 · structure · Units table (outline first)
- Pass: the course map has a `## Units` table (`| Unit | Module | Note |`) with one row for every unit in the sources and the module that covers it, or "-" with the reason none does; every module it names exists, and every module except M00 is named. Canto refuses to write a module before this table exists.
- Why: the first Năm 3 test made 5 notes for 15 lessons; an outline checked by code catches that before any writing.

## Scoring
- The job is done when every check is `pass`, or `blocked` with the user's answer recorded.
- The reviewer reports, per check: `pass`, `fail` (with the file, the gap and the fix), or `blocked` (with the source that blocks it).
