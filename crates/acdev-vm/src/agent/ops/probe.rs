use serde_json::{Value, json};

use super::aim::Shown;
use super::{Line, relay};
use crate::agent::screen::{Aim, Job};
use crate::agent::state::Agent;

fn told(answer: Result<Value, String>) -> Value {
    answer.unwrap_or_else(|error| json!({ "error": error }))
}

fn joined(mut line: Value, compositor: Value) -> Value {
    if line["ok"] == true
        && let Some(result) = line["result"].as_object_mut()
    {
        result.insert("compositor".into(), compositor);
    }
    line
}

fn areas_of(mut state: Value, aim: &Aim) -> Value {
    let window = match aim {
        Aim::Screen => 0,
        Aim::Toplevel(n) => *n,
    };
    if let Some(areas) = state["areas"].as_array_mut() {
        areas.retain(|area| area["window"].as_u64() == Some(window));
    }
    state
}

pub fn render(agent: &Agent, request: &Value) -> Line {
    let line = relay(agent, request)?;
    let web = line["result"]["web"].as_str().or(request["web"].as_str()).unwrap_or("desktop").to_string();
    let state = agent.drive(Job::RenderState).and_then(|state| Ok(areas_of(state, &Shown::ask(agent)?.web(&web)?)));
    Ok(joined(line, told(state)))
}

pub fn hit(agent: &Agent, request: &Value) -> Line {
    let (x, y) = request["x"].as_f64().zip(request["y"].as_f64()).ok_or("hit needs x and y")?;
    let landed = told(agent.drive(Job::Hit { x, y }));
    Ok(joined(relay(agent, request)?, landed))
}

pub fn snapshot(agent: &Agent, request: &Value) -> Line {
    let mut line = relay(agent, request)?;
    if line["ok"] != true {
        return Ok(line);
    }
    let Ok(layers) = agent.drive(Job::Layers) else { return Ok(line) };
    let shown = Shown::ask(agent)?;
    let result = &mut line["result"];
    let windows = result["windows"].as_array().cloned().unwrap_or_default();
    let refs = |id: u64| windows.iter().find(|w| w["id"].as_u64() == Some(id)).and_then(|w| w["ref"].as_str().map(String::from));
    let name = |n: u64| match n {
        0 => None,
        n => Some(shown.window_of(n).and_then(refs).unwrap_or_else(|| format!("acompositor-{n}"))),
    };
    let rows: Vec<Value> = layers.as_array().cloned().unwrap_or_default();
    let text = stacked(&rows, &name);
    if let Some(snapshot) = result["text"].as_str() {
        result["text"] = json!(format!("{snapshot}{text}"));
    }
    result["layers"] = Value::Array(rows);
    Ok(line)
}

fn stacked(rows: &[Value], name: &dyn Fn(u64) -> Option<String>) -> String {
    let mut text = String::from("(z order, bottom up: band[/shell sub-layer], whose, on which window)\n");
    for row in rows {
        let band = match row["sub"].as_str().filter(|s| !s.is_empty()) {
            Some(sub) => format!("{}/{sub}", row["layer"]),
            None => row["layer"].to_string(),
        };
        let whose = name(row["window"].as_u64().unwrap_or(0)).map(|r| format!(" {r}")).unwrap_or_default();
        let on = name(row["parent"].as_u64().unwrap_or(0)).map(|r| format!(" on {r}")).unwrap_or_default();
        let top = if row["topmost"] == true { " [topmost]" } else { "" };
        text.push_str(&format!("  - {} [band {band}]{whose}{on}{top}\n", row["role"].as_str().unwrap_or("?")));
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_z_order_lists_each_surface_with_its_band_owner_and_window() {
        let rows = [
            json!({ "window": 3, "role": "toplevel", "layer": 2, "sub": "", "parent": 0, "topmost": false }),
            json!({ "window": 0, "role": "layer", "layer": 4, "sub": "notice", "parent": 0, "topmost": false }),
            json!({ "window": 0, "role": "ime", "layer": 7, "sub": "", "parent": 3, "topmost": false }),
            json!({ "window": 5, "role": "toplevel", "layer": 3, "sub": "", "parent": 0, "topmost": true }),
        ];
        let name = |n: u64| (n != 0).then(|| format!("w{n}"));
        let text = stacked(&rows, &name);
        assert!(text.contains("  - toplevel [band 2] w3\n"), "{text}");
        assert!(text.contains("  - layer [band 4/notice]\n"), "{text}");
        assert!(text.contains("  - ime [band 7] on w3\n"), "{text}");
        assert!(text.contains("  - toplevel [band 3] w5 [topmost]\n"), "{text}");
    }

    #[test]
    fn a_page_sees_only_the_compositors_areas_of_its_window() {
        let state = json!({ "composer": "gpu", "areas": [{ "window": 3, "drawn": "gpu-glass" }, { "window": 0, "drawn": "frost" }] });
        assert_eq!(areas_of(state.clone(), &Aim::Toplevel(3))["areas"], json!([{ "window": 3, "drawn": "gpu-glass" }]));
        assert_eq!(areas_of(state, &Aim::Screen)["areas"], json!([{ "window": 0, "drawn": "frost" }]));
    }

    #[test]
    fn the_compositors_half_joins_only_an_answer_that_went_well() {
        let page = json!({ "ok": true, "result": { "x": 1 } });
        assert_eq!(joined(page, json!({ "window": 3 })), json!({ "ok": true, "result": { "x": 1, "compositor": { "window": 3 } } }));
        let failed = json!({ "ok": false, "error": "no page" });
        assert_eq!(joined(failed.clone(), json!({})), failed);
    }
}
