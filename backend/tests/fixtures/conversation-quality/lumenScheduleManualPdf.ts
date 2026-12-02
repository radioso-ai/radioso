import sharp from "sharp";

import { buildPdf } from "../../support/documentFileFixtures.js";

/**
 * "Lumen-7 harbour light controller: lamp schedule and beacon profiles", an invented manual as an
 * uploaded PDF. Each page holds a picture whose answer no text layer names:
 *
 * - Page 1 is a settings screen whose green boxes mark the options to set, while its Setting column
 *   still shows the current values: schedule mode shows Manual, and Astronomical is marked.
 * - Page 2 is a workshop poster in small print with a sparse table mapping vessel classes to beacon
 *   profiles: one filled cell per row, in a different column from its neighbours, so a reading
 *   that slides a value one row down gives a row its neighbour's profile.
 *
 * The bytes are the same on every call.
 */

const FONT = `font-family="Helvetica, Arial, sans-serif"`;

const settingsScreen = (): string => {
  const rows: Array<{ label: string; shown: string; options: string[]; marked: number | null }> = [
    { label: "Schedule mode", shown: "Manual", options: ["Manual", "Timer", "Astronomical"], marked: 2 },
    { label: "Dusk offset", shown: "0 min", options: ["0 min", "15 min", "30 min"], marked: 1 },
    { label: "Night dimming", shown: "Off", options: ["Off", "On"], marked: null },
    { label: "Lamp test at start", shown: "Enable", options: ["Enable", "Disable"], marked: null },
  ];
  const body = rows.map((row, index) => {
    const y = 210 + index * 90;
    const options = row.options.map((option, optionIndex) => {
      const x = 640 + optionIndex * 200;
      const current = option === row.shown;
      const marked = optionIndex === row.marked;
      return `${marked ? `<rect x="${x - 12}" y="${y - 34}" width="186" height="48" fill="none" stroke="#22c55e" stroke-width="5"/>` : ""}
        <text x="${x}" y="${y}" ${FONT} font-size="24" fill="${current ? "#d1d5db" : "#111827"}">${option}</text>`;
    }).join("");
    const labelBox = row.marked === null ? "" : `<rect x="28" y="${y - 34}" width="300" height="48" fill="none" stroke="#22c55e" stroke-width="5"/>`;
    return `${labelBox}
      <text x="44" y="${y}" ${FONT} font-size="24" fill="#111827">${row.label}</text>
      <text x="400" y="${y}" ${FONT} font-size="24" fill="#111827">${row.shown}</text>
      ${options}
      <line x1="20" y1="${y + 30}" x2="1260" y2="${y + 30}" stroke="#e5e7eb" stroke-width="2"/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="580">
    <rect width="1280" height="580" fill="#ffffff"/>
    <rect width="1280" height="70" fill="#1f2937"/>
    <text x="40" y="46" ${FONT} font-size="28" fill="#ffffff">Lumen-7 Console — Lamp schedule</text>
    <text x="44" y="130" ${FONT} font-size="24" font-weight="bold" fill="#374151">Parameter</text>
    <text x="400" y="130" ${FONT} font-size="24" font-weight="bold" fill="#374151">Setting</text>
    <text x="640" y="130" ${FONT} font-size="24" font-weight="bold" fill="#374151">Options</text>
    ${body}
  </svg>`;
};

const PROFILE_COLUMNS = ["= Harbour profile", "= Coastal profile", "= Offshore profile"];

/** One filled cell per row: the column and its pattern. */
const POSTER_ROWS: Array<{ label: string; note?: string; column: number; pattern: string }> = [
  { label: "A1 Workboat up to 2015", note: "for night runs", column: 0, pattern: "Slow pulse" },
  { label: "A1 Workboat 2015-2019", note: "for night runs", column: 0, pattern: "Quick pulse" },
  { label: "A1 All others", column: 1, pattern: "Slow pulse" },
  { label: "B2 Ferry", column: 0, pattern: "Quick pulse" },
  { label: "B2 Pilot boat", column: 1, pattern: "Long flash" },
  { label: "B2 Survey vessel", column: 2, pattern: "Double flash" },
  { label: "B2 Tug, from 2020", column: 1, pattern: "Slow pulse" },
  { label: "B2 Tug 2016-2019", column: 2, pattern: "Quick pulse" },
  { label: "B2 Fishing, trawler", column: 2, pattern: "Long flash" },
  { label: "B2 Fishing, other", column: 0, pattern: "Double flash" },
];

const poster = (): string => {
  const left = 60;
  const columnX = [left + 300, left + 560, left + 820];
  const header = PROFILE_COLUMNS.map((title, index) =>
    `<rect x="${columnX[index] - 8}" y="300" width="250" height="34" fill="#374151"/>
     <text x="${columnX[index]}" y="323" ${FONT} font-size="15" fill="#ffffff">${title}</text>`).join("");
  let y = 360;
  const rows = POSTER_ROWS.map((row, index) => {
    const height = row.note ? 40 : 26;
    const top = y - 18;
    const cell = `<text x="${columnX[row.column]}" y="${y}" ${FONT} font-size="13" fill="#111827"><tspan font-weight="bold">Beacon</tspan> = ${row.pattern}</text>`;
    const out = `<rect x="${left}" y="${top}" width="1080" height="${height}" fill="${index % 2 === 0 ? "#e5e7eb" : "#f9fafb"}"/>
      <text x="${left + 8}" y="${y}" ${FONT} font-size="13" fill="#111827">${row.label}</text>
      ${row.note ? `<text x="${left + 8}" y="${y + 16}" ${FONT} font-size="12" fill="#4b5563">${row.note}</text>` : ""}
      ${cell}`;
    y += height + 4;
    return out;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="${y + 60}">
    <rect width="1200" height="${y + 60}" fill="#f3f4f6"/>
    <rect width="1200" height="70" fill="#0f172a"/>
    <text x="360" y="46" ${FONT} font-size="30" fill="#ffffff">RETROFIT TO LUMEN-7 BEACONS</text>
    <text x="60" y="120" ${FONT} font-size="20" font-weight="bold" fill="#b91c1c">Applicable to controllers with firmware 4.2 and above</text>
    <rect x="60" y="150" width="420" height="90" fill="#fef3c7" stroke="#d97706"/>
    <text x="76" y="185" ${FONT} font-size="16" fill="#111827">Mast kit 7710-204</text>
    <text x="76" y="215" ${FONT} font-size="16" fill="#111827">Beacon module /40</text>
    <rect x="${left}" y="260" width="1080" height="34" fill="#6b7280"/>
    <text x="${left + 8}" y="283" ${FONT} font-size="15" fill="#ffffff">BEACON PROFILE SELECTION</text>
    <rect x="${left}" y="300" width="290" height="34" fill="#374151"/>
    <text x="${left + 8}" y="323" ${FONT} font-size="15" fill="#ffffff">CONFIRM VESSEL CLASS</text>
    ${header}
    ${rows}
  </svg>`;
};

const jpeg = async (svg: string): Promise<{ data: Buffer; width: number; height: number }> => {
  const image = sharp(Buffer.from(svg));
  const { width = 0, height = 0 } = await image.metadata();
  return { data: await image.jpeg({ quality: 90 }).toBuffer(), width, height };
};

export const buildLumenScheduleManualPdf = async (): Promise<Buffer> => {
  const screen = await jpeg(settingsScreen());
  const board = await jpeg(poster());
  // Both pictures sit about 470 points wide, so their small print is as fine as a manual's.
  const boardHeight = Math.round((470 * board.height) / board.width);
  return buildPdf([
    {
      text: "Lumen-7 harbour light controller: lamp schedule",
      lines: [
        { text: "Open the Lamp schedule screen in the Lumen-7 Console.", y: 690 },
        { text: "Set the parameters highlighted in green as below, then save and restart the controller.", y: 670 },
      ],
      images: [{ width: screen.width, height: screen.height, data: screen.data, filter: "DCTDecode", place: [470, 0, 0, Math.round((470 * screen.height) / screen.width), 72, 400] }],
    },
    {
      text: "Beacon profiles",
      lines: [{ text: "Since firmware 4.2, refer to the workshop poster below to choose a beacon profile.", y: 690 }],
      images: [{ width: board.width, height: board.height, data: board.data, filter: "DCTDecode", place: [470, 0, 0, boardHeight, 72, 660 - boardHeight] }],
    },
  ]);
};
