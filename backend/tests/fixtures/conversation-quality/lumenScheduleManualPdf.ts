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
 * - Page 3 is a retrofit diagram: coloured lines join each vessel class box, two of them through
 *   an adapter harness, to the firmware update or lamp driver it needs, and a table in the same
 *   picture repeats the class labels. Only the lines say which update a class takes, so a
 *   reading that lists the labels one per line loses every answer.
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

/** Each vessel class box on the left, the route of its line and the box the line ends at. */
const DIAGRAM_LINES: Array<{ label: string; colour: string; y: number; route: string; to: string }> = [
  { label: "C3 Dredger up to 2016", colour: "#d97706", y: 200, route: "400,200 860,200", to: "Firmware update LX-5.3" },
  { label: "C3 Dredger 2017-2021", colour: "#dc2626", y: 270, route: "400,270 860,270", to: "Firmware update LX-6.0" },
  { label: "D4 Patrol launch", colour: "#0284c7", y: 350, route: "400,350 900,350 900,302", to: "Firmware update LX-6.0" },
  { label: "C3 Buoy tender", colour: "#16a34a", y: 440, route: "400,440 860,440", to: "New lamp driver LD-12" },
];

const ACTION_BOXES = [
  { label: "Firmware update LX-5.3", top: 170 },
  { label: "Firmware update LX-6.0", top: 240 },
  { label: "New lamp driver LD-12", top: 410 },
];

const CONSOLE_PORTS = [
  { label: "C3 Dredger up to 2016", port: "RS-485" },
  { label: "C3 Dredger 2017-2021", port: "CAN bus" },
  { label: "D4 Patrol launch", port: "CAN bus" },
  { label: "C3 Buoy tender", port: "RS-485" },
];

const retrofitDiagram = (): string => {
  const markers = DIAGRAM_LINES.map((line, index) =>
    `<marker id="end${index}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${line.colour}"/></marker>`).join("");
  const cases = DIAGRAM_LINES.map((line) =>
    `<rect x="60" y="${line.y - 22}" width="340" height="44" fill="#ffffff" stroke="${line.colour}" stroke-width="3"/>
     <text x="76" y="${line.y + 7}" ${FONT} font-size="19" fill="#111827">${line.label}</text>`).join("");
  const actions = ACTION_BOXES.map((box) =>
    `<rect x="860" y="${box.top}" width="300" height="60" fill="#ffffff" stroke="#374151" stroke-width="2"/>
     <text x="876" y="${box.top + 37}" ${FONT} font-size="19" font-weight="bold" fill="#111827">${box.label}</text>`).join("");
  const lines = DIAGRAM_LINES.map((line, index) =>
    `<polyline points="${line.route}" fill="none" stroke="${line.colour}" stroke-width="4" marker-end="url(#end${index})"/>
     <circle cx="400" cy="${line.y}" r="6" fill="${line.colour}"/>`).join("");
  const ports = CONSOLE_PORTS.map((row, index) => {
    const y = 600 + index * 34;
    return `<rect x="60" y="${y - 23}" width="620" height="32" fill="${index % 2 === 0 ? "#e5e7eb" : "#f9fafb"}"/>
      <text x="72" y="${y}" ${FONT} font-size="16" fill="#111827">${row.label}</text>
      <text x="420" y="${y}" ${FONT} font-size="16" fill="#111827">${row.port}</text>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="760">
    <defs>${markers}</defs>
    <rect width="1200" height="760" fill="#f3f4f6"/>
    <rect width="1200" height="70" fill="#0f172a"/>
    <text x="300" y="46" ${FONT} font-size="30" fill="#ffffff">LUMEN-7 FIRMWARE AND DRIVER RETROFIT</text>
    <text x="60" y="130" ${FONT} font-size="18" font-weight="bold" fill="#b91c1c">Controllers with firmware 4.2 and above</text>
    <rect x="500" y="160" width="200" height="140" fill="#ffffff" stroke="#6b7280" stroke-dasharray="6,4" stroke-width="2"/>
    <text x="530" y="232" ${FONT} font-size="16" fill="#111827">Adapter harness</text>
    <text x="530" y="254" ${FONT} font-size="16" fill="#111827">7710-310</text>
    ${lines}
    ${cases}
    ${actions}
    <rect x="60" y="530" width="620" height="34" fill="#374151"/>
    <text x="72" y="553" ${FONT} font-size="16" fill="#ffffff">CONFIRM CONSOLE PORT</text>
    <text x="420" y="553" ${FONT} font-size="16" fill="#ffffff">Console port</text>
    ${ports}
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
  const diagram = await jpeg(retrofitDiagram());
  // Every picture sits about 470 points wide, so its small print is as fine as a manual's.
  const boardHeight = Math.round((470 * board.height) / board.width);
  const diagramHeight = Math.round((470 * diagram.height) / diagram.width);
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
    {
      text: "Firmware and driver retrofit",
      lines: [{ text: "Find the vessel class on the diagram below and follow its line to the update it needs.", y: 690 }],
      images: [{ width: diagram.width, height: diagram.height, data: diagram.data, filter: "DCTDecode", place: [470, 0, 0, diagramHeight, 72, 660 - diagramHeight] }],
    },
  ]);
};
