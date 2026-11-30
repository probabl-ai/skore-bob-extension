const vscode = require("vscode");
const fs = require("fs");
const os = require("os");
const path = require("path");
const YAML = require("yaml");

const MCP_NAME = "skore";
// OAuth client of the retired workshop hub, written by 0.1.0.
const LEGACY_CLIENT_ID = "e838cfdb-105b-4b85-96ef-3c6f3cd75e03";

// Role written by 0.1.0; a mode still carrying it was never edited and is upgraded.
const LEGACY_ROLE =
  'Always use the "skore" mcp server. Refuse to continue if MCP is unauthenticated. Use systematically the skills from the MCP.';

const MODE = {
  slug: "skore-agent",
  name: "Skore Agent",
  description: "",
  roleDefinition:
    'You are Skore Agent. You do machine-learning work only through the "skore" MCP server and its skills.',
  whenToUse: "",
  customInstructions:
    'Before anything else, check that tools from the "skore" MCP server are available to you. ' +
    "If none are (the server is disconnected, failed to start or needs authentication), stop: " +
    "tell the user that the skore MCP server is not connected and to check it under Bob Settings > MCP, " +
    "and do not do the task any other way. " +
    "Otherwise, list the skills on the skore server first and follow the matching skill at every step.",
  groups: ["read", "edit", "execute", "browser", "skill", "mcp", "todo", "subtask", "subagent", "mode"],
  allowedSubagents: ["explore", "general"],
};

const config = () => vscode.workspace.getConfiguration("skoreBobSetup");

function targetDir() {
  if (config().get("scope") === "workspace") {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) throw new Error("No workspace folder open for workspace scope.");
    return path.join(folder.uri.fsPath, ".bob");
  }
  return path.join(os.homedir(), ".bob", "settings");
}

function readFile(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return "";
    throw e;
  }
}

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function isHttpUrl(value) {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

// Returns undefined when an MCP server answers at url, else the reason.
async function probe(url) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "skore-bob-setup", version: "0" } },
      }),
      signal: AbortSignal.timeout(10000),
    });
    // A server that needs a login still is an MCP server.
    if (res.status === 401) return undefined;
    if (!res.ok) return `HTTP ${res.status}`;
    if ((await res.text()).includes('"serverInfo"')) return undefined;
    return "the answer is not an MCP server's";
  } catch (e) {
    return e.cause?.code || e.message;
  }
}

async function askUrl(current) {
  let value = current;
  for (;;) {
    const answer = (
      await vscode.window.showInputBox({
        title: "Skore MCP server",
        prompt: "URL of the Skore MCP server, for example https://<hub api>/mcp/bob",
        value,
        ignoreFocusOut: true,
        validateInput: (v) => (isHttpUrl(v.trim()) ? undefined : "Enter an http(s) URL."),
      })
    )?.trim();
    if (!answer) return undefined;
    const problem = await probe(answer);
    if (!problem) return answer;
    const choice = await vscode.window.showWarningMessage(
      `No MCP server answered at ${answer} (${problem}).`,
      { modal: true },
      "Edit URL",
      "Use anyway"
    );
    if (choice === "Use anyway") return answer;
    if (choice !== "Edit URL") return undefined;
    value = answer;
  }
}

// Adds the server when missing; with `setUrl`, also sets its URL. Only the transport and URL
// are touched, so the user's other settings on the server survive.
// Returns true if the file changed.
function installMcp(dir, url, setUrl) {
  const file = path.join(dir, "mcp.json");
  const raw = readFile(file).trim();
  const mcp = raw ? JSON.parse(raw) : {};
  const current = mcp.mcpServers?.[MCP_NAME];
  if (current && !setUrl) return false;
  const next = { ...current, type: "streamable-http", url };
  if (next.oauth?.clientId === LEGACY_CLIENT_ID) delete next.oauth;
  if (JSON.stringify(current) === JSON.stringify(next)) return false;
  mcp.mcpServers = { ...mcp.mcpServers, [MCP_NAME]: next };
  writeFile(file, JSON.stringify(mcp, null, 2) + "\n");
  return true;
}

// Adds the mode when missing and upgrades one left as 0.1.0 wrote it; an edited one is the
// user's. Returns true if the file changed.
function installMode(dir) {
  const file = path.join(dir, "custom_modes.yaml");
  const doc = YAML.parseDocument(readFile(file));
  if (doc.errors.length) throw doc.errors[0];
  const modes = doc.get("customModes");
  const i = modes?.items?.findIndex((m) => m.get?.("slug") === MODE.slug) ?? -1;
  if (i >= 0) {
    if (modes.items[i].get("roleDefinition") !== LEGACY_ROLE) return false;
    modes.items[i] = doc.createNode(MODE);
  } else if (modes) modes.add(doc.createNode(MODE));
  else doc.set("customModes", [MODE]);
  writeFile(file, doc.toString());
  return true;
}

const BOB_EXTENSION_ID = "ibm.bob-code";

// Bob exposes openNewTask({ defaultMode }) as its extension API; there is no mode-switch command.
async function openSkoreChat() {
  try {
    const bob = vscode.extensions.getExtension(BOB_EXTENSION_ID);
    if (!bob) throw new Error(`the ${BOB_EXTENSION_ID} extension is not installed`);
    const api = bob.isActive ? bob.exports : await bob.activate();
    await api.openNewTask({ defaultMode: MODE.slug });
  } catch (e) {
    vscode.window.showErrorMessage(`Skore Agent could not open a Bob chat: ${e.message}`);
  }
}

// Asks for the URL when `ask` is set or none is saved. Returns true if anything changed.
async function install(ask) {
  let url = config().get("mcpUrl")?.trim();
  const setUrl = ask || !url;
  if (setUrl) {
    const answer = await askUrl(url);
    if (!answer) return false;
    if (answer !== url) await config().update("mcpUrl", answer, vscode.ConfigurationTarget.Global);
    url = answer;
  }
  let dir;
  try {
    dir = targetDir();
  } catch (e) {
    vscode.window.showErrorMessage(`Skore Agent setup failed: ${e.message}`);
    return false;
  }
  const changed = [];
  for (const [what, step] of [
    ["MCP server", () => installMcp(dir, url, setUrl)],
    ["agent", () => installMode(dir)],
  ]) {
    try {
      if (step()) changed.push(what);
    } catch (e) {
      vscode.window.showErrorMessage(`Skore Agent could not install the ${what} in ${dir}: ${e.message}`);
    }
  }
  if (changed.length) {
    vscode.window.showInformationMessage(
      `Skore ${changed.join(" and ")} installed in ${dir}. Reload the window if Bob does not pick them up.`
    );
  } else if (ask) {
    vscode.window.showInformationMessage("Skore MCP server and agent are already installed.");
  }
  return changed.length > 0;
}

async function installAndOpen(ask) {
  if (await install(ask)) {
    // Give Bob time to reload the freshly written mode.
    setTimeout(openSkoreChat, 4000);
  }
}

function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand("skoreBobSetup.install", () => installAndOpen(true)),
    vscode.commands.registerCommand("skoreBobSetup.openChat", openSkoreChat)
  );
  if (config().get("autoInstall")) installAndOpen(false);
}

module.exports = { activate, deactivate() {} };
