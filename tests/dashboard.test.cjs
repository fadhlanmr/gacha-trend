const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { loadTS, database, day } = require("./helpers.cjs");
const { getTrend, getTopPosts, getBuzz } = loadTS("api/src/db.ts");

test("dashboard links and browser history restore filters and keep metrics in sync", async () => {
  const { add, db, sql } = database();
  for (const game of ["genshin-impact", "honkai-star-rail"]) {
    add({ game, captured: day(-35), views: 30, likes: 3 });
    add({ game, captured: day(-15), views: 100, likes: 10 });
    add({ game, captured: day(-10), views: 160, likes: 16 });
    add({ game, captured: day(-5), views: 200, likes: 20 });
    add({ game, captured: day(0), views: 250, likes: 25 });
  }
  add({ platform: "x", captured: day(-10), likes: 100 });
  add({ platform: "x", captured: day(-5), likes: 110 });
  add({ platform: "x", captured: day(0), likes: 120 });
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, {
      value: "", innerHTML: "", textContent: "", dataset: {}, hidden: false,
      contains: () => false, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [],
    });
    return elements.get(id);
  };
  const requests = [];
  const location = new URL("https://test.local/?days=7&platform=youtube&ref=test#activity");
  const historyEntries = [location.href];
  let historyIndex = 0;
  let onPopState;
  let chartData;
  let failedGame;
  const context = vm.createContext({
    console, Intl, Date, AbortController, URL, URLSearchParams, location,
    history: {
      pushState: (_state, _unused, url) => {
        location.href = url;
        historyEntries.splice(++historyIndex, Infinity, location.href);
      },
    },
    window: { addEventListener: (_event, listener) => { onPopState = listener; } },
    matchMedia: () => ({ matches: false }),
    document: {
      getElementById: element,
      querySelector: () => null,
      documentElement: { classList: { contains: () => false } },
    },
    getComputedStyle: () => ({ getPropertyValue: () => "#222222" }),
    Chart: class { constructor(canvas, config) { chartData = config.data; } destroy() {} },
    fetch: async (path) => {
      const url = new URL(path, "https://test.local");
      requests.push(url);
      const game = url.searchParams.get("game");
      const days = Number(url.searchParams.get("days"));
      if (url.pathname === "/api/trend" && game === failedGame) return { ok: false, status: 503 };
      return { ok: true, json: async () => {
        if (url.pathname === "/api/games") return { games: ["genshin-impact", "honkai-star-rail"] };
        if (url.pathname === "/api/posts") return { rows: await getTopPosts(db, game, days, 6) };
        return { rows: await getTrend(db, game, days), buzz: await getBuzz(db, game, days, []) };
      } };
    },
  });
  const client = fs.readFileSync("web/public/dashboard.js", "utf8").replace(/\ninit\(\);\s*$/, "\n");
  vm.runInContext(client, context);
  try {
    await vm.runInContext("init()", context);
    assert.equal(element("game").value, "genshin-impact");
    assert.equal(element("days").value, "7");
    assert.equal(element("scope").textContent, "YouTube");
    assert.match(element("summary").innerHTML, /Posts tracked<\/div><div class="v">1</);
    await element("clearPlat").onclick();
    assert.equal(location.searchParams.has("platform"), false);
    assert.match(element("summary").innerHTML, /Views gained<\/div><div class="v">90</);
    assert.match(element("summary").innerHTML, /Posts tracked<\/div><div class="v">2</);
    assert.match(element("gameList").innerHTML, /90 views gained in 7 days/);
    assert.equal(chartData.datasets.find((d) => d.label === "YouTube").data.join(","), "40,50");
    // X's missing capture on other dates cannot reduce totals or inflate engagement.
    assert.match(element("summary").innerHTML, /Engagement<\/div><div class="v">10.00%/);
    requests.length = 0;
    element("days").value = "14";
    await element("days").onchange();
    assert.match(element("summary").innerHTML, /Views gained<\/div><div class="v">150</);
    assert.match(element("gameList").innerHTML, /150 views gained in 14 days/);
    assert.equal(chartData.datasets.find((d) => d.label === "YouTube").data.join(","), "60,40,50");
    assert.ok(requests.every((u) => u.searchParams.get("days") === "14"));
    assert.deepEqual(requests.filter((u) => u.pathname === "/api/trend").map((u) => u.searchParams.get("game")),
      ["genshin-impact", "honkai-star-rail"]);
    assert.equal(element("gamesDescription").textContent, "Observed view gains in the last 14 days");
    element("days").value = "30";
    await element("days").onchange();
    assert.match(element("summary").innerHTML, /Views gained<\/div><div class="v">220</);
    assert.match(element("gameList").innerHTML, /220 views gained in 30 days/);
    requests.length = 0;
    await vm.runInContext('navigate({ platform: "x", mode: "gain" })', context);
    assert.match(element("summary").innerHTML, /Views gained<\/div><div class="v">—</);
    assert.match(element("summary").innerHTML, /Posts tracked<\/div><div class="v">1</);
    assert.equal(chartData.datasets.find((d) => d.label === "Likes").data.at(-1), 10);
    assert.equal(requests.length, 0);
    assert.equal(location.searchParams.get("platform"), "x");
    assert.equal(location.searchParams.get("view"), "gain");
    assert.equal(location.searchParams.get("ref"), "test");
    assert.equal(location.hash, "#activity");

    location.href = historyEntries[--historyIndex];
    await onPopState();
    assert.equal(element("scope").textContent, "All platforms");
    assert.equal(requests.length, 0);
    location.href = historyEntries[--historyIndex];
    await onPopState();
    assert.equal(element("days").value, "14");
    assert.match(element("summary").innerHTML, /Views gained<\/div><div class="v">150</);
    location.href = historyEntries[++historyIndex];
    await onPopState();
    assert.equal(element("days").value, "30");

    element("game").value = "honkai-star-rail";
    await element("game").onchange();
    assert.equal(location.searchParams.get("game"), "honkai-star-rail");
    assert.equal(element("scope").textContent, "All platforms");
    location.href = "https://test.local/?game=unknown&days=90&platform=constructor&view=unknown";
    await onPopState();
    assert.equal(element("game").value, "genshin-impact");
    assert.equal(element("days").value, "7");
    assert.equal(element("scope").textContent, "All platforms");
    failedGame = "honkai-star-rail";
    await element("refresh").onclick();
    assert.match(element("gameList").innerHTML, /Activity unavailable/);
    assert.match(element("summary").innerHTML, /Views gained<\/div><div class="v">90</);
    assert.equal(element("error").hidden, true);
  } finally { sql.close(); }
});
