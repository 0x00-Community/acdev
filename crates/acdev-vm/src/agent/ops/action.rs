use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::Duration;

use serde_json::{Map, Value, json};

use crate::agent::state::{Agent, Writer, write_line};

const CANCEL_WAIT: Duration = Duration::from_secs(30);

struct Call {
    writer: Writer,
    asked: Value,
    tag: String,
    manager: Option<String>,
}

#[derive(Default)]
pub struct Operations {
    calls: Mutex<HashMap<u64, Call>>,
    named: Condvar,
}

pub fn update_of(event: &Value) -> Option<Value> {
    match event["type"].as_str()? {
        "pending" => Some(json!({ "kind": "pending" })),
        "progress" => {
            let mut update = Map::from_iter([("kind".to_string(), json!("progress")), ("done".to_string(), json!(event["done"].as_f64()?))]);
            if let Some(text) = event["text"].as_str() {
                update.insert("text".into(), json!(text));
            }
            Some(Value::Object(update))
        }
        _ => None,
    }
}

impl Operations {
    fn calls(&self) -> std::sync::MutexGuard<'_, HashMap<u64, Call>> {
        self.calls.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn heard(&self, event: &Value) {
        let Some(number) = event["call"].as_u64() else { return };
        let mut calls = self.calls();
        let Some(call) = calls.get_mut(&number) else { return };
        if call.manager.is_none() {
            call.manager = event["id"].as_str().map(String::from);
            self.named.notify_all();
        }
        if let Some(update) = update_of(&event["event"]) {
            write_line(&call.writer, &json!({ "type": "update", "id": call.asked, "update": update }));
        }
    }

    fn start(&self, number: u64, writer: &Writer, asked: &Value, tag: &str) {
        self.calls().insert(number, Call { writer: writer.clone(), asked: asked.clone(), tag: tag.to_string(), manager: None });
    }

    fn end(&self, number: u64) {
        self.calls().remove(&number);
        self.named.notify_all();
    }

    fn manager_id(&self, writer: &Writer, tag: &str) -> Option<String> {
        let mine = |calls: &HashMap<u64, Call>| calls.values().find(|c| c.tag == tag && Arc::ptr_eq(&c.writer, writer)).map(|c| c.manager.clone());
        let calls = self.calls();
        let (calls, _) =
            self.named.wait_timeout_while(calls, CANCEL_WAIT, |calls| mine(calls).is_some_and(|m| m.is_none())).unwrap_or_else(PoisonError::into_inner);
        mine(&calls).flatten()
    }
}

pub fn action(agent: &Agent, writer: &Writer, request: &Value) -> Result<Value, String> {
    if let Some(tag) = request.get("cancel") {
        let Some(id) = tag.as_str().and_then(|tag| agent.operations.manager_id(writer, tag)) else {
            return Ok(json!({ "ok": true, "result": { "cancelled": false } }));
        };
        let line = agent.hook("call", json!({ "service": "manager", "method": "apps.cancel", "args": { "id": id } }))?;
        return Ok(if line["ok"] == true { json!({ "ok": true, "result": { "cancelled": true } }) } else { line });
    }
    let tag = request["call"].as_str().filter(|t| !t.is_empty()).ok_or("action takes {app, action, args?, call} or {cancel: call}")?;
    let operands = json!({ "app": request["app"], "action": request["action"], "args": request.get("args").cloned().unwrap_or(json!({})) });
    let asked = json!({ "service": "manager", "method": "apps.operate", "args": operands });
    let mut number = None;
    let line = agent.hook_as("call", asked, Duration::MAX, |n| {
        number = Some(n);
        agent.operations.start(n, writer, &request["id"], tag);
    });
    if let Some(n) = number {
        agent.operations.end(n);
    }
    line
}

#[cfg(test)]
mod tests {
    use super::*;

    fn writer() -> (Writer, std::os::unix::net::UnixStream) {
        let (ours, theirs) = std::os::unix::net::UnixStream::pair().expect("a socket pair");
        (Arc::new(Mutex::new(ours)), theirs)
    }

    #[test]
    fn a_cancel_waits_for_the_managers_call_id_and_the_events_reach_the_asking_connection() {
        use std::io::{BufRead, BufReader};
        let operations = Arc::new(Operations::default());
        let (asker, host) = writer();
        let (other, _) = writer();
        operations.start(7, &asker, &json!(42), "c1");
        let waiting = {
            let (operations, asker) = (operations.clone(), asker.clone());
            std::thread::spawn(move || operations.manager_id(&asker, "c1"))
        };
        operations.heard(&json!({ "type": "appoperate", "id": "op-3", "call": 7, "event": { "type": "pending", "id": "op-3" } }));
        assert_eq!(waiting.join().expect("the cancel thread"), Some("op-3".to_string()));
        assert_eq!(operations.manager_id(&other, "c1"), None);
        let mut line = String::new();
        BufReader::new(host).read_line(&mut line).expect("the update line");
        assert_eq!(serde_json::from_str::<Value>(&line).expect("JSON"), json!({ "type": "update", "id": 42, "update": { "kind": "pending" } }));
        operations.end(7);
        assert_eq!(operations.manager_id(&asker, "c1"), None);
    }

    #[test]
    fn page_events_become_the_hosts_updates() {
        assert_eq!(update_of(&json!({ "type": "pending", "id": "op-1" })), Some(json!({ "kind": "pending" })));
        let progress = json!({ "type": "progress", "id": "op-1", "done": 0.5, "text": "half" });
        assert_eq!(update_of(&progress), Some(json!({ "kind": "progress", "done": 0.5, "text": "half" })));
        assert_eq!(update_of(&json!({ "type": "progress", "id": "op-1" })), None);
        assert_eq!(update_of(&json!({ "type": "result" })), None);
    }
}
