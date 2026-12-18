/**
 * Where a candidate lives against where the job is (owner 2026-12-16, after the Legal Executive test: "Dombivli, Thane"
 * scored 0 against an office in Mumbai, and "Kandivali West" did not count as Mumbai).
 *
 *   100  the same place, or an area of the wanted city ("Kandivali West" for "Mumbai")
 *    75  another city of the same metro area ("Thane" or "Navi Mumbai" for "Mumbai"): a daily commute
 *     0  anywhere else
 *
 * Only places written here are known; anything else counts only when it names the wanted place itself.
 */

/** Each metro area: its cities, each with the areas and spellings CVs use. The first spelling names the city. */
const METROS: string[][][] = [
  [
    ["mumbai", "bombay", "andheri", "bandra", "borivali", "kandivali", "malad", "goregaon", "jogeshwari", "vile parle", "santacruz",
      "khar", "juhu", "versova", "lokhandwala", "dahisar", "dadar", "worli", "lower parel", "parel", "prabhadevi", "mahim", "matunga",
      "sion", "wadala", "byculla", "colaba", "fort", "churchgate", "nariman point", "marine lines", "grant road", "tardeo",
      "mumbai central", "malabar hill", "kurla", "ghatkopar", "vikhroli", "bhandup", "mulund", "powai", "chembur", "govandi",
      "mankhurd", "bkc", "bandra kurla", "saki naka", "sakinaka", "marol", "kanjurmarg", "chandivali"],
    ["thane", "dombivli", "dombivali", "kalyan", "bhiwandi", "mira road", "mira bhayandar", "bhayandar", "ulhasnagar", "ambernath",
      "badlapur", "ghodbunder"],
    ["navi mumbai", "vashi", "nerul", "belapur", "cbd belapur", "kharghar", "airoli", "ghansoli", "kopar khairane", "sanpada",
      "seawoods", "panvel", "ulwe", "taloja", "turbhe", "rabale"],
    ["vasai", "virar", "nalasopara", "nala sopara"],
  ],
  [
    ["delhi", "new delhi", "dwarka", "rohini", "saket", "janakpuri", "pitampura", "lajpat nagar", "karol bagh", "connaught place",
      "laxmi nagar", "mayur vihar", "okhla", "nehru place", "vasant kunj"],
    ["noida", "greater noida"],
    ["gurugram", "gurgaon", "manesar"],
    ["ghaziabad", "indirapuram", "vaishali", "vasundhara"],
    ["faridabad"],
  ],
  [["bengaluru", "bangalore", "whitefield", "electronic city", "koramangala", "indiranagar", "hsr layout", "marathahalli", "hebbal",
    "yelahanka", "jayanagar", "btm layout", "bellandur", "sarjapur"]],
  [
    ["pune", "hinjewadi", "kharadi", "viman nagar", "hadapsar", "baner", "wakad", "magarpatta", "kothrud", "aundh", "yerawada"],
    ["pimpri", "chinchwad", "pimpri chinchwad", "pcmc", "bhosari", "chakan"],
  ],
  [["hyderabad", "secunderabad", "gachibowli", "hitech city", "hi-tech city", "madhapur", "kondapur", "kukatpally", "begumpet", "banjara hills",
    "jubilee hills"]],
  [["chennai", "madras", "guindy", "velachery", "tambaram", "porur", "omr", "sholinganallur", "anna nagar", "t nagar"]],
  [["kolkata", "calcutta", "salt lake", "new town", "howrah", "rajarhat"]],
  [["ahmedabad", "gandhinagar", "sg highway"]],
];

const clean = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
const names = (text: string, term: string) => clean(text).includes(clean(term));

/** [metro index, city index] of every known place named in `text`. */
function placesIn(text: string): [number, number][] {
  const out: [number, number][] = [];
  METROS.forEach((cities, m) => cities.forEach((spellings, c) => {
    if (spellings.some((s) => names(text, s))) out.push([m, c]);
  }));
  return out;
}

/** 100, 75 or 0: how well a candidate's location fits any of the wanted places (see the top of this file). */
export function placeScore(candidate: string, wanted: string[]): number {
  if (wanted.some((w) => w.trim() && names(candidate, w))) return 100;
  const here = placesIn(candidate);
  let best = 0;
  for (const w of wanted) {
    for (const [m, c] of placesIn(w)) {
      if (here.some(([hm, hc]) => hm === m && hc === c)) return 100;
      if (here.some(([hm]) => hm === m)) best = 75;
    }
  }
  return best;
}
