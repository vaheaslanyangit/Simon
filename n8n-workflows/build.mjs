// Builds repost-video.json, the n8n workflow, from the code in ./code.
//   node build.mjs   then   n8n import:workflow --input=repost-video.json
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const code = (name) => readFileSync(join(here, "code", name), "utf8");

const POSTIZ_KEY = { httpHeaderAuth: { id: "postizApiKey0001", name: "Postiz API key" } };
const API_KEY = { httpHeaderAuth: { id: "repostApiKey0001", name: "Repost API key" } };
const RAW = { response: { response: { fullResponse: true, neverError: true } }, timeout: 900000 };

const condition = (id, leftValue, operator, rightValue = "") => ({
  conditions: {
    options: { caseSensitive: true, leftValue: "", typeValidation: "loose", version: 3 },
    conditions: [{ id, leftValue, rightValue, operator }],
    combinator: "and",
  },
  looseTypeValidation: true,
  options: {},
});

const nodes = [
  {
    id: "1b0f7c52-6f1e-4a51-9d0b-6a1f0c3e0a01",
    name: "Repost form",
    type: "n8n-nodes-base.formTrigger",
    typeVersion: 2.6,
    position: [0, 0],
    webhookId: "5f0e2a4c-2f7b-4f5e-9a59-3d7a6c1e2b11",
    parameters: {
      authentication: "n8nUserAuth",
      formTitle: "Repost a video",
      formDescription: "Give the video (MP4) and its caption. It goes to the channels you tick, through Postiz.",
      formFields: {
        values: [
          { fieldLabel: "Video", fieldName: "video", fieldType: "file", multipleFiles: false, acceptFileTypes: ".mp4", requiredField: true },
          { fieldLabel: "Caption", fieldName: "caption", fieldType: "textarea", requiredField: true },
          { fieldLabel: "YouTube title", fieldName: "title", fieldType: "text", placeholder: "Empty: the caption's first sentence" },
          {
            fieldLabel: "Channels",
            fieldName: "channels",
            fieldType: "checkbox",
            fieldOptions: {
              values: ["LinkedIn", "X", "Instagram", "Threads", "TikTok", "YouTube", "Facebook"].map((option) => ({ option })),
            },
            requiredField: true,
          },
          {
            fieldLabel: "When",
            fieldName: "mode",
            fieldType: "radio",
            fieldOptions: { values: [{ option: "Save as drafts in Postiz" }, { option: "Post now" }] },
            requiredField: true,
          },
        ],
      },
      options: { path: "repost-video", buttonLabel: "Send", appendAttribution: false },
    },
  },
  {
    id: "1b0f7c52-6f1e-4a51-9d0b-6a1f0c3e0a02",
    name: "Repost API",
    type: "n8n-nodes-base.webhook",
    typeVersion: 2.1,
    position: [0, 260],
    webhookId: "5f0e2a4c-2f7b-4f5e-9a59-3d7a6c1e2b12",
    parameters: {
      httpMethod: "POST",
      path: "repost-video-api",
      authentication: "headerAuth",
      responseMode: "lastNode",
      responseData: "firstEntryJson",
      options: {},
    },
    credentials: API_KEY,
  },
  {
    id: "1b0f7c52-6f1e-4a51-9d0b-6a1f0c3e0a03",
    name: "Read the request",
    type: "n8n-nodes-base.code",
    typeVersion: 2,
    position: [260, 120],
    parameters: { jsCode: code("read-request.js") },
  },
  {
    id: "1b0f7c52-6f1e-4a51-9d0b-6a1f0c3e0a04",
    name: "Video as a link?",
    type: "n8n-nodes-base.if",
    typeVersion: 2.3,
    position: [500, 120],
    parameters: condition("c1", "={{ $json.videoUrl }}", { type: "string", operation: "notEmpty", singleValue: true }),
  },
  {
    id: "1b0f7c52-6f1e-4a51-9d0b-6a1f0c3e0a05",
    name: "Upload from link",
    type: "n8n-nodes-base.httpRequest",
    typeVersion: 4.2,
    position: [740, 0],
    parameters: {
      method: "POST",
      url: "={{ $json.postiz }}/public/v1/upload-from-url",
      authentication: "genericCredentialType",
      genericAuthType: "httpHeaderAuth",
      sendBody: true,
      specifyBody: "json",
      jsonBody: "={{ JSON.stringify({ url: $json.videoUrl }) }}",
      options: RAW,
    },
    credentials: POSTIZ_KEY,
  },
  {
    id: "1b0f7c52-6f1e-4a51-9d0b-6a1f0c3e0a06",
    name: "Upload the video",
    type: "n8n-nodes-base.httpRequest",
    typeVersion: 4.2,
    position: [740, 240],
    parameters: {
      method: "POST",
      url: "={{ $json.postiz }}/public/v1/upload",
      authentication: "genericCredentialType",
      genericAuthType: "httpHeaderAuth",
      sendBody: true,
      contentType: "multipart-form-data",
      bodyParameters: { parameters: [{ parameterType: "formBinaryData", name: "file", inputDataFieldName: "video" }] },
      options: RAW,
    },
    credentials: POSTIZ_KEY,
  },
  {
    id: "1b0f7c52-6f1e-4a51-9d0b-6a1f0c3e0a07",
    name: "Channels in Postiz",
    type: "n8n-nodes-base.httpRequest",
    typeVersion: 4.2,
    position: [980, 120],
    parameters: {
      method: "GET",
      url: "={{ $('Read the request').first().json.postiz }}/public/v1/integrations",
      authentication: "genericCredentialType",
      genericAuthType: "httpHeaderAuth",
      options: RAW,
    },
    credentials: POSTIZ_KEY,
  },
  {
    id: "1b0f7c52-6f1e-4a51-9d0b-6a1f0c3e0a08",
    name: "Build the post",
    type: "n8n-nodes-base.code",
    typeVersion: 2,
    position: [1220, 120],
    parameters: { jsCode: code("build-post.js") },
  },
  {
    id: "1b0f7c52-6f1e-4a51-9d0b-6a1f0c3e0a09",
    name: "Ready to send?",
    type: "n8n-nodes-base.if",
    typeVersion: 2.3,
    position: [1460, 120],
    parameters: condition("c2", "={{ $json.ready }}", { type: "boolean", operation: "true", singleValue: true }),
  },
  {
    id: "1b0f7c52-6f1e-4a51-9d0b-6a1f0c3e0a10",
    name: "Send to Postiz",
    type: "n8n-nodes-base.httpRequest",
    typeVersion: 4.2,
    position: [1700, 0],
    parameters: {
      method: "POST",
      url: "={{ $('Read the request').first().json.postiz }}/public/v1/posts",
      authentication: "genericCredentialType",
      genericAuthType: "httpHeaderAuth",
      sendBody: true,
      specifyBody: "json",
      jsonBody: "={{ JSON.stringify($json.body) }}",
      options: RAW,
    },
    credentials: POSTIZ_KEY,
  },
  {
    id: "1b0f7c52-6f1e-4a51-9d0b-6a1f0c3e0a11",
    name: "Sum up",
    type: "n8n-nodes-base.code",
    typeVersion: 2,
    position: [1940, 120],
    parameters: { jsCode: code("sum-up.js") },
  },
  {
    id: "1b0f7c52-6f1e-4a51-9d0b-6a1f0c3e0a12",
    name: "From the form?",
    type: "n8n-nodes-base.if",
    typeVersion: 2.3,
    position: [2180, 120],
    parameters: condition("c3", "={{ $json.source }}", { type: "string", operation: "equals" }, "form"),
  },
  {
    id: "1b0f7c52-6f1e-4a51-9d0b-6a1f0c3e0a13",
    name: "Show the result",
    type: "n8n-nodes-base.form",
    typeVersion: 1,
    position: [2420, 0],
    webhookId: "5f0e2a4c-2f7b-4f5e-9a59-3d7a6c1e2b13",
    parameters: {
      operation: "completion",
      respondWith: "text",
      completionTitle: "={{ $json.ok ? ($json.mode === 'now' ? 'Posting' : 'Saved as drafts') : 'Not sent' }}",
      completionMessage: "={{ $json.message }}",
    },
  },
  {
    id: "1b0f7c52-6f1e-4a51-9d0b-6a1f0c3e0a14",
    name: "Answer the API",
    type: "n8n-nodes-base.noOp",
    typeVersion: 1,
    position: [2420, 240],
    parameters: {},
  },
];

const to = (node, index = 0) => ({ node, type: "main", index });
const connections = {
  "Repost form": { main: [[to("Read the request")]] },
  "Repost API": { main: [[to("Read the request")]] },
  "Read the request": { main: [[to("Video as a link?")]] },
  "Video as a link?": { main: [[to("Upload from link")], [to("Upload the video")]] },
  "Upload from link": { main: [[to("Channels in Postiz")]] },
  "Upload the video": { main: [[to("Channels in Postiz")]] },
  "Channels in Postiz": { main: [[to("Build the post")]] },
  "Build the post": { main: [[to("Ready to send?")]] },
  "Ready to send?": { main: [[to("Send to Postiz")], [to("Sum up")]] },
  "Send to Postiz": { main: [[to("Sum up")]] },
  "Sum up": { main: [[to("From the form?")]] },
  "From the form?": { main: [[to("Show the result")], [to("Answer the API")]] },
};

const workflow = {
  id: "repostVideoPstz1",
  name: "Repost a video (Postiz)",
  active: false,
  nodes,
  connections,
  settings: { executionOrder: "v1" },
  pinData: {},
  tags: [],
};

writeFileSync(join(here, "repost-video.json"), JSON.stringify(workflow, null, 2));
console.log(`repost-video.json: ${nodes.length} nodes`);
