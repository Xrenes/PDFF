# PDFF — Build Plan

> This is the original plan, written before the code. Some things changed during the build: pages are cut into slices of the original page instead of being regrouped into paragraphs, and a `.pdff` file holds only `document.json` and `original.pdf`. The [README](README.md) describes how PDFF works now.

A Chrome extension that converts a PDF into an editable `.pdff` document. It looks the same as the PDF, but you can type a keyword anywhere and AI writes text or code there, live. Existing content below gets pushed down and flows onto the next page.

## 1. The core idea
- **PDF** = fixed: every word is pinned to an x,y position. Inserting anything is impossible.
- **PDFF** = flowing: the page content becomes an ordered list of **blocks** (paragraphs, headings, code, images). Pages are *calculated* from those blocks, the same way Word works. Inserting a block pushes everything after it down. When a page is full, the rest continues on the next page.
- An unedited PDFF looks the same as the original PDF, because each block remembers its font, size, indent, width and gap above.

## 2. User flow
1. Open the PDFF extension, drop in `assignment.pdf`, and get `assignment.pdff`, which looks the same.
2. Click a spot between lines and a thin insertion cursor appears.
3. Type the **trigger keyword** + prompt, e.g.
   `/ai write a C program for FCFS scheduling with comments`
   (Plain typing without the keyword is just normal editing; no AI runs.)
4. Press **Enter**. The answer **streams in live** at that spot, rendered as a text or code block.
5. While it streams, content below is pushed down. If the page overflows, a continuation page is added and the text keeps going.
6. The AI block stays editable: click to edit, then **Regenerate / Delete / Accept**.
7. **Ctrl+S** saves the `.pdff`. **Export** produces a normal PDF.

### Trigger keywords
| Keyword | Does |
|---|---|
| `/ai <prompt>` | Answer or write anything at this spot |
| `/code <task>` | Write code only (monospace block, with comments) |
| `/explain` | Explain the block above in plain English |
| `/fix` | Fix or improve the code block above |

The AI also gets the nearby text (question above, page heading) as context, so `/ai answer this` works.

## 3. Page flow rules (the layout engine)
- Page size: original size (new pages are A4: 595 x 842 pt), with the original margins.
- Blocks are laid out top to bottom; each block's height is measured in the browser.
- **Overflow:** when a block doesn't fit, it **splits by lines** (text and code) and the rest goes onto the next page. Images and tables don't split; they move whole to the next page.
- **Where overflow goes:** a **continuation page** is inserted right after the current page, so the rest of the original document keeps its original pages. (A "cascade" mode that reflows the whole document can be an option later.)
- Re-layout runs on every streamed chunk, but only from the edited page onward, so it stays fast.

## 4. `.pdff` file format (v1)
A zip archive:
```
assignment.pdff
├── document.json     # all blocks + styles (below)
├── assets/           # images, embedded fonts
├── original.pdf      # untouched source
└── preview.pdf       # latest export (optional; anyone can unzip and read it)
```
`document.json`:
```json
{
  "format": "pdff", "version": 1,
  "pageDefaults": { "width": 595, "height": 842, "margin": [72, 72, 72, 72] },
  "sections": [
    { "id": "s1", "origPage": 1, "width": 595, "height": 842,
      "blocks": [
        { "id": "b1", "type": "heading", "text": "Lab 3: CPU Scheduling",
          "style": { "font": "Helvetica-Bold", "size": 16, "x": 72, "w": 451, "gapBefore": 20 },
          "source": "original" },
        { "id": "b2", "type": "text", "text": "Q1. Implement FCFS scheduling...",
          "style": { "font": "Times", "size": 12, "x": 72, "w": 451, "gapBefore": 12 },
          "source": "original" },
        { "id": "b3", "type": "code", "lang": "c", "text": "#include <stdio.h>\n...",
          "style": { "font": "Courier", "size": 10, "x": 72, "w": 451, "gapBefore": 8 },
          "source": "ai", "prompt": "/code FCFS scheduling", "status": "done" }
      ] }
  ]
}
```
- Block types: `text`, `heading`, `code`, `image`, `table` (kept as image in v1), `pagebreak`.
- A **section** = one original PDF page. Continuation pages are generated, not stored.

## 5. Architecture (Chrome extension, Manifest V3, no server)
```
pdff-extension/
  manifest.json
  background.js           # opens viewer; redirects file:///*.pdff to viewer
  app/
    index.html            # main app: home (drop PDF/PDFF) + editor
    app.js                # wiring, state, undo/redo
    style.css
  core/
    format.js             # read/write .pdff zip (JSZip)
    convert.js            # PDF -> blocks (pdf.js: text runs, fonts, positions, images)
    group.js              # merge lines -> paragraphs, detect headings/code/columns
    layout.js             # paginate blocks into pages, split on overflow
    render.js             # draw pages as A4 HTML pages
    editor.js             # cursor, click-between-blocks, inline edit, drag
    commands.js           # parse /ai /code /explain /fix
    ai.js                 # Groq streaming calls (SSE), context building
    export.js             # PDFF -> PDF (pdf-lib)
  options/
    options.html/.js      # Groq API key, model, default font, keyword prefix
  lib/                    # pdf.js, pdf-lib, jszip (bundled, offline)
  tests/                  # format, group, layout unit tests
```
- API key is stored in `chrome.storage.local` and never committed.
- Everything runs in the browser. Files never leave the machine except the prompt and context sent to Groq.

## 6. Build phases
| # | Phase | Done when |
|---|---|---|
| 1 | Skeleton + format | Extension loads; create/save/open a blank A4 `.pdff` |
| 2 | Converter | Drop a PDF and get blocks with correct fonts, sizes and positions |
| 3 | Renderer + layout | Converted doc looks like the PDF; page flow and splitting work |
| 4 | Editor | Click between blocks for a cursor; edit text; delete/move blocks; undo |
| 5 | AI commands | `/ai` `/code` stream live, push content down, continue onto new pages |
| 6 | Export | Download a PDF that looks the same as the editor; opens in Chrome/Adobe |
| 7 | Polish | Regenerate/accept, keyboard shortcuts, open `file://*.pdff`, GitHub repo |

## 7. Known hard parts and how we handle them
| Problem | Approach |
|---|---|
| PDFs have lines, not paragraphs | `group.js` merges lines by spacing, indent and font; you can fix bad merges by hand |
| Multi-column pages | Detect columns; if unsure, keep that region as one non-splitting block |
| Fonts not extractable | Fall back to a similar standard font (Times/Helvetica/Courier) |
| Tables and diagrams | v1: captured as an image block (moves, doesn't split) |
| Scanned PDFs | No text to extract; later: OCR (Tesseract.js) |
| Editor and export looking different | Both use the same layout engine and measurements |

## 8. Later
OCR, real tables, cascade-reflow mode, "answer all questions" button, LaTeX math, handwriting font.

## 9. Acceptance checks
- An unedited PDF -> PDFF -> PDF looks the same as the original.
- `/code` in the middle of page 2 pushes the rest down and continues onto a new page; later pages are unchanged.
- Text never runs off a page edge.
- A missing or invalid API key shows a clear message and nothing crashes.
- A 20-page PDF converts and edits without freezing.
