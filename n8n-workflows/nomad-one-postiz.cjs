// Makes "Nomad ONE (Postiz)": the same workflow as Nomad ONE, node for node, with each
// Buffer node replaced by a Postiz node for the same channel. Reads Nomad ONE as it is
// saved now; writes nomad-one-postiz.json for `n8n import:workflow`.
//   node nomad-one-postiz.cjs
const { DatabaseSync } = require("node:sqlite");
const { randomUUID } = require("node:crypto");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");

const db = new DatabaseSync("C:/Users/lunar/.n8n/database.sqlite", { readOnly: true });
// Nomad ONE as saved now, or one of its saved versions: node nomad-one-postiz.cjs <versionId>
const version = process.argv[2];
const saved = db.prepare("SELECT nodes, connections, settings FROM workflow_entity WHERE id = ?").get("WulqcbVAy7Z0cZcY");
const source = version
  ? { ...db.prepare("SELECT nodes, connections FROM workflow_history WHERE workflowId = ? AND versionId = ?").get("WulqcbVAy7Z0cZcY", version), settings: saved.settings }
  : saved;
const nodes = JSON.parse(source.nodes);

// Postiz's channel ids (Postiz › the channel › Preferences, or its database). Empty: not connected in Postiz yet.
const CHANNELS = {
  lunartechai: "",
  "vahe-aslanyan-max": "",
  "vahe-aslanyan-mini": "",
  lafamilia: "",
  "x-vahe-aslanyan": "",
  "x-lunartechlabs": "",
  "ig-lunartech": "",
  "tiktok-lunartech": "",
  "threads-lunartech": "",
};

const CREDENTIAL = { postizApi: { id: "postizLocal00001", name: "Postiz (localhost:4007)" } };
const s = (key, stringValue) => ({ key, valueType: "string", stringValue });
const b = (key, booleanValue) => ({ key, valueType: "boolean", booleanValue });
const j = (key, jsonValue) => ({ key, valueType: "json", jsonValue });
// What Postiz requires for each kind of channel.
const SETTINGS = {
  linkedin: [b("post_as_images_carousel", false)],
  twitter: [s("who_can_reply_post", "everyone")],
  instagram: [s("post_type", "post"), j("collaborators", "[]")],
  tiktok: [
    // "Only me" until TikTok approves the app: sandbox and unaudited apps cannot post publicly.
    // After approval: PUBLIC_TO_EVERYONE.
    s("privacy_level", "SELF_ONLY"),
    b("duet", true),
    b("stitch", true),
    b("comment", true),
    s("autoAddMusic", "no"),
    b("brand_content_toggle", false),
    b("brand_organic_toggle", false),
    s("content_posting_method", "DIRECT_POST"),
  ],
  threads: [],
};

const out = nodes.map((node) => {
  const n = { ...node, id: randomUUID(), parameters: structuredClone(node.parameters) };
  if (n.webhookId) n.webhookId = randomUUID();

  if (n.type === "n8n-nodes-base.formTrigger") {
    n.parameters.path = "nomad-one-postiz";
    n.parameters.formTitle = "Post to Nomad ONE (Postiz)";
  }

  // Postiz reads a post as its editor writes it, one paragraph a line.
  if (n.name === "Finalize From Upload") {
    for (const a of n.parameters.assignments.assignments) {
      if (a.name === "text") {
        a.value =
          "={{ $('On form submission').item.json.Text.split('\\n').map(line => '<p>' + line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</p>').join('') }}";
      }
    }
  }

  if (n.type === "@bufferapp/n8n-nodes-buffer.buffer") {
    const service = (node.parameters.channelId ?? "").split("|")[1] ?? "";
    const settings = SETTINGS[service] ?? [];
    n.type = "n8n-nodes-postiz.postiz";
    n.typeVersion = 1;
    n.credentials = CREDENTIAL;
    n.parameters = {
      operation: "createPost",
      type: "now",
      shortLink: false,
      date: "={{ $now.toISO() }}",
      posts: {
        post: [
          {
            integrationId: CHANNELS[node.name] ?? "",
            value: {
              contentItem: [
                {
                  content: "={{ $json.text }}",
                  image: { imageItem: [{ id: "={{ $('Create an object').item.json.name }}", path: "={{ $json.videoUrl }}" }] },
                },
              ],
            },
            ...(settings.length ? { settings: { setting: settings } } : {}),
          },
        ],
      },
    };
  }

  if (n.type === "n8n-nodes-base.stickyNote" && /Video in/.test(n.parameters.content ?? "")) {
    n.parameters.content = n.parameters.content.replace("goes to every channel.", "goes to every channel through Postiz.");
  }
  return n;
});

const workflow = {
  id: "nomadOnePostiz01",
  name: "Nomad ONE (Postiz)",
  active: false,
  nodes: out,
  connections: JSON.parse(source.connections),
  settings: JSON.parse(source.settings ?? "{}"),
  pinData: {},
  tags: [],
};
writeFileSync(join(__dirname, "nomad-one-postiz.json"), JSON.stringify(workflow, null, 2));
const swapped = out.filter((n) => n.type === "n8n-nodes-postiz.postiz");
console.log(`${out.length} nodes, ${swapped.length} now Postiz: ${swapped.map((n) => n.name).join(", ")}`);
