// Names for HIP-4 outcome tokens, built from Hyperliquid's outcomeMeta.
//
// Symbol: the side in lowercase first, the way an iToken starts with "i", then the asset, the strike
// and the settlement day, e.g. yBTC44.8K-23DEC and nBTC44.8K-23DEC. Short enough for a wallet's list
// and a card, and two sides of one market sort next to each other once the y/n is dropped.
//   - Strikes under 10,000 stay as numbers (NVDA200, SPX6050); 10,000 and up use K, a million and up M.
//   - A range (a scalar market) is low-high, its sides up and dn: upBTC42-43K-23DEC, dnBTC42-43K-23DEC.
//   - A game is the side's team against the other: INDvCIN-26DEC is "IND wins". A draw is DRAW-NEWvMCI.
//   - The hour (UTC) is added only when the same asset, strike and day already has a listed token:
//     yBTC44.8K-23DEC06.
// Name: the plain question with the side after it, the way Resolve writes its markets:
//   "BTC above 44,800 at 17:30 UTC on 23 Dec: Yes".
// No browser imports: scripts/deploy-hip4.mjs uses it too.

export interface OutcomeSpec {
  outcome: number;
  name: string; // template, e.g. "template:binaryPrice6"
  description: string; // "perp:BTC|threshold:44800|time:20261223-1730|..."
  sideSpecs: { name: string }[];
}

/** Markets on Hyperliquid's xyz dex that track something other than one company's stock. */
const NOT_STOCKS = new Set(["XYZ100", "SP500", "GOLD", "SILVER", "CL", "BRENTOIL", "NATGAS", "COPPER", "PLATINUM", "PALLADIUM", "URANIUM", "EUR", "JPY", "GBP", "DXY"]);

export type OutcomeKind = "stock" | "index" | "commodity" | "crypto" | "sports" | "other";

/** What an outcome is about. Calathus lists only `stock`: a price market on one stock (xyz:NVDA). */
export function outcomeKind(spec: OutcomeSpec): OutcomeKind {
  const f = fields(spec.description);
  const perp = f.perp ?? f.underlying ?? "";
  const m = /^xyz:(.+)$/i.exec(perp);
  if (m) {
    const t = m[1].toUpperCase();
    if (t === "XYZ100" || t === "SP500") return "index";
    return NOT_STOCKS.has(t) ? "commodity" : "stock";
  }
  if (perp) return "crypto";
  if (f.participantA || f.participant || /sports/i.test(spec.name)) return "sports";
  return "other";
}

export interface OutcomeNames {
  symbol: string;
  name: string;
  question: string;
  side: string; // "Yes", "No", a team's short name, "Draw"
  settleTime: number | null; // unix seconds, when the description says
  asset: string | null; // BTC, NVDA, ... for a logo
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const MONTHS_TITLE = MONTHS.map((m) => m[0] + m.slice(1).toLowerCase());

export function fields(description: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of description.split("|")) {
    const i = part.indexOf(":");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/** "20261223-1730" -> unix seconds (UTC). */
export function parseTime(t?: string): number | null {
  const m = t && /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(t);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 1000;
}

/** 44800 -> "44.8K", 100000 -> "100K", 6050 -> "6050", 0.0414 -> "0.0414". */
export function compactStrike(x: number): string {
  const trim = (s: string) => s.replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
  if (x >= 1e6) return trim((x / 1e6).toFixed(2)) + "M";
  if (x >= 1e4) return trim((x / 1e3).toFixed(1)) + "K";
  if (x >= 1) return trim(x.toFixed(2));
  return String(Number(x.toPrecision(3)));
}

const grouped = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: 6 });
const dayTag = (t: number) => {
  const d = new Date(t * 1000);
  return `${d.getUTCDate()}${MONTHS[d.getUTCMonth()]}`;
};
const dayWords = (t: number) => {
  const d = new Date(t * 1000);
  return `${d.getUTCDate()} ${MONTHS_TITLE[d.getUTCMonth()]}`;
};
const clock = (t: number) => {
  const d = new Date(t * 1000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
};
const ticker = (s: string) => s.toUpperCase().replace(/^XYZ:/, "").replace(/[^A-Z0-9]/g, "").slice(0, 8);

function sideLabel(spec: OutcomeSpec, side: number, f: Record<string, string>): string {
  const raw = spec.sideSpecs[side]?.name ?? (side === 0 ? "Yes" : "No");
  const t = raw.replace(/^template:/, "");
  const m = /^\{(\w+)\}$/.exec(t);
  return m ? (f[m[1]] ?? t) : t;
}

/**
 * Names for one side of one outcome. `taken` holds symbols already listed, so a second market on the
 * same asset, strike and day gets its hour added.
 */
export function outcomeNames(spec: OutcomeSpec, side: number, taken: string[] = []): OutcomeNames {
  const f = fields(spec.description);
  const kind = spec.name.replace(/^template:/, "");
  const sideName = sideLabel(spec, side, f);
  // y/n for Yes and No; up/dn for a range market's Long and Short, which pay $0 to $1 by where the
  // price lands in the range
  const yn = ({ yes: "y", no: "n", long: "up", short: "dn" } as Record<string, string>)[sideName.toLowerCase()] ?? "";
  const time = parseTime(f.time ?? f.expiry ?? f.scheduledStart ?? f.resolutionDeadline);
  const asset = f.perp ? ticker(f.perp) : f.shortName ? ticker(f.shortName.split("-")[0]) : f.underlying ? ticker(f.underlying) : null;
  let core: string;
  let question: string;

  const strike = f.threshold ?? f.target ?? f.targetPrice;
  if (strike && asset) {
    const k = Number(strike);
    core = `${asset}${compactStrike(k)}`;
    question = `${asset} above ${grouped(k)}${time ? ` at ${clock(time)} UTC on ${dayWords(time)}` : ""}?`;
  } else if (f.low && f.high && asset) {
    const lo = Number(f.low);
    const hi = Number(f.high);
    const hiS = compactStrike(hi);
    const unit = hiS.replace(/^[\d.]+/, "");
    const loS = compactStrike(lo).replace(new RegExp(`${unit}$`), "");
    core = `${asset}${loS}-${hiS}`;
    question = `${asset} between ${grouped(lo)} and ${grouped(hi)}${time ? ` at ${clock(time)} UTC on ${dayWords(time)}` : ""}?`;
  } else if (f.participantA && f.participantB) {
    const a = ticker(f.shortNameA ?? f.participantA);
    const b = ticker(f.shortNameB ?? f.participantB);
    const me = ticker(sideName);
    const draw = /draw/i.test(sideName) || /Draw/.test(kind);
    core = draw ? `DRAW-${a}v${b}` : me === b ? `${b}v${a}` : `${a}v${b}`;
    question = `${f.participantA} v ${f.participantB}: who wins?`;
  } else {
    core = `HL${spec.outcome}`;
    question = spec.name.replace(/^template:/, "");
  }

  const date = time ? `-${dayTag(time)}` : "";
  let symbol = `${yn}${core}${date}`;
  if (time && taken.includes(symbol)) symbol += String(new Date(time * 1000).getUTCHours()).padStart(2, "0");
  const game = !!(f.participantA && f.participantB);
  const name = game
    ? `${f.participantA} v ${f.participantB}: ${/draw/i.test(sideName) ? "Draw" : `${sideName} wins`}`
    : `${question.replace(/\?$/, "")}: ${sideName}`;
  return { symbol, name, question, side: sideName, settleTime: time, asset };
}
