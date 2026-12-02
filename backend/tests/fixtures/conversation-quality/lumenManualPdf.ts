import sharp from "sharp";

import { buildPdf, tableGrid } from "../../support/documentFileFixtures.js";

/**
 * "Lumen-7 harbour light controller: serial setup", an invented manual as an uploaded PDF
 * (#1935). Page 1 is a line of text above a screenshot of the console's serial settings dialog,
 * whose selected options (baud rate 38400, parity Even, 2 stop bits, flow control Off) are
 * drawn only in the picture, so no text layer holds them. Page 2 is plain text. Page 3 is a
 * ruled table of cable lengths. The bytes are the same on every call.
 */

const dialogRow = (y: number, label: string, options: string[], selected: number) => {
  let x = 260;
  const cells = options.map((option, index) => {
    const on = index === selected;
    const cell = `
      <rect x="${x - 14}" y="${y - 26}" width="${option.length * 15 + 60}" height="38" rx="6" fill="${on ? "#2563eb" : "#f3f4f6"}" stroke="${on ? "#1d4ed8" : "#d1d5db"}"/>
      <circle cx="${x + 6}" cy="${y - 7}" r="9" fill="#ffffff" stroke="${on ? "#ffffff" : "#6b7280"}" stroke-width="2"/>
      ${on ? `<circle cx="${x + 6}" cy="${y - 7}" r="5" fill="#2563eb"/>` : ""}
      <text x="${x + 24}" y="${y}" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="${on ? "#ffffff" : "#111827"}">${option}</text>`;
    x += option.length * 15 + 80;
    return cell;
  }).join("");
  return `<text x="40" y="${y}" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="#374151">${label}</text>${cells}`;
};

export const buildLumenManualPdf = async (): Promise<Buffer> => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800">
    <rect width="1280" height="800" fill="#e5e7eb"/>
    <rect x="20" y="20" width="1240" height="760" rx="10" fill="#ffffff" stroke="#9ca3af" stroke-width="2"/>
    <rect x="20" y="20" width="1240" height="64" rx="10" fill="#1f2937"/>
    <text x="44" y="62" font-family="Helvetica, Arial, sans-serif" font-size="28" fill="#ffffff">Lumen-7 Console — Serial settings</text>
    <text x="40" y="150" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="#374151">Port</text>
    <rect x="246" y="118" width="260" height="44" rx="6" fill="#ffffff" stroke="#9ca3af"/>
    <text x="262" y="150" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="#111827">COM3 ▾</text>
    ${dialogRow(250, "Baud rate", ["9600", "19200", "38400", "57600"], 2)}
    ${dialogRow(350, "Parity", ["None", "Even", "Odd"], 1)}
    ${dialogRow(450, "Stop bits", ["1", "2"], 1)}
    ${dialogRow(550, "Flow control", ["Off", "RTS/CTS"], 0)}
    <rect x="900" y="680" width="150" height="52" rx="8" fill="#f3f4f6" stroke="#9ca3af"/>
    <text x="935" y="714" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="#111827">Cancel</text>
    <rect x="1070" y="680" width="160" height="52" rx="8" fill="#16a34a"/>
    <text x="1122" y="714" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="#ffffff">Save</text>
  </svg>`;
  const screenshot = await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
  const columns = [72, 232, 382];
  const cell = (y: number, values: string[]) => values.map((text, index) => ({ text, x: columns[index] + 8, y }));
  return buildPdf([
    {
      text: "Lumen-7 harbour light controller: serial setup",
      lines: [
        { text: "Serial number format:  LM 204   B", y: 690 },
        { text: "Open the Serial settings dialog in the Lumen-7 Console and set it as shown.", y: 660 },
        { text: "Then save, close the dialog and restart the controller.", y: 340 },
      ],
      images: [{ width: 1280, height: 800, data: screenshot, filter: "DCTDecode", place: [448, 0, 0, 280, 72, 370] }],
    },
    {
      text: "Mounting the controller",
      lines: [
        { text: "Mount the controller on a dry wall at least 1.5 m above the waterline.", y: 690 },
        { text: "Keep the vents clear and route the cables downward to shed water.", y: 670 },
      ],
    },
    {
      text: "Cable lengths",
      lines: [
        ...cell(650, ["Model", "Indoor cable", "Outdoor cable"]),
        ...cell(626, ["LM-5", "8 m", "14 m"]),
        ...cell(602, ["LM-7", "10 m", "22 m"]),
        ...cell(578, ["LM-9", "12 m", "30 m"]),
        { text: "Use shielded cable for every outdoor run.", y: 520 },
      ],
      rules: tableGrid({ x: 72, y: 570, width: 460, height: 96, rows: 4, columns: 3 }).map((rule) =>
        rule.x1 === rule.x2 ? { ...rule, x1: [72, 232, 382, 532][Math.round((rule.x1 - 72) / (460 / 3))], x2: [72, 232, 382, 532][Math.round((rule.x1 - 72) / (460 / 3))] } : rule),
    },
  ]);
};
