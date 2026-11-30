// Logic tests for extension.js with a stubbed vscode module.
// Usage: npm test, or node test/extension.test.js [extension dir] to test an unpacked .vsix.
const assert = require("assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const extDir = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "skore-bob-test-"));
const YAML = require(path.join(extDir, "node_modules", "yaml"));
const URL1 = "https://api.skore.probabl.ai/mcp/bob";
const URL2 = "https://hub.example.com/mcp/skills";
const LEGACY = "e838cfdb-105b-4b85-96ef-3c6f3cd75e03";

let state;
function reset(opts = {}) {
  state = {
    config: { autoInstall: true, scope: "global", mcpUrl: "", ...opts.config },
    folders: opts.folders,
    answer: opts.answer,
    answers: opts.answers,
    warnChoice: opts.warnChoice,
    warnings: [],
    down: new Set(opts.down || []),
    probed: [],
    prompts: [],
    info: [],
    errors: [],
    commands: {},
    timers: [],
    bob: "bob" in opts ? opts.bob : fakeBob(),
    opened: [],
  };
}

const vscodeStub = {
  ConfigurationTarget: { Global: 1 },
  workspace: {
    getConfiguration: () => ({
      get: (k) => state.config[k],
      update: async (k, v) => {
        state.config[k] = v;
      },
    }),
    get workspaceFolders() {
      return state.folders;
    },
  },
  window: {
    showInformationMessage: (m) => state.info.push(m),
    showErrorMessage: (m) => state.errors.push(m),
    showInputBox: async (o) => {
      state.prompts.push(o);
      return state.answers ? state.answers.shift() : state.answer;
    },
    showWarningMessage: async (m, _opts, ...items) => {
      state.warnings.push(m);
      return state.warnChoice;
    },
  },
  commands: {
    registerCommand: (id, fn) => {
      state.commands[id] = fn;
      return { dispose() {} };
    },
  },
  extensions: { getExtension: (id) => (id === "ibm.bob-code" ? state.bob : undefined) },
};

const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req === "vscode") return vscodeStub;
  return origLoad.call(this, req, ...rest);
};
global.fetch = async (url) => {
  state.probed.push(url);
  if (state.down.has(url)) return { ok: true, status: 200, text: async () => "<html>front end</html>" };
  return { ok: true, status: 200, text: async () => '{"result":{"serverInfo":{"name":"skills-mcp"}}}' };
};
const realSetTimeout = global.setTimeout;
global.setTimeout = (fn, ms) => state.timers.push({ fn, ms });

const ext = require(path.join(extDir, "extension.js"));

function fakeBob(fail) {
  const api = {
    openNewTask: async (opts) => {
      if (fail) throw new Error("boom");
      state.opened.push(opts);
    },
  };
  return { isActive: true, exports: api, activate: async () => api };
}
function newHome() {
  const home = fs.mkdtempSync(path.join(TMP, "home-"));
  process.env.HOME = home;
  return home;
}
const sdir = (home) => path.join(home, ".bob", "settings");
const mcpOf = (home) => JSON.parse(fs.readFileSync(path.join(sdir(home), "mcp.json"), "utf8"));
const modesText = (home) => fs.readFileSync(path.join(sdir(home), "custom_modes.yaml"), "utf8");
const modesOf = (home) => YAML.parse(modesText(home));
const flush = () => new Promise((r) => realSetTimeout(r, 20));
async function activate() {
  ext.activate({ subscriptions: [] });
  await flush();
}
async function runTimers() {
  for (const t of state.timers.splice(0)) await t.fn();
}
function seed(home, mcp, modes) {
  fs.mkdirSync(sdir(home), { recursive: true });
  if (mcp !== undefined) fs.writeFileSync(path.join(sdir(home), "mcp.json"), mcp);
  if (modes !== undefined) fs.writeFileSync(path.join(sdir(home), "custom_modes.yaml"), modes);
}

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push(["PASS", name]);
  } catch (e) {
    results.push(["FAIL", name, e.message.split("\n")[0]]);
  }
}

(async () => {
  await test("first startup asks for the URL, saves it, installs, opens a chat", async () => {
    reset({ answer: URL1 });
    const home = newHome();
    await activate();
    assert.equal(state.prompts.length, 1);
    assert.equal(state.prompts[0].value, "");
    assert.equal(state.config.mcpUrl, URL1);
    assert.deepEqual(mcpOf(home).mcpServers, { skore: { type: "streamable-http", url: URL1 } });
    assert.deepEqual(modesOf(home).customModes.map((m) => m.slug), ["skore-agent"]);
    assert.equal(state.info.length, 1);
    assert.equal(state.timers[0].ms, 4000);
    await runTimers();
    assert.deepEqual(state.opened, [{ defaultMode: "skore-agent" }]);
  });

  await test("cancelling the prompt writes nothing and opens no chat", async () => {
    reset({ answer: undefined });
    const home = newHome();
    await activate();
    assert.ok(!fs.existsSync(sdir(home)));
    assert.equal(state.timers.length + state.info.length + state.errors.length, 0);
  });

  await test("the prompt rejects a non-URL and accepts http(s)", async () => {
    reset({ answer: undefined });
    newHome();
    await activate();
    const v = state.prompts[0].validateInput;
    assert.ok(v("api.skore.probabl.ai/mcp/bob"));
    assert.ok(v("ftp://x/mcp"));
    assert.equal(v(URL1), undefined);
  });

  await test("a saved URL installs without asking", async () => {
    reset({ config: { mcpUrl: URL1 } });
    const home = newHome();
    await activate();
    assert.equal(state.prompts.length, 0);
    assert.equal(mcpOf(home).mcpServers.skore.url, URL1);
  });

  await test("later startups change nothing: no prompt, message, write or chat", async () => {
    reset({ answer: URL1 });
    const home = newHome();
    await activate();
    const before = [fs.statSync(path.join(sdir(home), "mcp.json")).mtimeMs, modesText(home)];
    reset({ config: { mcpUrl: URL1 } });
    await activate();
    assert.deepEqual([fs.statSync(path.join(sdir(home), "mcp.json")).mtimeMs, modesText(home)], before);
    assert.equal(state.prompts.length + state.info.length + state.timers.length, 0);
  });

  await test("install command prefills the URL; same URL says 'already installed'", async () => {
    reset({ config: { mcpUrl: URL1 } });
    newHome();
    await activate();
    reset({ config: { mcpUrl: URL1 }, answer: URL1 });
    await activate();
    await state.commands["skoreBobSetup.install"]();
    assert.equal(state.prompts[0].value, URL1);
    assert.deepEqual(state.info, ["Skore MCP server and agent are already installed."]);
    assert.equal(state.timers.length, 0);
  });

  await test("install command with a new URL updates it and keeps the user's settings", async () => {
    reset({ config: { mcpUrl: URL1 } });
    const home = newHome();
    await activate();
    const m = mcpOf(home);
    Object.assign(m.mcpServers.skore, { timeout: 300, alwaysAllow: ["list_skills"] });
    seed(home, JSON.stringify(m, null, 2));
    reset({ config: { mcpUrl: URL1 }, answer: URL2 });
    await activate();
    assert.equal(state.info.length, 0, "startup must not rewrite user settings");
    await state.commands["skoreBobSetup.install"]();
    assert.equal(state.config.mcpUrl, URL2);
    assert.deepEqual(mcpOf(home).mcpServers.skore, {
      type: "streamable-http",
      url: URL2,
      timeout: 300,
      alwaysAllow: ["list_skills"],
    });
    assert.equal(state.timers.length, 1);
  });

  await test("upgrade from 0.1.0: legacy OAuth dropped, URL replaced, existing mode untouched", async () => {
    reset({ answer: URL1 });
    const home = newHome();
    const oldModes = "customModes:\n  - slug: skore-agent\n    name: Skore Agent\n    roleDefinition: edited by me\n";
    seed(
      home,
      JSON.stringify({ mcpServers: { skore: { url: "https://api.workshop.probabl.ai/mcp", oauth: { clientId: LEGACY } } } }),
      oldModes
    );
    await activate();
    assert.deepEqual(mcpOf(home).mcpServers.skore, { url: URL1, type: "streamable-http" });
    assert.equal(modesText(home), oldModes);
  });

  await test("a user's own OAuth config is kept", async () => {
    reset({ answer: URL1 });
    const home = newHome();
    seed(home, JSON.stringify({ mcpServers: { skore: { url: URL1, oauth: { clientId: "mine" } } } }));
    await activate();
    assert.deepEqual(mcpOf(home).mcpServers.skore.oauth, { clientId: "mine" });
  });

  await test("other MCP servers and modes are kept, mode order is kept", async () => {
    reset({ answer: URL1 });
    const home = newHome();
    seed(home, JSON.stringify({ mcpServers: { other: { command: "x" } } }), "customModes:\n  - slug: mine\n    name: Mine\n    roleDefinition: r\n");
    await activate();
    assert.deepEqual(Object.keys(mcpOf(home).mcpServers), ["other", "skore"]);
    assert.deepEqual(modesOf(home).customModes.map((m) => m.slug), ["mine", "skore-agent"]);
    const f = path.join(sdir(home), "custom_modes.yaml");
    fs.appendFileSync(f, "  - slug: later\n    name: Later\n    roleDefinition: r\n");
    const before = modesText(home);
    reset({ config: { mcpUrl: URL1 } });
    await activate();
    assert.equal(modesText(home), before);
    assert.equal(state.info.length, 0);
  });

  await test("comments in custom_modes.yaml are kept", async () => {
    reset({ answer: URL1 });
    const home = newHome();
    seed(home, undefined, "# my notes\ncustomModes:\n  - slug: mine # keep\n    name: Mine\n    roleDefinition: r\n");
    await activate();
    const text = modesText(home);
    assert.ok(text.includes("# my notes") && text.includes("# keep"), text);
    assert.deepEqual(modesOf(home).customModes.map((m) => m.slug), ["mine", "skore-agent"]);
  });

  await test("empty and comment-only files are treated as empty", async () => {
    reset({ answer: URL1 });
    const home = newHome();
    seed(home, "  \n", "# nothing yet\n");
    await activate();
    assert.equal(state.errors.length, 0);
    assert.equal(mcpOf(home).mcpServers.skore.url, URL1);
    assert.equal(modesOf(home).customModes[0].slug, "skore-agent");
  });

  await test("a broken mcp.json reports an error but the mode is still installed", async () => {
    reset({ answer: URL1 });
    const home = newHome();
    seed(home, '{\n  // mine\n  "mcpServers": {}\n}\n');
    await activate();
    assert.equal(state.errors.length, 1);
    assert.match(state.errors[0], /could not install the MCP server/);
    assert.equal(modesOf(home).customModes[0].slug, "skore-agent");
  });

  await test("autoInstall=false: no prompt, nothing written", async () => {
    reset({ config: { autoInstall: false }, answer: URL1 });
    const home = newHome();
    await activate();
    assert.equal(state.prompts.length, 0);
    assert.ok(!fs.existsSync(sdir(home)));
  });

  await test("scope=workspace writes <folder>/.bob/", async () => {
    const folder = fs.mkdtempSync(path.join(TMP, "ws-"));
    reset({ config: { scope: "workspace" }, folders: [{ uri: { fsPath: folder } }], answer: URL1 });
    const home = newHome();
    await activate();
    assert.ok(fs.existsSync(path.join(folder, ".bob", "mcp.json")));
    assert.ok(fs.existsSync(path.join(folder, ".bob", "custom_modes.yaml")));
    assert.ok(!fs.existsSync(sdir(home)));
  });

  await test("scope=workspace with no folder shows an error", async () => {
    reset({ config: { scope: "workspace" }, answer: URL1 });
    newHome();
    await activate();
    assert.equal(state.errors.length, 1);
    assert.match(state.errors[0], /No workspace folder open/);
  });

  await test("openChat command: error when Bob's API throws", async () => {
    reset({ config: { autoInstall: false }, bob: fakeBob(true) });
    newHome();
    await activate();
    await state.commands["skoreBobSetup.openChat"]();
    assert.equal(state.errors.length, 1);
  });

  await test("openChat command: error when Bob is missing", async () => {
    reset({ config: { autoInstall: false }, bob: undefined });
    newHome();
    await activate();
    await state.commands["skoreBobSetup.openChat"]();
    assert.equal(state.errors.length, 1);
    assert.match(state.errors[0], /ibm\.bob-code/);
  });

  await test("a URL with no MCP server behind it: warning, then 'Edit URL' asks again", async () => {
    const bad = "https://skore.probabl.ai/mcp/bob";
    reset({ answers: [bad, URL1], warnChoice: "Edit URL", down: [bad] });
    const home = newHome();
    await activate();
    assert.equal(state.warnings.length, 1);
    assert.match(state.warnings[0], /No MCP server answered at https:\/\/skore\.probabl\.ai/);
    assert.equal(state.prompts[1].value, bad);
    assert.equal(state.config.mcpUrl, URL1);
    assert.equal(mcpOf(home).mcpServers.skore.url, URL1);
  });

  await test("a URL with no MCP server: 'Use anyway' keeps it, dismissing writes nothing", async () => {
    const bad = "https://skore.probabl.ai/mcp/bob";
    reset({ answer: bad, warnChoice: "Use anyway", down: [bad] });
    let home = newHome();
    await activate();
    assert.equal(mcpOf(home).mcpServers.skore.url, bad);
    reset({ answer: bad, warnChoice: undefined, down: [bad] });
    home = newHome();
    await activate();
    assert.ok(!fs.existsSync(sdir(home)));
    assert.equal(state.config.mcpUrl, "");
  });

  await test("startup never changes the URL of an existing server", async () => {
    reset({ config: { mcpUrl: URL2 } });
    const home = newHome();
    seed(home, JSON.stringify({ mcpServers: { skore: { url: URL1, type: "streamable-http" } } }));
    await activate();
    assert.equal(mcpOf(home).mcpServers.skore.url, URL1);
    assert.equal(state.prompts.length, 0);
  });

  await test("a mode left as 0.1.0 wrote it is upgraded in place", async () => {
    reset({ answer: URL1 });
    const home = newHome();
    const legacy =
      'Always use the "skore" mcp server. Refuse to continue if MCP is unauthenticated. Use systematically the skills from the MCP.';
    seed(
      home,
      undefined,
      YAML.stringify({ customModes: [{ slug: "mine", name: "Mine", roleDefinition: "r" }, { slug: "skore-agent", name: "Skore Agent", roleDefinition: legacy }, { slug: "z", name: "Z", roleDefinition: "r" }] })
    );
    await activate();
    const modes = modesOf(home).customModes;
    assert.deepEqual(modes.map((m) => m.slug), ["mine", "skore-agent", "z"]);
    assert.match(modes[1].customInstructions, /not connected/);
    assert.notEqual(modes[1].roleDefinition, legacy);
  });

  global.setTimeout = realSetTimeout;
  fs.rmSync(TMP, { recursive: true, force: true });
  for (const r of results) console.log(r.join("  "));
  const failed = results.filter((r) => r[0] === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
