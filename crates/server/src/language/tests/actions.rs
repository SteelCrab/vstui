//! Code actions, signature help, highlights, workspace symbols, selection
//! ranges and range and on-type formatting against the fake server.

use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Instant;

use super::*;

fn edit(line: u32, a: u32, b: u32, text: &str) -> Value {
    json!({"range": range(line, a, b), "newText": text})
}

/// The fake with `extra` capabilities, and its own answers before the
/// standard ones.
fn with_caps(extra: Value, f: impl Fn(&Value, &mut Vec<Value>) -> Option<bool> + Send + Sync + 'static) -> Handler {
    handler(move |m, out| {
        if method(m) == "initialize" {
            let mut caps = capabilities();
            for (k, v) in extra.as_object().expect("server capabilities object") {
                caps[k] = v.clone();
            }
            out.push(reply(m, json!({"capabilities": caps})));
            return Some(true);
        }
        f(m, out)
    })
}

fn code_action_server() -> Handler {
    let caps = json!({
        "codeActionProvider": {"codeActionKinds": ["quickfix", "source.organizeImports"], "resolveProvider": true},
        "executeCommandProvider": {"commands": ["fake.run"]},
    });
    with_caps(caps, |m, out| {
        let uri = m["params"]["textDocument"]["uri"].clone();
        match method(m) {
            "textDocument/didOpen" => {
                let diagnostic = json!({"range": range(0, 4, 7), "message": "unused", "severity": 2, "data": {"fix": 1}});
                let far = json!({"range": range(5, 0, 1), "message": "far away", "severity": 1});
                let params = json!({"uri": uri, "diagnostics": [diagnostic, far]});
                out.push(json!({"jsonrpc": "2.0", "method": "textDocument/publishDiagnostics", "params": params}));
                Some(true)
            }
            "textDocument/codeAction" => {
                let actions = json!([
                    {"title": "Rename to bar", "kind": "quickfix", "isPreferred": true, "edit": {"changes": {uri.as_str().expect("expected a string in the protocol message"): [edit(0, 4, 7, "bar")]}}},
                    {"title": "Organize Imports", "kind": "source.organizeImports", "data": {"uri": uri}},
                    {"title": "Run it", "command": "fake.run", "arguments": [uri, "two"]},
                    {"title": "Extract", "kind": "refactor.extract", "disabled": {"reason": "Select an expression"}},
                    {"title": "Show", "kind": "quickfix", "command": {"title": "Show", "command": "client.show", "arguments": [3]}},
                ]);
                out.push(reply(m, actions));
                Some(true)
            }
            "codeAction/resolve" => {
                let mut action = m["params"].clone();
                // The action comes back as it was given, `data` and all.
                if let Some(target) = action["data"]["uri"].as_str() {
                    let change = json!({"textDocument": {"uri": target, "version": null}, "edits": [edit(0, 0, 0, "use x;\n")]});
                    action["edit"] = json!({"documentChanges": [change]});
                }
                out.push(reply(m, action));
                Some(true)
            }
            "workspace/executeCommand" => {
                // The command edits the document through the client first.
                let target = m["params"]["arguments"][0].as_str().unwrap_or("");
                let change = json!({"changes": {target: [edit(0, 0, 0, "// ran\n")]}});
                out.push(json!({"jsonrpc": "2.0", "id": "edit-1", "method": "workspace/applyEdit", "params": {"edit": change}}));
                out.push(reply(m, Value::Null));
                Some(true)
            }
            _ => None,
        }
    })
}

#[test]
fn code_actions_send_diagnostics_and_kinds_and_apply_edits_commands_and_resolves() {
    let mut h = H::new(&[("a.rs", "let foo = 1;\nfoo;\n\n\n\nx\n")], code_action_server());
    let id = h.open("a.rs");
    h.note("language/diagnostics", |p| p["problems"].as_array().is_some_and(|p| p.len() == 2));
    h.select(id, 0, 5);
    let listed = h.call("language/codeActions", json!({"bufferId": id, "trigger": "invoke"}));
    let asked = h.received("textDocument/codeAction", 1)["params"].clone();
    assert_eq!(asked["range"], range(0, 5, 5));
    assert_eq!(asked["context"]["triggerKind"], 1);
    let diagnostics = asked["context"]["diagnostics"].as_array().expect("expected an array in the protocol message");
    assert_eq!(diagnostics.len(), 1, "only the problems at the range: {diagnostics:?}");
    assert_eq!(diagnostics[0]["data"], json!({"fix": 1}), "as the server sent them");
    assert!(asked["context"].get("only").is_none());
    let titles: Vec<&str> = listed["actions"]
        .as_array()
        .expect("expected an array in the protocol message")
        .iter()
        .map(|a| a["title"].as_str().expect("expected a string in the protocol message"))
        .collect();
    assert_eq!(titles, ["Rename to bar", "Organize Imports", "Run it", "Extract", "Show"]);
    assert_eq!(listed["actions"][0]["preferred"], true);
    assert_eq!(listed["actions"][3]["disabled"], "Select an expression");
    let result_id = listed["resultId"].clone();

    // `only`: the server is told, and what it gives besides is left out.
    let source = h.call("language/codeActions", json!({"bufferId": id, "trigger": "auto", "only": ["source"]}));
    let asked = h.received("textDocument/codeAction", 2)["params"].clone();
    assert_eq!((asked["context"]["only"].clone(), asked["context"]["triggerKind"].clone()), (json!(["source"]), json!(2)));
    assert_eq!(source["actions"].as_array().expect("expected an array in the protocol message").len(), 1);
    assert_eq!(source["actions"][0]["title"], "Organize Imports");

    // A disabled action is not applied.
    let refused = h.call("language/codeActionApply", json!({"resultId": result_id, "index": 3}));
    assert_eq!(refused["edit"]["errors"], json!(["Select an expression"]));

    // Its edit.
    let fixed = h.call("language/codeActionApply", json!({"resultId": result_id, "index": 0}));
    assert_eq!(fixed["edit"]["errors"], json!([]));
    assert_eq!(texts(&fixed["edit"]["buffers"][0])[0], "let bar = 1;");

    // Resolved first: it had no edit.
    let organized = h.call("language/codeActionApply", json!({"resultId": source["resultId"], "index": 0}));
    assert_eq!(h.received("codeAction/resolve", 1)["params"]["title"], "Organize Imports");
    assert_eq!(texts(&organized["edit"]["buffers"][0])[..2], ["use x;", "let bar = 1;"]);

    // A command the server offers runs there; its edit comes as the server's request.
    let ran = h.call("language/codeActionApply", json!({"resultId": result_id, "index": 2}));
    let run = h.received("workspace/executeCommand", 1)["params"].clone();
    assert_eq!(run, json!({"command": "fake.run", "arguments": [h.uri("a.rs"), "two"]}));
    assert!(ran.get("command").is_none());
    let edited = h.note("language/edited", |_| true);
    assert_eq!(texts(&edited["buffers"][0])[0], "// ran");
    assert_eq!(h.answer(json!("edit-1"))["result"], json!({"applied": true}));

    // One it does not offer is the UI's to run, and the server never hears of it.
    let shown = h.call("language/codeActionApply", json!({"resultId": result_id, "index": 4}));
    assert_eq!(shown["command"], json!({"command": "client.show", "arguments": [3]}));
    assert_eq!(h.count("workspace/executeCommand"), 1);

    // A list that is gone.
    let gone = h.call("language/codeActionApply", json!({"resultId": 9999, "index": 0}));
    assert!(gone["edit"]["errors"][0].as_str().expect("expected a string in the protocol message").contains("no longer"));
}

/// A fake whose one code action has the edit `edit` makes from a function
/// that names a file next to the document asked about, `…/a.rs`.
fn one_action(edit: impl Fn(&dyn Fn(&str) -> String) -> Value + Send + Sync + 'static) -> Handler {
    with_caps(json!({"codeActionProvider": true}), move |m, out| {
        (method(m) == "textDocument/codeAction").then(|| {
            let uri = m["params"]["textDocument"]["uri"].as_str().expect("expected a string in the protocol message").to_string();
            let base = uri.strip_suffix("a.rs").expect("fixture URI for a.rs").to_string();
            let file = move |name: &str| format!("{base}{name}");
            out.push(reply(m, json!([{"title": "Do", "kind": "refactor.move", "edit": edit(&file)}])));
            true
        })
    })
}

fn apply_one(h: &mut H, id: u32, allow_outside: bool) -> Value {
    let listed = h.call("language/codeActions", json!({"bufferId": id, "trigger": "invoke"}));
    let params = json!({"resultId": listed["resultId"], "index": 0, "allowOutside": allow_outside});
    h.call("language/codeActionApply", params)["edit"].clone()
}

#[test]
fn workspace_edits_create_rename_and_delete_files_in_order() -> std::io::Result<()> {
    let action = one_action(|file| {
        json!({"documentChanges": [
            {"kind": "create", "uri": file("src/new.rs")},
            {"textDocument": {"uri": file("src/new.rs"), "version": null}, "edits": [edit(0, 0, 0, "fn n() {}\n")]},
            {"kind": "create", "uri": file("keep.rs"), "options": {"ignoreIfExists": true}},
            {"kind": "rename", "oldUri": file("old.rs"), "newUri": file("moved.rs")},
            {"textDocument": {"uri": file("moved.rs"), "version": null}, "edits": [edit(0, 0, 0, "// moved\n")]},
            {"kind": "delete", "uri": file("missing.rs"), "options": {"ignoreIfNotExists": true}},
            {"kind": "delete", "uri": file("gone.rs")},
            {"kind": "delete", "uri": file("full")},
            {"kind": "create", "uri": file("never.rs")},
        ]})
    });
    let files = [("a.rs", "x\n"), ("keep.rs", "keep\n"), ("old.rs", "old\n"), ("gone.rs", "gone\n"), ("full/f.rs", "f\n")];
    let mut h = H::new(&files, action);
    let id = h.open("a.rs");
    let old = h.open("old.rs");
    let done = apply_one(&mut h, id, false);
    // The folder `full` has a file: deleting it needs `recursive`, and the edit stops there.
    assert_eq!(done["errors"].as_array().expect("expected an array in the protocol message").len(), 1, "{done}");
    assert!(h.root.join("full/f.rs").exists());
    assert!(!h.root.join("never.rs").exists(), "nothing after a failure happens");
    assert_eq!(done["files"], 3, "created src/new.rs, renamed old.rs, deleted gone.rs; keep.rs was left alone");
    assert_eq!(std::fs::read_to_string(h.root.join("keep.rs"))?, "keep\n");
    assert_eq!(std::fs::read_to_string(h.root.join("src/new.rs"))?, "", "the new file's text is unsaved");
    assert!(!h.root.join("old.rs").exists() && !h.root.join("gone.rs").exists());
    assert_eq!(std::fs::read_to_string(h.root.join("moved.rs"))?, "old\n");
    let buffers = done["buffers"].as_array().expect("expected an array in the protocol message");
    let new = buffers
        .iter()
        .find(|b| b["path"].as_str().expect("expected a string in the protocol message").ends_with("new.rs"))
        .expect("new file buffer");
    assert_eq!((texts(new)[0].as_str(), &new["dirty"]), ("fn n() {}", &json!(true)));
    let moved = buffers.iter().find(|b| b["bufferId"] == old).expect("buffer for the renamed file");
    assert!(
        moved["path"].as_str().expect("expected a string in the protocol message").ends_with("moved.rs"),
        "the open buffer follows its file: {moved}"
    );
    assert_eq!(texts(moved)[..2], ["// moved", "old"]);
    // Its language server hears of the move as a close and an open.
    let closed = h.received("textDocument/didClose", 1);
    assert_eq!(closed["params"]["textDocument"]["uri"], h.uri("old.rs"));
    let moved_uri = h.uri("moved.rs");
    h.wait_for("the moved file opened", |r| {
        r.iter().any(|m| method(m) == "textDocument/didOpen" && m["params"]["textDocument"]["uri"] == moved_uri.as_str())
    });
    Ok(())
}

#[cfg(unix)]
#[test]
fn file_operations_outside_the_workspace_wait_for_the_person() -> std::io::Result<()> {
    let elsewhere = tempfile::tempdir()?;
    let action = one_action(|file| json!({"documentChanges": [{"kind": "create", "uri": file("link/made.rs")}]}));
    let mut h = H::new(&[("a.rs", "x\n")], action);
    // A link in the workspace to a folder outside it.
    std::os::unix::fs::symlink(elsewhere.path(), h.root.join("link"))?;
    let id = h.open("a.rs");
    let asked = apply_one(&mut h, id, false);
    let outside = asked["outside"].as_array().expect("expected an array in the protocol message");
    assert_eq!(outside.len(), 1);
    assert!(outside[0].as_str().expect("expected a string in the protocol message").ends_with("made.rs"));
    assert!(!elsewhere.path().join("made.rs").exists(), "nothing was done");
    let agreed = apply_one(&mut h, id, true);
    assert_eq!((agreed["errors"].clone(), agreed["files"].clone()), (json!([]), json!(1)));
    assert!(elsewhere.path().join("made.rs").exists());
    Ok(())
}

#[test]
fn text_edits_outside_the_workspace_need_confirmation_before_any_changes() -> std::io::Result<()> {
    let elsewhere = tempfile::tempdir()?;
    let path = elsewhere.path().join("other.rs");
    std::fs::write(&path, "untouched")?;
    let target = uri::from_path(&path);
    let action = one_action(move |file| {
        json!({"documentChanges": [
            {"kind": "create", "uri": file("unused.rs")},
            {"textDocument": {"uri": target}, "edits": [edit(0, 0, 0, "changed")]}
        ]})
    });
    let mut h = H::new(&[("a.rs", "x\n")], action);
    let id = h.open("a.rs");
    let result = apply_one(&mut h, id, false);
    assert_eq!(result["buffers"], json!([]));
    assert!(result["outside"][0].as_str().is_some_and(|s| s.ends_with("other.rs")));
    assert!(!h.root.join("unused.rs").exists());
    Ok(())
}

#[cfg(unix)]
#[test]
fn file_operations_do_not_follow_the_last_link() -> std::io::Result<()> {
    let action = one_action(|file| {
        json!({"documentChanges": [
            {"kind": "delete", "uri": file("linked.rs")},
            {"kind": "create", "uri": file("dangling.rs")}
        ]})
    });
    let mut h = H::new(&[("a.rs", "x\n"), ("target.rs", "keep")], action);
    std::os::unix::fs::symlink("target.rs", h.root.join("linked.rs"))?;
    std::os::unix::fs::symlink("missing.rs", h.root.join("dangling.rs"))?;
    let id = h.open("a.rs");
    let result = apply_one(&mut h, id, false);
    assert_eq!(std::fs::read_to_string(h.root.join("target.rs"))?, "keep");
    assert!(!h.root.join("linked.rs").is_symlink());
    assert!(!h.root.join("missing.rs").exists());
    assert!(result["errors"][0].is_string());
    Ok(())
}

#[test]
fn file_operations_never_overwrite_unless_told() -> std::io::Result<()> {
    let action = one_action(|file| {
        json!({"documentChanges": [
            {"textDocument": {"uri": file("a.rs"), "version": null}, "edits": [edit(0, 0, 0, "1")]},
            {"kind": "rename", "oldUri": file("b.rs"), "newUri": file("c.rs")},
            {"textDocument": {"uri": file("a.rs"), "version": null}, "edits": [edit(0, 0, 0, "2")]},
        ]})
    });
    let mut h = H::new(&[("a.rs", "x\n"), ("b.rs", "b\n"), ("c.rs", "c\n")], action);
    let id = h.open("a.rs");
    let done = apply_one(&mut h, id, false);
    assert!(done["errors"][0].as_str().expect("expected a string in the protocol message").contains("exists"), "{done}");
    assert_eq!(std::fs::read_to_string(h.root.join("c.rs"))?, "c\n");
    assert!(h.root.join("b.rs").exists());
    assert_eq!(texts(&done["buffers"][0])[0], "1x", "what came before the failure stays; nothing after it happens");
    Ok(())
}

#[test]
fn code_actions_do_not_wait_long_for_a_server_that_never_answers() {
    let caps = json!({"codeActionProvider": true, "signatureHelpProvider": {"triggerCharacters": ["("]}});
    let silent = with_caps(caps, |m, _| matches!(method(m), "textDocument/codeAction" | "textDocument/signatureHelp").then_some(true));
    let mut h = H::new(&[("a.rs", "x\n")], silent);
    let id = h.open("a.rs");
    h.received("textDocument/didOpen", 1);
    let started = Instant::now();
    let listed = h.call("language/codeActions", json!({"bufferId": id, "trigger": "invoke"}));
    assert!(started.elapsed() < ANSWER_LIMIT + SLACK, "it waited {:?}", started.elapsed());
    assert_eq!(listed["actions"], json!([]));
    h.note("language/message", |p| {
        p["text"].as_str().expect("expected a string in the protocol message").contains("did not answer in time")
    });
    // The light bulb's and signature help's requests give up without a word.
    let messages = |h: &H| h.lines.iter().filter(|l| l["method"] == "language/message").count();
    let before = messages(&h);
    let auto = h.call("language/codeActions", json!({"bufferId": id, "trigger": "auto"}));
    assert_eq!(auto["actions"], json!([]));
    let help = h.call("language/signatureHelp", json!({"bufferId": id}));
    assert_eq!(help["signatures"], json!([]));
    assert_eq!(messages(&h), before);
    // A newer light bulb request makes the older one stale; Quick Fix's is not.
    let quick = h.send("language/codeActions", json!({"bufferId": id, "trigger": "invoke"}));
    let first = h.send("language/codeActions", json!({"bufferId": id, "trigger": "auto"}));
    let _second = h.send("language/codeActions", json!({"bufferId": id, "trigger": "auto"}));
    assert_eq!(h.reply(first)["actions"], json!([]));
    assert!(!h.lines.iter().any(|l| l["id"] == quick), "Quick Fix still waits");
    let cancel = h.received("$/cancelRequest", 4)["params"]["id"].clone();
    assert_eq!(cancel, h.received("textDocument/codeAction", 4)["id"]);
}

fn signature_server() -> Handler {
    let caps = json!({"signatureHelpProvider": {"triggerCharacters": ["("], "retriggerCharacters": [","]}});
    with_caps(caps, |m, out| {
        (method(m) == "textDocument/signatureHelp").then(|| {
            let context = &m["params"]["context"];
            let active = if context["triggerCharacter"] == "," { 1 } else { 0 };
            let help = json!({
                "signatures": [
                    {"label": "add(a: i32, b: i32) -> i32", "documentation": {"kind": "markdown", "value": "Adds *two*."},
                     "parameters": [{"label": "a: i32", "documentation": "first"}, {"label": [12, 18]}]},
                    {"label": "add(a: f64)", "parameters": [{"label": "a: f64"}]},
                ],
                "activeSignature": 0,
                "activeParameter": active,
            });
            out.push(reply(m, help));
            true
        })
    })
}

#[test]
fn signature_help_follows_trigger_characters_and_retriggers() {
    let mut h = H::new(&[("a.rs", "add(1, 2)\n")], signature_server());
    let id = h.open("a.rs");
    h.select(id, 0, 4);
    let none = h.call("language/signatureHelp", json!({"bufferId": id, "triggerCharacter": "x"}));
    assert_eq!(none["signatures"], json!([]));
    assert_eq!(h.count("textDocument/signatureHelp"), 0, "not a trigger character");
    let help = h.call("language/signatureHelp", json!({"bufferId": id, "triggerCharacter": "("}));
    let asked = h.received("textDocument/signatureHelp", 1)["params"].clone();
    assert_eq!(asked["position"], json!({"line": 0, "character": 4}));
    assert_eq!(asked["context"], json!({"triggerKind": 2, "triggerCharacter": "(", "isRetrigger": false}));
    let first = &help["signatures"][0];
    assert_eq!(first["label"], "add(a: i32, b: i32) -> i32");
    assert_eq!(first["documentation"], json!({"text": "Adds *two*.", "markdown": true}));
    assert_eq!(first["parameters"][0], json!({"start": 4, "end": 10, "documentation": {"text": "first", "markdown": false}}));
    assert_eq!((first["parameters"][1]["start"].clone(), first["parameters"][1]["end"].clone()), (json!(12), json!(18)));
    assert_eq!((help["activeSignature"].clone(), help["activeParameter"].clone()), (json!(0), json!(0)));
    // A comma is a trigger only while the signatures show.
    h.call("language/signatureHelp", json!({"bufferId": id, "triggerCharacter": ","}));
    assert_eq!(h.count("textDocument/signatureHelp"), 1);
    let params = json!({"bufferId": id, "triggerCharacter": ",", "retrigger": true, "activeSignature": 1});
    let moved = h.call("language/signatureHelp", params);
    assert_eq!(moved["activeParameter"], 1);
    let asked = h.received("textDocument/signatureHelp", 2)["params"]["context"].clone();
    assert_eq!((asked["triggerKind"].clone(), asked["isRetrigger"].clone()), (json!(2), json!(true)));
    assert_eq!(asked["activeSignatureHelp"]["activeSignature"], 1, "the signature the person chose");
    // Asked by the person, and as the text changes.
    h.call("language/signatureHelp", json!({"bufferId": id}));
    assert_eq!(h.received("textDocument/signatureHelp", 3)["params"]["context"]["triggerKind"], 1);
    h.call("language/signatureHelp", json!({"bufferId": id, "retrigger": true}));
    assert_eq!(h.received("textDocument/signatureHelp", 4)["params"]["context"]["triggerKind"], 3);
    // Any other char typed while they show asks again as a change.
    h.call("language/signatureHelp", json!({"bufferId": id, "triggerCharacter": "x", "retrigger": true}));
    let asked = h.received("textDocument/signatureHelp", 5)["params"]["context"].clone();
    assert_eq!((asked["triggerKind"].clone(), asked.get("triggerCharacter")), (json!(3), None));
}

#[test]
fn document_highlights_come_with_their_kinds_and_show_until_an_edit() {
    let server = with_caps(json!({"documentHighlightProvider": true}), |m, out| {
        (method(m) == "textDocument/documentHighlight").then(|| {
            let answer = match m["params"]["position"]["line"].as_u64() {
                Some(0) => json!([{"range": range(0, 4, 5), "kind": 3}, {"range": range(1, 0, 1), "kind": 2}, {"range": range(1, 4, 5)}]),
                _ => Value::Null,
            };
            out.push(reply(m, answer));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "let a = 1;\na + a;\n")], server);
    let id = h.open("a.rs");
    h.select(id, 0, 4);
    let got = h.call("language/documentHighlights", json!({"bufferId": id}));
    let highlights = got["highlights"].as_array().expect("expected an array in the protocol message").clone();
    let kinds: Vec<&str> = highlights.iter().map(|h| h["kind"].as_str().expect("expected a string in the protocol message")).collect();
    assert_eq!(kinds, ["write", "read", "text"]);
    assert_eq!(highlights[1]["range"], json!({"startLine": 1, "start": 0, "endLine": 1, "end": 1}));
    // `null`: none from the server; words stand in.
    h.select(id, 1, 0);
    assert_eq!(h.call("language/documentHighlights", json!({"bufferId": id}))["highlights"], Value::Null);
    let words = h.call("buffer/wordHighlights", json!({"bufferId": id}));
    assert_eq!(words["highlights"].as_array().expect("expected an array in the protocol message").len(), 3);
    // Drawn for their version only, until the text changes.
    let state = h.select(id, 0, 4);
    let version = state["version"].clone();
    let stale = json!({"bufferId": id, "version": 99, "highlights": highlights});
    assert!(h.call("buffer/setHighlights", stale)["frame"]["lines"][0].get("highlights").is_none());
    let drawn = h.call("buffer/setHighlights", json!({"bufferId": id, "version": version, "highlights": highlights}));
    assert_eq!(drawn["frame"]["lines"][0]["highlights"], json!([{"start": 4, "end": 5, "kind": "write"}]));
    assert_eq!(drawn["frame"]["lines"][1]["highlights"].as_array().expect("expected an array in the protocol message").len(), 2);
    let edited = h.command(id, json!({"type": "insert", "text": "b"}));
    assert!(edited["frame"]["lines"][0].get("highlights").is_none());
}

/// Two servers, Rust's and TypeScript's, both the fake.
const TWO_SERVERS: &str = r#"{"vstui.languageServers": {"rust": {"command": ["rust-analyzer"]}, "typescript": {"command": ["tsserver"]}}}"#;

#[test]
fn workspace_symbols_gather_every_server_and_drop_older_queries() {
    let answered = Arc::new(AtomicU32::new(0));
    let count = Arc::clone(&answered);
    // The workspace folder, from `initialize`.
    let root = Arc::new(Mutex::new(String::new()));
    let caps = json!({"workspaceSymbolProvider": {"resolveProvider": true}});
    let server = handler(move |m, out| match method(m) {
        "initialize" => {
            *root.lock().expect("test server root lock") =
                m["params"]["rootUri"].as_str().expect("expected a string in the protocol message").to_string();
            let mut all = capabilities();
            all["workspaceSymbolProvider"] = caps["workspaceSymbolProvider"].clone();
            out.push(reply(m, json!({"capabilities": all})));
            Some(true)
        }
        "workspace/symbol" if m["params"]["query"] == "slow" => Some(true),
        "workspace/symbol" => {
            let base = root.lock().expect("test server root lock").clone();
            let symbol = match count.fetch_add(1, Ordering::SeqCst) % 2 {
                0 => {
                    json!({"name": "Thing", "kind": 5, "containerName": "mod\u{1b}", "location": {"uri": format!("{base}/b.rs"), "range": range(1, 7, 12)}})
                }
                _ => json!({"name": "other", "kind": 12, "location": {"uri": format!("{base}/c.ts")}, "data": 4}),
            };
            out.push(reply(m, json!([symbol])));
            Some(true)
        }
        "workspaceSymbol/resolve" => {
            let mut symbol = m["params"].clone();
            assert_eq!(symbol["data"], 4, "as it was given");
            symbol["location"]["range"] = range(0, 9, 14);
            out.push(reply(m, symbol));
            Some(true)
        }
        _ => None,
    });
    let files = [("a.rs", "x\n"), ("b.rs", "\nstruct Thing;\n"), ("t.ts", "y\n"), ("c.ts", "function other() {}\n")];
    let mut h = H::with(&files, Some(TWO_SERVERS), server, &[]);
    h.open("a.rs");
    h.open("t.ts");
    let running = |p: &Value| p["servers"].as_array().is_some_and(|s| s.len() == 2 && s.iter().all(|s| s["state"] == "running"));
    h.note("language/status", running);
    let slow = h.send("language/workspaceSymbols", json!({"query": "slow"}));
    h.received("workspace/symbol", 2);
    let fast = h.send("language/workspaceSymbols", json!({"query": "th"}));
    assert_eq!(h.reply(slow), json!({"resultId": 0, "symbols": []}), "the older query is answered empty");
    h.wait_for("both slow requests cancelled", |r| r.iter().filter(|m| method(m) == "$/cancelRequest").count() == 2);
    let found = h.reply(fast);
    let symbols = found["symbols"].as_array().expect("expected an array in the protocol message");
    assert_eq!(symbols.len(), 2, "one from each server: {found}");
    let index = symbols.iter().position(|s| s["name"] == "Thing").expect("the first server's symbol");
    assert_eq!(symbols[index]["resolve"], true, "only read b.rs when it is chosen");
    let picked = h.call("language/workspaceSymbolResolve", json!({"resultId": found["resultId"], "index": index}));
    let thing = &picked["symbol"];
    assert_eq!((thing["line"].clone(), thing["start"].clone(), thing["end"].clone()), (json!(1), json!(7), json!(12)));
    assert_eq!(thing["container"], "mod ");
    assert!(thing["path"].as_str().is_some_and(|path| path.ends_with("b.rs")));
    assert_eq!(thing["resolve"], false);
    assert_eq!(h.count("workspaceSymbol/resolve"), 0, "the server gave the range already");
    let other = symbols.iter().position(|s| s["name"] == "other").expect("second server symbol");
    assert_eq!(symbols[other]["resolve"], true);
    let resolved = h.call("language/workspaceSymbolResolve", json!({"resultId": found["resultId"], "index": other}));
    assert_eq!((resolved["symbol"]["line"].clone(), resolved["symbol"]["start"].clone()), (json!(0), json!(9)));
    assert_eq!(answered.load(Ordering::SeqCst), 2);
}

#[test]
fn selection_ranges_merge_with_words_and_brackets() {
    let server = with_caps(json!({"selectionRangeProvider": true}), |m, out| {
        (method(m) == "textDocument/selectionRange").then(|| {
            let positions = m["params"]["positions"].as_array().expect("expected an array in the protocol message");
            let chain = json!({"range": range(0, 4, 12), "parent": {"range": range(0, 0, 13), "parent": null}});
            out.push(reply(m, json!(positions.iter().map(|_| chain.clone()).collect::<Vec<_>>())));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "let call(ab);\n"), ("b.txt", "one (two)\n")], server);
    let id = h.open("a.rs");
    h.select(id, 0, 10);
    let got = h.call("language/selectionRanges", json!({"bufferId": id}));
    assert_eq!(got["selections"], json!([{"startLine": 0, "start": 10, "endLine": 0, "end": 10}]));
    let pairs = |list: &Value| -> Vec<(u64, u64)> {
        list.as_array()
            .expect("expected an array in the protocol message")
            .iter()
            .map(|r| (r["start"].as_u64().expect("character offset"), r["end"].as_u64().expect("character offset")))
            .collect()
    };
    assert_eq!(&pairs(&got["ranges"][0])[..4], [(9, 11), (8, 12), (4, 12), (0, 13)], "word, brackets, then the server's");
    // Selecting them.
    let ranges = json!([{"startLine": 0, "start": 4, "endLine": 0, "end": 12}]);
    let state = h.command(id, json!({"type": "selectRanges", "ranges": ranges}));
    assert_eq!(state["frame"]["lines"][0]["selections"], json!([{"start": 4, "end": 12}]));
    // A buffer without a server: none, and the buffer's own.
    let plain = h.open("b.txt");
    h.select(plain, 0, 6);
    assert_eq!(h.call("language/selectionRanges", json!({"bufferId": plain}))["ranges"], Value::Null);
    let own = h.call("buffer/selectionRanges", json!({"bufferId": plain}));
    assert_eq!(own["ranges"][0][0], json!({"startLine": 0, "start": 5, "endLine": 0, "end": 8}));
}

#[test]
fn range_formatting_formats_the_selection_or_else_the_document() {
    let server = with_caps(json!({"documentRangeFormattingProvider": true}), |m, out| {
        (method(m) == "textDocument/rangeFormatting").then(|| {
            out.push(reply(m, json!([{"range": m["params"]["range"], "newText": "X"}])));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "one\ntwo\n")], server);
    let id = h.open("a.rs");
    h.command(id, json!({"type": "select", "line": 1, "start": 0, "end": 2}));
    let done = h.call("language/formatRange", json!({"bufferId": id}));
    assert_eq!(h.received("textDocument/rangeFormatting", 1)["params"]["range"], range(1, 0, 2));
    assert_eq!(done["formatted"], true);
    assert_eq!(texts(&done["state"])[..2], ["one", "Xo"]);
    // An empty selection formats its line; a range is taken as given.
    h.select(id, 0, 1);
    h.call("language/formatRange", json!({"bufferId": id}));
    assert_eq!(h.received("textDocument/rangeFormatting", 2)["params"]["range"], range(0, 0, 3));
    h.call("language/formatRange", json!({"bufferId": id, "range": {"startLine": 1, "start": 1, "endLine": 0, "end": 0}}));
    let turned = json!({"start": {"line": 0, "character": 0}, "end": {"line": 1, "character": 1}});
    assert_eq!(h.received("textDocument/rangeFormatting", 3)["params"]["range"], turned, "turned around");

    // With only document formatting, an empty selection can format the document.
    let whole = handler(|m, out| {
        (method(m) == "textDocument/formatting").then(|| {
            out.push(reply(m, json!([{"range": range(0, 0, 3), "newText": "ONE"}])));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "one\n")], whole);
    let id = h.open("a.rs");
    let done = h.call("language/formatRange", json!({"bufferId": id}));
    assert_eq!((done["formatted"].clone(), texts(&done["state"])[0].clone()), (json!(true), "ONE".to_string()));
    let pasted = h.call("language/formatRange", json!({"bufferId": id, "range": {"startLine": 0, "start": 0, "endLine": 0, "end": 1}}));
    assert_eq!(pasted["formatted"], false);
    h.command(id, json!({"type": "select", "line": 0, "start": 0, "end": 2}));
    let selected = h.call("language/formatRange", json!({"bufferId": id}));
    assert_eq!(selected["formatted"], false, "a selection must not reformat unrelated text");
    assert_eq!(h.count("textDocument/formatting"), 1);
}

#[test]
fn format_on_type_asks_only_for_its_trigger_characters() {
    let caps = json!({"documentOnTypeFormattingProvider": {"firstTriggerCharacter": ";", "moreTriggerCharacter": ["}"]}});
    let server = with_caps(caps, |m, out| {
        (method(m) == "textDocument/onTypeFormatting").then(|| {
            out.push(reply(m, json!([{"range": range(0, 0, 0), "newText": "  "}])));
            true
        })
    });
    let mut h = H::new(&[("a.rs", "x;\n")], server);
    let id = h.open("a.rs");
    h.select(id, 0, 2);
    let not = h.call("language/formatOnType", json!({"bufferId": id, "ch": "x"}));
    assert_eq!(not["formatted"], false);
    assert_eq!(h.count("textDocument/onTypeFormatting"), 0);
    let done = h.call("language/formatOnType", json!({"bufferId": id, "ch": ";"}));
    let asked = h.received("textDocument/onTypeFormatting", 1)["params"].clone();
    assert_eq!((asked["ch"].clone(), asked["position"].clone()), (json!(";"), json!({"line": 0, "character": 2})));
    assert_eq!(asked["options"], json!({"tabSize": 4, "insertSpaces": true}));
    assert_eq!(texts(&done["state"])[0], "  x;");
}

#[test]
fn the_capabilities_ask_for_the_new_features() {
    let mut h = H::new(&[("a.rs", "x\n")], handler(|_, _| None));
    h.open("a.rs");
    let caps = h.received("initialize", 1)["params"]["capabilities"].clone();
    assert_eq!(caps["workspace"]["workspaceEdit"]["resourceOperations"], json!(["create", "rename", "delete"]));
    assert_eq!(caps["textDocument"]["codeAction"]["resolveSupport"], json!({"properties": ["edit"]}));
    assert_eq!(caps["textDocument"]["signatureHelp"]["signatureInformation"]["parameterInformation"]["labelOffsetSupport"], true);
    for feature in ["documentHighlight", "selectionRange", "rangeFormatting", "onTypeFormatting"] {
        assert!(caps["textDocument"].get(feature).is_some(), "{feature}");
    }
    assert!(caps["workspace"]["symbol"]["resolveSupport"].is_object());
}
