# PDFF: write into any PDF with AI

PDFF is a Chrome extension that opens a PDF in a viewer that works like Chrome's own PDF viewer, and lets you write into it. Point at a spot on a page, press **Alt+C**, type what the program should do and press **Enter**. The AI writes the C code right there, live. Everything below it moves down, and when a page fills up the text continues on a new page.

The AI remembers the programs it wrote in that document, so a follow-up such as "now make it round robin with quantum 4" changes the last program.

![The PDFF viewer: an assignment with AI answers written under the questions](docs/images/editor.png)

## What it does

- **Opens PDFs the way Chrome does.**
  - A dark top bar with the file name, the page number, zoom, fit, rotate, download and print.
  - Page thumbnails on the left.
  - The pages on a grey background.
  - The text of the PDF can be selected and found with Ctrl+F.
- **Keeps the look of the original.** Each page is cut into horizontal slices. Every slice is the original page itself, so fonts, tables and pictures stay exactly as they were.
- **Writes code where you point.** Alt+C puts a cursor on the page under the mouse. Type a plain request; no keywords are needed. The answer is one complete C program with no comments, in the style of the CSE 324 Operating Systems Lab: CPU scheduling (Lab 5), deadlock and page replacement (Lab 6).
- **Remembers, one document at a time.** Each code answer keeps the request that produced it, inside the `.pdff` file. Each new code request also sends the last four programs of that document. A new document starts with no memory.
- **Pushes content down.** Text after the insertion point moves down. If a page overflows, PDFF adds a "continued" page, so later pages never move.
- **Plain typing and keywords too.** Click a page to type normal text, or start a line with a keyword such as `/explain`. Double-click a line of the PDF to edit it.
- **Undo and redo** for everything, including AI answers.
- **Save, export and print.**
  - Save as `.pdff` to keep editing later.
  - Export a normal PDF anyone can open.
  - Print one sheet per page, at its real size.

## Install

PDFF is not in the Chrome Web Store yet, so you load it yourself:

1. Download this repository (**Code → Download ZIP**) and unzip it, or `git clone` it.
2. Open `chrome://extensions` in Chrome and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension` folder.
4. Recommended: open the extension's **Details** and turn on **Allow access to file URLs**. You need this to open a PDF by typing its path, or to open `.pdff` files by dragging them into Chrome. **Browse…** works without it.

You also need a free Groq API key for the AI: create one at [console.groq.com/keys](https://console.groq.com/keys).

## Using it

1. Click the PDFF icon in Chrome's toolbar. A small PDFF window opens.

   ![The PDFF window: Groq API key, PDF file, text format and Done](docs/images/launcher.png)

2. Paste your **Groq API key** the first time. It is saved and hidden; the eye button shows it.
3. Choose the **PDF file**: type or paste its full path (for example `C:\Users\you\Downloads\lab5.pdf`, quotes allowed), or click **Browse…**. Nothing is uploaded.
4. Leave **Text format** on **Auto** to match the fonts of the PDF, or pick a font and size for the AI's text.
5. Click **Done**. The bar shows the conversion, and the PDF opens in a new tab.

Then, in the viewer:

1. Point at the spot where the code should go, for example under a question, and press **Alt+C** (or click the `</>` button).
2. Type the request, such as `FCFS for 4 processes, print the Gantt chart`, and press **Enter**.
3. The program appears there and the rest of the page moves down. Ask a follow-up the same way: `now make it round robin with quantum 4`.
4. **Save** (Ctrl+S) writes the `.pdff` file, memory included. **Download** writes `<name>-edited.pdf`.

Hover over an answer to see its buttons: **Stop** while the AI writes, **Redo** to ask again, **Copy** to copy only the code, **Edit** and **Delete**. **Forget the AI's memory** in the ⋮ menu starts this document's memory again from that moment. Undo brings the memory back.

### Keeping code in step with the teacher's

When the code shown in class differs from the handout, point at the program (a listing printed in the PDF, or a code block) and press **Alt+C**, or click **Change** next to it. A prompt opens just above it, and the program gets a dashed outline.

- **Say what changed** (for example "the loop counts to 10"). The AI rewrites the program in place. Your request stays above it as a note.
- **Or paste the teacher's whole program.** It goes in as it is, with no AI call.

A listing that runs over several pages is read as one program. Its line numbers are dropped and its indentation is kept. Changed and new lines get a yellow background with an amber bar. A red line shows where lines were taken out. Point at a marked line to see what it was. The marks compare against the handout's original, ignore spacing and comments, and stay visible in exports and prints. **Undo** brings the printed listing back.

### Keywords

Click on a page, type one of these at the start of a line and press **Enter**.

| Keyword | What it does |
|---|---|
| `/ai <request>` | Writes anything you ask for |
| `/code <task>` | Writes one complete program (C unless you name another language) |
| `/q <question>` | Writes your question in bold, then the answer |
| `/explain` | Explains the text right above, in simple words |
| `/fix` | Fixes the code right above (and says what changed) |

The AI also reads the text around the cursor, so a request like `/ai answer this` works.

### Shortcuts

| Shortcut | Action |
|---|---|
| Alt+C | Write code at the spot under the mouse |
| Enter | Send the request (or run the keyword on the current line) |
| Shift+Enter | New line without running anything |
| Esc | Close the text box |
| Ctrl+F | Find text in the PDF |
| Ctrl+ + / Ctrl+ − / Ctrl+0 | Zoom in / out / actual size |
| Ctrl+wheel | Zoom around the mouse |
| Ctrl+\ | Fit to page / fit to width |
| Ctrl+[ / Ctrl+] | Rotate counterclockwise / clockwise |
| ← / → | Previous / next page (when the page fits the width) |
| Ctrl+O | Open |
| Ctrl+S / Ctrl+Shift+S | Save / Save as |
| Ctrl+P | Print |
| Ctrl+Z / Ctrl+Y | Undo / Redo |

The ⋮ menu also has **New blank document**, **Keyboard shortcuts** and **Settings**. In Settings you can choose the model (default `llama-3.3-70b-versatile`), the colour of AI text, and its font and size.

## Privacy

- PDFF has no server. Your files never leave your computer.
- When you ask for code or run a keyword, the request and some nearby text from the document go to Groq. Code requests also send the earlier requests and programs of the same document, up to four. Nothing is sent while you just read or type.
- Your API key is kept in Chrome's local storage for the extension and is only sent to `api.groq.com`.

## The .pdff file

A `.pdff` file is a zip archive (rename it to `.zip` to look inside):

```
lab.pdff
├── mimetype        "application/x-pdff"
├── document.json   the pages: slices of the original pages, new text blocks, and each answer's request
└── original.pdf    the untouched original PDF
```

Opening a file checks it first and refuses damaged or oversized files.

## Limitations

- **Scanned PDFs** are pictures, so there is no text to select, explain, fix or edit. You can still write on them.
- **Two-column pages:** slices span the full page width, so inserting text moves both columns down.
- **Fonts:** new text uses the standard PDF fonts (Helvetica, Times, Courier). Characters outside Western European alphabets (for example Bangla, Chinese or emoji) cannot be drawn yet and show as `?`.
- **Exported PDFs:** on pages you changed, search and copy can find some original text twice, because each slice is a clipped copy of the original page. The page itself looks right.
- **Typed paths** need **Allow access to file URLs** (see Install). Paths starting with `~` or relative paths do not work; use the full path.
- **Check the AI's answers.** They can be wrong. Compile and run the code before you rely on it.

## Development

You need Node.js 22 or newer.

```bash
npm install
npm test                         # unit tests, with coverage of extension/core
npx playwright install chromium
npm run test:e2e                 # end-to-end tests in a real Chromium
```

The end-to-end tests load the extension in Chromium and replace Groq with a mock. They then run the whole journey:

- convert a PDF and compare its pages pixel by pixel with the original;
- run every keyword, then undo and redo;
- the viewer: thumbnails, page box, zoom, fit, rotate, text selection and find;
- print;
- Alt+C with follow-ups, and forgetting the memory;
- save, reopen and export;
- the PDFF window: the key, Browse, a typed path and Done.

Screenshots go to `tests/e2e/output/`.

Other scripts:

- `npm run vendor` copies pdf.js, pdf-lib and JSZip into `extension/lib`.
- `npm run icons` rebuilds the icons.
- `npm run fixtures` writes the sample PDF the tests use.

```
extension/
  manifest.json   Manifest V3
  background.js   opens the PDFF window; hands .pdff files opened in Chrome to the viewer
  launcher/       the small PDFF window: API key, PDF path, text format, Done
  app/            the viewer: toolbar, thumbnails, pages, editor, AI runner, open/save/export/print
  core/           page slicing, layout, file format, export, AI memory, Groq client (no DOM, unit tested)
  core/knowledge/ the CSE 324 course notes sent with code requests
  options/        the settings page
  lib/            third-party libraries, unchanged
tests/            unit tests (Node) and end-to-end tests (Playwright)
scripts/          helper scripts
```

## Third-party libraries

Included in `extension/lib`, each with its license file:

- [pdf.js](https://github.com/mozilla/pdf.js) (Apache-2.0) reads and draws PDFs.
- [pdf-lib](https://github.com/Hopding/pdf-lib) (MIT) writes the exported PDF.
- [JSZip](https://github.com/Stuk/jszip) (MIT or GPL-3.0, used under MIT) reads and writes `.pdff` files.
