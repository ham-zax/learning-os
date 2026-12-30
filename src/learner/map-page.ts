import { STATES, type MapPlan, type MapTopic } from "./map.js";

export const MAP_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const escape = (text: string) => text.replace(/[&<>"']/gu, char => `&#${char.charCodeAt(0)};`);
const WIDTH = 230, HEIGHT = 132, GAP = 50, STEP = HEIGHT + 18;

/** Draw a column only after all its foundations. Cycles and long labels stay readable in list view. */
function layout(topics: MapTopic[]) {
  if (!topics.some(t => t.after.length) || topics.some(t => t.name.length > 60 || t.phase || t.group)) return;
  const points = new Map<string, { x: number; y: number }>();
  const columns: MapTopic[][] = [];
  let remaining = topics;
  while (remaining.length) {
    const column = remaining.filter(t => t.after.every(id => points.has(id)));
    if (!column.length) return;
    const parentRow = (topic: MapTopic) => topic.after.reduce((sum, id) => sum + points.get(id)!.y, 0) / topic.after.length;
    if (columns.length) column.sort((a, b) => parentRow(a) - parentRow(b));
    column.forEach((topic, row) => points.set(topic.id, { x: columns.length * (WIDTH + GAP), y: row * STEP }));
    columns.push(column);
    remaining = remaining.filter(t => !points.has(t.id));
  }
  const rows = Math.max(...columns.map(col => col.length));
  for (const col of columns) for (const topic of col) points.get(topic.id)!.y += (rows - col.length) * STEP / 2;
  const width = columns.length * (WIDTH + GAP) - GAP;
  const bottom = rows * STEP - (STEP - HEIGHT);
  let height = bottom;
  const paths = topics.flatMap(t => t.after.map(parent => {
    const from = points.get(parent)!, to = points.get(t.id)!;
    const x = from.x + WIDTH, y = from.y + HEIGHT / 2, end = to.y + HEIGHT / 2;
    // A connection spanning columns needs its own lane below the intervening cards.
    if (to.x - x > GAP) height += 12;
    const d = to.x - x === GAP
      ? `C${x + 28} ${y} ${to.x - 28} ${end} ${to.x} ${end}`
      : `H${x + 16}V${height - 2}H${to.x - 16}V${end}H${to.x}`;
    const style = t.required?.includes(parent) ? "" : ' stroke-dasharray="5 4"';
    return `<path${style} d="M${x} ${y}${d}"/><circle cx="${to.x - 3}" cy="${end}" r="3"/>`;
  })).join("");
  return { points, width, height, paths };
}

function drawPlan(plan: MapPlan, index: number, plans: MapPlan[]): string {
  const { topics } = plan;
  const done = topics.filter(t => t.state === "done").length;
  const next = topics.find(t => t.next);
  const links = new Set(topics.flatMap(t => t.after));
  const connected = (t: MapTopic) => t.after.length > 0 || links.has(t.id);
  const graph = layout(topics.filter(connected));
  const anchors = new Map(topics.map((t, i) => [t.id, `p${index}-t${i}`]));
  const titles = new Map(topics.map(t => [t.id, t.name]));
  function card(topic: MapTopic) {
    const { mark, label } = STATES[topic.state];
    const point = graph?.points.get(topic.id);
    const style = point ? ` style="--x:${point.x}px;--y:${point.y}px"` : "";
    const parents = topic.after.map(id =>
      `${topic.required?.includes(id) ? "Requires" : "Builds on"} <a href="#${anchors.get(id)}">${escape(titles.get(id)!)}</a>`);
    const context = [topic.phase, topic.group].filter(Boolean).join(" · ");
    const description = parents.length ? ` aria-describedby="${anchors.get(topic.id)}-links"` : "";
    return `<li id="${anchors.get(topic.id)}" class="${topic.state}${topic.next ? " next" : ""}"${style}${description}>
      ${context ? `<small>${escape(context)}</small>` : ""}
      <strong>${escape(topic.name)}</strong>
      <div class="status"><span><i aria-hidden="true">${mark}</i> ${label}</span>${topic.next ? "<b>Next</b>" : ""}${topic.check ? "<b>Check due</b>" : ""}</div>
      ${parents.length ? `<div class="parents" id="${anchors.get(topic.id)}-links">${parents.join("<br>")}</div>` : ""}
    </li>`;
  }
  const rest = graph ? topics.filter(t => !connected(t)) : topics;
  const extra = (plan.connections ?? []).map(({ from, kind, plan: target, to }) => {
    const relation = { prerequisite: "requires", builds_on: "builds on", related: "is related to" }[kind];
    const other = plans[target]!;
    return `<p><a href="#p${index}-t${from}">${escape(topics[from]!.name)}</a> ${relation}
      <a href="#p${target}-t${to}">${escape(other.topics[to]!.name)}</a>${index === target ? "" : ` in ${escape(other.name)}`}</p>`;
  });
  return `<section id="plan${index}">
    <div class="heading"><h2>${escape(plan.name)}</h2>${graph ? '<label><input type="checkbox"> List view</label>' : ""}</div>
    <p>${done} of ${topics.length} without help${next ? ` <span class="jump">Next &rarr; <a href="#${anchors.get(next.id)}">${escape(next.name)}</a></span>` : ""}</p>
    ${extra.length ? `<div class="connections">${extra.join("")}</div>` : ""}
    ${graph ? '<p class="key">Read left to right <span>Prerequisite</span> <span>Builds on</span></p>' : ""}
    <div${graph && graph.width === 2 * WIDTH + GAP && rest.length ? ' class="split"' : ""}>
    ${graph ? `<div class="scroll" tabindex="0" role="region" aria-label="${escape(plan.name)} connections">
      <div class="graph" style="--w:${graph.width}px;--h:${graph.height}px">
        <svg width="${graph.width}" height="${graph.height}" aria-hidden="true">${graph.paths}</svg>
        <ol>${topics.filter(connected).map(card).join("")}</ol>
      </div></div>` : ""}
    ${rest.length ? `<ol class="rest">${rest.map(card).join("")}</ol>` : ""}
    </div>
  </section>`;
}

const CSS = `
:root{color-scheme:light dark;--page:#f5f7f6;--card:white;--ink:#182d34;--soft:#52666b;--rule:#d4dfdd;--line:#829f9e;--accent:#006859;--tint:#e1f5ed;--help:#875310;--miss:#ab422f;--active:#2557a5}
@media(prefers-color-scheme:dark){:root{--page:#111c20;--card:#1b2a30;--ink:#ebf2f1;--soft:#adc2c6;--rule:#3e535a;--line:#77949a;--accent:#78e4c4;--tint:#133e37;--help:#efbe71;--miss:#ff9e8c;--active:#9ebeff}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:16px/1.45 system-ui,sans-serif}
main{max-width:1220px;margin:auto;padding:clamp(18px,4vw,48px);overflow-wrap:anywhere}
h1,h2,p,ol{margin:0;padding:0}h1{font-size:clamp(30px,5vw,44px);letter-spacing:-.045em;line-height:1.15;margin:10px 0}
h2{font-size:clamp(19px,3vw,23px);letter-spacing:-.025em;line-height:1.25}p,small,footer,.parents,label{color:var(--soft);font-size:14px}
header{font-weight:650;display:flex;align-items:center;gap:9px;color:var(--accent)}header svg{stroke:currentColor;fill:currentColor}
nav,.heading{display:flex;flex-wrap:wrap;align-items:center;gap:8px 20px}nav{margin-top:16px;font-size:14px;font-weight:600}
a{color:var(--accent);text-underline-offset:3px;text-decoration-thickness:1px}a:hover{text-decoration-thickness:2px}
section,footer{border-top:1px solid var(--rule);margin-top:28px;padding-top:22px}section,li{scroll-margin:18px}
.heading{justify-content:space-between;margin-bottom:6px}label{cursor:pointer;white-space:nowrap;display:none}input{accent-color:var(--accent)}
.jump{display:inline-block;margin-left:16px;color:var(--accent);font-weight:600;max-width:100%}
ol{list-style:none;display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr))}
li{border:1px solid var(--rule);border-radius:12px;background:var(--card);padding:14px;display:flex;flex-direction:column;justify-content:space-between;gap:8px;--color:var(--soft)}
li.next{background:var(--tint);border-color:var(--accent)}li:target,:focus-visible{outline:3px solid var(--active);outline-offset:2px}
li strong{font-size:15px;font-weight:620;line-height:1.24}.done{--color:var(--accent)}.helped{--color:var(--help)}.unclear{--color:var(--miss)}.open{--color:var(--active)}
.status{display:flex;align-items:center;gap:4px 8px;flex-wrap:wrap;color:var(--color);font-size:12px;font-weight:550}
i{font-style:normal;font-weight:bold;font-size:15px;vertical-align:-1px}b{color:var(--accent);font-weight:700}
.parents{font-size:13px}.scroll{margin:12px -6px 0;padding:6px;overflow:auto}.rest{margin-top:14px}
.connections{border-left:3px solid var(--rule);margin:14px 0;padding-left:14px;display:grid;gap:7px}
.key{display:none;gap:16px;margin-top:15px;font-size:13px}.key span:before{content:"";display:inline-block;width:26px;margin-right:6px;vertical-align:middle;border-top:2px solid var(--line)}
.key span+span:before{border-top-style:dashed}
.graph svg{display:none;stroke:var(--line);stroke-width:1.8;fill:none;stroke-linejoin:round}.graph circle{fill:var(--line)}
@media(min-width:760px){
 section:not(:has(:checked)) .key{display:flex}
 label{display:block}
 section:not(:has(:checked)) .graph{position:relative;width:var(--w);height:var(--h)}
 section:not(:has(:checked)) .graph svg{display:block}
 section:not(:has(:checked)) .graph li{position:absolute;left:var(--x);top:var(--y);width:${WIDTH}px;height:${HEIGHT}px;padding:12px;gap:3px}
 section:not(:has(:checked)) .graph .parents{display:none}
 section:not(:has(:checked)) .graph strong{font-size:14px}
}
@media(min-width:920px){
 section:not(:has(:checked)) .split{display:grid;grid-template-columns:${2 * WIDTH + GAP}px 1fr;gap:40px}
 section:not(:has(:checked)) .split .rest{align-content:start;margin-top:18px;gap:18px}
 section:not(:has(:checked)) .split li{min-height:${HEIGHT}px}
}
@media(max-width:759px){.jump{display:block;margin:6px 0 0}.scroll{overflow:visible}ol{grid-template-columns:1fr}}
`;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${CSS}</style></head>
  <body><main><header><svg width="26" height="22" viewBox="0 0 26 22" aria-hidden="true"><path d="M5 11L21 4M5 11L21 18" stroke-width="2"/><circle cx="5" cy="11" r="4"/><circle cx="21" cy="4" r="3"/><circle cx="21" cy="18" r="3"/></svg>Learning OS</header><h1>${title}</h1>${body}</main></body></html>`;
}

export function drawMap(plans: MapPlan[]): string {
  const nav = plans.map((plan, index) => `<a href="#plan${index}">${escape(plan.name)}</a>`).join("");
  const linked = plans.some(plan => plan.connections?.length || plan.topics.some(t => t.after.length));
  return page("My learning map", `
    <p>${plans.length ? "Select your next topic to find it on the map." : "You have no plans yet. Ask your teacher to make one."}
    ${linked ? "Follow a link to find a connected topic." : ""}</p>
    ${plans.length > 1 ? `<nav aria-label="Plans">${nav}</nav>` : ""}
    ${plans.map(drawPlan).join("")}
    <footer>Reload for the latest progress. Anyone with this private link can view this page until the link expires.</footer>`);
}

export const expiredMap = () => page("This link no longer works", "<p>Ask your teacher to show your map again for a new link.</p>");
