// Adds a note for each part of "Nomad ONE" and lays its Buffer nodes out by platform:
// the video coming in, then LinkedIn, X, Instagram, TikTok and Threads, each in its own note.
// Saves it as the workflow's newest draft; the published version is left as it is.
// A copy of the workflow as it was is written next to this file first.
//   node nomad-one-notes.cjs
const { DatabaseSync } = require("node:sqlite");
const { randomUUID } = require("node:crypto");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");

const ID = "WulqcbVAy7Z0cZcY";
const db = new DatabaseSync("C:/Users/lunar/.n8n/database.sqlite");
const row = db.prepare("SELECT * FROM workflow_entity WHERE id = ?").get(ID);

// Not while it is being edited: n8n autosaves an open workflow every few seconds.
const age = (Date.now() - Date.parse(row.updatedAt.replace(" ", "T") + "Z")) / 1000;
if (age < 20 && !process.argv.includes("--now")) {
  console.log(`Saved ${Math.round(age)} s ago: it is being edited. Close it, then run again.`);
  process.exit(2);
}

// The first copy is the one worth keeping: later runs start from this script's own save.
const backup = join(__dirname, "nomad-one-before-notes.json");
if (!require("node:fs").existsSync(backup)) writeFileSync(backup, JSON.stringify(row, null, 2));

const nodes = JSON.parse(row.nodes).filter((n) => n.type !== "n8n-nodes-base.stickyNote");
const byName = new Map(nodes.map((n) => [n.name, n]));
const platform = (n) => (n.parameters?.channelId ?? "").split("|")[1];

const NODE = 100;
const GAP = 240;
const notes = [];
function note(title, text, color, members, x, y) {
  members.forEach((n, i) => (n.position = [x + i * GAP, y]));
  notes.push({
    id: randomUUID(),
    name: `Note: ${title}`,
    type: "n8n-nodes-base.stickyNote",
    typeVersion: 1,
    position: [x - 60, y - 120],
    parameters: {
      content: `## ${title}\n${text}`,
      width: (members.length - 1) * GAP + NODE + 120,
      height: 300,
      color,
    },
  });
}

// 1. The video coming in, left to right.
const intake = ["On form submission", "Prepare Object Name", "Create an object", "Finalize From Upload"].map((name) => byName.get(name)).filter(Boolean);
note("Video in", "The form takes the caption and the video. The file goes to the public bucket nomad-one, and its link goes to every channel.", 7, intake, -1040, 640);

// 2. One note per platform, one row each, in the order asked for.
const buffer = nodes.filter((n) => n.type.includes("buffer"));
const ROWS = [
  ["linkedin", "LinkedIn", "Profiles and pages.", 5],
  ["twitter", "X", "Both accounts.", 1],
  ["instagram", "Instagram", "", 3],
  ["tiktok", "TikTok", "", 4],
  ["threads", "Threads", "", 6],
];
let y = 0;
for (const [service, title, text, color] of ROWS) {
  const members = buffer.filter((n) => platform(n) === service);
  if (members.length === 0) continue;
  note(title, `${text}${text ? " " : ""}${members.map((n) => n.name).join(", ")}.`, color, members, 240, y);
  y += 340;
}
// A Buffer node with no channel chosen yet goes below the notes, outside them.
const unset = buffer.filter((n) => !ROWS.some(([s]) => s === platform(n)));
unset.forEach((n, i) => (n.position = [240 + i * GAP, y + 60]));
const placed = new Set([...intake, ...buffer]);
const left = nodes.filter((n) => !placed.has(n));
if (unset.length) console.log("No channel chosen yet, placed below the notes:", unset.map((n) => n.name).join(", "));
if (left.length) console.log("Left where they were:", left.map((n) => n.name).join(", "));

const all = [...notes, ...nodes];
const versionId = randomUUID();
const now = new Date().toISOString().replace("T", " ").replace("Z", "");
const latest = db.prepare("SELECT nodeGroups FROM workflow_history WHERE versionId = ?").get(row.versionId);

db.exec("BEGIN IMMEDIATE");
try {
  db.prepare("INSERT INTO workflow_history (versionId, workflowId, authors, createdAt, updatedAt, nodes, connections, name, autosaved, description, nodeGroups) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, ?)").run(
    versionId,
    ID,
    "Claude (notes)",
    now,
    now,
    JSON.stringify(all),
    row.connections,
    latest?.nodeGroups ?? row.nodeGroups ?? null,
  );
  db.prepare("UPDATE workflow_entity SET nodes = ?, versionId = ?, versionCounter = versionCounter + 1, updatedAt = ? WHERE id = ?").run(JSON.stringify(all), versionId, now, ID);
  db.exec("COMMIT");
} catch (error) {
  db.exec("ROLLBACK");
  throw error;
}
console.log(`Saved: ${notes.length} notes, ${nodes.length} nodes. Draft ${versionId}; published version unchanged (${row.activeVersionId}).`);
