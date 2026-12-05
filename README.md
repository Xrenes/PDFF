# PDFF: write into any PDF with AI

PDFF is a Chrome extension that turns a PDF into an editable **.pdff** file that looks the same as the original. Click any spot on a page and type a keyword such as `/code` or `/explain`. The AI writes its answer right there, live. Everything below the answer moves down, and when a page fills up the text continues on a new page.

![The PDFF editor: an assignment with AI answers written under the questions](docs/images/editor.png)

## What it does

- **Keeps the look of the original.** Each page is cut into horizontal slices, and every slice is the original page itself, so fonts, tables and pictures stay exactly as they were.
- **AI answers in place.** The answer streams into the page where you clicked, in a font and size that match the text around it.
- **Pushes content down.** Text after the insertion point moves down. If a page overflows, PDFF adds a "continued" page, so later pages never move.
- **Plain typing too.** Typing without a keyword is normal text. Double-click a line of the PDF to edit it.
- **Undo and redo** for everything, including AI answers.
- **Save and export.** Save as `.pdff` to keep editing later, or export a normal PDF anyone can open.

## Keywords

Click on a page, type one of these at the start of a line and press **Enter**.

| Keyword | What it does |
|---|---|
| `/ai <request>` | Writes anything you ask for |
| `/code <task>` | Writes one complete program (C unless you name another language) |
| `/q <question>` | Writes your question in bold, then the answer |
| `/explain` | Explains the text right above, in simple words |
| `/fix` | Fixes the code right above (and says what changed) |

The AI also reads the text around the cursor, so a request like `/ai answer this` works.

Hover over a block to see its buttons: **Stop** while the AI writes, **Redo** to ask again, **Edit**, **Delete**. On a line of the original PDF you get **Edit text** and **Remove**.

## Install

PDFF is not in the Chrome Web Store yet, so you load it yourself:

1. Download this repository (**Code → Download ZIP**) and unzip it, or `git clone` it.
2. Open `chrome://extensions` in Chrome and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension` folder.
4. Optional: open the extension's **Details** and turn on **Allow access to file URLs**. This lets you open `.pdff` files by dragging them into Chrome.

### Add your Groq API key

PDFF uses [Groq](https://groq.com) for the AI.

1. Create an API key at [console.groq.com/keys](https://console.groq.com/keys).
2. Click the PDFF icon to open the editor, then the ⚙ button (or right-click the icon → **Options**).
3. Paste the key, click **Test key**, then **Save**.

In Settings you can also choose the model (default `llama-3.3-70b-versatile`), the colour of AI text, and its font and size ("auto" matches the nearby text).

## Using it

1. Click the PDFF icon in the toolbar. The editor opens in a new tab.

   ![The PDFF start screen](docs/images/welcome.png)

2. Click **Open** (or drop a file on the window) and pick a PDF. PDFF converts it in a few seconds.
3. Click between two lines where you want to write, type a keyword line, and press **Enter**.
4. **Save** (Ctrl+S) writes the `.pdff` file. **Export PDF** writes `<name>-edited.pdf`.

| Shortcut | Action |
|---|---|
| Enter | Run the keyword on the current line |
| Shift+Enter | New line without running anything |
| Esc | Close the text box |
| Ctrl+O | Open |
| Ctrl+S / Ctrl+Shift+S | Save / Save as |
| Ctrl+Z / Ctrl+Y | Undo / Redo |
| Ctrl+ + / Ctrl+ − / Ctrl+0 | Zoom in / out / 100% |

## Privacy

- PDFF has no server. Your files never leave your computer.
- When you run a keyword, your request and some nearby text from the document are sent to Groq. Nothing is sent while you just read or type.
- Your API key is kept in Chrome's local storage for the extension and is only sent to `api.groq.com`.

## The .pdff file

A `.pdff` file is a zip archive (rename it to `.zip` to look inside):

```
lab.pdff
├── mimetype        "application/x-pdff"
├── document.json   the pages: slices of the original pages, and new text blocks
└── original.pdf    the untouched original PDF
```

Opening a file checks it first and refuses damaged or oversized files.

## Limitations

- **Scanned PDFs** are pictures, so there is no text to explain, fix or edit. You can still write on them.
- **Two-column pages:** slices span the full page width, so inserting text moves both columns down.
- **Fonts:** new text uses the standard PDF fonts (Helvetica, Times, Courier). Characters outside Western European alphabets (for example Bangla, Chinese or emoji) cannot be drawn yet and show as `?`.
- **Exported PDFs:** on pages you changed, search and copy can find some original text twice, because each slice is a clipped copy of the original page. The page itself looks right.
- **Check the AI's answers.** They can be wrong.

## Development

You need Node.js 22 or newer.

```bash
npm install
npm test                         # unit tests, with coverage of extension/core
npx playwright install chromium
npm run test:e2e                 # end-to-end tests in a real Chromium
```

The end-to-end tests load the extension in Chromium, replace Groq with a mock, and run the whole journey: convert a PDF, run every keyword, undo and redo, save, reopen and export. They also compare the pages pixel by pixel with the original PDF. Screenshots go to `tests/e2e/output/`.

Other scripts: `npm run vendor` copies pdf.js, pdf-lib and JSZip into `extension/lib`; `npm run icons` rebuilds the icons; `npm run fixtures` writes the sample PDF the tests use.

```
extension/
  manifest.json   Manifest V3
  background.js   opens the editor; hands .pdff files opened in Chrome to it
  app/            the editor page: UI, AI runner, open/save/export, pdf.js conversion
  core/           page slicing, layout, file format, export, Groq client (no DOM, unit tested)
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
