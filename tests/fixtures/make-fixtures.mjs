// Builds the sample lab-assignment PDF used by the end-to-end tests.
// It is also a handy file for trying PDFF by hand: npm run fixtures
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ASSIGNMENT_PDF = path.join(HERE, 'assignment.pdf');

const W = 595.28;
const H = 841.89;
const LEFT = 72;
const GRAY = rgb(0.38, 0.38, 0.4);

function writer(page, fonts) {
  // y is measured from the top of the page, like the editor does.
  return (text, y, { font = fonts.body, size = 11, x = LEFT, color = rgb(0, 0, 0) } = {}) => {
    page.drawText(text, { x, y: H - y, size, font, color });
  };
}

function header(page, fonts, pageNo) {
  const text = writer(page, fonts);
  text('CSE 2202 · Operating Systems Lab', 42, { font: fonts.sans, size: 9, color: GRAY });
  text('Spring 2026', 42, { font: fonts.sans, size: 9, color: GRAY, x: W - LEFT - 52 });
  text(`Page ${pageNo} of 2`, 806, { font: fonts.sans, size: 9, color: GRAY, x: W / 2 - 22 });
}

function pageOne(doc, fonts) {
  const page = doc.addPage([W, H]);
  const text = writer(page, fonts);
  header(page, fonts, 1);
  text('Lab Assignment 3: Processes and Scheduling', 104, { font: fonts.bold, size: 16 });
  text('Answer every question below. Write complete programs where code is asked for,', 134);
  text('and keep your explanations short and clear.', 149);
  text('Question 1', 196, { font: fonts.bold, size: 12 });
  text('Write a C program that creates a child process with fork().', 214);
  text('The child prints its PID and the parent waits for it to finish.', 229);
  text('Question 2', 306, { font: fonts.bold, size: 12 });
  text('Explain the difference between a process and a thread.', 324);
  text('Question 3', 402, { font: fonts.bold, size: 12 });
  text('The following code should print the numbers 1 to 5. Fix it.', 420);
  page.drawRectangle({ x: LEFT, y: H - 498, width: 300, height: 66, color: rgb(0.95, 0.95, 0.96) });
  const code = ['#include <stdio.h>', 'int main() {', '  for (int i = 1; i < 5; i++) printf("%d\\n", i)', '}'];
  code.forEach((line, i) => text(line, 448 + i * 13, { font: fonts.mono, size: 10, x: LEFT + 8 }));
  text('Question 4', 560, { font: fonts.bold, size: 12 });
  text('Compare FCFS and Round Robin scheduling with an example.', 578);
}

function table(page, fonts, top) {
  const text = writer(page, fonts);
  const cols = [LEFT, LEFT + 120, LEFT + 240, LEFT + 360];
  const rows = [['Process', 'Arrival', 'Burst'], ['P1', '0', '5'], ['P2', '1', '3'], ['P3', '2', '8']];
  rows.forEach((row, r) => {
    row.forEach((cell, c) => text(cell, top + 16 + r * 22, { font: r === 0 ? fonts.bold : fonts.body, x: cols[c] + 8 }));
  });
  for (let r = 0; r <= rows.length; r += 1) {
    page.drawLine({ start: { x: cols[0], y: H - (top + r * 22) }, end: { x: cols[3], y: H - (top + r * 22) }, thickness: 0.8 });
  }
  for (const x of cols) {
    page.drawLine({ start: { x, y: H - top }, end: { x, y: H - (top + rows.length * 22) }, thickness: 0.8 });
  }
}

function pageTwo(doc, fonts) {
  const page = doc.addPage([W, H]);
  const text = writer(page, fonts);
  header(page, fonts, 2);
  text('Question 5', 104, { font: fonts.bold, size: 12 });
  text('Write a shell script that counts the files in a folder.', 122);
  text('Question 6', 196, { font: fonts.bold, size: 12 });
  text('Calculate the average waiting time (FCFS) for these processes:', 214);
  table(page, fonts, 232);
  text('Name:', 420);
  text('Student ID:', 446);
}

/** The sample assignment as PDF bytes. */
export async function makeAssignmentPdf() {
  const doc = await PDFDocument.create();
  doc.setTitle('OS Lab Assignment 3');
  const fonts = {
    body: await doc.embedFont(StandardFonts.TimesRoman),
    bold: await doc.embedFont(StandardFonts.TimesRomanBold),
    sans: await doc.embedFont(StandardFonts.Helvetica),
    mono: await doc.embedFont(StandardFonts.Courier),
  };
  pageOne(doc, fonts);
  pageTwo(doc, fonts);
  return doc.save();
}

export async function writeAssignmentPdf() {
  writeFileSync(ASSIGNMENT_PDF, await makeAssignmentPdf());
  return ASSIGNMENT_PDF;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeAssignmentPdf()
    .then((file) => process.stdout.write(`Wrote ${file}\n`))
    .catch((error) => {
      process.stderr.write(`${error.stack ?? error}\n`);
      process.exitCode = 1;
    });
}
