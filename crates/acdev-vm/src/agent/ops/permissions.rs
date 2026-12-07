use serde_json::{Value, json};

use crate::agent::state::Agent;

type Line = Result<Value, String>;

fn manager(agent: &Agent, method: &str, args: Value) -> Line {
    agent.hook("call", json!({ "service": "manager", "method": method, "args": args }))
}

pub fn listed(line: Value) -> Value {
    if line["ok"] != true {
        return line;
    }
    json!({ "ok": true, "result": { "pending": [], "decisions": line["result"].as_array().cloned().unwrap_or_default() } })
}

pub fn revoked(line: Value, app: &Value, capability: &Value) -> Value {
    if line["ok"] != true {
        return line;
    }
    json!({ "ok": true, "result": { "app": app, "capability": capability, "revoked": line["result"] == true } })
}

pub fn list(agent: &Agent, request: &Value) -> Line {
    let args = request["app"].as_str().map_or_else(|| json!([]), |app| json!([app]));
    manager(agent, "permissions.list", args).map(listed)
}

pub fn revoke(agent: &Agent, request: &Value) -> Line {
    let (app, capability) = (&request["app"], &request["capability"]);
    manager(agent, "permissions.revoke", json!([app, capability])).map(|line| revoked(line, app, capability))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_managers_answers_take_the_shapes_the_host_prints() {
        let decision = json!({ "app": "recorder", "label": "Recorder", "capability": "microphone", "decision": "denied" });
        let listing = json!({ "ok": true, "result": [decision] });
        assert_eq!(listed(listing), json!({ "ok": true, "result": { "pending": [], "decisions": [decision] } }));
        let (app, capability) = (json!("recorder"), json!("microphone"));
        let answer = revoked(json!({ "ok": true, "result": true }), &app, &capability);
        assert_eq!(answer, json!({ "ok": true, "result": { "app": "recorder", "capability": "microphone", "revoked": true } }));
        let refused =
            json!({ "ok": false, "error": "permissions.revoke: the dev channel does this only in developer mode (dev.relaxed)", "code": "forbidden" });
        assert_eq!(revoked(refused.clone(), &app, &capability), refused);
        assert_eq!(listed(refused.clone()), refused);
    }
}
