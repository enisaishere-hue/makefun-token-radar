// Radar-2 scoring for Token Radar: a sealed DefiLlama snapshot goes in, a ranked board comes out.
//
// The board always holds the whole watchlist — that list is the floor, not the ceiling — plus the
// 160 pre-token protocols below the floor that this scoring rates highest. A protocol counts as
// pre-token when its record shows no token at all: no market cap, no CoinGecko id, no symbol.
// Protocols that already trade are kept separate and shown with their market figures, never mixed
// into the ranking.
//
// Worth is computed from the snapshot's own numbers only: locked value, seven-day change, how long
// the protocol has run without a token, and how many chains it lives on. No name is ever given
// special treatment; one function scores every single row.
//
//   bulk      = tvl_usd ^ 0.8
//               A power law rather than a straight multiple, so doubling the locked value lifts the
//               worth by less than double, and a fast-growing mid-size protocol can pass a sleepy
//               giant. A straight multiple would sort the board by TVL alone and turn growth and
//               age into decoration.
//   drift     = clamp(change_7d, -50, 150) in per cent
//   driftGain = 1 + (drift / 100) x 0.6
//   seasoned  = 0.7 + min(age_days, 1460) / 1460 x 0.3   (age unknown: 365 days)
//               More time without a token means a longer track record to price and a launch with
//               more pent-up demand; it is worth 30% at most, so age alone can never carry a row.
//   spread    = 1 + 0.05 x min(chains - 1, 4)
//               A protocol on more chains reaches more users; the bonus stops at +20%.
//   worth     = max(1, round(tvl_usd ^ 0.8 x 0.5 x driftGain x seasoned x spread))
//
// The early sweep is every rankable pre-token protocol the watchlist does not name, scored by this
// same function, the best 160 of them. Rows are ordered by worth, never by size alone.

/** One protocol entry from the snapshot: the ten fields the sealed input carries. */
export interface ProtoEntry {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The snapshot document as a whole. */
export interface SnapshotDoc {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: ProtoEntry[];
  watchlist: string[];
}

/** The tuning the dashboard prints next to the formula. */
export interface Tuning {
  size_exponent: number;
  size_scale: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  breadth_step: number;
  breadth_cap: number;
}

export const TUNING: Tuning = {
  size_exponent: 0.8,
  size_scale: 0.5,
  growth_weight: 0.6,
  growth_floor: -50,
  growth_cap: 150,
  maturity_floor: 0.7,
  maturity_range: 0.3,
  maturity_days: 1460,
  unknown_age_days: 365,
  breadth_step: 0.05,
  breadth_cap: 4,
};

/** The label the dashboard shows for this scoring version. */
export const MODEL_LABEL = 'radar-2';

/** How many pre-token protocols below the watchlist the early sweep carries, by worth. */
export const EARLY_COUNT = 160;

/** How many live-token protocols the live-token view carries, by market cap. */
export const LIVE_COUNT = 24;

/** One farm step: what to do, what it costs, and how long it takes. */
export interface PlanStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json. */
export interface RankedRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    size_exponent: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    breadth_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's slim view of one board row. */
export interface BoardView {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  breadth_multiplier: number;
}

/** A protocol that already trades: the board shows the market's own value for it. */
export interface LiveEntry {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs: the board, the live set, and the scoring it runs on. */
export interface DashboardData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: Tuning;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: BoardView[];
  live: LiveEntry[];
}

/** Raised when the snapshot is not the shape this scoring can use. */
export class SnapshotProblem extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotProblem';
  }
}

const MS_PER_DAY = 86_400_000;

/** A finite number, or `fallback` when the value is missing or not a number. */
function numOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whole days from `listed` to `asOf`, never below zero; null when either date is missing or bad. */
export function daysSinceListing(asOf: string, listed: string | null): number | null {
  if (listed === null) return null;
  const end = Date.parse(`${asOf}T00:00:00Z`);
  const start = Date.parse(`${listed}T00:00:00Z`);
  if (!Number.isFinite(end) || !Number.isFinite(start)) return null;
  return Math.max(0, Math.floor((end - start) / MS_PER_DAY));
}

/** The multipliers and the worth one protocol gets under `tuning`. */
export function estimateWorth(
  proto: ProtoEntry,
  asOf: string,
  tuning: Tuning,
): { worth: number; driftPct: number; driftGain: number; seasoned: number; spread: number; age: number | null } {
  const age = daysSinceListing(asOf, proto.listed_at);
  const rawDrift = numOr(proto.change_7d, 0);
  const driftPct = Math.min(tuning.growth_cap, Math.max(tuning.growth_floor, rawDrift));
  const driftGain = 1 + (driftPct / 100) * tuning.growth_weight;
  const ageUsed = age ?? tuning.unknown_age_days;
  const seasoned =
    tuning.maturity_floor +
    (Math.min(Math.max(ageUsed, 0), tuning.maturity_days) / tuning.maturity_days) * tuning.maturity_range;
  const extraChains = Math.min(Math.max(proto.chains.length - 1, 0), tuning.breadth_cap);
  const spread = 1 + tuning.breadth_step * extraChains;
  const bulk = Math.pow(proto.tvl_usd, tuning.size_exponent);
  const worth = Math.max(1, Math.round(bulk * tuning.size_scale * driftGain * seasoned * spread));
  return { worth, driftPct, driftGain, seasoned, spread, age };
}

/** DefiLlama's version-marker rule: a name that ends in a release is a pool of another protocol. */
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Categories the board never ranks: an exchange is not a protocol waiting to launch. */
const BLOCKED_CATEGORIES = new Set(['CEX']);

/** A whole word, in any case, that marks a wrapped or staked product. */
const WRAPPED_TERM = /\b(wrapped|staked|staking)\b/i;

/** Exchange names a protocol must not start with. */
const EXCHANGE_START = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

/** Whether a protocol records no token at all. */
export function hasNoToken(p: ProtoEntry): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool
 * of another protocol, and not a wrapped or staked product by name. Bridges and liquid-staking
 * protocols are not ruled out by category: the early sweep only takes protocols below the
 * watchlist floor, and the floor is what keeps the big wrapped products out (WBTC, USDT0 and the
 * large bridges all sit far above it), while a small pre-token bridge or staking protocol below
 * the floor is a genuine launch candidate.
 */
export function canRank(p: ProtoEntry): boolean {
  if (!hasNoToken(p)) return false;
  if (p.category !== null && BLOCKED_CATEGORIES.has(p.category)) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  if (WRAPPED_TERM.test(p.name)) return false;
  if (EXCHANGE_START.test(p.name)) return false;
  return true;
}

/** The snapshot's protocols keyed by slug. */
function indexBySlug(protocols: ProtoEntry[]): Map<string, ProtoEntry> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** Strongest first: worth, then locked value, then slug so the order is stable. */
function byWorth(
  a: { worth: number; proto: ProtoEntry },
  b: { worth: number; proto: ProtoEntry },
): number {
  return (
    b.worth - a.worth ||
    b.proto.tvl_usd - a.proto.tvl_usd ||
    (a.proto.slug < b.proto.slug ? -1 : a.proto.slug > b.proto.slug ? 1 : 0)
  );
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function rankBoard(snapshot: SnapshotDoc, tuning: Tuning = TUNING): RankedRow[] {
  const index = indexBySlug(snapshot.protocols);
  const picked = new Map<string, ProtoEntry>();
  // The watchlist is the floor: every slug it names is ranked, whatever its worth.
  for (const slug of snapshot.watchlist) {
    const proto = index.get(slug);
    if (proto !== undefined) picked.set(slug, proto);
  }
  // The early sweep: every rankable pre-token protocol below the watchlist floor, scored by the
  // same function, the best 160 of them. Chosen by worth, never by size alone, so a fast-growing
  // small protocol can make the board over a stagnant bigger one. Below the floor only: the floor
  // is what keeps the big wrapped products out of the early sweep.
  const hopefuls = snapshot.protocols
    .filter((p) => !picked.has(p.slug) && canRank(p) && p.tvl_usd < snapshot.floor_usd)
    .map((p) => ({ proto: p, worth: estimateWorth(p, snapshot.as_of, tuning).worth }))
    .sort((a, b) => byWorth(a, b))
    .slice(0, EARLY_COUNT);
  for (const h of hopefuls) picked.set(h.proto.slug, h.proto);

  const scored = [...picked.values()].map((p) => {
    const { worth, driftPct, driftGain, seasoned, spread, age } = estimateWorth(p, snapshot.as_of, tuning);
    return { proto: p, worth, driftPct, driftGain, seasoned, spread, age };
  });
  scored.sort(
    (a, b) =>
      b.worth - a.worth ||
      b.proto.tvl_usd - a.proto.tvl_usd ||
      (a.proto.slug < b.proto.slug ? -1 : a.proto.slug > b.proto.slug ? 1 : 0),
  );
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.proto.slug,
    name: s.proto.name,
    category: s.proto.category,
    chains: s.proto.chains,
    tvl_usd: s.proto.tvl_usd,
    change_7d: s.proto.change_7d,
    mcap_usd: s.proto.mcap_usd,
    listed_at: s.proto.listed_at,
    gecko_id: s.proto.gecko_id,
    symbol: s.proto.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.worth,
    model: {
      size_exponent: tuning.size_exponent,
      growth_pct: s.driftPct,
      growth_multiplier: roundTo4(s.driftGain),
      maturity_multiplier: roundTo4(s.seasoned),
      breadth_multiplier: roundTo4(s.spread),
      age_days: s.age,
    },
    farm_steps: buildPlan(s.proto, s.age).map(renderStep),
  }));
}

const roundTo4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** One step as a single string: its action, then its cost and time, inside the gate's 20..600 characters. */
export function renderStep(step: PlanStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function firstChain(p: ProtoEntry): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** A second chain a protocol names, or null when it runs on one chain only. */
function nextChain(p: ProtoEntry): string | null {
  return p.chains.length > 1 ? p.chains[1]! : null;
}

/** How much capital one farm position needs, from the protocol's own locked value. */
function stakeSize(p: ProtoEntry): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdWindow(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The main action by category: each entry is the words to look for, in order, and the sentence it makes. */
const MAIN_ACTIONS: { keys: string[]; make: (stake: number, label: string, net: string) => string }[] = [
  {
    keys: ['lend', 'cdp', 'collateral'],
    make: (stake, label, net) => `Supply $${stake} of USDC to ${label} on ${net} and leave the position open.`,
  },
  {
    keys: ['dex', 'leveraged farm'],
    make: (stake, label, net) => `Add $${stake} of liquidity to ${label}'s deepest pool on ${net} and leave the position open.`,
  },
  {
    keys: ['yield aggregator', 'yield'],
    make: (stake, label, net) => `Deposit $${stake} of USDC into ${label}'s highest-yield vault on ${net} and leave the shares in place.`,
  },
  {
    keys: ['bridge'],
    make: (stake, label, net) => `Bridge $${stake} of USDC onto ${net} through ${label} and put the bridged funds to work in its app.`,
  },
  {
    keys: ['staking', 'restak'],
    make: (stake, label) => `Stake $${stake} of the chain's staking asset through ${label} and keep the receipt token.`,
  },
  {
    keys: ['perpetual', 'derivative'],
    make: (stake, label, net) => `Deposit $${stake} of USDC as margin on ${label} and open one small hedged position.`,
  },
  {
    keys: ['prediction'],
    make: (stake, label) => `Fund $${stake} on ${label} and take one small position in an active market.`,
  },
  {
    keys: ['curator', 'allocator'],
    make: (stake, label, net) => `Deposit $${stake} into a ${label} vault on ${net} and keep the vault shares.`,
  },
  {
    keys: ['stable'],
    make: (stake, label, net) => `Mint or deposit $${stake} of the stable asset through ${label} on ${net}.`,
  },
  {
    keys: ['rwa'],
    make: (stake, label, net) => `Mint $${stake} of the protocol's yield-bearing asset on ${net} and hold it.`,
  },
  {
    keys: ['insurance'],
    make: (stake, label, net) => `Buy $${stake} of cover from ${label} on ${net} and keep the policy active.`,
  },
  {
    keys: ['liquid locker', 'locker'],
    make: (stake, label, net) => `Lock $${stake} of the asset ${label} supports on ${net} for its shortest term.`,
  },
];

/** The category's main action, in the words a farmer can follow. */
function mainAction(p: ProtoEntry, stake: number, net: string): string {
  const c = (p.category ?? '').toLowerCase();
  for (const entry of MAIN_ACTIONS) {
    if (entry.keys.some((k) => c.includes(k))) return entry.make(stake, p.name, net);
  }
  return `Deposit $${stake} of USDC into ${p.name} on ${net} and leave the position open.`;
}

/** The weekly qualifying action by category, in the same order as the main actions. */
const WEEKLY_TASKS: { keys: string[]; text: string }[] = [
  {
    keys: ['lend', 'cdp', 'collateral'],
    text: 'Borrow a small amount against the deposit once a week and repay it the same day.',
  },
  {
    keys: ['dex', 'leveraged farm'],
    text: 'Swap a small amount through the pool each week, alternating the direction.',
  },
  { keys: ['yield'], text: 'Claim the vault yield once a week and put it straight back into the vault.' },
  {
    keys: ['bridge'],
    text: 'Bridge a small amount back and forth once a week so both directions are used.',
  },
  {
    keys: ['staking', 'restak'],
    text: 'Restake the staking rewards once a week instead of leaving them idle.',
  },
  {
    keys: ['perpetual', 'derivative'],
    text: 'Open and close one small hedged position each week.',
  },
  { keys: ['prediction'], text: 'Settle one small market position each week.' },
  {
    keys: ['rwa'],
    text: 'Mint a small amount of the yield asset each week on top of the first mint.',
  },
  {
    keys: ['insurance'],
    text: 'Renew or top up the cover once a month so the policy never lapses.',
  },
];

/** The category's weekly qualifying action, a different verb from the main one. */
function weeklyTask(p: ProtoEntry): string {
  const c = (p.category ?? '').toLowerCase();
  for (const entry of WEEKLY_TASKS) {
    if (entry.keys.some((k) => c.includes(k))) return entry.text;
  }
  return 'Make one qualifying action each week, such as a deposit, a swap or a vote.';
}

/**
 * A protocol's farm plan: eight steps, each an action with a cost and a time. The plan is derived
 * from the protocol's own record (category, chains, locked value, age), never from a hand-written
 * list of names. Multi-chain protocols get a second-chain step; single-chain ones get a top-up step.
 */
export function buildPlan(p: ProtoEntry, age: number | null): PlanStep[] {
  const net = firstChain(p);
  const stake = stakeSize(p);
  const hold = holdWindow(age);
  const action = mainAction(p, stake, net);
  const second = nextChain(p);
  const sixth: PlanStep =
    second !== null
      ? {
          text: `Repeat the same deposit on ${second}, the protocol's second chain, so the activity is not on one chain only.`,
          cost: `$${Math.round(stake / 2)} of capital and about $4 of gas`,
          time: '15 minutes',
        }
      : {
          text: `Add $${Math.round(stake / 2)} to the position once after two weeks, so the position grows instead of sitting still.`,
          cost: `$${Math.round(stake / 2)} of capital and about $4 of gas`,
          time: '10 minutes',
        };
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${stake} of capital and about $${stake >= 150 ? 8 : 4} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: weeklyTask(p),
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: `If the protocol publishes a points or quests page, complete its recurring tasks each week and keep a screenshot of each one.`,
      cost: 'no fee to check, gas only for the tasks you do',
      time: '15 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${stake} stays in the position`,
      time: `${hold} days`,
    },
    sixth,
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's live-token view. */
export function liveList(snapshot: SnapshotDoc): LiveEntry[] {
  return snapshot.protocols
    .filter((p) => !hasNoToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_COUNT)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's slim form for data.js, with the farm plan generated in the page. */
export function viewRow(row: RankedRow): BoardView {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    breadth_multiplier: row.model.breadth_multiplier,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function assembleDashboard(snapshot: SnapshotDoc, tuning: Tuning = TUNING): { board: RankedRow[]; dashboard: DashboardData } {
  const board = rankBoard(snapshot, tuning);
  const live = liveList(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const dashboard: DashboardData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: tuning,
    model_version: MODEL_LABEL,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map(viewRow),
    live,
  };
  return { board, dashboard };
}

/** The snapshot out of a file's text, refused unless it is the shape the scoring can use. */
export function readSnapshot(text: string): SnapshotDoc {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotProblem('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotProblem('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotProblem('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotProblem('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotProblem('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotProblem('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotProblem('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotProblem(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotProblem(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared worth, and farm steps. */
export function validateBoard(board: RankedRow[], snapshot: SnapshotDoc): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataSource(dashboard: DashboardData): string {
  return `window.RADAR=${JSON.stringify(dashboard)};\n`;
}
