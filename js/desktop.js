// Desktop (Electron) features. In a plain browser `desktop` is null and nothing here runs.
// The desktop shell (emdb-predep-desktop) exposes window.emdbDesktop through its preload
// script; every action that touches files, Python or OneDep runs in the main process.

export const desktop = window.emdbDesktop || null;

// Remember where picked or dropped files live, so the Python tools can open them.
export function rememberPaths(state, files) {
  if (!desktop) return;
  state.paths ??= {};
  for (const f of files) {
    const p = desktop.pathFor(f);
    if (p) state.paths[f.name] = p;
  }
}

// The spec with file names replaced by full paths. `missing` lists names with no known path
// (e.g. restored from a draft saved in a browser): pick those files again.
export function desktopSpec(spec, state) {
  const out = structuredClone(spec);
  const missing = [];
  const resolve = (name) => {
    if (!name) return name;
    const p = state.paths?.[name];
    if (!p) missing.push(name);
    return p || name;
  };
  for (const [k, v] of Object.entries(out.files || {})) {
    out.files[k] = Array.isArray(v) ? v.map(resolve) : resolve(v);
  }
  return { spec: out, missing };
}

const LEVEL = { error: "error", warning: "warning", info: "info" };

function findingsList(h, findings) {
  if (!findings?.length) return h("p", { class: "msg" }, "No findings.");
  const order = { error: 0, warning: 1, info: 2 };
  return h("div", { class: "findings" }, [...findings].sort((a, b) => (order[a.level] ?? 3) - (order[b.level] ?? 3))
    .map((f) => h("div", { class: `msg ${LEVEL[f.level] || ""}` }, h("code", {}, f.check), " ", f.message)));
}

export function desktopPanel(h, { spec, state, onState }) {
  const { spec: dspec, missing } = desktopSpec(spec, state);
  const out = h("div", { class: "desk-out" });
  const statusLine = h("p", { class: "help" }, "Checking the Python tools…");
  const busy = (btn, label, fn) => async () => {
    const all = panel.querySelectorAll("button");
    all.forEach((b) => (b.disabled = true));
    const old = btn.textContent;
    btn.textContent = label;
    try { await fn(); } catch (err) { out.replaceChildren(h("p", { class: "msg error" }, String(err.message || err))); }
    finally { btn.textContent = old; all.forEach((b) => (b.disabled = false)); refreshStatus(); }
  };
  const show = (title, res, extra) => {
    if (!res.ok) { out.replaceChildren(h("h4", {}, title), h("p", { class: "msg error" }, `${res.type}: ${res.error}`)); return; }
    out.replaceChildren(h("h4", {}, title), extra || null, findingsList(h, res.result.findings));
  };

  const btn = (label, fn, cls) => { const b = h("button", { type: "button", class: cls || "" }, label); b.onclick = busy(b, "Working…", () => fn(b)); return b; };
  const checks = btn("Run all checks", async () => {
    const res = await desktop.run("plan", dspec, { map_checks: true });
    show("Checks (spec, OneDep required files, maps and model)", res,
      res.ok ? h("p", { class: "help" }, `${res.result.files.length} files: ` + res.result.files.map((f) => `${f.type}${f.exists ? "" : " (MISSING)"}`).join(", ")) : null);
  });
  const metaCif = btn("Save metadata mmCIF…", async () => {
    const res = await desktop.writeCif(dspec, { merge: false });
    if (res?.cancelled) return;
    show("Metadata mmCIF", res, res.ok ? h("p", { class: "msg" }, "Saved ", h("code", {}, res.result.out), " ", revealBtn(res.result.out)) : null);
  });
  const modelCif = dspec.files?.model ? btn("Save model + metadata mmCIF…", async () => {
    const res = await desktop.writeCif(dspec, { merge: true });
    if (res?.cancelled) return;
    show("Model with metadata", res, res.ok ? h("p", { class: "msg" }, "Saved ", h("code", {}, res.result.out), " ", revealBtn(res.result.out),
      h("br"), "Upload this file as the model on OneDep's File upload page.") : null);
  }) : null;
  const deposit = btn("Deposit via the OneDep API…", async () => {
    const res = await desktop.submit(dspec);
    if (res?.cancelled) { out.replaceChildren(h("p", { class: "help" }, "Deposit cancelled; nothing was uploaded.")); return; }
    if (!res.ok) return show("Deposit", res);
    const r = res.result;
    if (!r.submitted) return show(`Not submitted to ${r.host}: local checks report errors`, res);
    state.depositions ??= [];
    state.depositions.push({ dep_id: r.dep_id, session_id: r.session_id, host: r.host, site_url: r.site_url, at: Date.now() });
    onState();
    show(`Deposition ${r.dep_id} on ${r.host}`, res, h("div", {},
      h("p", { class: r.error ? "msg error" : "msg" }, `Status: ${r.status}`),
      r.site_url ? h("p", {}, "Continue in OneDep: ", h("a", { href: r.site_url, target: "_blank", rel: "noopener" }, r.site_url)) : null));
  }, "primary");
  const revealBtn = (p) => h("button", { class: "small", type: "button", onclick: () => desktop.reveal(p) }, "show in folder");

  const mockBox = h("input", { type: "checkbox" });
  const mockLabel = h("label", { class: "inline", title: "Send deposits to a local stand-in for the OneDep API on this computer instead of wwPDB" },
    mockBox, " Rehearse: deposit to the local mock (nothing goes to wwPDB)");
  mockBox.onchange = async () => {
    mockBox.disabled = true;
    try {
      const res = mockBox.checked ? await desktop.mock.start() : await desktop.mock.stop();
      if (!res.ok) { out.replaceChildren(h("p", { class: "msg error" }, res.error)); mockBox.checked = false; }
    } finally { mockBox.disabled = false; refreshStatus(); }
  };
  const pyBtn = h("button", { class: "small", type: "button", onclick: async () => { await desktop.settings.choosePython(); refreshStatus(); } }, "choose Python…");

  async function refreshStatus() {
    const s = await desktop.status();
    mockBox.checked = !!s.mock;
    if (!s.python) {
      statusLine.replaceChildren(h("span", { class: "msg error" }, "No Python with emdb-predep found. "), pyBtn,
        h("div", {}, "Install it with ", h("code", {}, "pip install \"emdb-predep[deposit]\""), " (from the emdb-predep repo) and choose that Python."));
      [checks, metaCif, modelCif, deposit].forEach((b) => b && (b.disabled = true));
      return;
    }
    statusLine.replaceChildren(`emdb-predep ${s.python.version} · Python ${s.python.python_version} · `,
      h("code", {}, s.python.python), " ", pyBtn, h("br"),
      "Deposits go to: ", h("strong", { class: s.mock ? "" : "prod" }, s.host || "(onedep_lib not installed)"),
      s.mock ? " (local mock)" : "");
    deposit.disabled = !s.python.onedep_lib;
  }

  const panel = h("div", { class: "desktop-panel" },
    h("h4", {}, "Desktop tools"),
    statusLine,
    missing.length ? h("p", { class: "msg warning" }, `Pick these files again so the app knows where they are: ${missing.join(", ")}`) : null,
    h("div", { class: "actions" }, checks, metaCif, modelCif, deposit),
    mockLabel,
    state.depositions?.length ? h("details", {}, h("summary", {}, `Earlier deposits from this draft (${state.depositions.length})`),
      h("ul", {}, state.depositions.map((d) => h("li", {}, `${d.dep_id} on ${d.host} `,
        h("button", { class: "small", type: "button", onclick: async () => {
          const r = await desktop.depositStatus(d.session_id, d.host);
          out.replaceChildren(h("p", { class: r.ok ? "msg" : "msg error" }, r.ok ? `${d.dep_id}: ${r.result.status}` : r.error));
        } }, "status"))))) : null,
    out);
  refreshStatus();
  return panel;
}
